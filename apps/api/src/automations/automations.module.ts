import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AutomationRule, Prisma } from '@prisma/client';
import { AuthRequest } from '../auth/auth.module';
import { Actor, admin } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import { localDate, localMidnight } from '../time/time-policy';
import {
  conditionsHold,
  invoiceStatuses,
  invoiceStatusOf,
  MAX_DAYS,
  quoteStatuses,
  ruleInput,
  triggerAt,
  triggerLabel,
  type Condition,
  type RuleInput,
} from './automation-policy';
import { dueMessageAudience } from './due-message';

type Tx = Prisma.TransactionClient;
type StoredCondition = Condition & { productName?: string };
const DAY = 86_400_000;
const sweepMs = () => {
  const value = Number(process.env.AUTOMATION_SWEEP_MS ?? 300_000);
  return Number.isFinite(value) ? value : 300_000;
};
const archivable = ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED'];

/** A rule as the API shows it: its fields, its trigger label and its runs so far. */
function ruleView(
  rule: AutomationRule & { actionTag?: { id: string; name: string } | null },
  runs: { outcome: string; count: number }[],
  lastRunAt: Date | null,
) {
  const count = (outcome: string) => runs.find((row) => row.outcome === outcome)?.count ?? 0;
  return {
    ...rule,
    label: triggerLabel(rule as unknown as RuleInput),
    runs: { done: count('DONE'), skipped: count('SKIPPED'), failed: count('FAILED'), lastRunAt },
  };
}

