import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { clientListOff, RequirePermission, viewsArea } from '../common/permissions';
import { PrismaService } from '../common/prisma';
import {
  insightsCashflow,
  insightsLeadConversion,
  insightsOverview,
  insightsRevenue,
  insightsRevenueByLeadSource,
} from './insights';
import { insightsJobs, insightsProfit, insightsScheduledValue } from './insights-jobs';
import { insightsRevenueHeatmap } from './insights-heatmap';

/**
 * Office users with the Reports permission and administrators, as for the reports each
 * widget opens. Each widget reads in one snapshot of the company's records.
 */
@ApiTags('Reports')
@Controller('insights')
export class InsightsController {
  constructor(private readonly db: PrismaService) {}

  /** `?from=&to=` (month to date by default), against the same dates a year earlier. */
  @RequirePermission({ switch: 'reports' })
  @Get('overview')
  overview(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsOverview(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** `?range=LAST_12_WEEKS|THIS_YEAR|LAST_12_MONTHS|LAST_YEAR_TO_DATE|LAST_2_YEARS_TO_DATE|LAST_3_YEARS_TO_DATE`. */
  @RequirePermission({ switch: 'reports' })
  @Get('revenue')
  revenue(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsRevenue(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** `?period=` (last month by default) or `?from=&to=`, by postal area. */
  @RequirePermission({ switch: 'reports' })
  @Get('revenue-heatmap')
  revenueHeatmap(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsRevenueHeatmap(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('revenue-by-lead-source')
  revenueByLeadSource(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsRevenueByLeadSource(tx, req.actor.companyId), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** `?from=&to=` for payment methods (the last 30 days by default). */
  @RequirePermission({ switch: 'reports' })
  @Get('cashflow')
  cashflow(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction(
      (tx) =>
        insightsCashflow(tx, req.actor.companyId, query, {
          clients: viewsArea(req.actor, 'invoices') && !clientListOff(req.actor),
        }),
      { isolationLevel: 'RepeatableRead' },
    );
  }

  @RequirePermission({ switch: 'reports' })
  @Get('lead-conversion')
  leadConversion(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsLeadConversion(tx, req.actor.companyId), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** `?range=NEXT_14_DAYS|NEXT_4_WEEKS|NEXT_4_MONTHS`, against the average week of the four before. */
  @RequirePermission({ switch: 'reports' })
  @Get('scheduled-value')
  scheduledValue(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsScheduledValue(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  /** Recurring vs one-off visits, average job value, monthly recurring job value and top performing team members. */
  @RequirePermission({ switch: 'reports' })
  @Get('jobs')
  jobs(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsJobs(tx, req.actor.companyId), { isolationLevel: 'RepeatableRead' });
  }

  /** Profit and loss, recent one-off jobs (`?view=COMPLETED|ACTIVE`): needs Reports and Job costing. */
  @RequirePermission({ switch: 'reports' }, { switch: 'jobCosting' })
  @Get('profit')
  profit(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => insightsProfit(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}
