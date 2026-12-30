import { setLegacyQuoteReplies } from '../communications/email-reply-to';
import { addMentions, mentionInput } from '../crm/note-mentions';
import { JobCostingController } from './job-costing.controller';
import { InsightsController } from './insights.controller';
import { clientHubSettingsFields, clientHubSettingsSelect } from './client-hub-settings';
import { signInUrl } from '../portal/client-hub-sign-in';
import { localDate } from '../time/time-policy';
import { currencyOf } from './countries';
import { alertLabel } from './profit-alerts-policy';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  bookingDefaults,
  catalogEditor,
  catalogQuery,
  markupBps,
  noBooking,
  productInput,
  productUpdate,
} from './catalog-policy';
import { assertItemImages } from '../documents/item-images';
import { documentSettingsFields, documentSettingsSelect } from './document-settings';
import { Prisma } from '@prisma/client';
import {
  applyUpdate,
  dependencies,
  effectivePermissions,
  mayAddNote,
  nameAndAddressOnly,
  viewsArea,
  ownScheduleOnly,
  permissionsSchema,
  presetOf,
  presets,
  RequirePermission,
  type Preset,
} from '../common/permissions';
import { invoicingSummary } from '../invoicing/invoicing-hooks';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { invalidateReminderTimeZone } from '../reminders/reminder-hooks';
import { AuthRequest } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { accessibleJob, admin, fieldVisit, nameAndAddressVisit, office, safeUser } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { cents, id, optionalText, parse, text, pageLimit } from '../common/validation';
import { removesLastAdministrator } from './user-policy';
import { roundedLineCents } from '../common/money';
import { quoteDisclaimerSetting } from '../work/quote-details';
import { checkCompanySettings, companySettingsFields, companySettingsSelect } from './company-settings';
import { invoiceAging } from '../finance/receivables-report';
import { resolveTax } from '../finance/taxes';
import { CustomFieldsController, takeCustomFields, writeCustomValues } from './custom-fields';
import { ActivityFeedController } from './activity-feed';
import { RevenueGoalsController } from './revenue-goals';
import { CatalogTransferController } from './catalog-transfer';
import { fingerprintOf, offlineAudit, offlineFields, writtenAt } from '../common/offline';

/** What a saved note returns (never its idempotency fingerprint). */
const noteSelect = { id: true, companyId: true, jobId: true, authorId: true, body: true, createdAt: true } as const;

/** Settings show the client hub sign-in page address for the website, not its raw key. */
function withSignInUrl<T extends { clientHubKey: string }>(row: T) {
  const { clientHubKey, ...settings } = row;
  return { ...settings, clientHubSignInUrl: signInUrl(clientHubKey) };
}

/**
 * Changing the products and services catalog needs Show pricing (route decorator) and editing of quotes,
 * jobs or invoices, so a view-only office preset cannot change prices. Administrators always may; field users never.
 */
