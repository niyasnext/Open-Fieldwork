import { renderEmailFor } from '../communications/email-templates';
import { BrandingService } from '../documents/branding.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { accessibleJob, Actor, admin, office } from '../common/access';
import { requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { offlineAudit } from '../common/offline';
import { date, id, parse } from '../common/validation';
import { accessibleInstance, FullInstance, instanceInclude, presentInstance } from './checklist-access';
import {
  attachChecklistAssessment,
  attachChecklistVisit,
  bindChecklistJob,
  checklistCompletionStatus,
} from './checklist-hooks';
import {
  ChecklistAnswer,
  checklistReportCsv,
  compatibleFieldTypes,
  definitionSchema,
  progressFor,
  readDefinition,
  referencedAssets,
  reportColumns,
  validateAnswers,
} from './checklist-policy';
import { ChecklistAssetsService } from './checklist-assets.service';
import { ChecklistPdfError, ChecklistPdfModel, renderChecklistPdf } from './checklist-pdf';
import { ChecklistRenderContext, checklistRenderContextSchema } from './checklist-render-context';
import { localDate } from '../time/time-policy';
import { chosenColumns } from '../common/report-columns';
const settingsSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    active: z.boolean().default(true),
    autoAttachJobs: z.boolean(),
    autoAttachAssessments: z.boolean(),
    sections: z.unknown(),
  })
  .strict();
const version = z.number().int().min(1),
  key = z.string().trim().min(8).max(150);
