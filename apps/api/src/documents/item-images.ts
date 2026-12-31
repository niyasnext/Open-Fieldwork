import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { Actor, accessibleJob, office } from '../common/access';
import { accessibleInstance } from '../checklists/checklist-access';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { StorageService } from '../storage/storage.module';
import { validateChecklistImage } from '../checklists/checklist-images';
import { catalogEditor } from '../operations/catalog-policy';
import { requirePermission } from '../common/permissions';
import { requireReachableClient } from '../crm/client-scope';
import { noteFileAccess } from '../crm/record-notes';

type Tx = Prisma.TransactionClient;

/**
 * Products & Services. An image for a catalog item or a quote line item: requested first (a short-lived signed PUT),
 * then completed, when the bytes are checked as a real PNG or JPEG and a private copy is sealed. Sealed images never
 * change (database guard), so a quote keeps the image it was sent with. Limits: PNG or JPEG, at most 10 MiB.
 */
export const maxItemImageBytes = 10 * 1024 * 1024;
export const itemImageInput = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    contentType: z.enum(['image/png', 'image/jpeg'], { message: 'An item image is a PNG or JPG image' }),
    size: z.number().int().min(1).max(maxItemImageBytes, 'An item image is at most 10 MB'),
  })
  .strict();
export const itemImageSummary = { id: true, fileName: true, contentType: true, width: true, height: true } as const;
/** A file already in Open Fieldwork to copy into a sealed item image. */
export const itemImageCopyInput = z
  .object({ kind: z.enum(['ATTACHMENT', 'CHECKLIST_IMAGE']), id: z.string().trim().min(1).max(100) })
  .strict();

/** The images named by line items or a catalog item must be sealed images of the company (the database checks too). */
export async function assertItemImages(tx: Tx, companyId: string, ids: (string | null | undefined)[]) {
  const wanted = [...new Set(ids.filter((value): value is string => !!value))];
  if (!wanted.length) return;
  const found = await tx.itemImage.count({ where: { id: { in: wanted }, companyId, status: 'READY' } });
  if (found !== wanted.length) throw new BadRequestException('Choose an uploaded image for each item');
}

