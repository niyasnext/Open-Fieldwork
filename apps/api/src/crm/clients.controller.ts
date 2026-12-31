import { assessmentWhenSelect, companyTimeZone, withDisplayStatus } from './request-status';
import { mergeClients, mergeInput, mergePreview, requireMergeClient } from './client-merge';
import {
  clientStatuses,
  clientStatusWhere,
  isLead,
  lastActivitySql,
  leadCounts,
  metricWindows,
} from './client-lifecycle';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { takeCustomFields, writeCustomValues } from '../operations/custom-fields';
import { deleteProperty, propertyDeletionImpact } from './property-deletion';
import {
  COMMUNICATION_PAGE,
  communicationsSql,
  presentCommunication,
  type CommunicationRow,
} from './client-communications';
import { presentCopy } from '../communications/sent-copies';
import { recentPropertyPricing } from './property-pricing';
import { clientDeletionImpact, deleteClient } from './client-deletion';
import { generalEmailInput, generalEmailRecipients } from './client-emails';
import { clientFilesSql, FILE_PAGE, presentClientFile, type ClientFileRow } from './client-files';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, clientProperty, office } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { id, optionalText, parse, patchOf, text } from '../common/validation';
import { expectedUpdatedAt, requireCurrent } from '../common/stale';
import { billingRecipients, hasActiveWork } from './contact-policy';
import {
  effectivePermissions,
  ownScheduleOnly,
  RequirePermission,
  satisfies,
  viewsArea,
  clientListOff,
} from '../common/permissions';
import { assignedClients, assignedClientsSql } from './client-scope';
import { resolveTax } from '../finance/taxes';
import { namePartsInput, resolveName, type NameParts } from './client-names';
import {
  contactMethodsInput,
  otherContactMatches,
  resolveContactMethods,
  type ContactMethods,
} from './contact-methods';
import { checkTermKey, termKey } from '../finance/payment-terms';

const ids = z
  .array(id)
  .max(50)
  .refine((value) => new Set(value).size === value.length, 'Duplicate identifier');
const bulkClientIds = z
  .array(id)
  .min(1)
  .max(100)
  .refine((value) => new Set(value).size === value.length, 'Duplicate identifier');
export const clientSchema = z
  .object({
    // A single name, or its parts (see client-names.ts); one of them is required for a new client.
    name: text.optional(),
    ...namePartsInput,
    ...contactMethodsInput,
    // The client's own payment term (null follows the company default for its kind).
    paymentTermKey: termKey.nullable().optional(),
    email: z.string().trim().email().max(320).optional().or(z.literal('')),
    phone: z.string().trim().max(50).optional(),
    billingAddress: optionalText,
    notes: optionalText,
    leadSourceId: id.nullable().optional(),
    tagIds: ids.optional(),
    quoteFollowupsEnabled: z.boolean().optional(),
    invoiceRemindersEnabled: z.boolean().optional(),
    appointmentRemindersEnabled: z.boolean().optional(),
    // Job closure follow-ups: off stops job follow-ups to this address.
    jobFollowUpsEnabled: z.boolean().optional(),
  })
  .strict();
const propertySchema = z
  .object({
    name: text,
    address: text,
    city: optionalText,
    postalCode: z.string().max(30).optional(),
    accessNotes: optionalText,
    // A custom tax for this property; null follows the company default.
    taxId: id.nullable().optional(),
  })
  .strict();
const contactSchema = z
  .object({
    name: text,
    role: z.string().trim().max(100).optional(),
    email: z.string().trim().email().max(320).optional().or(z.literal('')),
    phone: z.string().trim().max(50).optional(),
    isBillingContact: z.boolean().optional(),
    quoteFollowupsEnabled: z.boolean().optional(),
    invoiceRemindersEnabled: z.boolean().optional(),
    appointmentRemindersEnabled: z.boolean().optional(),
    // Job closure follow-ups: off stops job follow-ups to this address.
    jobFollowUpsEnabled: z.boolean().optional(),
    propertyIds: ids.optional(),
  })
  .strict();
const contactInclude = {
  properties: { select: { propertyId: true } },
} as const;
const clientInclude = {
  properties: { orderBy: { name: 'asc' as const } },
  contacts: { include: contactInclude, orderBy: { createdAt: 'asc' as const } },
  tagLinks: { include: { tag: true } },
  leadSource: true,
} satisfies Prisma.ClientInclude;
function presentContact<T extends { properties: { propertyId: string }[] }>(contact: T) {
  const { properties, ...fields } = contact;
  return { ...fields, propertyIds: properties.map((link) => link.propertyId) };
}
function presentClient<
  T extends {
    contacts: { properties: { propertyId: string }[] }[];
    tagLinks: { tag: unknown }[];
    _count?: { jobs: number; invoices: number; quotes: number };
  },