/** Administrators build, edit, deactivate and review automation rules. Contract: docs/features/automations.md. */
@ApiTags('Automations')
@Controller('automations')
export class AutomationsController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest) {
    admin(req.actor);
    const companyId = req.actor.companyId;
    const [rules, counts, last, tags, products] = await Promise.all([
      this.db.automationRule.findMany({
        where: { companyId },
        include: { actionTag: { select: { id: true, name: true } } },
        orderBy: [{ active: 'desc' }, { createdAt: 'asc' }],
      }),
      this.db.automationRun.groupBy({ by: ['ruleId', 'outcome'], where: { companyId }, _count: { _all: true } }),
      this.db.automationRun.groupBy({ by: ['ruleId'], where: { companyId }, _max: { ranAt: true } }),
      this.db.tag.findMany({
        where: { companyId, active: true },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.db.product.findMany({ where: { companyId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return {
      rules: rules.map((rule) =>
        ruleView(
          rule,
          counts
            .filter((row) => row.ruleId === rule.id)
            .map((row) => ({ outcome: row.outcome, count: row._count._all })),
          last.find((row) => row.ruleId === rule.id)?._max.ranAt ?? null,
        ),
      ),
      options: { tags, products, quoteStatuses, invoiceStatuses, maxDays: MAX_DAYS },
    };
  }

  /** New Automation: a rule is live once saved, and acts only on trigger times from now on (not retroactive). */
  @Post() create(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(ruleInput, body);
    return this.db.serial(async (tx) => {
      const data = await this.ruleData(tx, req.actor.companyId, input);
      const rule = await tx.automationRule.create({
        data: { companyId: req.actor.companyId, ...data, activatedAt: new Date(), createdById: req.actor.id },
      });
      await record(tx, req.actor, 'automation.created', 'automation', rule.id, {
        title: rule.title,
        trigger: triggerLabel(input),
        action: rule.action,
      });
      return rule;
    });
  }

  /** An edit restates the rule; it then acts on trigger times from the edit on, so a changed rule never reaches back. */
  @Patch(':id') update(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(ruleInput, body);
    return this.db.serial(async (tx) => {
      if (!(await tx.automationRule.findFirst({ where: { id, companyId: req.actor.companyId }, select: { id: true } })))
        throw new NotFoundException('Automation not found');
      const data = await this.ruleData(tx, req.actor.companyId, input);
      const rule = await tx.automationRule.update({ where: { id }, data: { ...data, activatedAt: new Date() } });
      await record(tx, req.actor, 'automation.updated', 'automation', id, {
        title: rule.title,
        trigger: triggerLabel(input),
        action: rule.action,
      });
      return rule;
    });
  }

  @Post(':id/deactivate') deactivate(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.setActive(req.actor, id, false);
  }
  /** Reactivating starts the rule again from that moment; triggers passed while it was off are not caught up. */
  @Post(':id/activate') activate(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.setActive(req.actor, id, true);
  }

  /** What the rule did: the latest 50 runs with the quote or invoice they were for. */
  @Get(':id/runs') async runs(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    const rule = await this.db.automationRule.findFirst({
      where: { id, companyId: req.actor.companyId },
      select: { id: true, entity: true },
    });
    if (!rule) throw new NotFoundException('Automation not found');
    const runs = await this.db.automationRun.findMany({
      where: { ruleId: id, companyId: req.actor.companyId },
      orderBy: { ranAt: 'desc' },
      take: 50,
    });
    const ids = runs.map((run) => run.entityId);
    const records =
      rule.entity === 'QUOTE'
        ? await this.db.quote.findMany({
            where: { companyId: req.actor.companyId, id: { in: ids } },
            select: { id: true, number: true, title: true, client: { select: { name: true } } },
          })
        : await this.db.invoice.findMany({
            where: { companyId: req.actor.companyId, id: { in: ids } },
            select: { id: true, number: true, title: true, client: { select: { name: true } } },
          });
    const byId = new Map(records.map((row) => [row.id, row]));
    return {
      items: runs.map((run) => ({
        ...run,
        record: byId.get(run.entityId)
          ? {
              id: run.entityId,
              number: byId.get(run.entityId)!.number,
              title: byId.get(run.entityId)!.title,
              clientName: byId.get(run.entityId)!.client.name,
            }
          : null,
      })),
    };
  }

  private setActive(actor: Actor, id: string, active: boolean) {
    return this.db.serial(async (tx) => {
      const rule = await tx.automationRule.findFirst({
        where: { id, companyId: actor.companyId },
        select: { id: true, active: true, title: true },
      });
      if (!rule) throw new NotFoundException('Automation not found');
      if (rule.active === active)
        throw new ConflictException(`This automation is already ${active ? 'active' : 'inactive'}`);
      const updated = await tx.automationRule.update({
        where: { id },
        data: { active, ...(active ? { activatedAt: new Date() } : {}) },
      });
      await record(tx, actor, active ? 'automation.activated' : 'automation.deactivated', 'automation', id, {
        title: rule.title,
      });
      return updated;
    });
  }

  /** Tags and products must be the company's; products keep their name with the condition (line items keep names). */
  private async ruleData(tx: Tx, companyId: string, input: RuleInput) {
    const tagIds = [
      ...input.conditions.flatMap((condition) => (condition.type === 'CLIENT_TAG' ? [condition.tagId] : [])),
      ...(input.action.type === 'ADD_TAG' ? [input.action.tagId] : []),
    ];
    const tags = new Map(
      (await tx.tag.findMany({ where: { companyId, id: { in: tagIds } }, select: { id: true, active: true } })).map(
        (tag) => [tag.id, tag],
      ),
    );
    if (tagIds.some((tagId) => !tags.has(tagId))) throw new BadRequestException('Choose tags from your client tags');
    if (input.action.type === 'ADD_TAG' && !tags.get(input.action.tagId)!.active)
      throw new BadRequestException('Choose an active tag to add');
    const productIds = input.conditions.flatMap((condition) =>
      condition.type === 'LINE_ITEM' ? [condition.productId] : [],
    );
    const products = new Map(
      (
        await tx.product.findMany({ where: { companyId, id: { in: productIds } }, select: { id: true, name: true } })
      ).map((product) => [product.id, product.name]),
    );
    if (productIds.some((productId) => !products.has(productId)))
      throw new BadRequestException('Choose line items from your products and services');
    const conditions: StoredCondition[] = input.conditions.map((condition) =>
      condition.type === 'LINE_ITEM' ? { ...condition, productName: products.get(condition.productId)! } : condition,
    );
    return {
      title: input.title,
      entity: input.entity,
      event: input.event,
      timing: input.timing,
      days: input.timing === 'DAYS_AFTER' ? input.days! : null,
      conditions: conditions as unknown as Prisma.InputJsonArray,
      action: input.action.type,
      actionTagId: input.action.type === 'ADD_TAG' ? input.action.tagId : null,
      subject: input.action.type === 'NOTIFY' ? input.action.subject : null,
      message: input.action.type === 'NOTIFY' ? input.action.message : null,
    };
  }
}

type Candidate = {
  id: string;
  eventAt: Date;
  status: string;
  clientId: string;
  lineNames: Set<string>;
};

/** The worker check (every five minutes): each active rule acts once per record and event whose trigger time has come. */
@Injectable()
export class AutomationsService {
  private readonly logger = new Logger(AutomationsService.name);
  // The first check runs one interval after the process starts, not at boot.
  private lastSweep = Date.now();
  constructor(private readonly db: PrismaService) {}

  async sweepOnce(now = new Date()) {
    // A clock that moved back (or a check run for an earlier time) is not held up by the interval.
    const elapsed = now.getTime() - this.lastSweep;
    if (elapsed >= 0 && elapsed < sweepMs()) return;
    this.lastSweep = now.getTime();
    const rules = await this.db.automationRule.findMany({
      where: { active: true },
      include: {
        company: { select: { timeZone: true } },
        actionTag: { select: { id: true, active: true, name: true } },
      },
    });
    for (const rule of rules) {
      try {
        await this.db.serial((tx) => this.runRule(tx, rule, now), { timeout: 30_000 });
      } catch (error) {
        this.logger.warn(
          `Automation check failed for a rule: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
  }

  private async runRule(
    tx: Tx,
    rule: AutomationRule & {
      company: { timeZone: string };
      actionTag: { id: string; active: boolean; name: string } | null;
    },
    now: Date,
  ) {
    const timeZone = rule.company.timeZone;
    // Records whose trigger can fall after activation: events from a little before it (days after, or the next morning).
    const since = new Date(rule.activatedAt.getTime() - ((rule.days ?? 0) + 2) * DAY);
    const candidates = await this.candidates(tx, rule, since, now, timeZone);
    if (!candidates.length) return;
    const ran = new Map<string, number[]>();
    for (const run of await tx.automationRun.findMany({
      where: { ruleId: rule.id, entityId: { in: candidates.map((row) => row.id) } },
      select: { entityId: true, eventAt: true },
    }))
      ran.set(run.entityId, [...(ran.get(run.entityId) ?? []), run.eventAt.getTime()]);
    // Runs of 0.2.0 and older took an invoice paid without a payment at its last change, after its paid moment.
    const done = (row: Candidate) =>
      !!ran
        .get(row.id)
        ?.some((time) => (rule.event === 'PAID' ? time >= row.eventAt.getTime() : time === row.eventAt.getTime()));
    const due = candidates
      .map((row) => ({
        ...row,
        triggerAt: triggerAt(row.eventAt, rule.timing as RuleInput['timing'], rule.days, timeZone),
      }))
      .filter((row) => row.triggerAt > rule.activatedAt && row.triggerAt <= now && !done(row));
    if (!due.length) return;
    const clientTags = await tx.clientTag.findMany({
      where: { companyId: rule.companyId, clientId: { in: [...new Set(due.map((row) => row.clientId))] } },
      select: { clientId: true, tagId: true },
    });
    for (const row of due) {
      const facts = {
        status: row.status,
        tagIds: new Set(clientTags.filter((tag) => tag.clientId === row.clientId).map((tag) => tag.tagId)),
        lineNames: row.lineNames,
      };
      const run = (outcome: 'DONE' | 'SKIPPED' | 'FAILED', detail: string | null) =>
        tx.automationRun.create({
          data: {
            companyId: rule.companyId,
            ruleId: rule.id,
            entityId: row.id,
            eventAt: row.eventAt,
            triggerAt: row.triggerAt,
            outcome,
            detail,
          },
        });
      if (!conditionsHold(rule.conditions as unknown as StoredCondition[], facts)) {
        await run('SKIPPED', 'CONDITIONS_NOT_MET');
        continue;
      }
      // No collection message about an invoice that is settled or closed, or to a client who turned reminders off.
      if (rule.action === 'NOTIFY' && rule.entity === 'INVOICE' && rule.event === 'DUE') {
        const { stopped } = await dueMessageAudience(tx, rule.companyId, row.id);
        if (stopped) {
          await run('SKIPPED', stopped);
          continue;
        }
      }
      const audit = (action: string, entityType: string, entityId: string, metadata: Prisma.InputJsonObject) =>
        tx.auditLog.create({
          data: {
            companyId: rule.companyId,
            actorId: null,
            action,
            entityType,
            entityId,
            metadata: { automationId: rule.id, automation: rule.title, ...metadata },
          },
        });
      if (rule.action === 'NOTIFY') {
        const created = await run('DONE', null);
        const event = await enqueue(tx, rule.companyId, 'automation.notify', {
          runId: created.id,
          entity: rule.entity,
          entityId: row.id,
          subject: rule.subject!,
          message: rule.message!,
        });
        await tx.automationRun.update({ where: { id: created.id }, data: { outboxEventId: event.id } });
        await audit('automation.notified', rule.entity.toLowerCase(), row.id, {});
      } else if (rule.action === 'ADD_TAG') {
        if (!rule.actionTag?.active) {
          await run('FAILED', 'TAG_ARCHIVED');
          continue;
        }
        const added = await tx.clientTag.createMany({
          data: [{ companyId: rule.companyId, clientId: row.clientId, tagId: rule.actionTag.id }],
          skipDuplicates: true,
        });
        await run('DONE', added.count ? null : 'ALREADY_TAGGED');
        if (added.count)
          await audit('client.tagged', 'client', row.clientId, {
            tag: rule.actionTag.name,
            [rule.entity === 'QUOTE' ? 'quoteId' : 'invoiceId']: row.id,
          });
      } else {
        if (!archivable.includes(row.status)) {
          await run('SKIPPED', 'NOT_ARCHIVABLE');
          continue;
        }
        await tx.quote.update({ where: { id: row.id }, data: { status: 'ARCHIVED' } });
        await cancelDocumentReminders(tx, rule.companyId, 'QUOTE', row.id, 'DOCUMENT_INELIGIBLE', now);
        // An archived opportunity's tasks are deleted.
        await tx.opportunityTask.deleteMany({ where: { companyId: rule.companyId, quoteId: row.id } });
        await run('DONE', null);
        await audit('quote.archive', 'quote', row.id, { from: row.status });
      }
    }
  }

  /**
   * Quotes sent or approved, invoices due (from their company-local due date) or paid: at the latest payment, else
   * the latest applied deposit, else (nothing to pay) when issued.
   */
  private async candidates(
    tx: Tx,
    rule: AutomationRule,
    since: Date,
    now: Date,
    timeZone: string,
  ): Promise<Candidate[]> {
    const companyId = rule.companyId;
    const names = (lines: { name: string }[]) => new Set(lines.map((line) => line.name.trim().toLowerCase()));
    if (rule.entity === 'QUOTE') {
      const field = rule.event === 'SENT' ? 'sentAt' : 'approvedAt';
      const quotes = await tx.quote.findMany({
        where: { companyId, [field]: { gte: since, lte: now } },
        select: {
          id: true,
          status: true,
          clientId: true,
          sentAt: true,
          approvedAt: true,
          lineItems: { select: { name: true } },
        },
      });
      return quotes.map((quote) => ({
        id: quote.id,
        eventAt: (rule.event === 'SENT' ? quote.sentAt : quote.approvedAt)!,
        status: quote.status,
        clientId: quote.clientId,
        lineNames: names(quote.lineItems),
      }));
    }
    if (rule.event === 'DUE') {
      const invoices = await tx.invoice.findMany({
        where: {
          companyId,
          status: { notIn: ['DRAFT', 'VOID'] },
          dueAt: { gte: new Date(since.getTime() - DAY), lte: new Date(now.getTime() + DAY) },
        },
        select: {
          id: true,
          status: true,
          clientId: true,
          dueAt: true,
          lineItems: { select: { name: true } },
        },
      });
      // The due date is a company-local date: it counts from that day's start.
      return invoices.map((invoice) => ({
        id: invoice.id,
        eventAt: localMidnight(localDate(invoice.dueAt!, timeZone), timeZone),
        status: invoiceStatusOf(invoice.status),
        clientId: invoice.clientId,
        lineNames: names(invoice.lineItems),
      }));
    }
    const invoices = await tx.invoice.findMany({
      where: { companyId, status: 'PAID', updatedAt: { gte: since } },
      select: {
        id: true,
        status: true,
        clientId: true,
        issuedAt: true,
        payments: { select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        depositApplications: {
          where: { releasedAt: null },
          select: { appliedAt: true },
          orderBy: { appliedAt: 'desc' },
          take: 1,
        },
        lineItems: { select: { name: true } },
      },
    });
    return invoices
      .map((invoice) => ({
        id: invoice.id,
        eventAt: (invoice.payments[0]?.createdAt ?? invoice.depositApplications[0]?.appliedAt ?? invoice.issuedAt)!,
        status: invoiceStatusOf(invoice.status),
        clientId: invoice.clientId,
        lineNames: names(invoice.lineItems),
      }))
      .filter((row) => row.eventAt <= now);
  }
}

@Module({ controllers: [AutomationsController], providers: [AutomationsService], exports: [AutomationsService] })
export class AutomationsModule {}
