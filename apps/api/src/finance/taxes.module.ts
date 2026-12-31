import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { sameText } from '../common/same-text';
import {
  archiveBlocker,
  checkMembers,
  conflict,
  defaultTaxFor,
  syncCompanyDefaultRate,
  taxCreateInput,
  taxSelect,
  taxUpdateInput,
  taxView,
} from './taxes';
import { taxationCsv, taxationReport } from './taxation-report';
import { invoicesCsv, invoicesReport } from './invoices-report';
import { clientBalanceCsv, clientBalanceReport } from './client-balance-report';
import { productsCsv, productsReport } from './products-report';
import { leadSourceCsv, leadSourceReport } from '../crm/lead-source-report';
import { agedReceivables, projectedIncome, receivablesCsv } from './receivables-report';
import { quotesCsv, quotesReport } from '../work/quotes-report';
import { requestsCsv, requestsReport } from '../crm/requests-report';
import { visitsCsv, visitsReport } from '../scheduling/visits-report';
import { oneOffJobsCsv, oneOffJobsReport, recurringJobsCsv, recurringJobsReport } from '../work/jobs-report';
import { effectivePermissions } from '../common/permissions';
import { clientsCsv, clientsReport } from '../crm/clients-report';
import { reengagementCsv, reengagementReport } from '../crm/client-reengagement-report';
import { deleteLogCsv, deleteLogReport } from '../operations/delete-log-report';
import { clientContactsCsv, clientContactsReport, propertiesCsv, propertiesReport } from '../crm/contact-info-report';
import { communicationsCsv, communicationsReport } from '../crm/client-communications-report';
import { salespersonCsv, salespersonReport } from '../work/salesperson-report';
import { timesheetsCsv, timesheetsReport } from '../time/timesheets-report';
import { transactionsCsv, transactionsReport } from './transactions-report';
import { teamProductivityCsv, teamProductivityReport } from '../scheduling/team-productivity-report';