>(client: T) {
  const { tagLinks, contacts, _count, ...fields } = client;
  return {
    ...fields,
    contacts: contacts.map(presentContact),
    tags: tagLinks.map((link) => link.tag),
    // A lead until a job, a sent invoice or an approved quote.
    ...(_count ? { lead: isLead(_count) } : {}),
  };
}
async function labels(
  tx: Prisma.TransactionClient,
  companyId: string,
  input: { leadSourceId?: string | null; tagIds?: string[] },
  existing?: { leadSourceId: string | null; tagIds: string[] },
) {
  if (input.leadSourceId) {
    const source = await tx.leadSource.findFirst({
      where: { id: input.leadSourceId, companyId },
    });
    if (!source || (!source.active && existing?.leadSourceId !== source.id))
      throw new BadRequestException('Choose an active lead source belonging to this company');
  }
  if (input.tagIds) {
    const tags = await tx.tag.findMany({
      where: { id: { in: input.tagIds }, companyId },
    });
    if (tags.length !== input.tagIds.length || tags.some((tag) => !tag.active && !existing?.tagIds.includes(tag.id)))
      throw new BadRequestException('Choose active tags belonging to this company');
  }
}
async function contactProperties(
  tx: Prisma.TransactionClient,
  companyId: string,
  clientId: string,
  propertyIds: string[],
) {
  if (
    (await tx.property.count({
      where: { id: { in: propertyIds }, companyId, clientId },
    })) !== propertyIds.length
  )
    throw new BadRequestException('Contact properties must belong to this client');
}
async function archiveCounts(tx: Prisma.TransactionClient, companyId: string, clientId: string) {
  const [requests, quotes, jobs, invoices] = await Promise.all([
    tx.serviceRequest.count({
      where: {
        companyId,
        clientId,
        status: { notIn: ['CONVERTED', 'ARCHIVED'] },
      },
    }),
    tx.quote.count({
      where: {
        companyId,
        clientId,
        status: { notIn: ['CONVERTED', 'ARCHIVED'] },
      },
    }),
    tx.job.count({ where: { companyId, clientId, status: 'ACTIVE' } }),
    tx.invoice.count({
      where: { companyId, clientId, status: { notIn: ['PAID', 'VOID', 'BAD_DEBT'] } },
    }),
  ]);
  return { requests, quotes, jobs, invoices };
}

