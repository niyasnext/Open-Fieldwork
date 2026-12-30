import { quoteViewDefaults, quoteViewSelect } from '../operations/document-settings';
import {
  Body,
  Controller,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  ConflictException,
} from '@nestjs/common';
import { attachNewJobChecklists } from '../checklists/checklist-hooks';
import { defaultJobInvoicing } from '../invoicing/invoicing-hooks';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ClientsController, PropertiesController } from './clients.controller';
import { NotesController } from './record-notes';
import { MentionsController } from './note-mentions';
import { ClientImportsController } from './client-import';
import { ClientExportsController } from './client-export.controller';
import { LabelsController } from './labels.controller';
import { AuthRequest } from '../auth/auth.module';
import { clientProperty, documentInclude, nextNumber, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { transferCustomFields } from '../operations/custom-fields';
import { date, id, optionalText, parse, text, pageLimit } from '../common/validation';
import { expectedUpdatedAt, requireCurrent } from '../common/stale';
import { RequirePermission, requirePermission } from '../common/permissions';
// Requests carry the status they show (Unscheduled, Today, Upcoming, Overdue …) next to the stored one.
import { companyTimeZone, requestDisplayStatuses, requestDisplayWhere, withDisplayStatus } from './request-status';
import { activityQuery, fieldChanges, propertyLabel, requestActivity } from './request-activity';
import { localDate } from '../time/time-policy';

// The requested service date is a company-local date (stored at local midnight).
const requestDay = (value: Date | null | undefined, timeZone: string) => (value ? localDate(value, timeZone) : null);
@ApiTags('Requests')
@Controller('requests')
class RequestsController {
  constructor(private readonly db: PrismaService) {}
  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(z.object({ status: z.enum(requestDisplayStatuses).optional() }).strict(), query ?? {});
    const now = new Date(),
      timeZone = await companyTimeZone(this.db, req.actor.companyId);
    const rows = await this.db.serviceRequest.findMany({
      where: {
        companyId: req.actor.companyId,
        ...(input.status ? requestDisplayWhere(input.status, now, timeZone) : {}),
      },
      include: {
        client: true,
        property: true,
        assessment: {
          include: {
            assignments: {
              include: { user: { select: { id: true, name: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: pageLimit,
    });
    return rows.map((row) => withDisplayStatus(row, now, timeZone));
  }
  @Get(':id') async get(@Req() req: AuthRequest, @Param('id') requestId: string) {
    office(req.actor);
    const request = await this.db.serviceRequest.findFirst({
      where: { id: requestId, companyId: req.actor.companyId },
      include: {
        client: true,
        property: true,
        assessment: {
          include: {
            assignments: {
              include: {
                user: { select: { id: true, name: true, role: true } },
              },
            },
          },
        },
      },
    });
    if (!request) throw new NotFoundException('Request not found');
    return withDisplayStatus(request, new Date(), await companyTimeZone(this.db, req.actor.companyId));
  }
  /** Who changed what and when on the request and its assessment, with team, type and date filters. */
  @RequirePermission({ area: 'requests', level: 'VIEW' })
  @Get(':id/activity')
  async activity(@Req() req: AuthRequest, @Param('id') requestId: string, @Query() query: unknown) {
    office(req.actor);
    const filters = parse(activityQuery, query ?? {});
    return this.db.serial(async (tx) =>
      requestActivity(tx, req.actor.companyId, requestId, await companyTimeZone(tx, req.actor.companyId), filters),
    );
  }
  @RequirePermission({ area: 'requests', level: 'EDIT' })
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') requestId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({
          clientId: id.optional(),
          propertyId: id.nullable().optional(),
          title: text.optional(),
          description: optionalText,
          requestedAt: date.nullable().optional(),
          action: z.enum(['archive']).optional(),
          expectedUpdatedAt,
        })
        .strict(),
      body,
    );
    if (input.action === 'archive') requirePermission(req.actor, { area: 'requests', level: 'DELETE' });
    return this.db.serial(async (tx) => {
      const request = await tx.serviceRequest.findFirst({
        where: { id: requestId, companyId: req.actor.companyId },
        include: { assessment: true },
      });
      if (!request) throw new NotFoundException('Request not found');
      requireCurrent(request, input.expectedUpdatedAt, 'request');
      if (request.status === 'CONVERTED')
        throw new ConflictException('Converted requests are immutable; edit the resulting quote or job');
      if (request.status === 'ARCHIVED')
        throw new ConflictException('Archived requests are final and cannot be edited');
      // The property can change within the client, but another client needs a new request.
      if (input.clientId !== undefined && input.clientId !== request.clientId)
        throw new ConflictException('A request keeps its client; create a new request for another client');

      const clientId = request.clientId;
      const propertyId = input.propertyId === undefined ? request.propertyId : input.propertyId;
      await clientProperty(tx, req.actor.companyId, clientId, propertyId ?? undefined);
      const { action, expectedUpdatedAt: _expected, ...changes } = input;
      const before = {
        title: request.title,
        description: request.description,
        property: await propertyLabel(tx, req.actor.companyId, request.propertyId),
        requestedAt: requestDay(request.requestedAt, await companyTimeZone(tx, req.actor.companyId)),
        status: request.status,
      };
      // An archived opportunity's tasks are deleted.
      if (action === 'archive')
        await tx.opportunityTask.deleteMany({ where: { companyId: req.actor.companyId, requestId } });
      const cancelled =
        action === 'archive'
          ? await tx.requestAssessment.updateMany({
              where: { requestId, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } },
              data: { status: 'CANCELLED' },
            })
          : null;
      const result = await tx.serviceRequest.update({
        where: { id: requestId },
        data: {
          ...changes,
          clientId,
          propertyId,
          // Archiving a booking that awaits approval releases its held time with the cancelled assessment.
          ...(action === 'archive' ? { status: 'ARCHIVED' as const, approvalPending: false } : {}),
        },
        include: {
          client: true,
          property: true,
          assessment: {
            include: {
              assignments: {
                include: { user: { select: { id: true, name: true } } },
              },
            },
          },
        },
      });
      // The feed shows each changed field's previous and updated value.
      const recorded = fieldChanges([
        ['title', before.title, result.title],
        ['description', before.description, result.description],
        [
          'property',
          before.property,
          propertyId === request.propertyId
            ? before.property
            : await propertyLabel(tx, req.actor.companyId, propertyId),
        ],
        [
          'requestedAt',
          before.requestedAt,
          requestDay(result.requestedAt, await companyTimeZone(tx, req.actor.companyId)),
        ],
        ['status', before.status, result.status],
      ]);
      await record(tx, req.actor, action ? `request.${action}` : 'request.updated', 'request', requestId, {
        changes: recorded,
        ...(cancelled ? { cancelledAssessments: cancelled.count } : {}),
      });
      return result;
    });
  }
  @RequirePermission({ area: 'requests', level: 'EDIT' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(
      z
        .object({
          clientId: id,
          propertyId: id.optional(),
          title: text,
          description: optionalText,
          requestedAt: date.optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      await clientProperty(tx, req.actor.companyId, input.clientId, input.propertyId, req.actor);
      const result = await tx.serviceRequest.create({
        data: { ...input, companyId: req.actor.companyId },
        include: { client: true, property: true },
      });
      await record(tx, req.actor, 'request.created', 'request', result.id, {
        changes: fieldChanges([
          ['title', null, result.title],
          ['property', null, await propertyLabel(tx, req.actor.companyId, result.propertyId)],
          ['requestedAt', null, requestDay(result.requestedAt, await companyTimeZone(tx, req.actor.companyId))],
          ['status', null, result.status],
        ]),
      });
      return result;
    });
  }
  @RequirePermission({ area: 'requests', level: 'EDIT' })
  @Post(':id/convert')
  convert(@Req() req: AuthRequest, @Param('id') requestId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(z.object({ target: z.enum(['quote', 'job']) }).strict(), body);
    // Converting creates the target record, so it also needs that area's edit permission.
    requirePermission(
      req.actor,
      input.target === 'quote' ? { area: 'quotes', level: 'EDIT' } : { area: 'jobs', level: 'EDIT' },
    );
    return this.db.serial(async (tx) => {
      const request = await tx.serviceRequest.findFirst({
        where: { id: requestId, companyId: req.actor.companyId },
      });
      if (!request) throw new NotFoundException('Request not found');
      if (request.status === 'CONVERTED') {
        if (input.target === 'quote' && request.convertedQuoteId)
          return tx.quote.findUnique({
            where: { id: request.convertedQuoteId },
            include: documentInclude,
          });
        if (input.target === 'job' && request.convertedJobId) {
          const job = await tx.job.findUnique({
            where: { id: request.convertedJobId },
            include: documentInclude,
          });
          // The request stays converted after its job is deleted.
          if (!job) throw new ConflictException('The job created from this request was deleted');
          return job;
        }
        throw new ConflictException('Request already converted to another document');
      }
      if (request.status === 'ARCHIVED') throw new ConflictException('Archived request cannot be converted');
      // A booking awaiting approval is accepted or declined before it moves on.
      if (request.approvalPending)
        throw new ConflictException({ code: 'BOOKING_PENDING', message: 'Accept or decline this booking first' });
      await clientProperty(tx, req.actor.companyId, request.clientId, request.propertyId ?? undefined, req.actor);
      const data = {
        companyId: req.actor.companyId,
        clientId: request.clientId,
        propertyId: request.propertyId,
        title: request.title,
        description: request.description,
        subtotalCents: 0,
        taxCents: 0,
        totalCents: 0,
        number: await nextNumber(tx, req.actor.companyId, input.target),
        // The opportunity keeps its salesperson.
        salespersonId: request.salespersonId,
      };
      const result =
        input.target === 'quote'
          ? await tx.quote.create({
              data: {
                ...data,
                ...quoteViewDefaults(
                  await tx.company.findUniqueOrThrow({ where: { id: req.actor.companyId }, select: quoteViewSelect }),
                ),
              },
              include: documentInclude,
            })
          : await tx.job.create({ data, include: documentInclude });
      await transferCustomFields(tx, req.actor.companyId, [{ type: 'PROPERTY', id: result.propertyId }], {
        type: input.target === 'quote' ? 'QUOTE' : 'JOB',
        id: result.id,
      });
      if (input.target === 'job') await attachNewJobChecklists(tx, req.actor, result.id);
      if (input.target === 'job') await defaultJobInvoicing(tx, req.actor, result.id);
      // Converting to a quote carries the opportunity, and its tasks, to the quote; a job wins it.
      if (input.target === 'quote')
        await tx.opportunityTask.updateMany({
          where: { companyId: req.actor.companyId, requestId },
          data: { requestId: null, quoteId: result.id },
        });
      await tx.serviceRequest.update({
        where: { id: requestId },
        data: {
          status: 'CONVERTED',
          ...(input.target === 'quote' ? { convertedQuoteId: result.id } : { convertedJobId: result.id }),
        },
      });
      await record(tx, req.actor, 'request.converted', 'request', requestId, {
        target: input.target,
        targetId: result.id,
        number: result.number,
        changes: fieldChanges([
          ['status', request.status, 'CONVERTED'],
          [input.target === 'quote' ? 'quote' : 'job', null, `#${result.number}`],
        ]),
      });
      return result;
    });
  }
}
@Module({
  controllers: [
    ClientsController,
    NotesController,
    MentionsController,
    ClientImportsController,
    ClientExportsController,
    PropertiesController,
    LabelsController,
    RequestsController,
  ],
})
export class CrmModule {}