@Injectable()
export class ItemImagesService {
  private readonly logger = new Logger(ItemImagesService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async begin(actor: Actor, body: unknown) {
    catalogEditor(actor);
    const input = parse(itemImageInput, body);
    await this.storage.ready();
    const image = await this.db.serial(async (tx) => {
      const pending = await tx.itemImage.count({
        where: {
          companyId: actor.companyId,
          status: 'PENDING',
          createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) },
        },
      });
      if (pending >= 50) throw new ConflictException('Too many image uploads in progress; try again later');
      const created = await tx.itemImage.create({
        data: {
          ...input,
          companyId: actor.companyId,
          uploadedById: actor.id,
          objectKey: `${actor.companyId}/item-images/pending/${randomUUID()}`,
        },
      });
      await record(tx, actor, 'item_image.requested', 'item_image', created.id, {
        fileName: created.fileName,
        size: created.size,
      });
      return created;
    });
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: image.objectKey,
        ContentType: image.contentType,
        ContentLength: image.size,
      }),
      { expiresIn: 300 },
    );
    return { id: image.id, uploadUrl, expiresInSeconds: 300 };
  }

  async complete(actor: Actor, imageId: string, body: unknown) {
    catalogEditor(actor);
    parse(z.object({}).strict(), body ?? {});
    const image = await this.db.itemImage.findFirst({ where: { id: imageId, companyId: actor.companyId } });
    if (!image) throw new NotFoundException('Image upload not found');
    if (image.status === 'READY')
      return this.db.itemImage.findUniqueOrThrow({ where: { id: imageId }, select: itemImageSummary });
    let bytes: Buffer;
    try {
      const meta = await this.storage
        .s3()
        .send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: image.objectKey }));
      if (meta.ContentLength !== image.size || meta.ContentType !== image.contentType)
        throw new BadRequestException('The uploaded image does not match the declared size and type');
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: image.objectKey }));
      if (!object.Body) throw new BadRequestException('The image upload is incomplete');
      bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes.length !== image.size) throw new BadRequestException('The image upload changed size');
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('The image upload is unavailable or incomplete');
    }
    // A real PNG or JPEG of the declared type (decoded in a bounded worker), not just a matching extension.
    const { width, height } = await validateChecklistImage(bytes, image.contentType);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sealedKey = `${actor.companyId}/item-images/sealed/${randomUUID()}`;
    await this.storage.s3().send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: sealedKey,
        Body: bytes,
        ContentType: image.contentType,
        ContentLength: bytes.length,
      }),
    );
    // Afterwards only the sealed copy the row records is kept.
    return this.storage.keepSealed(
      { pending: image.objectKey, sealed: sealedKey },
      () =>
        this.db.serial(async (tx) => {
          // Two completions may race; only the first seals the image and is audited.
          const sealed = await tx.itemImage.updateMany({
            where: { id: imageId, companyId: actor.companyId, status: 'PENDING' },
            data: { status: 'READY', sealedKey, sha256, width, height, completedAt: new Date() },
          });
          if (sealed.count)
            await record(tx, actor, 'item_image.sealed', 'item_image', imageId, { sha256, width, height });
          return tx.itemImage.findUniqueOrThrow({ where: { id: imageId }, select: itemImageSummary });
        }),
      async () =>
        (await this.db.itemImage.findUnique({ where: { id: imageId }, select: { sealedKey: true } }))?.sealedKey,
    );
  }

  /**
   * An item image from a file already stored: a client or job file, or a checklist image (the client's Files and
   * media). The user must be able to open the file. Its bytes are checked like an upload and sealed as a new image,
   * so the item keeps them even if the source changes; the source must be a PNG or JPEG of at most 10 MB.
   */
  async copy(actor: Actor, body: unknown) {
    catalogEditor(actor);
    const input = parse(itemImageCopyInput, body);
    const source =
      input.kind === 'ATTACHMENT'
        ? await this.db.attachment.findFirst({
            where: { id: input.id, companyId: actor.companyId, status: 'READY', removedAt: null },
            select: {
              id: true,
              jobId: true,
              clientId: true,
              noteId: true,
              fileName: true,
              contentType: true,
              size: true,
              objectKey: true,
            },
          })
        : await this.db.checklistAsset.findFirst({
            where: { id: input.id, companyId: actor.companyId, status: 'READY', kind: 'IMAGE' },
            select: {
              id: true,
              instanceId: true,
              fileName: true,
              contentType: true,
              size: true,
              sealedKey: true,
              sha256: true,
            },
          });
    if (!source) throw new NotFoundException('File not found');
    if ('jobId' in source && source.jobId) await accessibleJob(this.db, actor, source.jobId);
    // A client's own file is opened through Files and media.
    if ('clientId' in source && source.clientId) {
      requirePermission(actor, { switch: 'filesAndMedia' });
      await requireReachableClient(this.db, actor, source.clientId, 'File not found');
    }
    // A file on a note follows the note.
    if ('noteId' in source && source.noteId) await noteFileAccess(this.db, actor, source.noteId, false);
    if ('instanceId' in source) await accessibleInstance(this.db, actor, source.instanceId);
    if (!(itemImageInput.shape.contentType.options as string[]).includes(source.contentType))
      throw new BadRequestException('An item image is a PNG or JPG image');
    if (source.size > maxItemImageBytes) throw new BadRequestException('An item image is at most 10 MB');
    const key = 'objectKey' in source ? source.objectKey : source.sealedKey;
    if (!key) throw new NotFoundException('File not found');
    await this.storage.ready();
    let bytes: Buffer;
    try {
      const object = await this.storage.s3().send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: key }));
      if (!object.Body) throw new Error('empty');
      bytes = Buffer.from(await object.Body.transformToByteArray());
    } catch {
      throw new BadRequestException('The file is unavailable');
    }
    // A sealed checklist image must still match its recorded fingerprint; any file must still be its recorded size.
    if (
      bytes.length !== source.size ||
      ('sha256' in source && createHash('sha256').update(bytes).digest('hex') !== source.sha256)
    )
      throw new BadRequestException('The file changed since it was stored');
    const { width, height } = await validateChecklistImage(bytes, source.contentType);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sealedKey = `${actor.companyId}/item-images/sealed/${randomUUID()}`;
    await this.storage.s3().send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: sealedKey,
        Body: bytes,
        ContentType: source.contentType,
        ContentLength: bytes.length,
      }),
    );
    // A copy that is not saved leaves no file behind.
    try {
      return await this.db.serial(async (tx) => {
        const image = await tx.itemImage.create({
          data: {
            companyId: actor.companyId,
            uploadedById: actor.id,
            fileName: source.fileName.slice(0, 200),
            contentType: source.contentType,
            size: bytes.length,
            // A copy has no upload of its own; its upload key only has to be unique.
            objectKey: `${actor.companyId}/item-images/copied/${randomUUID()}`,
            status: 'READY',
            sealedKey,
            sha256,
            width,
            height,
            completedAt: new Date(),
          },
          select: itemImageSummary,
        });
        await record(tx, actor, 'item_image.copied', 'item_image', image.id, {
          sourceKind: input.kind,
          sourceId: source.id,
          sha256,
          width,
          height,
        });
        return image;
      });
    } catch (error) {
      await this.storage.discard([sealedKey]);
      throw error;
    }
  }

  /** The sealed bytes of a company's image, or null when it is not sealed or cannot be read. */
  async bytes(companyId: string, imageId: string) {
    const image = await this.db.itemImage.findFirst({
      where: { id: imageId, companyId, status: 'READY' },
      select: { sealedKey: true, contentType: true },
    });
    if (!image?.sealedKey) return null;
    try {
      await this.storage.ready();
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: image.sealedKey }));
      return object.Body
        ? { bytes: Buffer.from(await object.Body.transformToByteArray()), contentType: image.contentType }
        : null;
    } catch (error) {
      this.logger.warn(`Item image ${imageId} could not be read: ${(error as Error).message}`);
      return null;
    }
  }
}

@ApiTags('Products and services')
@Controller('item-images')
export class ItemImagesController {
  constructor(private readonly images: ItemImagesService) {}
  /** Request an upload: `{fileName, contentType, size}` returns `{id, uploadUrl}` for a PUT within 5 minutes. */
  @Post() begin(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.images.begin(req.actor, body);
  }
  /** Check and seal the uploaded bytes; returns `{id, fileName, contentType, width, height}`. */
  /** `{kind: "ATTACHMENT" | "CHECKLIST_IMAGE", id}`: seal a copy of a stored PNG or JPEG; returns the image like completion. */
  @Post('copy') copy(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.images.copy(req.actor, body);
  }
  @Post(':id/complete') complete(@Req() req: AuthRequest, @Param('id') imageId: string, @Body() body: unknown) {
    return this.images.complete(req.actor, imageId, body);
  }
  /** The sealed image for office users (catalog, quote and job pages, and the staff client hub preview). */
  @Get(':id')
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiProduces('image/png', 'image/jpeg')
  async image(@Req() req: AuthRequest, @Param('id') imageId: string) {
    office(req.actor);
    const image = await this.images.bytes(req.actor.companyId, imageId);
    if (!image) throw new NotFoundException('Image not found');
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      disposition: 'inline',
      length: image.bytes.length,
    });
  }
}
