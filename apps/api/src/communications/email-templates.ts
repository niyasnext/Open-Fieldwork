import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { quoteWords } from '../operations/document-settings';
import { localDate } from '../time/time-policy';
import { accessibleInstance } from '../checklists/checklist-access';
import { treatmentDay } from '../chemicals/chemical-policy';
import {
  defaultEmailTemplates,
  emailTemplateInput,
  emailTemplateKinds,
  emailTokens,
  renderEmailTemplate,
  sampleValues,
  type EmailTemplateKind,
  type EmailToken,
} from './email-template-policy';

type Db = PrismaService | Prisma.TransactionClient;
const moneyIn = (currency: string) => (cents: number) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).format(cents / 100);

/** The company's template for a kind, or the built-in one. */
export async function emailTemplateFor(db: Db, companyId: string, kind: EmailTemplateKind) {
  const saved = await db.emailTemplate.findUnique({ where: { companyId_kind: { companyId, kind } } });
  return saved
    ? { subject: saved.subject, body: saved.body, custom: true, updatedAt: saved.updatedAt.toISOString() }
    : { ...defaultEmailTemplates[kind], custom: false, updatedAt: null };
}

/**
 * The variables' values for one quote or invoice, or null when it is not the company's. A quote that hides its totals
 * from the client leaves {{document_total}} empty.
 */
/** Kinds whose message a person can preview for one record and change before sending (checklists and treatments). */
export const recordEmailKinds = ['QUOTE', 'INVOICE', 'CHECKLIST', 'CHEMICAL_TREATMENT', 'JOB_FOLLOW_UP'] as const;
export type RecordEmailKind = (typeof recordEmailKinds)[number];
const recordNames: Record<RecordEmailKind, string> = {
  QUOTE: 'Quote',
  INVOICE: 'Invoice',
  CHECKLIST: 'Checklist',
  CHEMICAL_TREATMENT: 'Chemical treatment',
  JOB_FOLLOW_UP: 'Job',
};
export async function emailValues(
  db: Db,
  companyId: string,
  kind: RecordEmailKind,
  documentId: string,
): Promise<Partial<Record<EmailToken, string>> | null> {
  if (kind === 'CHECKLIST') {
    // The client of the job (or the visit's job) or of the assessment's request.
    const instance = await db.checklistInstance.findFirst({
      where: { id: documentId, companyId },
      select: {
        templateRevision: { select: { name: true } },
        company: { select: { name: true } },
        job: { select: { client: { select: { name: true } } } },
        visit: { select: { job: { select: { client: { select: { name: true } } } } } },
        assessment: { select: { request: { select: { client: { select: { name: true } } } } } },
      },
    });
    if (!instance) return null;
    const client = instance.job?.client ?? instance.visit?.job?.client ?? instance.assessment?.request?.client;
    return {
      client_name: client?.name ?? '',
      company_name: instance.company.name,
      checklist_name: instance.templateRevision.name.replace(/[\r\n]+/g, ' '),
    };
  }
  if (kind === 'JOB_FOLLOW_UP') {
    // The job the follow-up is about.
    const job = await db.job.findFirst({
      where: { id: documentId, companyId },
      select: { number: true, title: true, client: { select: { name: true } }, company: { select: { name: true } } },
    });
    if (!job) return null;
    return {
      client_name: job.client.name,
      company_name: job.company.name,
      job_number: String(job.number),
      job_title: job.title,
    };
  }
  if (kind === 'CHEMICAL_TREATMENT') {
    const treatment = await db.chemicalTreatment.findFirst({
      where: { id: documentId, companyId, deletedAt: null },
      select: { appliedOn: true, client: { select: { name: true } }, company: { select: { name: true } } },
    });
    if (!treatment) return null;
    return {
      client_name: treatment.client.name,
      company_name: treatment.company.name,
      treatment_date: treatmentDay(treatment.appliedOn),
    };
  }
  if (kind === 'QUOTE') {
    const quote = await db.quote.findFirst({
      where: { id: documentId, companyId },
      select: {
        number: true,
        totalCents: true,
        showTotals: true,
        client: { select: { name: true } },
        company: { select: { name: true, currency: true, quoteAsEstimate: true } },
      },
    });
    if (!quote) return null;
    const word = quoteWords(quote.company.quoteAsEstimate),
      money = moneyIn(quote.company.currency);
    return {
      client_name: quote.client.name,
      company_name: quote.company.name,
      document_word: word.one,
      document_title: word.One,
      document_number: String(quote.number),
      document_total: quote.showTotals ? money(quote.totalCents) : '',
      balance: '',
      due_date: '',
    };
  }
  const invoice = await db.invoice.findFirst({
    where: { id: documentId, companyId },
    select: {
      number: true,
      totalCents: true,
      paidCents: true,
      dueAt: true,
      client: { select: { name: true } },
      company: { select: { name: true, currency: true, timeZone: true } },
    },
  });
  if (!invoice) return null;
  const money = moneyIn(invoice.company.currency);
  return {
    client_name: invoice.client.name,
    company_name: invoice.company.name,
    document_word: 'invoice',
    document_title: 'Invoice',
    document_number: String(invoice.number),
    document_total: money(invoice.totalCents),
    balance: money(invoice.totalCents - invoice.paidCents),
    due_date: invoice.dueAt ? localDate(invoice.dueAt, invoice.company.timeZone) : 'Not set',
  };
}

