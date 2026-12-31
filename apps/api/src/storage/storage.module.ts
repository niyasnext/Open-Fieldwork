import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { ApiBody, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { accessibleJob, office } from '../common/access';
import type { Actor } from '../common/access';
import { RequirePermission, requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { fingerprintOf, idempotencyKey } from '../common/offline';
import {
  ATTACHMENT_MAX_BYTES,
  attachmentTypeList,
  attachmentTypes,
  nameMatchesType,
  opensInBrowser,
} from './file-types';
import { createBucketInput, managesBucket, uploadCorsRules } from './bucket-setup';
import { applyKeyPrefix, storageConfig, type StorageConfig } from './storage-config';
import { requireReachableClient } from '../crm/client-scope';
import { NOTE_FILE_LIMIT, noteFileAccess } from '../crm/record-notes';
import { clientFilesSql, FILE_PAGE, type ClientFileRow } from '../crm/client-files';
import { localDate } from '../time/time-policy';
import { archiveNames, zipStore } from './zip';
import { uploadCleanupOn } from './upload-cleanup-policy';

const uploadFields = z
  .object({
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((v) => !/[\x00-\x1f/\\]/.test(v), 'Use a plain file name'),
    // The supported attachment types, up to 500 MB (storage/file-types.ts).
    contentType: z.enum(attachmentTypeList, {
      message:
        'Choose an image, PDF, Word, Excel or PowerPoint document, CSV or text file, MP4 video or AAC, MP3 or WAV audio',
    }),
    size: z.number().int().positive().max(ATTACHMENT_MAX_BYTES, 'A file is at most 500 MB'),
    idempotencyKey: idempotencyKey.optional(),
  })
  .strict();
/** The file name must end in one of the declared type's extensions (for example .docx for a Word document). */
const nameMatches = (value: { fileName: string; contentType: keyof typeof attachmentTypes }) =>
  nameMatchesType(value.fileName, value.contentType);
const nameProblem = { message: 'The file name must end in an extension of its type', path: ['fileName'] };
const uploadSchema = uploadFields.refine(nameMatches, nameProblem);
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private client?: S3Client;
  private signingClient?: S3Client;
  private initialized?: Promise<void>;
  readonly bucket = (process.env.S3_BUCKET ?? '').trim() || 'open-fieldwork';
  /** The settings, read on every use like before; a missing or wrong setting means storage is unavailable (503). */
  private settings(): StorageConfig {
    let config: ReturnType<typeof storageConfig>;
    try {
      config = storageConfig();
    } catch (error) {
      this.logger.warn(`File storage is misconfigured: ${(error as Error).message}`);
      throw new ServiceUnavailableException('File storage is not configured');
    }
    if (!config.configured) throw new ServiceUnavailableException('File storage is not configured');
    return config;
  }
  s3() {
    const config = this.settings();
    return (this.client ??= this.createClient(config.endpoint, config));
  }
  // AWS (docs/features/storage.md): S3 without an endpoint and, without keys, the AWS default credential chain
  // (the instance role); every Key goes through the prefix middleware, for commands and signed addresses alike.
  private createClient(endpoint: string | undefined, config: StorageConfig) {
    return applyKeyPrefix(
      new S3Client({
        ...(endpoint ? { endpoint } : {}),
        region: config.region,
        forcePathStyle: config.forcePathStyle,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        ...(config.credentials ? { credentials: config.credentials } : {}),
      }),
      config.keyPrefix,
    );
  }
  signer() {
    const client = this.s3();
    const config = this.settings();
    return config.publicEndpoint ? (this.signingClient ??= this.createClient(config.publicEndpoint, config)) : client;
  }
  async ready() {
    this.initialized ??= this.initialize().catch((error) => {
      this.initialized = undefined;
      throw error;
    });
    try {
      await this.initialized;
    } catch (error) {
      // A safe reason for operators (no endpoint, key or object names); users see only that storage is unavailable.
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      const name = (error as Error).name ?? 'Error';
      this.logger.warn(
        `File storage could not be prepared: ${name}${status ? ` (HTTP ${status})` : ''}${name === 'StorageConfigurationError' ? `: ${(error as Error).message}` : ''}`,
      );
      throw new ServiceUnavailableException('File storage is unavailable');
    }
  }
  private async initialize() {
    const client = this.s3();
    // With S3_MANAGE_BUCKET=false the operator owns the bucket and its CORS rule.
    if (!managesBucket()) return;
    try {
      await client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      const code = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (code !== 404) throw error;
      await client.send(new CreateBucketCommand(createBucketInput(this.bucket)));
    }
    await client.send(
      new PutBucketCorsCommand({ Bucket: this.bucket, CORSConfiguration: { CORSRules: uploadCorsRules() } }),
    );
  }
  /**
   * Removes stored files nothing keeps any more, only while UPLOAD_CLEANUP=on. A file that cannot be removed is
   * logged (without its name) and never fails the caller.
   */
  async discard(keys: (string | null | undefined)[]) {
    if (!uploadCleanupOn()) return 0;
    let removed = 0;
    for (const key of keys) {
      if (!key) continue;
      try {
        await this.s3().send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
        removed++;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        this.logger.warn(
          `A stored file could not be removed: ${(error as Error).name ?? 'Error'}${status ? ` (HTTP ${status})` : ''}`,
        );
      }
    }
    return removed;
  }
  /**
   * Completing a sealed upload (logo, item image, receipt, checklist image) keeps one file. When the
   * row records this call's sealed copy, the raw upload goes; otherwise (another completion won, or the save failed)
   * this call's unused sealed copy goes. Only while UPLOAD_CLEANUP=on.
   */
  async keepSealed<T>(
    keys: { pending: string; sealed: string },
    seal: () => Promise<T>,
    recorded: () => Promise<string | null | undefined>,
  ) {
    if (!uploadCleanupOn()) return seal();
    let result: T;
    try {
      result = await seal();
    } catch (error) {
      if ((await recorded().catch(() => keys.sealed)) !== keys.sealed) await this.discard([keys.sealed]);
      throw error;
    }
    // When the row cannot be read back, nothing is removed: a stray file is safer than a missing one.
    const kept = await recorded().catch(() => undefined);
    if (kept !== undefined) await this.discard([kept === keys.sealed ? keys.pending : keys.sealed]);
    return result;
  }
}
/**
 * Who may reach a file: a job file follows the job's access; a client file is for office users and
 * administrators who can reach the client, and changing one needs client editing; a note's file follows its note.
 */
async function fileAccess(
  db: PrismaService,
  actor: Actor,
  item: { jobId: string | null; clientId: string | null; noteId: string | null },
  edit: boolean,
) {
  if (item.noteId) {
    await noteFileAccess(db, actor, item.noteId, edit);
    return;
  }
  if (item.jobId) {
    await accessibleJob(db, actor, item.jobId);
    // An upload changes the job; office users need job editing, field users their assignment (checked above).
    if (edit) requirePermission(actor, { area: 'jobs', level: 'EDIT' });
    return;
  }
  office(actor);
  // "Files and media": client files live in the client's Files and media.
  requirePermission(actor, { switch: 'filesAndMedia' });
  if (edit) requirePermission(actor, { area: 'clients', level: 'EDIT' });
  await requireReachableClient(db, actor, item.clientId, 'Attachment not found');
}
const clientUploadSchema = uploadFields.omit({ idempotencyKey: true }).refine(nameMatches, nameProblem);

/** What one ZIP may hold. */
export const MAX_DOWNLOAD_FILES = 50;
export const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const downloadInput = z
  .object({
    files: z
      .array(
        z.object({ kind: z.enum(['ATTACHMENT', 'CHECKLIST_IMAGE']), id: z.string().trim().min(1).max(100) }).strict(),
      )
      .min(1, 'Choose at least one file')
      .max(MAX_DOWNLOAD_FILES, `Choose at most ${MAX_DOWNLOAD_FILES} files`),
  })
  .strict();
/** An ASCII file name for older browsers beside the UTF-8 one. */
const asciiName = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'client';

const removalSchema = z.object({ reason: z.string().trim().min(1, 'Give a reason').max(500) }).strict();
/** Remove a job's or client's own completed file (not a note's: those are removed from their note). */
async function removeOwnFile(
  tx: Prisma.TransactionClient,
  actor: Actor,
  owner: { jobId: string } | { clientId: string },
  fileId: string,
  reason: string,
) {
  const file = await tx.attachment.findFirst({
    where: { id: fileId, companyId: actor.companyId, ...owner, noteId: null, status: 'READY' },
    select: { id: true, fileName: true, removedAt: true },
  });
  if (!file) throw new NotFoundException('File not found');
  if (file.removedAt)
    throw new ConflictException({ code: 'FILE_ALREADY_REMOVED', message: 'This file was already removed' });
  const now = new Date();
  await tx.attachment.update({
    where: { id: file.id },
    data: { removedAt: now, removedById: actor.id, removalReason: reason },
  });
  const kind = 'jobId' in owner ? 'job' : 'client';
  await record(tx, actor, `${kind}.file_removed`, kind, 'jobId' in owner ? owner.jobId : owner.clientId, {
    attachmentId: file.id,
    fileName: file.fileName,
    reason,
  });
  return { id: file.id, removed: true, removedAt: now, reason };
}

@ApiTags('Private job and client attachments')
@Controller()
class StorageController {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}
  @Get('jobs/:id/attachments') async list(@Req() req: AuthRequest, @Param('id') jobId: string) {
    await accessibleJob(this.db, req.actor, jobId);
    return this.db.attachment.findMany({
      // A removed file is hidden everywhere (kept for the record).
      where: { companyId: req.actor.companyId, jobId, status: 'READY', removedAt: null },
      select: {
        id: true,
        fileName: true,
        size: true,
        contentType: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }
  /**
   * A job's own completed file is removed with a reason by office users who edit the job. It is hidden everywhere and
   * kept for the record with when, by whom and why (migration 112); it cannot be put back.
   */
  @Delete('jobs/:id/attachments/:fileId')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['reason'],
      properties: { reason: { type: 'string', minLength: 1, maxLength: 500 } },
    },
  })
  async removeJobFile(
    @Req() req: AuthRequest,
    @Param('id') jobId: string,
    @Param('fileId') fileId: string,
    @Body() body: unknown,
  ) {
    office(req.actor);
    requirePermission(req.actor, { area: 'jobs', level: 'EDIT' });
    const { reason } = parse(removalSchema, body ?? {});
    await accessibleJob(this.db, req.actor, jobId);
    return this.db.serial((tx) => removeOwnFile(tx, req.actor, { jobId }, fileId, reason));
  }
  /** A client's own file, removed with a reason by office users with client editing and Files and media. */
  @Delete('clients/:id/attachments/:fileId')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['reason'],
      properties: { reason: { type: 'string', minLength: 1, maxLength: 500 } },
    },
  })
  async removeClientFile(
    @Req() req: AuthRequest,
    @Param('id') clientId: string,
    @Param('fileId') fileId: string,
    @Body() body: unknown,
  ) {
    office(req.actor);
    requirePermission(req.actor, { switch: 'filesAndMedia' }, { area: 'clients', level: 'EDIT' });
    const { reason } = parse(removalSchema, body ?? {});
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    return this.db.serial((tx) => removeOwnFile(tx, req.actor, { clientId }, fileId, reason));
  }
  @Post('jobs/:id/attachments')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['fileName', 'size', 'contentType'],
      properties: {
        fileName: { type: 'string', description: 'Must end in an extension of contentType' },
        size: { type: 'integer', maximum: ATTACHMENT_MAX_BYTES },
        contentType: { type: 'string', enum: attachmentTypeList },
        idempotencyKey: {
          type: 'string',
          minLength: 8,
          maxLength: 150,
          description: 'A file kept offline asks again under the same key and gets the same attachment',
        },
      },
    },
  })
  async begin(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    const { idempotencyKey: key, ...input } = parse(uploadSchema, body);
    await accessibleJob(this.db, req.actor, jobId);
    // An upload changes the job; office users need job editing, field users their assignment (checked above).
    requirePermission(req.actor, { area: 'jobs', level: 'EDIT' });
    await this.storage.ready();
    // A file kept on the device while offline asks again under the same key until its upload completes;
    // it gets the same attachment (and a fresh upload address while the file has not arrived).
    const hash = key ? fingerprintOf({ actorId: req.actor.id, jobId, ...input }) : null;
    const result = await this.db.serial(async (tx) => {
      if (key) {
        const replay = await tx.attachment.findUnique({
          where: { companyId_idempotencyKey: { companyId: req.actor.companyId, idempotencyKey: key } },
        });
        if (replay) {
          if (replay.fingerprint !== hash || replay.jobId !== jobId)
            throw new ConflictException('Idempotency key already used for a different upload');
          return replay;
        }
      }
      const item = await tx.attachment.create({
        data: {
          ...input,
          companyId: req.actor.companyId,
          jobId,
          uploadedById: req.actor.id,
          objectKey: `${req.actor.companyId}/${jobId}/${randomUUID()}`,
          idempotencyKey: key ?? null,
          fingerprint: hash,
        },
      });
      await record(tx, req.actor, 'attachment.upload_requested', 'attachment', item.id);
      return item;
    });
    if (result.status === 'READY')
      return { id: result.id, status: result.status, uploadUrl: null, expiresInSeconds: 0 };
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: result.objectKey,
        ContentType: input.contentType,
        ContentLength: input.size,
      }),
      { expiresIn: 300 },
    );
    return { id: result.id, status: result.status, uploadUrl, expiresInSeconds: 300 };
  }
  /**
   * A file on the client's profile, uploaded the same way as a job file (a short-lived
   * private upload address, then completion). Office users with client editing and administrators.
   */
  @Post('clients/:id/attachments')
  async beginClient(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    const input = parse(clientUploadSchema, body);
    office(req.actor);
    requirePermission(req.actor, { switch: 'filesAndMedia' }, { area: 'clients', level: 'EDIT' });
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    await this.storage.ready();
    const item = await this.db.serial(async (tx) => {
      const created = await tx.attachment.create({
        data: {
          ...input,
          companyId: req.actor.companyId,
          clientId,
          uploadedById: req.actor.id,
          objectKey: `${req.actor.companyId}/clients/${clientId}/${randomUUID()}`,
        },
      });
      await record(tx, req.actor, 'attachment.upload_requested', 'attachment', created.id, { clientId });
      return created;
    });
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: item.objectKey,
        ContentType: input.contentType,
        ContentLength: input.size,
      }),
      { expiresIn: 300 },
    );
    return { id: item.id, status: item.status, uploadUrl, expiresInSeconds: 300 };
  }
  /**
   * A file on an internal note, uploaded the same way. Staff who can edit the note's record; a deleted note takes no
   * files, and a note keeps at most 10 files (NOTE_FILE_LIMIT).
   */
  @Post('notes/:id/attachments')
  async beginNote(@Req() req: AuthRequest, @Param('id') noteId: string, @Body() body: unknown) {
    const input = parse(clientUploadSchema, body);
    office(req.actor);
    await noteFileAccess(this.db, req.actor, noteId, true);
    await this.storage.ready();
    const item = await this.db.serial(async (tx) => {
      const owner = await noteFileAccess(tx, req.actor, noteId, true);
      if (
        (await tx.attachment.count({
          where: { companyId: req.actor.companyId, noteId, status: 'READY', removedAt: null },
        })) >= NOTE_FILE_LIMIT
      )
        throw new ConflictException(`A note has at most ${NOTE_FILE_LIMIT} files`);
      const created = await tx.attachment.create({
        data: {
          ...input,
          companyId: req.actor.companyId,
          noteId,
          uploadedById: req.actor.id,
          objectKey: `${req.actor.companyId}/notes/${noteId}/${randomUUID()}`,
        },
      });
      await record(tx, req.actor, 'attachment.upload_requested', 'attachment', created.id, {
        noteId,
        entityType: owner.kind,
        entityId: owner.id,
      });
      return created;
    });
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: item.objectKey,
        ContentType: input.contentType,
        ContentLength: input.size,
      }),
      { expiresIn: 300 },
    );
    return { id: item.id, status: item.status, uploadUrl, expiresInSeconds: 300 };
  }
  @Post('attachments/:id/complete') async complete(@Req() req: AuthRequest, @Param('id') id: string) {
    const item = await this.db.attachment.findFirst({
      where: { id, companyId: req.actor.companyId },
    });
    if (!item) throw new NotFoundException('Attachment not found');
    await fileAccess(this.db, req.actor, item, true);
    if (item.status === 'READY') return { id: item.id, status: item.status };
    let metadata;
    try {
      metadata = await this.storage.s3().send(
        new HeadObjectCommand({
          Bucket: this.storage.bucket,
          Key: item.objectKey,
        }),
      );
    } catch {
      throw new BadRequestException('Upload has not completed');
    }
    if (metadata.ContentLength !== item.size || metadata.ContentType !== item.contentType)
      throw new BadRequestException('Uploaded file does not match the declared size and content type');
    // Two devices or tabs completing the same upload at once mark it ready (and audit it) once.
    const finish = async (tx: Prisma.TransactionClient) => {
      // A note keeps at most NOTE_FILE_LIMIT files, counted when a file becomes visible (serializable, so two
      // uploads finishing at once cannot both take the last place).
      if (
        item.noteId &&
        (await tx.attachment.count({
          where: { companyId: item.companyId, noteId: item.noteId, status: 'READY', removedAt: null },
        })) >= NOTE_FILE_LIMIT
      )
        throw new ConflictException(`A note has at most ${NOTE_FILE_LIMIT} files`);
      const completed = await tx.attachment.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'READY', completedAt: new Date() },
      });
      if (completed.count) await record(tx, req.actor, 'attachment.uploaded', 'attachment', id);
      return { id, status: 'READY' };
    };
    return item.noteId ? this.db.serial(finish) : this.db.$transaction(finish);
  }
  /**
   * Several of the client's files in one ZIP. Each must be in the client's Files and media gallery (so the gallery's
   * rules decide what belongs to the client), at most 50 files and 100 MB. Office users with Files and media, and
   * administrators. The bytes are read from private storage; nothing is published.
   */
  @RequirePermission({ switch: 'filesAndMedia' })
  @Post('clients/:id/files/download')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/zip')
  async downloadClientFiles(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(downloadInput, body);
    const keys = input.files.map((file) => `${file.kind}:${file.id}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('Each file can be chosen once');
    const companyId = req.actor.companyId;
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId },
      select: { id: true, name: true, company: { select: { timeZone: true } } },
    });
    if (!client) throw new NotFoundException('Client not found');
    const gallery = await this.db.$queryRaw<ClientFileRow[]>(clientFilesSql(req.actor, clientId, FILE_PAGE + 1));
    const chosen = input.files.map((file) => gallery.find((row) => row.kind === file.kind && row.id === file.id));
    if (chosen.some((row) => !row)) throw new NotFoundException("A file is not among this client's files");
    const rows = chosen as ClientFileRow[];
    if (rows.reduce((sum, row) => sum + Number(row.size), 0) > MAX_DOWNLOAD_BYTES)
      throw new BadRequestException('Choose files totalling at most 100 MB');
    const [attachments, assets] = await Promise.all([
      this.db.attachment.findMany({
        where: {
          companyId,
          id: { in: rows.filter((row) => row.kind === 'ATTACHMENT').map((row) => row.id) },
          status: 'READY',
          removedAt: null,
        },
        select: { id: true, objectKey: true },
      }),
      this.db.checklistAsset.findMany({
        where: {
          companyId,
          id: { in: rows.filter((row) => row.kind === 'CHECKLIST_IMAGE').map((row) => row.id) },
          status: 'READY',
        },
        select: { id: true, sealedKey: true },
      }),
    ]);
    const keyOf = (row: ClientFileRow) =>
      row.kind === 'ATTACHMENT'
        ? attachments.find((item) => item.id === row.id)?.objectKey
        : assets.find((item) => item.id === row.id)?.sealedKey;
    await this.storage.ready();
    const names = archiveNames(rows.map((row) => row.fileName));
    const entries = [];
    for (const [index, row] of rows.entries()) {
      const key = keyOf(row);
      if (!key) throw new NotFoundException("A file is not among this client's files");
      let data: Buffer;
      try {
        const object = await this.storage.s3().send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: key }));
        if (!object.Body) throw new Error('empty');
        data = Buffer.from(await object.Body.transformToByteArray());
      } catch {
        throw new ServiceUnavailableException(`${row.fileName} could not be read from storage`);
      }
      // A stored file must still be the size recorded for it.
      if (data.length !== Number(row.size)) throw new ConflictException(`${row.fileName} changed since it was stored`);
      entries.push({ name: names[index], data, modified: new Date(row.addedAt) });
    }
    const zip = zipStore(entries);
    await this.db.$transaction((tx) =>
      record(tx, req.actor, 'client.files_downloaded', 'client', clientId, {
        count: rows.length,
        bytes: zip.length,
        files: input.files,
      }),
    );
    const name = `${client.name} files ${localDate(new Date(), client.company.timeZone)}.zip`;
    return new StreamableFile(zip, {
      type: 'application/zip',
      length: zip.length,
      disposition: `attachment; filename="${asciiName(client.name)}-files-${localDate(new Date(), client.company.timeZone)}.zip"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
  }
  /** `?inline=1` opens an image, PDF, video or audio file in the browser instead of saving it; documents and text are always saved. */
  @Get('attachments/:id/download') async download(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Query('inline') inline?: string,
  ) {
    // A file removed from its note is not opened.
    const item = await this.db.attachment.findFirst({
      where: { id, companyId: req.actor.companyId, status: 'READY', removedAt: null },
    });
    if (!item) throw new NotFoundException('Attachment not found');
    await fileAccess(this.db, req.actor, item, false);
    const filename = encodeURIComponent(item.fileName).replace(/'/g, '%27');
    return {
      url: await getSignedUrl(
        this.storage.signer(),
        new GetObjectCommand({
          Bucket: this.storage.bucket,
          Key: item.objectKey,
          ResponseContentDisposition: `${inline === '1' && opensInBrowser(item.contentType) ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`,
          ResponseContentType: item.contentType,
        }),
        { expiresIn: 60 },
      ),
      expiresInSeconds: 60,
    };
  }
}
@Module({ controllers: [StorageController], providers: [StorageService], exports: [StorageService] })
export class StorageModule {}