@ApiTags('Clients and properties')
@Controller('clients')
export class ClientsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @ApiOperation({
    description:
      'Returns an array. Filters are combined with AND; tagMode chooses any/all supplied tags. Pagination uses limit/offset and X-Total-Count. Archived clients remain readable by ID.',
  })
  async list(@Req() req: AuthRequest, @Query() query: unknown, @Res({ passthrough: true }) response: Response) {
    office(req.actor);
    const input = parse(
      z
        .object({
          search: z.string().trim().max(500).optional(),
          status: z.enum(clientStatuses).default('active'),
          sort: z.enum(['name', 'lastActivity']).default('name'),
          order: z.enum(['asc', 'desc']).optional(),
          tagIds: z.string().max(5100).optional(),
          tagMode: z.enum(['any', 'all']).default('any'),
          leadSourceId: id.optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          offset: z.coerce.number().int().min(0).max(100000).default(0),
        })
        .strict(),
      query,
    );
    const tagIds = input.tagIds ? parse(ids, input.tagIds.split(',')) : [];
    // The other phones and emails are searched too.
    const extraMatches = input.search ? await otherContactMatches(this.db, req.actor.companyId, input.search) : [];
    const where: Prisma.ClientWhereInput = {
      companyId: req.actor.companyId,
      ...(input.leadSourceId ? { leadSourceId: input.leadSourceId } : {}),
      ...(tagIds.length
        ? input.tagMode === 'all'
          ? { AND: tagIds.map((tagId) => ({ tagLinks: { some: { tagId } } })) }
          : { tagLinks: { some: { tagId: { in: tagIds } } } }
        : {}),
      ...(input.search
        ? {
            OR: [
              { name: { contains: input.search, mode: 'insensitive' } },
              { email: { contains: input.search, mode: 'insensitive' } },
              { phone: { contains: input.search } },
              ...(extraMatches.length ? [{ id: { in: extraMatches } }] : []),
              {
                properties: {
                  some: {
                    OR: [
                      { name: { contains: input.search, mode: 'insensitive' } },
                      {
                        address: {
                          contains: input.search,
                          mode: 'insensitive',
                        },
                      },
                    ],
                  },
                },
              },
              {
                contacts: {
                  some: {
                    active: true,
                    OR: [
                      { name: { contains: input.search, mode: 'insensitive' } },
                      {
                        email: { contains: input.search, mode: 'insensitive' },
                      },
                      { phone: { contains: input.search } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };
    // The status filter joins through AND, so its OR (lead or client) never collides with search or tag filters.
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      clientStatusWhere(input.status),
    ];
    // When clients are off the menu, the list holds the clients of their assigned work only.
    if (clientListOff(req.actor)) where.AND = [...where.AND, assignedClients(req.actor.id)];
    // Sort by name or by last activity (the latest change to the client or its work), either way.
    const order = input.order ?? (input.sort === 'name' ? 'asc' : 'desc');
    let total: number,
      pageIds: string[] | null = null;
    if (input.sort === 'lastActivity') {
      const matching = (await this.db.client.findMany({ where, select: { id: true } })).map((row) => row.id);
      total = matching.length;
      const activity = matching.length
        ? await this.db.$queryRaw<{ id: string; lastActivityAt: Date }[]>(lastActivitySql(matching))
        : [];
      activity.sort(
        (a, b) =>
          (a.lastActivityAt.getTime() - b.lastActivityAt.getTime()) * (order === 'asc' ? 1 : -1) ||
          a.id.localeCompare(b.id),
      );
      pageIds = activity.slice(input.offset, input.offset + input.limit).map((row) => row.id);
    } else total = await this.db.client.count({ where });
    const rows = await this.db.client.findMany({
      where: pageIds ? { companyId: req.actor.companyId, id: { in: pageIds } } : where,
      include: { ...clientInclude, ...leadCounts },
      orderBy: [{ name: order }, { id: 'asc' }],
      ...(pageIds ? {} : { skip: input.offset, take: input.limit }),
    });
    const clients = pageIds ? pageIds.map((pageId) => rows.find((row) => row.id === pageId)!).filter(Boolean) : rows;
    const activity = clients.length
      ? await this.db.$queryRaw<{ id: string; lastActivityAt: Date }[]>(lastActivitySql(clients.map((row) => row.id)))
      : [];
    response.setHeader('X-Total-Count', total);
    response.setHeader('X-Result-Limit', input.limit);
    response.setHeader('X-Result-Offset', input.offset);
    return clients.map((client) => ({
      ...presentClient(client),
      lastActivityAt: activity.find((row) => row.id === client.id)?.lastActivityAt ?? client.updatedAt,
    }));
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    // Field values entered on the create form.
    const { rest, values: customFields } = takeCustomFields(body);
    const {
      tagIds,
      name,
      title,
      firstName,
      lastName,
      companyName,
      companyNamePrimary,
      email,
      phone,
      phoneType,
      phoneReceivesMessages,
      emailType,
      otherPhones,
      otherEmails,
      ...input
    } = parse(clientSchema, rest);
    const naming = resolveName({ name, title, firstName, lastName, companyName, companyNamePrimary }) as {
      name: string;
    };
    const methods = resolveContactMethods({
      email,
      phone,
      phoneType,
      phoneReceivesMessages,
      emailType,
      otherPhones,
      otherEmails,
    });
    return this.db.serial(async (tx) => {
      await labels(tx, req.actor.companyId, { ...input, tagIds });
      if (input.paymentTermKey) await checkTermKey(tx, req.actor.companyId, input.paymentTermKey);
      const result = await tx.client.create({
        data: {
          ...input,
          ...naming,
          ...methods,
          companyId: req.actor.companyId,
          tagLinks: tagIds
            ? {
                create: tagIds.map((tagId) => ({
                  tagId,
                  companyId: req.actor.companyId,
                })),
              }
            : undefined,
        },
        include: clientInclude,
      });
      await record(tx, req.actor, 'client.created', 'client', result.id);
      await writeCustomValues(tx, req.actor, 'CLIENT', result.id, customFields);
      return presentClient(result);
    });
  }

  /**
   * new leads (clients added) and new clients (leads that became clients) in the last
   * 30 days including today, the 30 days before (for the trend), and new clients this calendar year.
   */
  @Get('summary') async summary(@Req() req: AuthRequest) {
    office(req.actor);
    const timeZone = await companyTimeZone(this.db, req.actor.companyId);
    const { recentStart, previousStart, yearStart } = metricWindows(new Date(), timeZone);
    const [row] = await this.db.$queryRaw<Record<string, bigint>[]>(Prisma.sql`
      WITH lifecycle AS MATERIALIZED (
        SELECT c."createdAt", LEAST(
          (SELECT min(j."createdAt") FROM "Job" j WHERE j."companyId" = c."companyId" AND j."clientId" = c.id),
          (SELECT min(i."issuedAt") FROM "Invoice" i WHERE i."companyId" = c."companyId" AND i."clientId" = c.id),
          (SELECT min(q."approvedAt") FROM "Quote" q WHERE q."companyId" = c."companyId" AND q."clientId" = c.id)) AS "clientSince"
        FROM "Client" c WHERE c."companyId" = ${req.actor.companyId} ${clientListOff(req.actor) ? Prisma.sql`AND ${assignedClientsSql(req.actor.id)}` : Prisma.empty})
      SELECT
        count(*) FILTER (WHERE "createdAt" >= ${recentStart}) AS "newLeads",
        count(*) FILTER (WHERE "createdAt" >= ${previousStart} AND "createdAt" < ${recentStart}) AS "newLeadsPrevious",
        count(*) FILTER (WHERE "clientSince" >= ${recentStart}) AS "newClients",
        count(*) FILTER (WHERE "clientSince" >= ${previousStart} AND "clientSince" < ${recentStart}) AS "newClientsPrevious",
        count(*) FILTER (WHERE "clientSince" >= ${yearStart}) AS "newClientsYtd"
      FROM lifecycle`);
    return {
      since: recentStart,
      ...Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)])),
    };
  }

  @Get(':id') async get(@Req() req: AuthRequest, @Param('id') clientId: string) {
    office(req.actor);
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId: req.actor.companyId },
      include: {
        ...clientInclude,
        ...leadCounts,
        requests: { orderBy: { createdAt: 'desc' }, include: { assessment: { select: assessmentWhenSelect } } },
        jobs: { orderBy: { createdAt: 'desc' } },
        quotes: { orderBy: { createdAt: 'desc' } },
        invoices: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!client) throw new NotFoundException('Client not found');
    const now = new Date(),
      timeZone = await companyTimeZone(this.db, req.actor.companyId);
    // Lifetime value is the money received from the client (payments and non-voided
    // deposits). The current balance stays on /clients/:id/billing.
    const [payments, deposits, refunds, depositRefunds] = await Promise.all([
      this.db.payment.aggregate({
        where: { companyId: req.actor.companyId, invoice: { clientId } },
        _sum: { amountCents: true },
      }),
      this.db.deposit.aggregate({
        where: { companyId: req.actor.companyId, clientId, voidedAt: null },
        _sum: { amountCents: true },
      }),
      // Refunded money is no longer the client's spend.
      this.db.paymentRefund.aggregate({
        where: { companyId: req.actor.companyId, invoice: { clientId } },
        _sum: { amountCents: true },
      }),
      // And so is deposit credit returned to the client.
      this.db.depositRefund.aggregate({
        where: { companyId: req.actor.companyId, deposit: { clientId } },
        _sum: { amountCents: true },
      }),
    ]);
    // The client's work in an area that is off for this user is left out, and so is the money received.
    const sees = (area: 'requests' | 'quotes' | 'jobs' | 'invoices') => viewsArea(req.actor, area);
    return {
      ...presentClient(client),
      lifetimeValueCents: sees('invoices')
        ? (payments._sum.amountCents ?? 0) -
          (refunds._sum.amountCents ?? 0) +
          (deposits._sum.amountCents ?? 0) -
          (depositRefunds._sum.amountCents ?? 0)
        : null,
      requests: sees('requests') ? client.requests.map((request) => withDisplayStatus(request, now, timeZone)) : [],
      quotes: sees('quotes') ? client.quotes : [],
      jobs: sees('jobs') ? client.jobs : [],
      invoices: sees('invoices') ? client.invoices : [],
    };
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const {
      tagIds,
      name,
      title,
      firstName,
      lastName,
      companyName,
      companyNamePrimary,
      email,
      phone,
      phoneType,
      phoneReceivesMessages,
      emailType,
      otherPhones,
      otherEmails,
      expectedUpdatedAt: expected,
      ...input
    } = parse(patchOf(clientSchema).extend({ archived: z.boolean().optional(), expectedUpdatedAt }).strict(), body);
    if (input.archived !== undefined) admin(req.actor);
    return this.db.serial(async (tx) => {
      const client = await tx.client.findFirst({
        where: { id: clientId, companyId: req.actor.companyId },
        include: { tagLinks: true },
      });
      if (!client) throw new NotFoundException('Client not found');
      requireCurrent(client, expected, 'client');
      const naming = resolveName(
        { name, title, firstName, lastName, companyName, companyNamePrimary },
        client as typeof client & { title: NameParts['title'] },
      );
      const methods = resolveContactMethods(
        { email, phone, phoneType, phoneReceivesMessages, emailType, otherPhones, otherEmails },
        client as unknown as ContactMethods,
      );
      if (input.paymentTermKey) await checkTermKey(tx, req.actor.companyId, input.paymentTermKey);
      await labels(
        tx,
        req.actor.companyId,
        { ...input, tagIds },
        {
          leadSourceId: client.leadSourceId,
          tagIds: client.tagLinks.map((link) => link.tagId),
        },
      );
      if (input.archived === true && !client.archived) {
        const activeWork = await archiveCounts(tx, req.actor.companyId, clientId);
        if (hasActiveWork(activeWork))
          throw new ConflictException({
            message: 'Close or resolve all active work before archiving this client',
            activeWork,
          });
      }
      const changedArchive = input.archived !== undefined && input.archived !== client.archived;
      const result = await tx.client.update({
        where: { id: clientId },
        data: {
          ...input,
          ...naming,
          ...methods,
          ...(changedArchive ? { archivedAt: input.archived ? new Date() : null } : {}),
          ...(tagIds
            ? {
                tagLinks: {
                  deleteMany: {},
                  create: tagIds.map((tagId) => ({
                    tagId,
                    companyId: req.actor.companyId,
                  })),
                },
              }
            : {}),
        },
        include: clientInclude,
      });
      await record(
        tx,
        req.actor,
        changedArchive ? (input.archived ? 'client.archived' : 'client.reactivated') : 'client.updated',
        'client',
        clientId,
      );
      return presentClient(result);
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post(':id/properties')
  property(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const { rest, values: customFields } = takeCustomFields(body);
    const input = parse(propertySchema, rest);
    return this.db.serial(async (tx) => {
      await clientProperty(tx, req.actor.companyId, clientId);
      if (input.taxId) await resolveTax(tx, req.actor.companyId, input.taxId);
      const result = await tx.property.create({
        data: { ...input, clientId, companyId: req.actor.companyId },
      });
      await record(tx, req.actor, 'property.created', 'property', result.id);
      await writeCustomValues(tx, req.actor, 'PROPERTY', result.id, customFields);
      return result;
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post(':id/contacts')
  @ApiBody({ schema: { $ref: '#/components/schemas/ContactInput' } })
  createContact(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const { propertyIds = [], ...input } = parse(contactSchema, body);
    return this.db.serial(async (tx) => {
      if (
        !(await tx.client.findFirst({
          where: { id: clientId, companyId: req.actor.companyId },
        }))
      )
        throw new NotFoundException('Client not found');
      await contactProperties(tx, req.actor.companyId, clientId, propertyIds);
      const result = await tx.clientContact.create({
        data: {
          ...input,
          companyId: req.actor.companyId,
          clientId,
          properties: {
            create: propertyIds.map((propertyId) => ({ propertyId })),
          },
        },
        include: contactInclude,
      });
      await record(tx, req.actor, 'contact.created', 'clientContact', result.id, { clientId });
      return presentContact(result);
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Patch(':id/contacts/:contactId')
  @ApiBody({ schema: { $ref: '#/components/schemas/ContactPatch' } })
  updateContact(
    @Req() req: AuthRequest,
    @Param('id') clientId: string,
    @Param('contactId') contactId: string,
    @Body() body: unknown,
  ) {
    office(req.actor);
    const { propertyIds, ...input } = parse(
      patchOf(contactSchema).extend({ active: z.boolean().optional() }).strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      if (
        !(await tx.clientContact.findFirst({
          where: { id: contactId, clientId, companyId: req.actor.companyId },
        }))
      )
        throw new NotFoundException('Contact not found');
      if (propertyIds) await contactProperties(tx, req.actor.companyId, clientId, propertyIds);
      const result = await tx.clientContact.update({
        where: { id: contactId },
        data: {
          ...input,
          ...(propertyIds
            ? {
                properties: {
                  deleteMany: {},
                  create: propertyIds.map((propertyId) => ({ propertyId })),
                },
              }
            : {}),
        },
        include: contactInclude,
      });
      await record(tx, req.actor, 'contact.updated', 'clientContact', contactId, { clientId });
      return presentContact(result);
    });
  }

  /** Upcoming and past visits and assessments of the client, with an unscheduled count. */
  @Get(':id/schedule') async schedule(@Req() req: AuthRequest, @Param('id') clientId: string) {
    office(req.actor);
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    const now = new Date(),
      open = { in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[] };
    // Open items that have not ended are upcoming (including one under way); past covers the rest that have started.
    const ahead = { status: open, endAt: { gt: now } },
      before = { startAt: { lte: now }, NOT: ahead };
    const assignees = { select: { user: { select: { id: true, name: true } } } } as const;
    const visitSelect = {
      id: true,
      jobId: true,
      startAt: true,
      endAt: true,
      anytime: true,
      status: true,
      job: { select: { number: true, title: true } },
      assignments: assignees,
    } as const;
    const assessmentSelect = {
      id: true,
      requestId: true,
      startAt: true,
      endAt: true,
      anytime: true,
      status: true,
      request: { select: { title: true } },
      assignments: assignees,
    } as const;
    // A user limited to their own schedule sees only the visits and assessments they are assigned to.
    const mine = ownScheduleOnly(req.actor) ? { assignments: { some: { userId: req.actor.id } } } : {};
    const visitScope = { companyId: req.actor.companyId, job: { clientId }, ...mine },
      assessmentScope = { companyId: req.actor.companyId, request: { clientId }, ...mine };
    // Visits belong to jobs and assessments to requests; an area that is off shows none.
    const none = { id: { in: [] as string[] } };
    if (!viewsArea(req.actor, 'jobs')) Object.assign(visitScope, none);
    if (!viewsArea(req.actor, 'requests')) Object.assign(assessmentScope, none);
    // The client's schedule tasks (open until completed; each person's own for own-schedule users).
    const taskScope = { companyId: req.actor.companyId, clientId, ...mine };
    const taskSelect = {
      id: true,
      title: true,
      startAt: true,
      endAt: true,
      anytime: true,
      completedAt: true,
      assignments: assignees,
    } as const;
    const [
      upcomingVisits,
      pastVisits,
      upcomingAssessments,
      pastAssessments,
      unscheduledVisits,
      unscheduledAssessments,
      upcomingTasks,
      pastTasks,
    ] = await Promise.all([
      this.db.visit.findMany({
        where: { ...visitScope, ...ahead },
        select: visitSelect,
        orderBy: { startAt: 'asc' },
        take: 20,
      }),
      this.db.visit.findMany({
        where: { ...visitScope, ...before },
        select: visitSelect,
        orderBy: { startAt: 'desc' },
        take: 20,
      }),
      this.db.requestAssessment.findMany({
        where: { ...assessmentScope, ...ahead },
        select: assessmentSelect,
        orderBy: { startAt: 'asc' },
        take: 20,
      }),
      this.db.requestAssessment.findMany({
        where: { ...assessmentScope, ...before },
        select: assessmentSelect,
        orderBy: { startAt: 'desc' },
        take: 20,
      }),
      this.db.visit.count({ where: { ...visitScope, status: 'SCHEDULED', startAt: null } }),
      this.db.requestAssessment.count({ where: { ...assessmentScope, status: 'SCHEDULED', startAt: null } }),
      this.db.scheduleTask.findMany({
        where: { ...taskScope, completedAt: null, endAt: { gt: now } },
        select: taskSelect,
        orderBy: { startAt: 'asc' },
        take: 20,
      }),
      // A task completed early is past too (it is no longer ahead of anyone).
      this.db.scheduleTask.findMany({
        where: { ...taskScope, NOT: { completedAt: null, endAt: { gt: now } } },
        select: taskSelect,
        orderBy: { startAt: 'desc' },
        take: 20,
      }),
    ]);
    type Row = {
      id: string;
      startAt: Date | null;
      endAt: Date | null;
      anytime: boolean;
      status: string;
      assignments: { user: { id: string; name: string } }[];
    };
    const item = (
      kind: 'VISIT' | 'ASSESSMENT' | 'TASK',
      row: Row,
      title: string,
      link: { jobId?: string; requestId?: string },
    ) => ({
      kind,
      id: row.id,
      title,
      ...link,
      startAt: row.startAt,
      endAt: row.endAt,
      anytime: row.anytime,
      status: row.status,
      assignees: row.assignments.map((assignment) => assignment.user),
    });
    const visitItem = (row: (typeof upcomingVisits)[number]) =>
      item('VISIT', row, `Job #${row.job.number} · ${row.job.title}`, { jobId: row.jobId });
    const assessmentItem = (row: (typeof upcomingAssessments)[number]) =>
      item('ASSESSMENT', row, `Assessment · ${row.request.title}`, { requestId: row.requestId });
    const taskItem = (row: (typeof upcomingTasks)[number]) =>
      item('TASK', { ...row, status: row.completedAt ? 'COMPLETED' : 'SCHEDULED' }, `Task · ${row.title}`, {});
    const byStart = (direction: number) => (a: { startAt: Date | null }, b: { startAt: Date | null }) =>
      direction * ((a.startAt?.getTime() ?? 0) - (b.startAt?.getTime() ?? 0));
    return {
      upcoming: [
        ...upcomingVisits.map(visitItem),
        ...upcomingAssessments.map(assessmentItem),
        ...upcomingTasks.map(taskItem),
      ]
        .sort(byStart(1))
        .slice(0, 20),
      past: [...pastVisits.map(visitItem), ...pastAssessments.map(assessmentItem), ...pastTasks.map(taskItem)]
        .sort(byStart(-1))
        .slice(0, 20),
      unscheduled: unscheduledVisits + unscheduledAssessments,
    };
  }

  /** Emails queued for this client, newest first, and the last one captured. */
  @RequirePermission({ switch: 'clientCommunications' })
  @Get(':id/communications')
  async communications(@Req() req: AuthRequest, @Param('id') clientId: string) {
    office(req.actor);
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    const [rows, sent] = await Promise.all([
      this.db.$queryRaw<CommunicationRow[]>(
        communicationsSql(req.actor, { clientId }, { limit: COMMUNICATION_PAGE + 1 }),
      ),
      this.db.$queryRaw<CommunicationRow[]>(communicationsSql(req.actor, { clientId }, { limit: 1, sentOnly: true })),
    ]);
    return {
      items: rows.slice(0, COMMUNICATION_PAGE).map((row) => presentCommunication(req.actor, row)),
      hasMore: rows.length > COMMUNICATION_PAGE,
      lastSent: sent[0] ? presentCommunication(req.actor, sent[0]) : null,
    };
  }

  /**
   * One of this client's emails, with the copy kept when it was sent (null for emails
   * sent before copies were kept, or not sent yet). 404 for an email that is not this client's.
   */
  @RequirePermission({ switch: 'clientCommunications' })
  @Get(':id/communications/:eventId')
  async communication(@Req() req: AuthRequest, @Param('id') clientId: string, @Param('eventId') eventId: string) {
    office(req.actor);
    const companyId = req.actor.companyId;
    const client = await this.db.client.findFirst({ where: { id: clientId, companyId }, select: { id: true } });
    if (!client) throw new NotFoundException('Client not found');
    const [row] = await this.db.$queryRaw<CommunicationRow[]>(
      communicationsSql(req.actor, { clientId, eventId }, { limit: 1 }),
    );
    if (!row) throw new NotFoundException('Email not found');
    const shown = presentCommunication(req.actor, row);
    const copy = shown.hasCopy ? await this.db.sentEmail.findFirst({ where: { outboxId: eventId, companyId } }) : null;
    return { ...shown, email: copy ? presentCopy(copy) : null };
  }

  /**
   * The client's files, the files on their jobs and their checklist images, newest first
   * (up to 500, read-only). Office users and administrators; each entry says where it came from and how to open it.
   */
  @RequirePermission({ switch: 'filesAndMedia' })
  @Get(':id/files')
  async files(@Req() req: AuthRequest, @Param('id') clientId: string) {
    office(req.actor);
    const companyId = req.actor.companyId;
    const client = await this.db.client.findFirst({ where: { id: clientId, companyId }, select: { id: true } });
    if (!client) throw new NotFoundException('Client not found');
    const rows = await this.db.$queryRaw<ClientFileRow[]>(clientFilesSql(req.actor, clientId, FILE_PAGE + 1));
    const page = rows.slice(0, FILE_PAGE);
    const [people, places] = await Promise.all([
      this.db.user.findMany({
        where: { companyId, id: { in: [...new Set(page.map((row) => row.addedById))] } },
        select: { id: true, name: true },
      }),
      this.db.property.findMany({
        where: {
          companyId,
          id: { in: [...new Set(page.map((row) => row.propertyId).filter((value): value is string => !!value))] },
        },
        select: { id: true, name: true, address: true, city: true, postalCode: true },
      }),
    ]);
    const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((item) => [item.id, item]));
    return {
      items: page.map((row) => presentClientFile(row, byId(people), byId(places))),
      hasMore: rows.length > FILE_PAGE,
    };
  }

  @Get(':id/billing-recipients') async recipients(
    @Req() req: AuthRequest,
    @Param('id') clientId: string,
    @Query() query: unknown,
  ) {
    office(req.actor);
    const { propertyId } = parse(z.object({ propertyId: id.optional() }).strict(), query);
    const client = await this.db.client.findFirst({
      where: { id: clientId, companyId: req.actor.companyId },
      include: {
        contacts: { include: contactInclude, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!client) throw new NotFoundException('Client not found');
    if (
      propertyId &&
      !(await this.db.property.findFirst({
        where: { id: propertyId, clientId, companyId: req.actor.companyId },
      }))
    )
      throw new BadRequestException('Property does not belong to this client');
    return { recipients: billingRecipients(client, propertyId) };
  }

  /**
   * Email the client a link to their client hub. The link is created when the email is
   * composed, so earlier links stop working then (one active link per client), as when staff copy a new link.
   */
  @RequirePermission({ area: 'clients', level: 'EDIT' }, { switch: 'clientCommunications' })
  @Post(':id/portal-login-email')
  loginEmail(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const client = await tx.client.findFirst({
        where: { id: clientId, companyId: req.actor.companyId },
        select: { id: true, email: true },
      });
      if (!client) throw new NotFoundException('Client not found');
      if (!client.email)
        throw new ConflictException({
          code: 'CLIENT_EMAIL_MISSING',
          message: 'Add an email address to this client first',
        });
      const event = await enqueue(tx, req.actor.companyId, 'portal.login_email', {
        clientId,
        email: client.email,
        senderId: req.actor.id,
      });
      await record(tx, req.actor, 'client.portal_login_email_requested', 'client', clientId, { eventId: event.id });
      return { queued: true, eventId: event.id, to: client.email };
    });
  }

  /** A message to the client and any of their contacts chosen. */
  @RequirePermission({ switch: 'clientCommunications' })
  @Post(':id/email')
  email(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(generalEmailInput, body);
    return this.db.serial(async (tx) => {
      const client = await tx.client.findFirst({
        where: { id: clientId, companyId: req.actor.companyId },
        select: { id: true, email: true },
      });
      if (!client) throw new NotFoundException('Client not found');
      const wanted = [...new Set(input.contactIds ?? [])];
      const contacts = wanted.length
        ? await tx.clientContact.findMany({
            where: { id: { in: wanted }, clientId, companyId: req.actor.companyId, active: true },
            select: { id: true, email: true },
          })
        : [];
      if (contacts.length !== wanted.length) throw new BadRequestException('Choose active contacts of this client');
      if (contacts.some((contact) => !contact.email))
        throw new BadRequestException('Every chosen contact needs an email address');
      const recipients = generalEmailRecipients(client, contacts, input.includeClient);
      if (!recipients.length)
        throw new ConflictException({ code: 'NO_RECIPIENTS', message: 'This client has no email address to send to' });
      const event = await enqueue(tx, req.actor.companyId, 'client.general_email', {
        clientId,
        subject: input.subject,
        message: input.message,
        recipients,
        senderId: req.actor.id,
      });
      await record(tx, req.actor, 'client.email_requested', 'client', clientId, {
        eventId: event.id,
        recipients: recipients.length,
        subject: input.subject,
      });
      return { queued: true, eventId: event.id, recipients };
    });
  }

  /** Add or remove tags on up to 100 clients at once. Inactive tags can only be removed. */
  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post('bulk/tags')
  bulkTags(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({ clientIds: bulkClientIds, add: ids.default([]), remove: ids.default([]) })
        .strict()
        .refine((value) => value.add.length + value.remove.length > 0, 'Choose tags to add or remove')
        .refine(
          (value) => !value.add.some((tagId) => value.remove.includes(tagId)),
          'A tag cannot be added and removed at once',
        ),
      body,
    );
    const companyId = req.actor.companyId;
    return this.db.serial(async (tx) => {
      const clients = await tx.client.findMany({
        where: { id: { in: input.clientIds }, companyId },
        select: { id: true, tagLinks: { select: { tagId: true } } },
      });
      if (clients.length !== input.clientIds.length) throw new NotFoundException('Client not found');
      const tags = await tx.tag.findMany({
        where: { id: { in: [...input.add, ...input.remove] }, companyId },
        select: { id: true, active: true },
      });
      if (
        tags.length !== input.add.length + input.remove.length ||
        tags.some((tag) => !tag.active && input.add.includes(tag.id))
      )
        throw new BadRequestException('Choose active tags belonging to this company');
      let updated = 0;
      for (const client of clients) {
        const current = new Set(client.tagLinks.map((link) => link.tagId));
        const added = input.add.filter((tagId) => !current.has(tagId)),
          removed = input.remove.filter((tagId) => current.has(tagId));
        if (!added.length && !removed.length) continue;
        await tx.client.update({
          where: { id: client.id },
          data: {
            tagLinks: {
              ...(removed.length ? { deleteMany: { tagId: { in: removed } } } : {}),
              ...(added.length ? { create: added.map((tagId) => ({ tagId, companyId })) } : {}),
            },
          },
        });
        await record(tx, req.actor, 'client.tags_updated', 'client', client.id, { added, removed });
        updated += 1;
      }
      return { clients: clients.length, updated };
    });
  }

  /**
   * Deletes the selected clients that have no records and keeps the others, saying what each
   * kept client has (see client-deletion.ts).
   */
  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Post('bulk/delete')
  bulkDelete(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(z.object({ clientIds: bulkClientIds, confirm: z.literal(true) }).strict(), body);
    const companyId = req.actor.companyId;
    return this.db.serial(async (tx) => {
      if ((await tx.client.count({ where: { id: { in: input.clientIds }, companyId } })) !== input.clientIds.length)
        throw new NotFoundException('Client not found');
      const deleted: { id: string; name: string }[] = [],
        kept: { id: string; name: string; blockers: string[]; message: string | null }[] = [];
      for (const clientId of input.clientIds) {
        const impact = await clientDeletionImpact(tx, companyId, clientId);
        if (!impact.deletable) {
          kept.push({ id: clientId, name: impact.client.name, blockers: impact.blockers, message: impact.message });
          continue;
        }
        const result = await deleteClient(tx, req.actor, clientId);
        deleted.push({ id: result.id, name: result.name });
      }
      return { deleted, kept };
    });
  }

  /** What deleting the client would remove, or what keeps them. */
  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Get(':id/deletion')
  deletion(@Req() req: AuthRequest, @Param('id') clientId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const { propertyIds: _propertyIds, ...impact } = await clientDeletionImpact(tx, req.actor.companyId, clientId);
      return impact;
    });
  }

  /** What merging another client into this one would move, fill and stop. */
  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Get(':id/merge-preview')
  mergePreview(@Req() req: AuthRequest, @Param('id') clientId: string, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction(async (tx) => {
      await requireMergeClient(tx, req.actor.companyId, clientId);
      const input = parse(mergeInput, query);
      return mergePreview(tx, req.actor.companyId, clientId, input.secondaryClientId);
    });
  }

  /** Merge `secondaryClientId` into this client (permanent; the secondary is deleted). */
  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Post(':id/merge')
  merge(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      await requireMergeClient(tx, req.actor.companyId, clientId);
      const input = parse(mergeInput, body);
      return mergeClients(tx, req.actor, clientId, input.secondaryClientId);
    });
  }

  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Delete(':id')
  remove(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    parse(z.object({ confirm: z.literal(true) }).strict(), body);
    return this.db.serial((tx) => deleteClient(tx, req.actor, clientId));
  }
}

@ApiTags('Clients and properties')
@Controller('properties')
export class PropertiesController {
  constructor(private readonly db: PrismaService) {}

  /** What deleting the property would remove, or what keeps it (its requests, quotes, jobs and invoices). */
  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Get(':id/deletion')
  deletion(@Req() req: AuthRequest, @Param('id') propertyId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const { property: _property, ...impact } = await propertyDeletionImpact(tx, req.actor.companyId, propertyId);
      return impact;
    });
  }

  /** Permanently deletes an unused property after an explicit confirmation (409 PROPERTY_IN_USE otherwise). */
  @RequirePermission({ area: 'clients', level: 'DELETE' })
  @Delete(':id')
  remove(@Req() req: AuthRequest, @Param('id') propertyId: string, @Body() body: unknown) {
    office(req.actor);
    parse(z.object({ confirm: z.literal(true) }).strict(), body ?? {});
    return this.db.serial((tx) => deleteProperty(tx, req.actor, propertyId));
  }

  @Get(':id') async get(@Req() req: AuthRequest, @Param('id') propertyId: string) {
    office(req.actor);
    const property = await this.db.property.findFirst({
      where: { id: propertyId, companyId: req.actor.companyId },
      include: {
        client: { select: { id: true, name: true, archived: true } },
        contacts: { include: { contact: { include: contactInclude } } },
        requests: { orderBy: { createdAt: 'desc' }, include: { assessment: { select: assessmentWhenSelect } } },
        quotes: { orderBy: { createdAt: 'desc' } },
        jobs: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!property) throw new NotFoundException('Property not found');
    const [invoices, visits, assessments] = await Promise.all([
      // Combined invoices have no single property; their source memberships name each covered property.
      this.db.invoice.findMany({
        where: {
          companyId: req.actor.companyId,
          OR: [{ propertyId }, { sourceJobs: { some: { companyId: req.actor.companyId, propertyId } } }],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      this.db.visit.findMany({
        where: { companyId: req.actor.companyId, job: { propertyId } },
        select: {
          id: true,
          jobId: true,
          startAt: true,
          endAt: true,
          anytime: true,
          status: true,
          assignments: {
            include: { user: { select: { id: true, name: true } } },
          },
        },
        orderBy: { startAt: 'desc' },
      }),
      this.db.requestAssessment.findMany({
        where: { companyId: req.actor.companyId, request: { propertyId } },
        include: {
          assignments: {
            include: { user: { select: { id: true, name: true } } },
          },
        },
        orderBy: { startAt: 'desc' },
      }),
    ]);
    const now = new Date(),
      timeZone = await companyTimeZone(this.db, req.actor.companyId);
    // As on the client page, work in an area that is off for this user is left out.
    const sees = (area: 'requests' | 'quotes' | 'jobs' | 'invoices') => viewsArea(req.actor, area);
    // The pricing most recently used here, for people who see pricing.
    const recentPricing = satisfies(effectivePermissions(req.actor), { switch: 'showPricing' })
      ? await recentPropertyPricing(this.db, req.actor.companyId, propertyId, sees)
      : null;
    return {
      ...property,
      requests: sees('requests') ? property.requests.map((request) => withDisplayStatus(request, now, timeZone)) : [],
      quotes: sees('quotes') ? property.quotes : [],
      jobs: sees('jobs') ? property.jobs : [],
      contacts: property.contacts.map((link) => presentContact(link.contact)),
      invoices: sees('invoices') ? invoices : [],
      visits: sees('jobs') ? visits : [],
      assessments: sees('requests') ? assessments : [],
      recentPricing,
    };
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Patch(':id')
  @ApiBody({ schema: { $ref: '#/components/schemas/PropertyPatch' } })
  update(@Req() req: AuthRequest, @Param('id') propertyId: string, @Body() body: unknown) {
    office(req.actor);
    const { expectedUpdatedAt: expected, ...input } = parse(
      patchOf(propertySchema).extend({ expectedUpdatedAt }).strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const property = await tx.property.findFirst({
        where: { id: propertyId, companyId: req.actor.companyId },
      });
      if (!property) throw new NotFoundException('Property not found');
      requireCurrent(property, expected, 'property');
      if (input.taxId) await resolveTax(tx, req.actor.companyId, input.taxId);
      const result = await tx.property.update({
        where: { id: propertyId },
        data: input,
      });
      await record(tx, req.actor, 'property.updated', 'property', propertyId, {
        changedFields: Object.keys(input),
      });
      return result;
    });
  }
}