/** The message a new quote or invoice email starts with: the template filled for that record. */
/** An automatic client email's subject and opening message, from the company's template or the built-in one. */
export async function renderTemplateWith(
  db: Db,
  companyId: string,
  kind: EmailTemplateKind,
  values: Partial<Record<EmailToken, string>>,
) {
  return renderEmailTemplate(await emailTemplateFor(db, companyId, kind), values);
}

export async function renderEmailFor(db: Db, companyId: string, kind: RecordEmailKind, documentId: string) {
  const values = await emailValues(db, companyId, kind, documentId);
  if (!values) return null;
  return renderEmailTemplate(await emailTemplateFor(db, companyId, kind), values);
}

const kindParam = z.enum(emailTemplateKinds);
const previewInput = z
  .object({ kind: kindParam, documentId: id.optional(), subject: z.string().optional(), body: z.string().optional() })
  .strict()
  .refine(
    (value) => (value.subject === undefined) === (value.body === undefined),
    'Preview a subject and message together',
  )
  .refine(
    (value) => !value.documentId || (recordEmailKinds as readonly string[]).includes(value.kind),
    'Only quote, invoice, checklist and chemical treatment emails preview for one record',
  );

/**
 * Administrators edit the new quote and new invoice templates; anyone who sends quotes or invoices previews the
 * message a record's email will start with, and may change it for that send. Saving or resetting a template is
 * recorded in the activity log; previews change nothing.
 */
@ApiTags('Email templates')
@Controller('email-templates')
export class EmailTemplatesController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest) {
    office(req.actor);
    const items = await Promise.all(
      emailTemplateKinds.map(async (kind) => ({
        kind,
        ...(await emailTemplateFor(this.db, req.actor.companyId, kind)),
        defaults: defaultEmailTemplates[kind],
        tokens: emailTokens[kind],
      })),
    );
    return { items };
  }

  @Put(':kind') async save(@Req() req: AuthRequest, @Param('kind') kindRaw: string, @Body() body: unknown) {
    admin(req.actor);
    const kind = parse(kindParam, kindRaw);
    const input = parse(emailTemplateInput(kind), body);
    return this.db.serial(async (tx) => {
      const before = await emailTemplateFor(tx, req.actor.companyId, kind);
      await tx.emailTemplate.upsert({
        where: { companyId_kind: { companyId: req.actor.companyId, kind } },
        create: { companyId: req.actor.companyId, kind, ...input, updatedById: req.actor.id },
        update: { ...input, updatedById: req.actor.id, updatedAt: new Date() },
      });
      await record(tx, req.actor, 'email_template.updated', 'company', req.actor.companyId, {
        kind,
        before: { subject: before.subject, body: before.body },
        after: input,
      });
      return { kind, ...(await emailTemplateFor(tx, req.actor.companyId, kind)) };
    });
  }

  /** Back to the built-in template. */
  @Delete(':kind') async reset(@Req() req: AuthRequest, @Param('kind') kindRaw: string, @Body() body: unknown) {
    admin(req.actor);
    const kind = parse(kindParam, kindRaw);
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const removed = await tx.emailTemplate.deleteMany({ where: { companyId: req.actor.companyId, kind } });
      if (removed.count) await record(tx, req.actor, 'email_template.reset', 'company', req.actor.companyId, { kind });
      return { kind, ...(await emailTemplateFor(tx, req.actor.companyId, kind)) };
    });
  }

  /** The filled message for a record (or sample values), from the saved template or from unsaved text being edited. */
  @Post('preview') async preview(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(previewInput, body);
    // Quote emails need quotes; invoice, receipt and statement emails invoices; signed jobs and bookings jobs; the request
    // confirmation requests.
    const area =
      input.kind === 'CHEMICAL_TREATMENT'
        ? 'clients'
        : input.kind === 'CHECKLIST' || input.kind === 'JOB_FOLLOW_UP'
          ? 'jobs'
          : input.kind === 'REQUEST_RECEIVED'
            ? 'requests'
            : input.kind === 'QUOTE' || input.kind === 'QUOTE_APPROVED'
              ? 'quotes'
              : input.kind === 'SIGNED_DOCUMENT' || input.kind === 'BOOKING_CONFIRMED'
                ? 'jobs'
                : 'invoices';
    // A checklist of one record follows that form's own access (its job or request); otherwise the kind's area.
    if (input.kind === 'CHECKLIST' && input.documentId) await accessibleInstance(this.db, req.actor, input.documentId);
    else requirePermission(req.actor, { area, level: 'VIEW' });
    // The message of a quote or invoice states its total.
    if (input.documentId && (input.kind === 'QUOTE' || input.kind === 'INVOICE'))
      requirePermission(req.actor, { switch: 'showPricing' });
    const template =
      input.subject !== undefined
        ? parse(emailTemplateInput(input.kind), { subject: input.subject, body: input.body })
        : await emailTemplateFor(this.db, req.actor.companyId, input.kind);
    let values: Partial<Record<EmailToken, string>> | null;
    if (input.documentId) {
      values = await emailValues(this.db, req.actor.companyId, input.kind as RecordEmailKind, input.documentId);
      if (!values) throw new NotFoundException(`${recordNames[input.kind as RecordEmailKind]} not found`);
    } else {
      const company = await this.db.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { name: true, currency: true, quoteAsEstimate: true },
      });
      values = sampleValues(
        input.kind,
        company.name,
        moneyIn(company.currency),
        quoteWords(company.quoteAsEstimate).one as 'quote' | 'estimate',
      );
    }
    return renderEmailTemplate({ subject: template.subject, body: template.body }, values);
  }
}
