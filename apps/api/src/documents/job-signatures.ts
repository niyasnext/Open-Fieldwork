import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission, requirePermission } from '../common/permissions';
import { fingerprintOf, idempotencyKey } from '../common/offline';
import { enqueue, PrismaService, record } from '../common/prisma';
import { date, parse } from '../common/validation';
import { validateChecklistImage } from '../checklists/checklist-images';
import { localDate } from '../time/time-policy';
import type { PublicDocument } from './document-model';
import { DocumentsService } from './documents.service';
import { renderDocumentPdf, UnsupportedDocumentTextError } from './pdf-renderer';

/** A drawn signature arrives as a PNG data URL of at most 1 MiB. */
export const MAX_SIGNATURE_BYTES = 1024 * 1024;
const signatureInput = z
  .object({
    signerName: z.string().trim().min(1).max(120),
    image: z
      .string()
      .max(Math.ceil(MAX_SIGNATURE_BYTES / 3) * 4 + 30)
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/, 'The signature must be a PNG image'),
    sendCopy: z.boolean().default(false),
    expectedUpdatedAt: date,
    idempotencyKey,
  })
  .strict();
const listSelect = { id: true, signerName: true, signedAt: true, recordedById: true } as const;

/** The signed job as it was shown, without what is re-read at render time (company branding) or generated per render. */
export type SignedJobSnapshot = Omit<PublicDocument, 'brand' | 'generatedAt' | 'signature' | 'createdAt' | 'dueAt'> & {
  createdAt: string;
};

/**
 * The client signs the job on a signature pad. The signature is kept with a snapshot
 * of the job as it was signed, so its signed PDF never changes when the job does, and an internal note records it.
 * The client signs the version of the job they were shown: every change of a job renews its `updatedAt`.
 */
@ApiTags('Job signatures')
@Controller('jobs/:id')
export class JobSignaturesController {
  constructor(
    private readonly db: PrismaService,
    private readonly documents: DocumentsService,
  ) {}

  /** The job as it stands. */
  @RequirePermission({ area: 'jobs', level: 'VIEW' }, { switch: 'showPricing' })
  @Get('pdf')
  @Header('Cache-Control', 'private, no-store')
  async pdf(@Req() req: AuthRequest, @Param('id') jobId: string) {
    const { buffer, filename } = await this.documents.pdf(req.actor, 'job', jobId);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }

  @RequirePermission({ area: 'jobs', level: 'VIEW' }, { switch: 'showPricing' })
  @Get('signatures')
  async list(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    if (!(await this.db.job.count({ where: { id: jobId, companyId: req.actor.companyId } })))
      throw new NotFoundException('Job not found');
    const rows = await this.db.jobSignature.findMany({
      where: { companyId: req.actor.companyId, jobId },
      select: listSelect,
      orderBy: { signedAt: 'desc' },
    });
    const people = await this.db.user.findMany({
      where: { companyId: req.actor.companyId, id: { in: [...new Set(rows.map((row) => row.recordedById))] } },
      select: { id: true, name: true },
    });
    return rows.map(({ recordedById, ...row }) => ({
      ...row,
      recordedBy: people.find((person) => person.id === recordedById) ?? null,
    }));
  }