const json = (value: unknown): Prisma.InputJsonObject => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reportQuery = z.object({ templateId: id, from: date, to: date }).strict();
// `columns` is the questions to export by field ID, comma-separated (chosenColumns); without it, every question.
const exportQuery = reportQuery.extend({ columns: z.string().max(8000).optional() }).strict();
type Tx = Prisma.TransactionClient;
@Injectable()
export class ChecklistsService {
  constructor(
    private readonly db: PrismaService,
    private readonly assets: ChecklistAssetsService,
    @Optional() private readonly branding?: BrandingService,
  ) {}
  /** The current logo for the checklist PDF; one that cannot be read leaves the company name alone. */
  private async logo(companyId: string) {
    try {
      const logo = await this.branding?.currentLogo(companyId);
      return logo ? { bytes: logo.bytes, contentType: logo.contentType } : null;
    } catch {
      return null;
    }
  }
  private async target(tx: Tx, actor: Actor, kind: 'VISIT' | 'ASSESSMENT', targetId: string) {
    const where = {
      id: targetId,
      companyId: actor.companyId,
      ...(actor.role === 'FIELD' ? { assignments: { some: { userId: actor.id } } } : {}),
    };
    const target =
      kind === 'VISIT' ? await tx.visit.findFirst({ where }) : await tx.requestAssessment.findFirst({ where });
    if (!target) throw new NotFoundException(`${kind === 'VISIT' ? 'Visit' : 'Assessment'} not found`);
    return target;
  }
  private async template(tx: Tx, actor: Actor, templateId: string, active = false) {
    const template = await tx.checklistTemplate.findFirst({
      where: { id: templateId, companyId: actor.companyId, ...(active ? { active: true } : {}) },
      include: { currentRevision: true },
    });
    if (!template?.currentRevision) throw new NotFoundException('Checklist template not found');
    return template;
  }
  async templates(actor: Actor, query: unknown) {
    office(actor);
    const input = parse(z.object({ includeInactive: z.enum(['true', 'false']).optional() }).strict(), query);
    return this.db.checklistTemplate.findMany({
      where: { companyId: actor.companyId, ...(input.includeInactive === 'true' ? {} : { active: true }) },
      orderBy: { name: 'asc' },
    });
  }
  async getTemplate(actor: Actor, templateId: string) {
    office(actor);
    const { currentRevision, ...template } = await this.template(this.db, actor, templateId);
    return { ...template, definition: currentRevision!.definition };
  }
  async createTemplate(actor: Actor, body: unknown) {
    admin(actor);
    const input = parse(settingsSchema, body),
      definition = parse(definitionSchema, { sections: input.sections });
    return this.db.serial(async (tx) => {
      if ((await tx.checklistTemplate.count({ where: { companyId: actor.companyId } })) >= 100)
        throw new ConflictException('Maximum 100 templates, including inactive templates');
      const { sections: _, ...settings } = input;
      const template = await tx.checklistTemplate.create({ data: { ...settings, companyId: actor.companyId } });
      const revision = await tx.checklistTemplateRevision.create({
        data: {
          companyId: actor.companyId,
          templateId: template.id,
          version: 1,
          name: input.name,
          description: input.description,
          definition: json(definition),
        },
      });
      const result = await tx.checklistTemplate.update({
        where: { id: template.id },
        data: { currentRevisionId: revision.id },
      });
      await record(tx, actor, 'checklist.template_created', 'checklistTemplate', result.id, {
        revisionId: revision.id,
      });
      return { ...result, definition };
    });
  }
  async updateTemplate(actor: Actor, templateId: string, body: unknown) {
    admin(actor);
    const input = parse(settingsSchema.extend({ version }), body),
      definition = parse(definitionSchema, { sections: input.sections });
    return this.db.serial(async (tx) => {
      const before = await this.template(tx, actor, templateId);
      if (before.version !== input.version) throw new ConflictException('Template changed; refresh before editing');
      const revisions = await tx.checklistTemplateRevision.findMany({
        where: { templateId, companyId: actor.companyId },
        select: { definition: true },
      });
      for (const revision of revisions) compatibleFieldTypes(readDefinition(revision.definition), definition);
      const { sections: _, version: oldVersion, ...settings } = input;
      const revision = await tx.checklistTemplateRevision.create({
        data: {
          companyId: actor.companyId,
          templateId,
          version: oldVersion + 1,
          name: input.name,
          description: input.description,
          definition: json(definition),
        },
      });
      const result = await tx.checklistTemplate.update({
        where: { id: templateId },
        data: {
          ...settings,
          description: input.description ?? null,
          version: { increment: 1 },
          currentRevisionId: revision.id,
        },
      });
      await record(tx, actor, 'checklist.template_updated', 'checklistTemplate', templateId, {
        previousRevisionId: before.currentRevisionId,
        revisionId: revision.id,
      });
      return { ...result, definition };
    });
  }
  async jobForms(actor: Actor, jobId: string) {
    await accessibleJob(this.db, actor, jobId);
    const bindings = await this.db.jobChecklistBinding.findMany({
      where: { companyId: actor.companyId, jobId },
      include: { templateRevision: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const instances = await this.db.checklistInstance.findMany({
      where: {
        companyId: actor.companyId,
        jobId,
        ...(actor.role === 'FIELD' ? { visit: { assignments: { some: { userId: actor.id } } } } : {}),
      },
      include: instanceInclude,
      orderBy: { createdAt: 'asc' },
    });
    return {
      bindings: bindings.map(({ templateRevision, ...binding }) => ({
        ...binding,
        templateName: templateRevision.name,
      })),
      instances: instances.map((instance) => presentInstance(instance, actor)),
    };
  }
  async attachJob(actor: Actor, jobId: string, body: unknown) {
    office(actor);
    // Attaching forms changes the job; a view-only office user cannot.
    requirePermission(actor, { area: 'jobs', level: 'EDIT' });
    const input = parse(z.object({ templateId: id }).strict(), body);
    await this.db.serial(async (tx) => {
      const job = await accessibleJob(tx, actor, jobId);
      const existing = await tx.jobChecklistBinding.findFirst({
        where: { companyId: actor.companyId, jobId, templateId: input.templateId },
      });
      if (existing) return;
      if (job.status !== 'ACTIVE') throw new ConflictException('Only active jobs accept new checklist attachments');
      const template = await this.template(tx, actor, input.templateId, true);
      await bindChecklistJob(tx, actor, jobId, template.id, template.currentRevision!.id);
      await record(tx, actor, 'checklist.job_attached', 'job', jobId, { templateId: template.id });
    });
    return this.jobForms(actor, jobId);
  }
  async targetForms(actor: Actor, kind: 'VISIT' | 'ASSESSMENT', targetId: string) {
    await this.target(this.db, actor, kind, targetId);
    const instances = await this.db.checklistInstance.findMany({
      where: { companyId: actor.companyId, ...(kind === 'VISIT' ? { visitId: targetId } : { assessmentId: targetId }) },
      include: instanceInclude,
      orderBy: { createdAt: 'asc' },
    });
    return instances.map((instance) => presentInstance(instance, actor));
  }
  async attachTarget(actor: Actor, kind: 'VISIT' | 'ASSESSMENT', targetId: string, body: unknown) {
    office(actor);
    requirePermission(actor, kind === 'VISIT' ? { area: 'jobs', level: 'EDIT' } : { area: 'requests', level: 'EDIT' });
    const input = parse(z.object({ templateId: id }).strict(), body);
    const instance = await this.db.serial(async (tx) => {
      const target = await this.target(tx, actor, kind, targetId);
      const existing = await tx.checklistInstance.findFirst({
        where: {
          companyId: actor.companyId,
          templateId: input.templateId,
          ...(kind === 'VISIT' ? { visitId: targetId } : { assessmentId: targetId }),
        },
      });
      if (existing) return existing;
      if (['COMPLETED', 'CANCELLED'].includes(target.status))
        throw new ConflictException('Completed/cancelled targets cannot receive new forms');
      const template = await this.template(tx, actor, input.templateId, true);
      if (kind === 'VISIT' && 'jobId' in target)
        return attachChecklistVisit(tx, actor, targetId, target.jobId, template.id, template.currentRevision!.id);
      return attachChecklistAssessment(tx, actor, targetId, template.id, template.currentRevision!.id);
    });
    return this.get(actor, instance.id);
  }
  async get(actor: Actor, instanceId: string) {
    return presentInstance(await accessibleInstance(this.db, actor, instanceId), actor);
  }
  async save(actor: Actor, instanceId: string, body: unknown) {
    // Answers saved offline sync later with the time they were saved on the device (clientAt, audited).
    const input = parse(
      z.object({ version, idempotencyKey: key, answers: z.unknown(), clientAt: date.optional() }).strict(),
      body,
    );
    const hash = fingerprint({ actorId: actor.id, instanceId, input });
    return this.db.serial(async (tx) => {
      const instance = await accessibleInstance(tx, actor, instanceId);
      const replay = await tx.checklistSubmission.findUnique({
        where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
        include: { savedBy: { select: { id: true, name: true } } },
      });
      if (replay) {
        if (replay.fingerprint !== hash || replay.instanceId !== instanceId)
          throw new ConflictException('Idempotency key already used for a different save');
        return presentInstance(instance, actor, replay);
      }
      await accessibleInstance(tx, actor, instanceId, true);
      if (instance.version !== input.version) throw new ConflictException('Checklist changed; refresh before saving');
      const definition = readDefinition(instance.templateRevision.definition),
        answers = validateAnswers(definition, input.answers);
      const references = referencedAssets(answers);
      const assets = await tx.checklistAsset.findMany({
        where: {
          id: { in: references.map((ref) => ref.assetId) },
          companyId: actor.companyId,
          instanceId,
          status: 'READY',
        },
      });
      for (const reference of references)
        if (
          !assets.some(
            (asset) => asset.id === reference.assetId && asset.fieldId === reference.fieldId && asset.sealedKey,
          )
        )
          throw new BadRequestException('Answer references unavailable or unrelated media');
      if (
        assets.reduce((sum, asset) => sum + asset.size, 0) > 100 * 1024 * 1024 ||
        assets.reduce((sum, asset) => sum + (asset.width ?? 0) * (asset.height ?? 0), 0) > 25000000
      )
        throw new BadRequestException('Saved media exceeds aggregate 100 MiB or 25 million decoded pixels');
      const progress = progressFor(definition, answers);
      const submission = await tx.checklistSubmission.create({
        data: {
          companyId: actor.companyId,
          instanceId,
          version: input.version + 1,
          answers: json(answers),
          progress: json(progress),
          savedById: actor.id,
          idempotencyKey: input.idempotencyKey,
          fingerprint: hash,
        },
        include: { savedBy: { select: { id: true, name: true } } },
      });
      await tx.checklistInstance.update({ where: { id: instanceId }, data: { version: { increment: 1 } } });
      await record(tx, actor, 'checklist.saved', 'checklistInstance', instanceId, {
        submissionId: submission.id,
        version: submission.version,
        previousSubmissionId: instance.submissions[0]?.id ?? null,
        progress: json(progress),
        ...offlineAudit(input.clientAt),
      });
      return presentInstance({ ...instance, version: submission.version, submissions: [submission] }, actor);
    });
  }
  async history(actor: Actor, instanceId: string) {
    await accessibleInstance(this.db, actor, instanceId);
    return {
      items: await this.db.checklistSubmission.findMany({
        where: { instanceId, companyId: actor.companyId },
        select: {
          id: true,
          version: true,
          savedAt: true,
          savedBy: { select: { id: true, name: true } },
          answers: true,
          progress: true,
        },
        orderBy: { version: 'desc' },
      }),
    };
  }
  async status(actor: Actor, kind: 'VISIT' | 'ASSESSMENT', targetId: string) {
    await this.target(this.db, actor, kind, targetId);
    return checklistCompletionStatus(
      this.db,
      actor.companyId,
      kind === 'VISIT' ? { visitId: targetId } : { assessmentId: targetId },
    );
  }
  async pdf(actor: Actor, instanceId: string) {
    const instance = await accessibleInstance(this.db, actor, instanceId);
    if (!instance.submissions[0]) throw new ConflictException('Save the checklist before downloading');
    return this.pdfForDelivery(actor.companyId, instanceId, instance.submissions[0].id);
  }
  private async renderContext(
    tx: Tx,
    companyId: string,
    instance: FullInstance,
    savedBy: string,
  ): Promise<ChecklistRenderContext> {
    // A private company address stays off client checklist PDFs.
    const company = await tx.company
      .findUniqueOrThrow({
        where: { id: companyId },
        select: {
          name: true,
          email: true,
          phone: true,
          address: true,
          timeZone: true,
          keepAddressPrivate: true,
          dateFormat: true,
          timeFormat: true,
        },
      })
      .then(({ keepAddressPrivate, address, ...rest }) => ({ ...rest, address: keepAddressPrivate ? null : address }));
    const source = instance.visit?.job ?? instance.assessment!.request;
    return parse(checklistRenderContextSchema, {
      company,
      savedBy,
      target: {
        type: instance.visit ? 'VISIT' : 'ASSESSMENT',
        label: instance.visit ? `Job #${instance.visit.job.number}` : 'Assessment',
        scheduledAtISO: (instance.visit ?? instance.assessment)!.startAt?.toISOString() ?? null,
        clientName: source.client.name,
        serviceAddress: source.property
          ? [source.property.address, source.property.city, source.property.postalCode].filter(Boolean).join(', ')
          : null,
      },
    });
  }
  async pdfForDelivery(
    companyId: string,
    instanceId: string,
    submissionId: string,
    pinnedContext?: ChecklistRenderContext,
  ) {
    const instance = await this.db.checklistInstance.findFirst({
      where: { id: instanceId, companyId },
      include: instanceInclude,
    });
    const submission = await this.db.checklistSubmission.findFirst({
      where: { id: submissionId, companyId, instanceId },
      include: { savedBy: { select: { name: true } } },
    });
    if (!instance || !submission) throw new NotFoundException('Saved checklist not found');
    const context =
      pinnedContext === undefined
        ? await this.renderContext(this.db, companyId, instance, submission.savedBy.name)
        : parse(checklistRenderContextSchema, pinnedContext);
    const definition = readDefinition(instance.templateRevision.definition),
      answers = submission.answers as Record<string, ChecklistAnswer>;
    const { scheduledAtISO, ...target } = context.target;
    const model: ChecklistPdfModel = {
      company: context.company,
      title: instance.templateRevision.name,
      description: instance.templateRevision.description,
      revision: instance.templateRevision.version,
      target: { ...target, scheduledAt: scheduledAtISO ? new Date(scheduledAtISO) : null },
      submission: {
        id: submission.id,
        version: submission.version,
        savedAt: submission.savedAt,
        savedBy: context.savedBy,
      },
      definition,
      answers,
      progress: progressFor(definition, answers),
      logo: await this.logo(companyId),
    };
    const allowed = new Set(referencedAssets(answers).map((ref) => ref.assetId));
    let buffer: Buffer;
    try {
      buffer = await renderChecklistPdf(model, async (assetId) => {
        if (!allowed.has(assetId)) throw new BadRequestException('Asset is not in this saved submission');
        return this.assets.loadSealed(companyId, instanceId, assetId);
      });
    } catch (error) {
      if (error instanceof ChecklistPdfError) throw new UnprocessableEntityException(error.message);
      throw error;
    }
    return { buffer, filename: `checklist-${instanceId}-v${submission.version}.pdf`, title: model.title };
  }
  async email(actor: Actor, instanceId: string, body: unknown) {
    office(actor);
    // Sending documents to clients needs the Client communications switch.
    requirePermission(actor, { switch: 'clientCommunications' });
    const input = parse(
      z
        .object({
          recipient: z.string().email().max(254),
          emailSubject: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine((subject) => !/[\r\n]/.test(subject), 'Subject cannot contain line breaks')
            .optional(),
          message: z.string().max(5000).optional(),
          idempotencyKey: key,
        })
        .strict(),
      body,
    );
    const hash = fingerprint({ actorId: actor.id, instanceId, input });
    return this.db.serial(async (tx) => {
      const instance = await accessibleInstance(tx, actor, instanceId);
      const prior = await tx.checklistEmail.findUnique({
        where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
      });
      if (prior) {
        if (prior.fingerprint !== hash)
          throw new ConflictException('Idempotency key already used for a different email');
        return {
          id: prior.id,
          outboxId: prior.outboxId,
          submissionId: prior.submissionId,
          delivery: 'QUEUED',
        };
      }
      const submission = instance.submissions[0];
      if (!submission) throw new ConflictException('Save the checklist before emailing');
      const renderContext = await this.renderContext(tx, actor.companyId, instance, submission.savedBy.name);
      // The company's template fills a subject or message the sender left out.
      const opening =
        input.emailSubject !== undefined && input.message !== undefined
          ? null
          : await renderEmailFor(tx, actor.companyId, 'CHECKLIST', instanceId);
      if (!opening && (input.emailSubject === undefined || input.message === undefined))
        throw new NotFoundException('Checklist not found');
      const event = await tx.outboxEvent.create({
        data: {
          companyId: actor.companyId,
          type: 'checklist.email_requested',
          payload: {
            instanceId,
            submissionId: submission.id,
            senderId: actor.id,
            recipient: input.recipient,
            subject: input.emailSubject ?? opening!.subject,
            message: input.message ?? opening!.body,
            renderContext,
          },
        },
      });
      const email = await tx.checklistEmail.create({
        data: {
          companyId: actor.companyId,
          instanceId,
          submissionId: submission.id,
          idempotencyKey: input.idempotencyKey,
          fingerprint: hash,
          outboxId: event.id,
        },
      });
      await record(tx, actor, 'checklist.email_requested', 'checklistInstance', instanceId, {
        submissionId: submission.id,
        outboxId: event.id,
        recipient: input.recipient,
      });
      return { id: email.id, outboxId: event.id, submissionId: submission.id, delivery: 'QUEUED' };
    });
  }
  async report(actor: Actor, query: unknown) {
    office(actor);
    const input = parse(reportQuery, query);
    if (+new Date(input.to) <= +new Date(input.from) || +new Date(input.to) - +new Date(input.from) > 366 * 86400000)
      throw new BadRequestException('Report range must be positive and at most 366 days');
    const template = await this.template(this.db, actor, input.templateId);
    const instances = await this.db.checklistInstance.findMany({
      where: {
        companyId: actor.companyId,
        templateId: template.id,
        OR: [
          { visit: { startAt: { gte: input.from, lt: input.to } } },
          { assessment: { startAt: { gte: input.from, lt: input.to } } },
        ],
        submissions: { some: {} },
      },
      include: instanceInclude,
    });
    // One column per question under its current label (reportColumns has the rule).
    const columns = reportColumns(
      { version: template.currentRevision!.version, definition: readDefinition(template.currentRevision!.definition) },
      instances.map((instance) => ({
        version: instance.templateRevision.version,
        definition: readDefinition(instance.templateRevision.definition),
      })),
    );
    // The client's first email and phone, the service
    // address, and when the form was last emailed: the relay accepted it or Mailpit captured it, never a queued email.
    const clientIds = [
      ...new Set(instances.map((instance) => (instance.visit?.job ?? instance.assessment!.request).client.id)),
    ];
    const contacts = new Map(
      (
        await this.db.client.findMany({
          where: { companyId: actor.companyId, id: { in: clientIds } },
          select: { id: true, email: true, phone: true },
        })
      ).map((client) => [client.id, client]),
    );
    const emails = await this.db.checklistEmail.findMany({
      where: { companyId: actor.companyId, instanceId: { in: instances.map((instance) => instance.id) } },
      select: { instanceId: true, outboxId: true },
    });
    const delivered = new Map(
      (
        await this.db.outboxEvent.findMany({
          where: {
            companyId: actor.companyId,
            id: { in: emails.map((email) => email.outboxId) },
            status: { in: ['DELIVERED', 'DELIVERED_LOCAL'] },
          },
          select: { id: true, status: true, processedAt: true },
        })
      ).map((event) => [event.id, { at: event.processedAt!, local: event.status === 'DELIVERED_LOCAL' }]),
    );
    const lastEmailed = new Map<string, { at: Date; local: boolean }>();
    for (const email of emails) {
      const sent = delivered.get(email.outboxId),
        known = lastEmailed.get(email.instanceId);
      if (sent?.at && (!known || sent.at > known.at)) lastEmailed.set(email.instanceId, sent);
    }
    const rows = instances
      .map((instance) => {
        const submission = instance.submissions[0]!,
          source = instance.visit?.job ?? instance.assessment!.request;
        const contact = contacts.get(source.client.id),
          property = source.property;
        return {
          instanceId: instance.id,
          submissionId: submission.id,
          templateRevisionId: instance.templateRevisionId,
          revisionVersion: instance.templateRevision.version,
          targetType: instance.visit ? 'VISIT' : 'ASSESSMENT',
          visitId: instance.visitId,
          assessmentId: instance.assessmentId,
          jobId: instance.jobId,
          scheduledAt: (instance.visit ?? instance.assessment)!
            .startAt! /* the report selects dated visits and assessments only */,
          clientName: source.client.name,
          clientEmail: contact?.email ?? null,
          clientPhone: contact?.phone ?? null,
          serviceAddress: property
            ? [property.address, property.city, property.postalCode].filter(Boolean).join(', ') || null
            : null,
          lastEmail: lastEmailed.get(instance.id) ?? null,
          sourceTitle: source.title,
          savedAt: submission.savedAt,
          savedBy: submission.savedBy,
          progress: submission.progress,
          answers: submission.answers as Record<string, ChecklistAnswer>,
        };
      })
      .sort((a, b) => +a.scheduledAt - +b.scheduledAt || a.instanceId.localeCompare(b.instanceId));
    return { template: { id: template.id, name: template.name }, from: input.from, to: input.to, columns, rows };
  }
  async csv(actor: Actor, query: unknown) {
    office(actor); // before validation, so a field user is refused (403) whatever the input
    const { columns, ...range } = parse(exportQuery, query);
    return checklistReportCsv(selectedQuestions(await this.report(actor, range), columns));
  }
  /**
   * The same report, made now and emailed as a CSV to the person who asked, at their sign-in address. Held to the 10
   * MB of email attachments (a larger one is downloaded instead).
   */
  async emailReport(actor: Actor, body: unknown) {
    office(actor);
    const { columns, ...input } = parse(exportQuery, body);
    const report = selectedQuestions(await this.report(actor, input), columns);
    const csv = checklistReportCsv(report);
    const bytes = Buffer.byteLength(csv, 'utf8');
    if (bytes > REPORT_EMAIL_LIMIT)
      throw new BadRequestException(
        `An emailed report is limited to 10 MB; this one is ${(bytes / 1024 / 1024).toFixed(1)} MB. Export the CSV instead.`,
      );
    const fileName = `checklist-report-${
      report.template.name
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase()
        .slice(0, 60) || 'responses'
    }.csv`;
    return this.db.serial(async (tx) => {
      const user = await tx.user.findFirstOrThrow({
        where: { id: actor.id, companyId: actor.companyId },
        select: { email: true, company: { select: { timeZone: true } } },
      });
      // The range is [from, to); the email names its first and last days as the company reads them.
      const days = {
        fromDay: localDate(new Date(input.from), user.company.timeZone),
        throughDay: localDate(new Date(+new Date(input.to) - 1), user.company.timeZone),
      };
      const event = await tx.outboxEvent.create({
        data: {
          companyId: actor.companyId,
          type: 'checklist.report_email_requested',
          payload: {
            userId: actor.id,
            templateId: report.template.id,
            templateName: report.template.name,
            from: input.from,
            to: input.to,
            ...days,
            rows: report.rows.length,
            fileName,
            csv,
          },
        },
      });
      await record(tx, actor, 'checklist.report_emailed', 'checklistTemplate', report.template.id, {
        from: input.from,
        to: input.to,
        rows: report.rows.length,
        questions: report.columns.length,
        bytes,
        outboxId: event.id,
      });
      return { to: user.email, rows: report.rows.length, outboxId: event.id };
    });
  }
}
const REPORT_EMAIL_LIMIT = 10 * 1024 * 1024;
/** The report with only the chosen questions, in the order asked (the appointment and saving columns always stay). */
function selectedQuestions<T extends { columns: { fieldId: string; label: string }[] }>(
  report: T,
  columns: string | undefined,
): T {
  const chosen = chosenColumns(
    report.columns.map((column) => ({ key: column.fieldId, label: column.label })),
    columns,
  );
  return { ...report, columns: chosen.map((column) => report.columns.find((item) => item.fieldId === column.key)!) };
}