// Administrators manage named tax rates and groups; office users read them to price
// quotes, jobs and invoices. Edits never change existing documents, which keep their own tax snapshot.
@ApiTags('Taxes')
@Controller('taxes')
class TaxesController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(z.object({ status: z.enum(['active', 'archived', 'all']).default('active') }).strict(), query);
    const [company, taxes, properties] = await Promise.all([
      this.db.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { defaultTaxId: true, taxBps: true },
      }),
      this.db.tax.findMany({
        where: {
          companyId: req.actor.companyId,
          ...(input.status === 'all' ? {} : { archived: input.status === 'archived' }),
        },
        select: taxSelect,
        orderBy: [{ kind: 'asc' }, { name: 'asc' }],
      }),
      this.db.property.groupBy({
        by: ['taxId'],
        where: { companyId: req.actor.companyId, taxId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const used = new Map(properties.map((row) => [row.taxId, row._count._all]));
    return {
      defaultTaxId: company.defaultTaxId,
      companyRateBps: company.taxBps,
      items: taxes.map((tax) => ({ ...taxView(tax, company.defaultTaxId), propertyCount: used.get(tax.id) ?? 0 })),
    };
  }

  /** The tax a new document starts with: the property's custom tax, the company default, or the company rate. */
  @Get('default') async defaultTax(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(z.object({ propertyId: id.optional() }).strict(), query);
    return defaultTaxFor(this.db, req.actor.companyId, input.propertyId);
  }

  @Post() create(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(taxCreateInput, body);
    return this.db.serial(async (tx) => {
      await this.uniqueName(tx, req.actor.companyId, input.name);
      const isGroup = 'memberIds' in input;
      if (isGroup) await checkMembers(tx, req.actor.companyId, input.memberIds);
      const tax = await tx.tax.create({
        data: {
          companyId: req.actor.companyId,
          name: input.name,
          kind: isGroup ? 'GROUP' : 'RATE',
          rateBps: isGroup ? null : input.rateBps,
          ...(isGroup
            ? {
                members: {
                  create: input.memberIds.map((rateId, position) => ({
                    companyId: req.actor.companyId,
                    rateId,
                    position,
                  })),
                },
              }
            : {}),
        },
        select: taxSelect,
      });
      await record(tx, req.actor, 'tax.created', 'tax', tax.id, { name: tax.name, kind: tax.kind });
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { defaultTaxId: true },
      });
      return taxView(tax, company.defaultTaxId);
    });
  }

  @Patch(':id') update(@Req() req: AuthRequest, @Param('id') taxId: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(taxUpdateInput, body);
    return this.db.serial(async (tx) => {
      const tax = await tx.tax.findFirst({ where: { id: taxId, companyId: req.actor.companyId }, select: taxSelect });
      if (!tax) throw new NotFoundException('Tax not found');
      if (input.rateBps !== undefined && tax.kind !== 'RATE')
        throw new BadRequestException("A tax group's rate is the sum of its rates; change its rates instead");
      if (input.memberIds && tax.kind !== 'GROUP')
        throw new BadRequestException('Only tax groups have rates to combine');
      if (input.name && input.name.toLowerCase() !== tax.name.toLowerCase())
        await this.uniqueName(tx, req.actor.companyId, input.name, taxId);
      if (input.archived === false && tax.archived)
        await this.uniqueName(tx, req.actor.companyId, input.name ?? tax.name, taxId);
      if (input.archived === true && !tax.archived) {
        const blocker = await archiveBlocker(tx, req.actor.companyId, taxId);
        if (blocker) throw conflict(blocker);
      }
      if (input.memberIds) {
        await checkMembers(tx, req.actor.companyId, input.memberIds);
        await tx.taxGroupMember.deleteMany({ where: { groupId: taxId } });
        await tx.taxGroupMember.createMany({
          data: input.memberIds.map((rateId, position) => ({
            companyId: req.actor.companyId,
            groupId: taxId,
            rateId,
            position,
          })),
        });
      }
      const updated = await tx.tax.update({
        where: { id: taxId },
        data: { name: input.name, rateBps: input.rateBps, archived: input.archived },
        select: taxSelect,
      });
      // A changed rate (or a group's rates) moves the company's default rate when this tax is, or is part of, the default.
      await syncCompanyDefaultRate(tx, req.actor.companyId);
      await record(tx, req.actor, 'tax.updated', 'tax', taxId, {
        before: {
          name: tax.name,
          rateBps: tax.rateBps,
          archived: tax.archived,
          members: tax.members.map((member) => member.rate.id),
        },
        after: {
          name: updated.name,
          rateBps: updated.rateBps,
          archived: updated.archived,
          members: updated.members.map((member) => member.rate.id),
        },
      });
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { defaultTaxId: true },
      });
      return taxView(updated, company.defaultTaxId);
    });
  }

  private async uniqueName(
    tx: Parameters<Parameters<PrismaService['serial']>[0]>[0],
    companyId: string,
    name: string,
    exceptId?: string,
  ) {
    const clash = await tx.tax.findFirst({
      where: {
        companyId,
        archived: false,
        name: sameText(name),
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (clash) throw conflict(`An active tax is already named ${name}`);
  }
}

/**
 * Taxable value and tax per rate, accrual and cash, for office users with the Reports permission and administrators.
 * `?from=&to=` are company-local dates (at most 366 days).
 */
@ApiTags('Reports')
@Controller('reports/taxation')
class TaxationController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => taxationReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** `?from=&to=&basis=ACCRUAL|CASH`: the same report as a spreadsheet. */
  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="taxation-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => taxationCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Every invoice with chosen columns, filtered by client and by a created, issued, due or paid date range
 * (`?dateField=&from=&to=&clientId=`; no dates is all time), for office users with the Reports permission and
 * administrators. Read in one snapshot.
 */
@ApiTags('Reports')
@Controller('reports/invoices')
class InvoicesReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => invoicesReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** The same report as a spreadsheet; `columns` (comma-separated keys) limits it to the chosen columns. */
  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="invoices-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => invoicesCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Which clients owe and which have credit, from the invoices, write-offs and money of a date range (`?from=&to=`, or
 * all time) and `show=ALL|OWING|CREDIT`. Office users with the Reports permission and administrators; read in one
 * snapshot.
 */
@ApiTags('Reports')
@Controller('reports/client-balances')
class ClientBalanceReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => clientBalanceReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="client-balance-summary.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => clientBalanceCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * How often each item was used on sent quotes, scheduled jobs and sent invoices in a range (`?from=&to=`, or all
 * time), with the amounts. Office users with the Reports permission and administrators; read in one snapshot.
 */
@ApiTags('Reports')
@Controller('reports/products-services')
class ProductsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => productsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="products-and-services.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => productsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Leads (clients) created in a range (`?from=&to=`, or all time) by lead source, with how many have a request, quote,
 * job or sent invoice and the value of each lead's first invoice. Office users with the Reports permission and
 * administrators; read in one snapshot.
 */
@ApiTags('Reports')
@Controller('reports/lead-sources')
class LeadSourceReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => leadSourceReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="lead-source-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => leadSourceCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Balances awaiting payment by when they are due, or late ones by how late (`?bucket=` filters). Office users with
 * the Reports permission and administrators.
 */