@ApiTags('Operations')
@Controller()
class OperationsController {
  constructor(private readonly db: PrismaService) {}
  // The catalog is a default price list. Listing defaults to available items (used by line-item
  // pickers); the catalog page asks for all. Search covers name and description.
  @Get('products') async products(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(catalogQuery, query);
    const rows = await this.db.product.findMany({
      where: {
        companyId: req.actor.companyId,
        ...(input.status === 'all' ? {} : { active: input.status === 'active' }),
        ...(input.type ? { type: input.type } : {}),
        ...(input.search
          ? {
              OR: [
                { name: { contains: input.search, mode: 'insensitive' } },
                { description: { contains: input.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: input.sort === 'type' ? [{ type: 'asc' }, { name: 'asc' }] : [{ name: 'asc' }, { id: 'asc' }],
      take: pageLimit,
    });
    return rows.map((row) => ({ ...row, markupBps: markupBps(row.unitPriceCents, row.unitCostCents) }));
  }
  @RequirePermission({ switch: 'showPricing' })
  @Post('products')
  product(@Req() req: AuthRequest, @Body() body: unknown) {
    catalogEditor(req.actor);
    office(req.actor);
    const { bookable, bookingMinutes, allowQuantity, minQuantity, maxQuantity, ...input } = parse(productInput, body);
    // Defaults booking forms copy when the item is added.
    const booking = bookingDefaults(noBooking, { bookable, bookingMinutes, allowQuantity, minQuantity, maxQuantity });
    if (booking.problem) throw new BadRequestException(booking.problem);
    return this.db.$transaction(async (tx) => {
      await assertItemImages(tx, req.actor.companyId, [input.imageId]);
      const result = await tx.product.create({
        data: { ...input, ...booking.value, companyId: req.actor.companyId },
      });
      await record(tx, req.actor, 'product.created', 'product', result.id);
      return { ...result, markupBps: markupBps(result.unitPriceCents, result.unitCostCents) };
    });
  }
  // Edits apply to new line items only; existing quotes, jobs and invoices keep their own copies.
  @RequirePermission({ switch: 'showPricing' })
  @Patch('products/:id')
  updateProduct(@Req() req: AuthRequest, @Param('id') productId: string, @Body() body: unknown) {
    catalogEditor(req.actor);
    office(req.actor);
    const { bookable, bookingMinutes, allowQuantity, minQuantity, maxQuantity, ...fields } = parse(productUpdate, body);
    return this.db.$transaction(async (tx) => {
      await assertItemImages(tx, req.actor.companyId, [fields.imageId]);
      const current = await tx.product.findFirst({ where: { id: productId, companyId: req.actor.companyId } });
      if (!current) throw new NotFoundException('Product or service not found');
      // A change is checked against the item's other booking defaults.
      const change = { bookable, bookingMinutes, allowQuantity, minQuantity, maxQuantity };
      const booking = Object.values(change).some((value) => value !== undefined)
        ? bookingDefaults(current, change)
        : null;
      if (booking?.problem) throw new BadRequestException(booking.problem);
      const input = { ...fields, ...(booking ? booking.value : {}) };
      const result = await tx.product.update({ where: { id: productId }, data: input });
      const changed = (Object.keys(input) as (keyof typeof input)[]).filter((key) => current[key] !== result[key]);
      await record(tx, req.actor, 'product.updated', 'product', productId, {
        changed,
        before: Object.fromEntries(changed.map((key) => [key, current[key]])),
        after: Object.fromEntries(changed.map((key) => [key, result[key]])),
      });
      return { ...result, markupBps: markupBps(result.unitPriceCents, result.unitCostCents) };
    });
  }
  // Delete: nothing references catalog items (line items keep copies), so removal leaves documents unchanged.
  @RequirePermission({ switch: 'showPricing' })
  @Delete('products/:id')
  removeProduct(@Req() req: AuthRequest, @Param('id') productId: string) {
    catalogEditor(req.actor);
    office(req.actor);
    return this.db.$transaction(async (tx) => {
      const current = await tx.product.findFirst({ where: { id: productId, companyId: req.actor.companyId } });
      if (!current) throw new NotFoundException('Product or service not found');
      await tx.product.delete({ where: { id: productId } });
      await record(tx, req.actor, 'product.deleted', 'product', productId, {
        name: current.name,
        type: current.type,
        unitPriceCents: current.unitPriceCents,
      });
      return { deleted: true };
    });
  }
  @Get('users') async users(@Req() req: AuthRequest) {
    admin(req.actor);
    const rows = await this.db.user.findMany({
      where: { companyId: req.actor.companyId },
      select: { ...safeUser, permissions: true, mfa: { select: { enabledAt: true } } },
      orderBy: { name: 'asc' },
    });
    // The team list names each office user's permission preset (or Custom); stored settings stay server-side.
    // And whether each person uses two-step sign-in (never the secret).
    return rows.map(({ permissions, mfa, ...row }) => ({
      ...row,
      mfaEnabled: !!mfa?.enabledAt,
      permissionPreset: row.role === 'OFFICE' ? presetOf(effectivePermissions({ role: row.role, permissions })) : null,
    }));
  }
  @Get('users/:id/permissions') async permissions(@Req() req: AuthRequest, @Param('id') userId: string) {
    admin(req.actor);
    const user = await this.db.user.findFirst({
      where: { id: userId, companyId: req.actor.companyId },
      select: { id: true, name: true, role: true, permissions: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const permissions = effectivePermissions(user);
    return {
      user: { id: user.id, name: user.name, role: user.role },
      editable: user.role === 'OFFICE',
      permissions,
      preset: user.role === 'OFFICE' ? presetOf(permissions) : null,
      presets,
      dependencies: dependencies.map((row) => ({
        key: row.key,
        label: row.label,
        requires: row.requires.map((requirement) => ({ key: requirement.key, label: requirement.label })),
      })),
    };
  }
  // Only administrators change permissions. Removing a prerequisite turns dependants off and reports them; newly
  // enabling a permission without its prerequisites is refused. Changes apply on the user's next request.
  @Put('users/:id/permissions') updatePermissions(
    @Req() req: AuthRequest,
    @Param('id') userId: string,
    @Body() body: unknown,
  ) {
    admin(req.actor);
    const input = parse(
      z.union([
        z.object({ preset: z.enum(Object.keys(presets) as [Preset, ...Preset[]]) }).strict(),
        z.object({ permissions: permissionsSchema }).strict(),
      ]),
      body,
    );
    return this.db.serial(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, companyId: req.actor.companyId },
        select: { id: true, role: true, permissions: true },
      });
      if (!user) throw new NotFoundException('User not found');
      if (user.role !== 'OFFICE')
        throw new ConflictException(
          user.role === 'ADMIN'
            ? 'Administrators always have every permission'
            : 'Field users keep the field crew permissions; make them an office user to customise permissions',
        );
      const previous = effectivePermissions(user);
      const requested = 'preset' in input ? { ...presets[input.preset] } : input.permissions;
      const outcome = applyUpdate(previous, requested);
      if (!outcome.ok)
        throw new BadRequestException(
          outcome.refused.map((row) => `${row.label} needs ${row.missing.join(' and ')}`).join('; '),
        );
      await tx.user.update({ where: { id: userId }, data: { permissions: outcome.permissions } });
      const changed = (Object.keys(outcome.permissions) as (keyof typeof outcome.permissions)[]).filter(
        (key) => outcome.permissions[key] !== previous[key],
      );
      await record(tx, req.actor, 'user.permissions_updated', 'user', userId, {
        from: presetOf(previous),
        to: presetOf(outcome.permissions),
        changed,
        turnedOff: outcome.turnedOff,
        before: Object.fromEntries(changed.map((key) => [key, previous[key]])),
        after: Object.fromEntries(changed.map((key) => [key, outcome.permissions[key]])),
      });
      return { permissions: outcome.permissions, preset: presetOf(outcome.permissions), turnedOff: outcome.turnedOff };
    });
  }
  @Get('team') team(@Req() req: AuthRequest) {
    return this.db.user.findMany({
      where: { companyId: req.actor.companyId, active: true },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
  }
  @Post('users') async user(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    // Team fields filled in when adding the member.
    const { rest: fields, values: customFields } = takeCustomFields(body);
    const input = parse(
      z
        .object({
          name: text,
          email: z
            .string()
            .email()
            .max(320)
            .transform((v) => v.toLowerCase()),
          password: z.string().min(12).max(200),
          role: z.enum(['ADMIN', 'OFFICE', 'FIELD']),
          hourlyCostCents: cents.default(0),
        })
        .strict(),
      fields,
    );
    const { password, ...rest } = input;
    const passwordHash = await hashPassword(password);
    return this.db.$transaction(async (tx) => {
      const result = await tx.user.create({
        data: { ...rest, passwordHash, companyId: req.actor.companyId },
        select: safeUser,
      });
      await record(tx, req.actor, 'user.created', 'user', result.id, {
        role: result.role,
      });
      await writeCustomValues(tx, req.actor, 'TEAM', result.id, customFields);
      return result;
    });
  }
  @Patch('users/:id') updateUser(@Req() req: AuthRequest, @Param('id') userId: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(
      z
        .object({
          name: text.optional(),
          role: z.enum(['ADMIN', 'OFFICE', 'FIELD']).optional(),
          active: z.boolean().optional(),
          hourlyCostCents: cents.optional(),
        })
        .strict()
        .refine((v) => Object.keys(v).length > 0, 'At least one field is required'),
      body,
    );
    return this.db.serial(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, companyId: req.actor.companyId },
      });
      if (!user) throw new NotFoundException('User not found');
      const activeAdministrators = await tx.user.count({
        where: { companyId: req.actor.companyId, role: 'ADMIN', active: true },
      });
      if (removesLastAdministrator(user, input, activeAdministrators))
        throw new ConflictException('The company must retain at least one active administrator');
      // Settings belong to office users only (User_permissions_check); another role starts from its fixed scope.
      const result = await tx.user.update({
        where: { id: userId },
        data: {
          ...input,
          ...(input.role !== undefined && input.role !== 'OFFICE' ? { permissions: Prisma.DbNull } : {}),
        },
        select: safeUser,
      });
      if ((input.role !== undefined && input.role !== user.role) || input.active === false)
        await tx.session.deleteMany({ where: { userId } });
      await record(tx, req.actor, 'user.updated', 'user', userId, {
        changedFields: Object.keys(input),
      });
      return result;
    });
  }
  @Get('settings') settings(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.company
      .findUnique({
        where: { id: req.actor.companyId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          address: true,
          currency: true,
          timeZone: true,
          taxBps: true,
          quoteReplyUserId: true,
          quoteDisclaimer: true,
          ...companySettingsSelect,
          ...documentSettingsSelect,
          ...clientHubSettingsSelect,
          defaultTaxId: true,
          clientHubKey: true,
        },
      })
      .then((row) => row && withSignInUrl(row));
  }
  @Patch('settings') settingsUpdate(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(
      z
        .object({
          name: text.optional(),
          email: z.string().email().max(320).optional().or(z.literal('')),
          phone: z.string().max(50).optional(),
          address: optionalText,
          currency: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .optional(),
          timeZone: z
            .string()
            .max(100)
            .refine((v) => {
              try {
                new Intl.DateTimeFormat('en', { timeZone: v });
                return true;
              } catch {
                return false;
              }
            }, 'Invalid time zone')
            .optional(),
          taxBps: z.number().int().min(0).max(10000).optional(),
          // Who receives quote approvals and change requests; null means active administrators.
          quoteReplyUserId: id.nullable().optional(),
          // Default contract/disclaimer for new quotes; empty clears it.
          quoteDisclaimer: quoteDisclaimerSetting,
          // Website, private address, business hours, tax registration and regional formats.
          ...companySettingsFields,
          // Estimate wording, client-view defaults, deposit language, signature lines, late stamp, balance, paid date.
          ...documentSettingsFields,
          // The default named tax for new documents; null keeps a custom default rate (taxBps).
          defaultTaxId: id.nullable().optional(),
          // Client hub settings.
          ...clientHubSettingsFields,
          // "Country sets the currency".
          country: z
            .string()
            .refine((value) => !!currencyOf(value), 'Choose a country from the list')
            .optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
      });
      if (
        input.quoteReplyUserId &&
        !(await tx.user.findFirst({
          where: {
            id: input.quoteReplyUserId,
            companyId: req.actor.companyId,
            active: true,
            role: { in: ['ADMIN', 'OFFICE'] },
          },
          select: { id: true },
        }))
      )
        throw new BadRequestException('Quote replies go to an active administrator or office user of this company');
      // "Quote replies go to" is the Quotes and Requests reply-to.
      if (input.quoteReplyUserId !== undefined) await setLegacyQuoteReplies(tx, req.actor, input.quoteReplyUserId);
      // The currency follows the country; a different currency beside a country is refused.
      const country = input.country ?? company.country;
      if (input.country) input.currency = currencyOf(input.country)!;
      else if (country && input.currency && input.currency !== currencyOf(country))
        throw new BadRequestException('The currency follows the country');
      if (input.currency && input.currency !== company.currency) {
        const docs =
          (await tx.invoice.count({
            where: { companyId: req.actor.companyId },
          })) +
          (await tx.quote.count({
            where: { companyId: req.actor.companyId },
          })) +
          (await tx.job.count({ where: { companyId: req.actor.companyId } }));
        if (docs) throw new ConflictException('Currency cannot change after financial documents are created');
      }
      const { businessHours, defaultTaxId, ...fields } = input;
      if (defaultTaxId && fields.taxBps !== undefined)
        throw new BadRequestException('Choose a default tax or a default rate, not both');
      const defaultTax = defaultTaxId ? await resolveTax(tx, req.actor.companyId, defaultTaxId) : null;
      checkCompanySettings({
        businessHours: businessHours !== undefined ? businessHours : company.businessHours,
        showBusinessHours: fields.showBusinessHours ?? company.showBusinessHours,
        taxRegistrationName:
          fields.taxRegistrationName !== undefined ? fields.taxRegistrationName : company.taxRegistrationName,
        taxRegistrationNumber:
          fields.taxRegistrationNumber !== undefined ? fields.taxRegistrationNumber : company.taxRegistrationNumber,
      });
      const result = await tx.company
        .update({
          where: { id: req.actor.companyId },
          data: {
            ...fields,
            ...(businessHours !== undefined
              ? { businessHours: businessHours === null ? Prisma.DbNull : businessHours }
              : {}),
            ...(defaultTax
              ? { defaultTaxId, taxBps: defaultTax.taxBps }
              : defaultTaxId === null || fields.taxBps !== undefined
                ? { defaultTaxId: null }
                : {}),
          },
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            address: true,
            currency: true,
            timeZone: true,
            taxBps: true,
            quoteReplyUserId: true,
            quoteDisclaimer: true,
            ...companySettingsSelect,
            ...documentSettingsSelect,
            ...clientHubSettingsSelect,
            defaultTaxId: true,
            clientHubKey: true,
          },
        })
        .then(withSignInUrl);
      if (input.timeZone && input.timeZone !== company.timeZone)
        await invalidateReminderTimeZone(tx, req.actor.companyId, input.timeZone);
      await record(tx, req.actor, 'settings.updated', 'company', result.id);
      return result;
    });
  }
  @Get('audit') audit(@Req() req: AuthRequest) {
    admin(req.actor);
    return this.db.auditLog.findMany({
      where: { companyId: req.actor.companyId },
      include: { actor: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Get('outbox')
  outbox(@Req() req: AuthRequest) {
    admin(req.actor);
    return this.db.outboxEvent.findMany({
      where: { companyId: req.actor.companyId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }
  @Post('jobs/:id/notes') note(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    const input = parse(
      // `linked: false` keeps the note off the job's invoices (shown there by default).
      z
        .object({
          body: z.string().trim().min(1).max(10000),
          linked: z.boolean().optional(),
          ...offlineFields,
          ...mentionInput,
        })
        .strict(),
      body,
    );
    // A note written offline syncs once under its key and shows when it was written on the device.
    // An unlinked note adds its choice to the fingerprint; notes queued before the choice existed replay unchanged.
    const hash = input.idempotencyKey
      ? fingerprintOf({
          actorId: req.actor.id,
          jobId,
          body: input.body,
          clientAt: input.clientAt ?? null,
          ...(input.linked === false ? { linked: false } : {}),
        })
      : null;
    return this.db.serial(async (tx) => {
      await accessibleJob(tx, req.actor, jobId);
      // Office users add job notes with job editing or "view and edit all" notes; field users need their assignment.
      if (req.actor.role === 'OFFICE' && !mayAddNote(req.actor, 'JOB'))
        throw new ForbiddenException('Notes permission required');
      if (input.idempotencyKey) {
        const replay = await tx.note.findUnique({
          where: { companyId_idempotencyKey: { companyId: req.actor.companyId, idempotencyKey: input.idempotencyKey } },
          select: { ...noteSelect, fingerprint: true },
        });
        if (replay) {
          if (replay.fingerprint !== hash)
            throw new ConflictException('Idempotency key already used for a different note');
          const { fingerprint: _used, ...note } = replay;
          return note;
        }
      }
      const result = await tx.note.create({
        data: {
          body: input.body,
          companyId: req.actor.companyId,
          jobId,
          authorId: req.actor.id,
          // A job note is linked to the job's invoices, like other job notes, unless the writer chose not to.
          linked: input.linked !== false,
          linkedTo: input.linked === false ? [] : ['INVOICE'],
          createdAt: writtenAt(input.clientAt, new Date()),
          idempotencyKey: input.idempotencyKey ?? null,
          fingerprint: hash,
        },
        select: noteSelect,
      });
      // A job note can mention teammates who can read it (an offline note mentions them when it syncs).
      const mentioned = await addMentions(tx, req.actor, result.id, { kind: 'JOB', id: jobId }, input);
      const audit = {
        ...(input.clientAt ? offlineAudit(input.clientAt) : {}),
        ...(mentioned ? { mentioned } : {}),
        ...(input.linked === false ? { linked: false } : {}),
      };
      await record(tx, req.actor, 'note.created', 'note', result.id, Object.keys(audit).length ? audit : undefined);
      return result;
    });
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Post('jobs/:id/checklist')
  checklist(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(z.object({ label: text, required: z.boolean().default(false) }).strict(), body);
    return this.db.$transaction(async (tx) => {
      await accessibleJob(tx, req.actor, jobId);
      const position = await tx.checklistItem.count({
        where: { jobId, companyId: req.actor.companyId },
      });
      const result = await tx.checklistItem.create({
        data: { ...input, companyId: req.actor.companyId, jobId, position },
      });
      await record(tx, req.actor, 'checklist.created', 'checklistItem', result.id);
      return result;
    });
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Patch('checklist/:id')
  checklistUpdate(@Req() req: AuthRequest, @Param('id') itemId: string, @Body() body: unknown) {
    const input = parse(z.object({ completed: z.boolean() }).strict(), body);
    return this.db.$transaction(async (tx) => {
      const item = await tx.checklistItem.findFirst({
        where: { id: itemId, companyId: req.actor.companyId },
      });
      if (!item) throw new NotFoundException();
      await accessibleJob(tx, req.actor, item.jobId);
      const result = await tx.checklistItem.update({
        where: { id: itemId },
        data: {
          ...input,
          completedById: input.completed ? req.actor.id : null,
          completedAt: input.completed ? new Date() : null,
        },
      });
      await record(tx, req.actor, 'checklist.updated', 'checklistItem', item.id);
      return result;
    });
  }
}
@ApiTags('Dashboard and reporting')
@Controller()
class ReportingController {
  constructor(private readonly db: PrismaService) {}
  @Get('dashboard') async dashboard(@Req() req: AuthRequest) {
    const companyId = req.actor.companyId;
    const field = req.actor.role === 'FIELD';
    // A user with client access at NAME_ADDRESS gets the field crew home: their own visits, nothing else.
    const restricted = nameAndAddressOnly(req.actor);
    const visitWhere = {
      companyId,
      status: {
        in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[],
      },
      // Users limited to their own schedule see the visits they are assigned to.
      ...(ownScheduleOnly(req.actor) ? { assignments: { some: { userId: req.actor.id } } } : {}),
      // With jobs off there are no visits to show.
      ...(viewsArea(req.actor, 'jobs') || restricted ? {} : { id: { in: [] as string[] } }),
    };
    const upcomingVisits = await this.db.visit.findMany({
      where: visitWhere,
      include: {
        job: {
          select: {
            id: true,
            number: true,
            title: true,
            status: true,
            bookedAt: true,
            client: { select: { id: true, name: true, phone: true } },
            property: true,
          },
        },
        assignments: {
          include: { user: { select: { id: true, name: true } } },
        },
      },
      orderBy: { startAt: 'asc' },
      take: 12,
    });
    if (restricted)
      return {
        stats: { scheduledVisits: await this.db.visit.count({ where: visitWhere }) },
        upcomingVisits: upcomingVisits.map(nameAndAddressVisit),
        recentActivity: [],
        revenueByMonth: [],
      };
    if (field)
      return {
        stats: {
          activeJobs: await this.db.job.count({
            where: {
              companyId,
              status: 'ACTIVE',
              visits: {
                some: { assignments: { some: { userId: req.actor.id } } },
              },
            },
          }),
          scheduledVisits: await this.db.visit.count({ where: visitWhere }),
        },
        upcomingVisits: upcomingVisits.map(fieldVisit),
        recentActivity: [],
        revenueByMonth: [],
      };
    const [
      clients,
      requests,
      quotes,
      activeJobs,
      scheduledVisits,
      invoices,
      payments,
      deposits,
      recentActivity,
      refunds,
      requestsNeedingApproval,
      { timeZone },
    ] = await Promise.all([
      this.db.client.count({ where: { companyId, archived: false } }),
      this.db.serviceRequest.count({
        where: {
          companyId,
          status: { in: ['NEW', 'ASSESSMENT', 'ASSESSMENT_COMPLETED'] },
        },
      }),
      this.db.quote.count({
        where: { companyId, status: 'AWAITING_RESPONSE' },
      }),
      this.db.job.count({ where: { companyId, status: 'ACTIVE' } }),
      this.db.visit.count({ where: visitWhere }),
      this.db.invoice.findMany({
        where: { companyId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
        select: { totalCents: true, paidCents: true },
      }),
      this.db.payment.findMany({
        where: { companyId },
        select: { amountCents: true, createdAt: true },
      }),
      // Deposits are money received when recorded; applying one to an invoice moves no further money.
      this.db.deposit.findMany({
        where: { companyId, voidedAt: null },
        // Part of a deposit returned to the client lowers money received in the month it was returned.
        select: { amountCents: true, receivedAt: true, refunds: { select: { amountCents: true, refundedAt: true } } },
      }),
      // Profit alert notices carry margins, so only staff with Job costing see them.
      this.db.auditLog.findMany({
        where: {
          companyId,
          ...(effectivePermissions(req.actor).jobCosting ? {} : { action: { not: 'job.profit_alert' } }),
        },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { actor: { select: { name: true } } },
      }),
      this.db.paymentRefund.findMany({ where: { companyId }, select: { amountCents: true, refundedAt: true } }),
      this.db.serviceRequest.count({ where: { companyId, approvalPending: true } }),
      this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } }),
    ]);
    const months = new Map<string, number>();
    const invoicing = await invoicingSummary(this.db, companyId);
    // Figures and activity from an area that is off for this office user are left out.
    const sees = {
      requests: viewsArea(req.actor, 'requests'),
      quotes: viewsArea(req.actor, 'quotes'),
      jobs: viewsArea(req.actor, 'jobs'),
      invoices: viewsArea(req.actor, 'invoices'),
    };
    const entityArea: Record<string, keyof typeof sees> = {
      request: 'requests',
      assessment: 'requests',
      quote: 'quotes',
      deposit: 'quotes',
      job: 'jobs',
      visit: 'jobs',
      invoice: 'invoices',
      payment: 'invoices',
      refund: 'invoices',
      invoicingReminder: 'invoices',
    };
    const visibleActivity = recentActivity.filter((entry) => {
      const area = entityArea[entry.entityType];
      return !area || sees[area];
    });
    // A refund lowers money received in the month it was returned.
    const returned = [...refunds, ...deposits.flatMap((row) => row.refunds)];
    const refundedCents = returned.reduce((n, x) => n + x.amountCents, 0);
    for (const receipt of [
      ...payments.map((row) => ({ at: row.createdAt, amountCents: row.amountCents })),
      ...deposits.map((row) => ({ at: row.receivedAt, amountCents: row.amountCents })),
      ...returned.map((row) => ({ at: row.refundedAt, amountCents: -row.amountCents })),
    ]) {
      const month = localDate(receipt.at, timeZone).slice(0, 7);
      months.set(month, (months.get(month) ?? 0) + receipt.amountCents);
    }
    return {
      stats: {
        clients,
        ...(sees.requests
          ? {
              requests,
              // The home to-do of bookings awaiting approval.
              requestsNeedingApproval,
            }
          : {}),
        ...(sees.quotes ? { quotes } : {}),
        ...(sees.jobs ? { activeJobs, scheduledVisits } : {}),
        ...(sees.invoices
          ? {
              requiresInvoicingJobs: invoicing.requiresInvoicingJobs,
              dueInvoicingReminders: invoicing.dueCount,
              outstandingCents: invoices.reduce((n, x) => n + x.totalCents - x.paidCents, 0),
              collectedCents:
                payments.reduce((n, x) => n + x.amountCents, 0) +
                deposits.reduce((n, x) => n + x.amountCents, 0) -
                refundedCents,
            }
          : {}),
      },
      upcomingVisits,
      recentActivity: visibleActivity,
      revenueByMonth: sees.invoices
        ? [...months]
            .sort(([a], [b]) => a.localeCompare(b))
            .slice(-12)
            .map(([month, amountCents]) => ({ month, amountCents }))
        : [],
    };
  }
  @RequirePermission({ switch: 'reports' })
  @Get('reports')
  async reports(@Req() req: AuthRequest) {
    office(req.actor);
    const companyId = req.actor.companyId;
    const [jobRecords, invoices, payments, generalExpenses, deposits, refunds, profitFlags, reportCompany] =
      await this.db.$transaction(
        [
          this.db.job.findMany({
            where: { companyId },
            include: {
              client: true,
              lineItems: true,
              expenses: { where: { deletedAt: null } },
              timeEntries: { where: { deletedAt: null, payable: true, endedAt: { not: null } } },
              invoices: true,
              invoiceJobs: { include: { invoice: { select: { status: true } } } },
              visits: {
                where: { status: 'COMPLETED' },
                include: { lineItems: true },
              },
            },
            orderBy: { createdAt: 'desc' },
          }),
          this.db.invoice.findMany({
            where: {
              companyId,
              status: { in: ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'BAD_DEBT'] },
            },
            include: { client: { select: { name: true } } },
          }),
          this.db.payment.aggregate({
            where: { companyId },
            _sum: { amountCents: true },
          }),
          this.db.expense.aggregate({
            where: { companyId, jobId: null, deletedAt: null },
            _sum: { amountCents: true },
          }),
          this.db.deposit.findMany({
            where: { companyId, voidedAt: null },
            select: {
              amountCents: true,
              applications: { where: { releasedAt: null }, select: { amountCents: true } },
              refunds: { select: { amountCents: true } },
            },
          }),
          this.db.paymentRefund.aggregate({ where: { companyId }, _sum: { amountCents: true } }),
          this.db.jobProfitFlag.findMany({
            where: { companyId },
            select: { jobId: true, marginBps: true, thresholdBps: true },
          }),
          this.db.company.findUniqueOrThrow({
            where: { id: companyId },
            select: { profitAlertBps: true, timeZone: true },
          }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
    // A warning on jobs below the profit alert, from the last check of the job margin.
    const flags = new Map(profitFlags.map((flag) => [flag.jobId, flag]));
    const depositsReceivedCents = deposits.reduce((n, d) => n + d.amountCents, 0);
    // Part of a deposit returned to the client is neither credit nor money kept.
    const depositRefundsCents = deposits.reduce((n, d) => n + d.refunds.reduce((m, r) => m + r.amountCents, 0), 0);
    const clientCreditCents = deposits.reduce(
      (n, d) => n + d.amountCents - [...d.applications, ...d.refunds].reduce((m, a) => m + a.amountCents, 0),
      0,
    );
    const jobs = jobRecords.map((job) => {
      const costLines = job.recurringRule ? job.visits.flatMap((visit) => visit.lineItems) : job.lineItems;
      const materialCostCents = costLines.reduce(
        (n, l) => n + roundedLineCents(Number(l.quantity), l.unitCostCents),
        0,
      );
      const expenseCents = job.expenses.reduce((n, e) => n + e.amountCents, 0);
      const laborCostCents = job.timeEntries.reduce(
        (n, t) => n + Math.round((t.durationSeconds * t.hourlyCostCents) / 3600),
        0,
      );
      // A job earns its own allocation of a combined invoice. Scalar links without a
      // membership (unenrolled history) still count once, never alongside their allocation.
      const billed = (status: string) => status !== 'DRAFT' && status !== 'VOID';
      const allocated = new Set(job.invoiceJobs.map((row) => row.invoiceId));
      const revenueCents =
        job.invoiceJobs
          .filter((row) => billed(row.invoice.status))
          .reduce((sum, row) => sum + row.subtotalCents - row.discountCents, 0) +
        job.invoices
          .filter((invoice) => billed(invoice.status) && !allocated.has(invoice.id))
          .reduce((sum, invoice) => sum + invoice.subtotalCents - invoice.discountCents, 0);
      return {
        id: job.id,
        number: job.number,
        title: job.title,
        clientName: job.client.name,
        billingBasis: job.billingBasis,
        costWindow: 'ALL_TIME',
        revenueCents,
        expenseCents,
        laborCostCents,
        materialCostCents,
        profitCents: revenueCents - expenseCents - laborCostCents - materialCostCents,
        profitAlert: flags.has(job.id)
          ? {
              marginBps: flags.get(job.id)!.marginBps,
              thresholdBps: flags.get(job.id)!.thresholdBps,
              label: alertLabel(flags.get(job.id)!.marginBps, flags.get(job.id)!.thresholdBps),
            }
          : null,
      };
    });
    // Written-off balances are closed: they leave outstanding and aging and are reported as bad debt.
    const open = invoices.filter((invoice) => invoice.status !== 'BAD_DEBT');
    const badDebt = invoices
      .filter((invoice) => invoice.status === 'BAD_DEBT')
      .map((invoice) => ({
        id: invoice.id,
        number: invoice.number,
        clientName: invoice.client.name,
        totalCents: invoice.totalCents,
        paidCents: invoice.paidCents,
        badDebtCents: invoice.badDebtCents ?? 0,
        badDebtAt: invoice.badDebtAt,
      }))
      .sort((a, b) => (b.badDebtAt?.getTime() ?? 0) - (a.badDebtAt?.getTime() ?? 0));
    const badDebtCents = badDebt.reduce((sum, row) => sum + row.badDebtCents, 0);
    const aging = invoiceAging(open, new Date(), reportCompany.timeZone);
    const expenseCents = jobs.reduce((n, j) => n + j.expenseCents, 0);
    const laborCostCents = jobs.reduce((n, j) => n + j.laborCostCents, 0);
    const materialCostCents = jobs.reduce((n, j) => n + j.materialCostCents, 0);
    const revenueCents = invoices.reduce((n, i) => n + i.subtotalCents - i.discountCents, 0);
    // Without it, per-job costs/profit and company cost/profit totals are left out.
    const costing = effectivePermissions(req.actor).jobCosting;
    const report = {
      totals: {
        revenueCents,
        // Money received: recorded invoice payments minus their refunds plus deposits minus their refunds;
        // an applied deposit is not counted again, and a deposit voided as refunded no longer counts.
        receivedCents:
          (payments._sum.amountCents ?? 0) -
          (refunds._sum.amountCents ?? 0) +
          depositsReceivedCents -
          depositRefundsCents,
        refundedCents: (refunds._sum.amountCents ?? 0) + depositRefundsCents,
        depositsReceivedCents,
        clientCreditCents,
        outstandingCents: open.reduce((n, i) => n + i.totalCents - i.paidCents, 0),
        badDebtCents,
        overdueCents: aging.days1to30Cents + aging.days31to60Cents + aging.days61plusCents,
        expenseCents,
        generalExpenseCents: generalExpenses._sum.amountCents ?? 0,
        laborCostCents,
        materialCostCents,
        profitCents: revenueCents - expenseCents - laborCostCents - materialCostCents - badDebtCents,
      },
      jobs,
      invoiceAging: aging,
      badDebt,
      accountingBasis:
        'Issued invoice revenue and all-time recorded costs; company profit also subtracts written-off bad-debt balances. Recurring material costs use completed visit snapshots; this is not a rolling 30-day projection.',
    };
    if (costing) return { ...report, profitAlertBps: reportCompany.profitAlertBps, jobCostingHidden: false };
    const { laborCostCents: _labor, materialCostCents: _material, profitCents: _profit, ...totals } = report.totals;
    return { ...report, totals, jobs: [], jobCostingHidden: true };
  }
}
@Module({
  controllers: [
    OperationsController,
    ReportingController,
    CustomFieldsController,
    RevenueGoalsController,
    CatalogTransferController,
    JobCostingController,
    InsightsController,
    ActivityFeedController,
  ],
})
export class OperationsModule {}