  @RequirePermission({ area: 'jobs', level: 'EDIT' }, { switch: 'showPricing' })
  @Post('signatures')
  async collect(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(signatureInput, body);
    // Sending the client a copy is a client message.
    if (input.sendCopy) requirePermission(req.actor, { switch: 'clientCommunications' });
    const image = Buffer.from(input.image.slice(input.image.indexOf(',') + 1), 'base64');
    if (image.length > MAX_SIGNATURE_BYTES) throw new BadRequestException('The signature image is larger than 1 MiB');
    try {
      await validateChecklistImage(image, 'image/png');
    } catch {
      throw new BadRequestException('The signature is not a valid PNG image');
    }
    const { expectedUpdatedAt, idempotencyKey: key, ...details } = input;
    const fingerprint = fingerprintOf({ actorId: req.actor.id, jobId, ...details });
    const model = await this.documents.companyModel(req.actor.companyId, 'job', jobId);
    return this.db.serial(async (tx) => {
      const recordedBy = { id: req.actor.id, name: req.actor.name };
      const replay = await tx.jobSignature.findUnique({
        where: { companyId_idempotencyKey: { companyId: req.actor.companyId, idempotencyKey: key } },
        select: { id: true, signerName: true, signedAt: true, fingerprint: true },
      });
      if (replay) {
        if (replay.fingerprint !== fingerprint)
          throw new ConflictException('Idempotency key already used for a different signature');
        return { id: replay.id, signerName: replay.signerName, signedAt: replay.signedAt, recordedBy };
      }
      const job = await tx.job.findFirst({
        where: { id: jobId, companyId: req.actor.companyId },
        select: {
          id: true,
          number: true,
          updatedAt: true,
          client: { select: { email: true } },
          company: { select: { timeZone: true } },
        },
      });
      if (!job) throw new NotFoundException('Job not found');
      // The snapshot was read after the client saw the job and before this row, so it is the same version too.
      if (job.updatedAt.getTime() !== Date.parse(expectedUpdatedAt))
        throw new ConflictException({
          code: 'JOB_UPDATED',
          message: 'This job was updated after you opened it. Look at the current version before the client signs.',
        });
      if (input.sendCopy && !job.client.email)
        throw new ConflictException('The client has no email address for a copy');
      const { generatedAt: _generated, brand: _brand, dueAt: _due, createdAt, ...shown } = model;
      const snapshot: SignedJobSnapshot = { ...shown, createdAt: createdAt.toISOString() };
      const signature = await tx.jobSignature.create({
        data: {
          companyId: req.actor.companyId,
          jobId,
          signerName: input.signerName,
          image,
          imageType: 'image/png',
          snapshot: JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonValue,
          recordedById: req.actor.id,
          idempotencyKey: key,
          fingerprint,
        },
        select: listSelect,
      });
      // The signed PDF is kept with the job's internal notes.
      await tx.note.create({
        data: {
          companyId: req.actor.companyId,
          jobId,
          authorId: req.actor.id,
          linkedTo: ['INVOICE'],
          body: `Client signature: signed by ${input.signerName} on ${localDate(signature.signedAt, job.company.timeZone)}. The signed job PDF is under Signatures on this job.${input.sendCopy ? ' A copy was sent to the client.' : ''}`,
        },
      });
      await record(tx, req.actor, 'job.signed', 'job', jobId, {
        signatureId: signature.id,
        signerName: input.signerName,
        sendCopy: input.sendCopy,
        totalCents: model.totalCents,
      });
      if (input.sendCopy)
        await enqueue(tx, req.actor.companyId, 'job.signature_copy', {
          signatureId: signature.id,
          senderId: req.actor.id,
        });
      return {
        id: signature.id,
        signerName: signature.signerName,
        signedAt: signature.signedAt,
        recordedBy,
      };
    });
  }

  /** The signed PDF, rendered from what the client signed. */
  @RequirePermission({ area: 'jobs', level: 'VIEW' }, { switch: 'showPricing' })
  @Get('signatures/:signatureId/pdf')
  @Header('Cache-Control', 'private, no-store')
  async signedPdf(@Req() req: AuthRequest, @Param('id') jobId: string, @Param('signatureId') signatureId: string) {
    office(req.actor);
    const signature = await this.db.jobSignature.findFirst({
      where: { id: signatureId, jobId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!signature) throw new NotFoundException('Signature not found');
    const { buffer, filename } = await signedJobPdf(this.db, this.documents, req.actor.companyId, signatureId);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
}

/** Shared by the download and the emailed copy. */
export async function signedJobPdf(
  db: PrismaService,
  documents: DocumentsService,
  companyId: string,
  signatureId: string,
) {
  const signature = await db.jobSignature.findFirst({
    where: { id: signatureId, companyId },
    select: { signerName: true, signedAt: true, image: true, snapshot: true },
  });
  if (!signature) throw new NotFoundException('Signature not found');
  const shown = signature.snapshot as unknown as SignedJobSnapshot;
  const data: PublicDocument = {
    ...shown,
    createdAt: new Date(shown.createdAt),
    dueAt: null,
    generatedAt: new Date(),
    brand: await documents.brand(companyId),
    lineItems: shown.lineItems.map((line) => ({
      ...line,
      serviceDate: line.serviceDate ? new Date(line.serviceDate) : null,
    })),
    signature: { signerName: signature.signerName, signedAt: signature.signedAt, image: Buffer.from(signature.image) },
  };
  try {
    return { buffer: await renderDocumentPdf(data), filename: `job-${shown.number}-signed.pdf` };
  } catch (error) {
    if (error instanceof UnsupportedDocumentTextError) throw new UnprocessableEntityException(error.message);
    throw error;
  }
}