@ApiTags('Reports')
@Controller('reports')
class ReceivablesReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get('projected-income')
  projected(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => projectedIncome(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('aged-receivables')
  aged(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => agedReceivables(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** `?view=PROJECTED|AGED&bucket=`: either view as a spreadsheet. */
  @RequirePermission({ switch: 'reports' })
  @Get('receivables/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="receivables.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => receivablesCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Every quote with chosen columns, filtered by client, salesperson, status and a drafted, approved or converted date
 * range (`?dateField=&from=&to=&clientId=&salespersonId=&status=`), with the status overview and the quotes sent and
 * converted in the range. Office users with the Reports permission and administrators.
 */
@ApiTags('Reports')
@Controller('reports/quotes')
class QuotesReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => quotesReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="quotes-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => quotesCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Every request with chosen columns, filtered by client, status and a created or assessment date range
 * (`?dateField=CREATED|ASSESSMENT&from=&to=&clientId=&status=`), with a status overview. Office users with the
 * Reports permission and administrators.
 */
@ApiTags('Reports')
@Controller('reports/requests')
class RequestsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => requestsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="requests-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => requestsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * Visits that start in a range, or unscheduled ones, with chosen columns, filtered by client, line item, completion
 * and assignee, with one-off, recurring per-visit and overall totals. Office users with the Reports permission and
 * administrators.
 */
@ApiTags('Reports')
@Controller('reports/visits')
class VisitsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => visitsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="visits-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => visitsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/**
 * One-off jobs by scheduled visits, scheduled start, creation or closing, with chosen columns; cost and profit
 * columns only for users with Job costing. Office users with the Reports permission and administrators.
 */
@ApiTags('Reports')
@Controller('reports/one-off-jobs')
class OneOffJobsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const costing = effectivePermissions(req.actor).jobCosting;
    return this.db.$transaction((tx) => oneOffJobsReport(tx, req.actor.companyId, query, { costing }), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="one-off-jobs-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const costing = effectivePermissions(req.actor).jobCosting;
    return this.db.$transaction((tx) => oneOffJobsCsv(tx, req.actor.companyId, query, { costing }), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Recurring jobs by client, billing type, active or closed, and when they started. */
@ApiTags('Reports')
@Controller('reports/recurring-jobs')
class RecurringJobsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => recurringJobsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="recurring-jobs-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => recurringJobsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Leads and active clients with their sent quotes, jobs and sent invoices. */
@ApiTags('Reports')
@Controller('reports/clients')
class ClientsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => clientsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="clients-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => clientsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Without dates it reads every visit and time entry of the company, which can take longer than the usual 5 seconds. */
const ALL_TIME_TIMEOUT_MS = 20_000;

/**
 * Each team member's visits, job revenue and tracked time. It requires Reports, Show pricing, viewing jobs and
 * everyone's timesheets (pricing comes with Reports).
 */
@ApiTags('Reports')
@Controller('reports/team-productivity')
class TeamProductivityReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' }, { timesheets: 'ALL' }, { area: 'jobs', level: 'VIEW' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => teamProductivityReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
      timeout: ALL_TIME_TIMEOUT_MS,
    });
  }

  @RequirePermission({ switch: 'reports' }, { timesheets: 'ALL' }, { area: 'jobs', level: 'VIEW' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="team-productivity-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => teamProductivityCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
      timeout: ALL_TIME_TIMEOUT_MS,
    });
  }
}

/** Clients whose last closed job closed more than 12 months ago. */
@ApiTags('Reports')
@Controller('reports/client-reengagement')
class ReengagementReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => reengagementReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="client-reengagement-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => reengagementCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Deleted records, newest first, filtered by who deleted them. */
@ApiTags('Reports')
@Controller('reports/delete-log')
class DeleteLogReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => deleteLogReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="delete-log.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => deleteLogCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Every active client with its contact details and lead state. */
@ApiTags('Reports')
@Controller('reports/client-contacts')
class ClientContactsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => clientContactsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="client-contact-info.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => clientContactsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Property list: every property of an active client with its address and tax. */
@ApiTags('Reports')
@Controller('reports/properties')
class PropertiesReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => propertiesReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="property-list.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => propertiesCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Every email queued for a client in a range, with its status. */
@ApiTags('Reports')
@Controller('reports/client-communications')
class ClientCommunicationsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => communicationsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="client-communications-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => communicationsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Each salesperson's quotes drafted in a range and invoices issued for them. */
@ApiTags('Reports')
@Controller('reports/salesperson-performance')
class SalespersonPerformanceReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => salespersonReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="salesperson-performance-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => salespersonCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Every finished time entry started in a range; needs everyone's timesheets too. */
@ApiTags('Reports')
@Controller('reports/timesheets')
class TimesheetsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' }, { timesheets: 'ALL' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => timesheetsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' }, { timesheets: 'ALL' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="timesheets-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => timesheetsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

/** Invoices issued and money received or refunded in a range, by entry date. */
@ApiTags('Reports')
@Controller('reports/transactions')
class TransactionsReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => transactionsReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="transaction-list.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => transactionsCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

@Module({
  controllers: [
    TaxesController,
    TaxationController,
    InvoicesReportController,
    ClientBalanceReportController,
    ProductsReportController,
    LeadSourceReportController,
    ReceivablesReportController,
    QuotesReportController,
    RequestsReportController,
    VisitsReportController,
    OneOffJobsReportController,
    RecurringJobsReportController,
    ClientsReportController,
    TeamProductivityReportController,
    ReengagementReportController,
    DeleteLogReportController,
    ClientContactsReportController,
    PropertiesReportController,
    ClientCommunicationsReportController,
    SalespersonPerformanceReportController,
    TimesheetsReportController,
    TransactionsReportController,
  ],
})
export class TaxesModule {}
