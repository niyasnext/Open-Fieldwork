import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { RequirePermission, requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { sameText } from '../common/same-text';
import {
  chemicalInput,
  chemicalUpdate,
  mixtureInput,
  mixtureUpdate,
  sortTreatments,
  trackingSettings,
  treatmentInput,
  treatmentsCsv,
  treatmentUpdate,
  TREATMENT_LIST_LIMIT,
  treatmentEmailInput,
  type TreatmentInput,
  type TreatmentSort,
} from './chemical-policy';

type Tx = Prisma.TransactionClient;
const treatmentInclude = {
  // The client's email fills the record email's recipient.
  client: { select: { id: true, name: true, email: true } },
  property: { select: { id: true, name: true, address: true } },
  job: { select: { id: true, number: true, title: true } },
  applicator: { select: { id: true, name: true } },
  items: {
    orderBy: { position: 'asc' },
    select: { id: true, chemicalId: true, name: true, registrationNo: true, concentration: true, position: true },
  },
} satisfies Prisma.ChemicalTreatmentInclude;
const sorts = new Set<TreatmentSort>(['date', 'client', 'applicator']);
const nameTaken = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * License numbers, the chemicals list and tank mixtures (administrators), and chemical
 * treatments recorded for clients (office staff with client edit rights). Field users have no access.
 * Contract: docs/features/chemical-tracking.md.
 */
@ApiTags('Chemical tracking')
@Controller()
export class ChemicalsController {
  constructor(private readonly db: PrismaService) {}

  @Get('chemical-tracking') async settings(@Req() req: AuthRequest) {
    office(req.actor);
    const companyId = req.actor.companyId;
    const [company, users, chemicals, mixtures] = await Promise.all([
      this.db.company.findUniqueOrThrow({
        where: { id: companyId },
        select: { chemicalTrackingEnabled: true, chemicalLicenseNo: true },
      }),
      this.db.user.findMany({
        where: { companyId },
        select: { id: true, name: true, role: true, active: true, chemicalLicenseNo: true },
        orderBy: [{ active: 'desc' }, { name: 'asc' }],
      }),
      this.db.chemical.findMany({
        where: { companyId },
        select: {
          id: true,
          name: true,
          registrationNo: true,
          defaultPest: true,
          active: true,
          _count: { select: { mixtureItems: true, treatmentItems: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.db.tankMixture.findMany({
        where: { companyId },
        select: {
          id: true,
          name: true,
          active: true,
          items: {
            orderBy: { position: 'asc' },
            select: { chemicalId: true, concentration: true, chemical: { select: { name: true, active: true } } },
          },
        },
        orderBy: { name: 'asc' },
      }),
    ]);
    return {
      enabled: company.chemicalTrackingEnabled,
      companyLicenseNo: company.chemicalLicenseNo,
      canManage: req.actor.role === 'ADMIN',
      applicators: users.map((user) => ({
        id: user.id,
        name: user.name,
        role: user.role,
        active: user.active,
        licenseNo: user.chemicalLicenseNo,
      })),
      chemicals: chemicals.map(({ _count, ...chemical }) => ({
        ...chemical,
        inUse: _count.mixtureItems + _count.treatmentItems > 0,
      })),
      mixtures: mixtures.map((mixture) => ({
        ...mixture,
        items: mixture.items.map((item) => ({
          chemicalId: item.chemicalId,
          concentration: item.concentration,
          name: item.chemical.name,
          active: item.chemical.active,
        })),
      })),
    };
  }

  /** Settings: turning tracking on or off, the company license number and each team member's applicator license. */
  @Put('chemical-tracking') saveSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(trackingSettings, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      const data: Prisma.CompanyUpdateInput = {};
      if (input.enabled !== undefined) data.chemicalTrackingEnabled = input.enabled;
      if (input.companyLicenseNo !== undefined) data.chemicalLicenseNo = input.companyLicenseNo;
      if (Object.keys(data).length) await tx.company.update({ where: { id: companyId }, data });
      const applicators = input.applicators ?? [];
      if (new Set(applicators.map((row) => row.userId)).size !== applicators.length)
        throw new BadRequestException('List each team member once');
      if (
        applicators.length &&
        (await tx.user.count({ where: { companyId, id: { in: applicators.map((row) => row.userId) } } })) !==
          applicators.length
      )
        throw new NotFoundException('Team member not found');
      for (const row of applicators)
        await tx.user.update({ where: { id: row.userId }, data: { chemicalLicenseNo: row.licenseNo ?? null } });
      await record(tx, req.actor, 'settings.chemical_tracking_updated', 'company', companyId, {
        enabled: input.enabled,
        companyLicense: input.companyLicenseNo !== undefined,
        applicatorLicenses: applicators.length,
      });
      return { saved: true };
    });
  }

  @Post('chemicals') createChemical(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(chemicalInput, body);
    return this.db
      .serial(async (tx) => {
        await this.uniqueName(tx, 'chemical', req.actor.companyId, input.name);
        const chemical = await tx.chemical.create({
          data: {
            companyId: req.actor.companyId,
            name: input.name,
            registrationNo: input.registrationNo ?? null,
            defaultPest: input.defaultPest ?? null,
          },
        });
        await record(tx, req.actor, 'chemical.created', 'chemical', chemical.id, { name: chemical.name });
        return chemical;
      })
      .catch(this.duplicate('chemical'));
  }

  @Patch('chemicals/:id') updateChemical(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(chemicalUpdate, body);
    return this.db
      .serial(async (tx) => {
        const chemical = await tx.chemical.findFirst({ where: { id, companyId: req.actor.companyId } });
        if (!chemical) throw new NotFoundException('Chemical not found');
        if (input.name !== undefined && input.name.toLowerCase() !== chemical.name.toLowerCase())
          await this.uniqueName(tx, 'chemical', req.actor.companyId, input.name);
        // Treatments keep the name and registration number they were recorded with.
        const updated = await tx.chemical.update({
          where: { id },
          data: {
            name: input.name,
            registrationNo: input.registrationNo,
            defaultPest: input.defaultPest,
            active: input.active,
          },
        });
        await record(tx, req.actor, 'chemical.updated', 'chemical', id, { fields: Object.keys(input) });
        return updated;
      })
      .catch(this.duplicate('chemical'));
  }

  /** A chemical used in a mixture or a treatment stays on record; deactivate it instead. */
  @Delete('chemicals/:id') deleteChemical(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const chemical = await tx.chemical.findFirst({
        where: { id, companyId: req.actor.companyId },
        select: { id: true, name: true, _count: { select: { mixtureItems: true, treatmentItems: true } } },
      });
      if (!chemical) throw new NotFoundException('Chemical not found');
      if (chemical._count.mixtureItems || chemical._count.treatmentItems)
        throw new ConflictException({
          code: 'CHEMICAL_IN_USE',
          message: `${chemical.name} is used in ${chemical._count.treatmentItems} treatment ${chemical._count.treatmentItems === 1 ? 'record' : 'records'} and ${chemical._count.mixtureItems} tank ${chemical._count.mixtureItems === 1 ? 'mixture' : 'mixtures'}, so it cannot be deleted. Deactivate it instead.`,
        });
      await tx.chemical.delete({ where: { id } });
      await record(tx, req.actor, 'chemical.deleted', 'chemical', id, { name: chemical.name });
      return { deleted: true };
    });
  }

  @Post('tank-mixtures') createMixture(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(mixtureInput, body);
    return this.db
      .serial(async (tx) => {
        await this.uniqueName(tx, 'mixture', req.actor.companyId, input.name);
        await this.activeChemicals(
          tx,
          req.actor.companyId,
          input.items.map((item) => item.chemicalId),
        );
        const mixture = await tx.tankMixture.create({
          data: {
            companyId: req.actor.companyId,
            name: input.name,
            items: {
              create: input.items.map((item, position) => ({
                companyId: req.actor.companyId,
                chemicalId: item.chemicalId,
                concentration: item.concentration ?? null,
                position,
              })),
            },
          },
          include: { items: true },
        });
        await record(tx, req.actor, 'tank_mixture.created', 'tank_mixture', mixture.id, {
          name: mixture.name,
          chemicals: input.items.length,
        });
        return mixture;
      })
      .catch(this.duplicate('mixture'));
  }

  @Patch('tank-mixtures/:id') updateMixture(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(mixtureUpdate, body);
    return this.db
      .serial(async (tx) => {
        const mixture = await tx.tankMixture.findFirst({
          where: { id, companyId: req.actor.companyId },
          include: { items: { select: { chemicalId: true } } },
        });
        if (!mixture) throw new NotFoundException('Tank mixture not found');
        if (input.name !== undefined && input.name.toLowerCase() !== mixture.name.toLowerCase())
          await this.uniqueName(tx, 'mixture', req.actor.companyId, input.name);
        if (input.items) {
          // Chemicals already in the mixture may stay after they are deactivated; new ones must be active.
          const kept = new Set(mixture.items.map((item) => item.chemicalId));
          await this.activeChemicals(
            tx,
            req.actor.companyId,
            input.items.map((item) => item.chemicalId).filter((chemicalId) => !kept.has(chemicalId)),
          );
          await this.ownChemicals(
            tx,
            req.actor.companyId,
            input.items.map((item) => item.chemicalId),
          );
          await tx.tankMixtureItem.deleteMany({ where: { mixtureId: id } });
          await tx.tankMixtureItem.createMany({
            data: input.items.map((item, position) => ({
              companyId: req.actor.companyId,
              mixtureId: id,
              chemicalId: item.chemicalId,
              concentration: item.concentration ?? null,
              position,
            })),
          });
        }
        const updated = await tx.tankMixture.update({
          where: { id },
          data: { name: input.name, active: input.active },
          include: { items: { orderBy: { position: 'asc' } } },
        });
        await record(tx, req.actor, 'tank_mixture.updated', 'tank_mixture', id, { fields: Object.keys(input) });
        return updated;
      })
      .catch(this.duplicate('mixture'));
  }

  /** A mixture only fills treatments; deleting it changes no treatment record. */
  @Delete('tank-mixtures/:id') deleteMixture(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const mixture = await tx.tankMixture.findFirst({
        where: { id, companyId: req.actor.companyId },
        select: { id: true, name: true },
      });
      if (!mixture) throw new NotFoundException('Tank mixture not found');
      await tx.tankMixture.delete({ where: { id } });
      await record(tx, req.actor, 'tank_mixture.deleted', 'tank_mixture', id, { name: mixture.name });
      return { deleted: true };
    });
  }

  @RequirePermission({ area: 'clients', level: 'VIEW' })
  @Get('chemical-treatments')
  async list(
    @Req() req: AuthRequest,
    @Query('sort') sort?: string,
    @Query('clientId') clientId?: string,
    @Query('jobId') jobId?: string,
    @Query('propertyId') propertyId?: string,
  ) {
    office(req.actor);
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: req.actor.companyId },
      select: { chemicalTrackingEnabled: true },
    });
    // Treatments: a property's treatments too.
    const rows = await this.rows(req.actor.companyId, this.sortOf(sort), clientId, jobId, propertyId);
    return { enabled: company.chemicalTrackingEnabled, total: rows.length, items: rows };
  }

  /** Download: every treatment that is not removed, in the chosen order. */
  @RequirePermission({ area: 'clients', level: 'VIEW' })
  @Get('chemical-treatments/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="chemical-treatments.csv"')
  async export(@Req() req: AuthRequest, @Query('sort') sort?: string) {
    office(req.actor);
    const rows = await this.rows(req.actor.companyId, this.sortOf(sort));
    await record(this.db, req.actor, 'chemical_treatment.exported', 'company', req.actor.companyId, {
      rows: rows.length,
    });
    return treatmentsCsv(rows);
  }

  @RequirePermission({ area: 'clients', level: 'VIEW' })
  @Get('chemical-treatments/:id')
  async detail(@Req() req: AuthRequest, @Param('id') id: string) {
    office(req.actor);
    const treatment = await this.db.chemicalTreatment.findFirst({
      where: { id, companyId: req.actor.companyId, deletedAt: null },
      include: treatmentInclude,
    });
    if (!treatment) throw new NotFoundException('Chemical treatment not found');
    return {
      ...treatment,
      recordedBy:
        (await this.names(req.actor.companyId, [treatment.recordedById])).get(treatment.recordedById) ??
        'Former team member',
    };
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post('chemical-treatments')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(treatmentInput, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      const company = await tx.company.findUniqueOrThrow({
        where: { id: companyId },
        select: { chemicalTrackingEnabled: true, chemicalLicenseNo: true },
      });
      if (!company.chemicalTrackingEnabled)
        throw new ConflictException({
          code: 'CHEMICAL_TRACKING_OFF',
          message: 'Chemical tracking is off. An administrator can turn it on in settings.',
        });
      const client = await tx.client.findFirst({
        where: { id: input.clientId, companyId },
        select: { id: true, name: true },
      });
      if (!client) throw new NotFoundException('Client not found');
      const checked = await this.checkTreatment(tx, companyId, client.id, input);
      const treatment = await tx.chemicalTreatment.create({
        data: {
          companyId,
          clientId: client.id,
          ...this.fields(input),
          applicatorLicenseNo: checked.applicatorLicenseNo,
          companyLicenseNo: company.chemicalLicenseNo,
          recordedById: req.actor.id,
          items: { create: checked.items.map((item) => ({ ...item, companyId })) },
        },
        include: treatmentInclude,
      });
      await record(tx, req.actor, 'chemical_treatment.recorded', 'chemical_treatment', treatment.id, {
        clientId: client.id,
        jobId: treatment.jobId,
        appliedOn: treatment.appliedOn,
        chemicals: checked.items.length,
      });
      return treatment;
    });
  }

  /** An edit restates the treatment for the same client; the company license and kept chemicals stay as recorded. */
  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Patch('chemical-treatments/:id')
  update(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(treatmentUpdate, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      const existing = await tx.chemicalTreatment.findFirst({
        where: { id, companyId, deletedAt: null },
        include: { items: { orderBy: { position: 'asc' } } },
      });
      if (!existing) throw new NotFoundException('Chemical treatment not found');
      const checked = await this.checkTreatment(tx, companyId, existing.clientId, input, existing);
      const applicatorLicenseNo =
        input.applicatorId === existing.applicatorId ? existing.applicatorLicenseNo : checked.applicatorLicenseNo;
      await tx.chemicalTreatmentItem.deleteMany({ where: { treatmentId: id } });
      const treatment = await tx.chemicalTreatment.update({
        where: { id },
        data: {
          ...this.fields(input),
          applicatorLicenseNo,
          items: { create: checked.items.map((item) => ({ ...item, companyId })) },
        },
        include: treatmentInclude,
      });
      const changed = (Object.keys(this.fields(input)) as (keyof ReturnType<ChemicalsController['fields']>)[]).filter(
        (key) => (existing as Record<string, unknown>)[key] !== treatment[key],
      );
      await record(tx, req.actor, 'chemical_treatment.updated', 'chemical_treatment', id, {
        fields: changed,
        chemicals: checked.items.length,
      });
      return treatment;
    });
  }

  /**
   * The record emailed to the client or another address, opening with the company's template, or with the message
   * changed for this email. Office users who may view clients and send client communications. Local Mailpit only; a
   * treatment removed before sending is not sent.
   */
  @RequirePermission({ area: 'clients', level: 'VIEW' })
  @Post('chemical-treatments/:id/email')
  email(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    office(req.actor);
    requirePermission(req.actor, { switch: 'clientCommunications' });
    const input = parse(treatmentEmailInput, body);
    return this.db.serial(async (tx) => {
      const treatment = await tx.chemicalTreatment.findFirst({
        where: { id, companyId: req.actor.companyId, deletedAt: null },
        select: { id: true, clientId: true },
      });
      if (!treatment) throw new NotFoundException('Chemical treatment not found');
      const event = await tx.outboxEvent.create({
        data: {
          companyId: req.actor.companyId,
          type: 'chemical_treatment.email_requested',
          payload: {
            treatmentId: id,
            senderId: req.actor.id,
            recipient: input.recipient,
            ...(input.message ? { message: input.message } : {}),
          },
        },
      });
      await record(tx, req.actor, 'chemical_treatment.emailed', 'chemical_treatment', id, {
        clientId: treatment.clientId,
        recipient: input.recipient,
        outboxId: event.id,
        messageChanged: !!input.message,
      });
      return { outboxId: event.id, delivery: 'QUEUED' };
    });
  }

  /** Removal is kept on record and cannot be undone. */
  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Delete('chemical-treatments/:id')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const treatment = await tx.chemicalTreatment.findFirst({
        where: { id, companyId: req.actor.companyId, deletedAt: null },
        select: { id: true, clientId: true, appliedOn: true },
      });
      if (!treatment) throw new NotFoundException('Chemical treatment not found');
      await tx.chemicalTreatment.update({ where: { id }, data: { deletedAt: new Date(), deletedById: req.actor.id } });
      await record(tx, req.actor, 'chemical_treatment.removed', 'chemical_treatment', id, {
        clientId: treatment.clientId,
        appliedOn: treatment.appliedOn,
      });
      return { removed: true };
    });
  }

  private fields(input: TreatmentInput) {
    return {
      propertyId: input.propertyId,
      jobId: input.jobId,
      applicatorId: input.applicatorId,
      appliedOn: input.appliedOn,
      startTime: input.startTime,
      endTime: input.endTime,
      targetedPest: input.targetedPest ?? null,
      totalApplied: input.totalApplied ?? null,
      units: input.units ?? null,
      applicationArea: input.applicationArea ?? null,
      applicationRate: input.applicationRate ?? null,
      windDirection: input.windDirection ?? null,
      windVelocity: input.windVelocity ?? null,
      temperature: input.temperature ?? null,
      apparatusInfo: input.apparatusInfo ?? null,
      notes: input.notes ?? null,
    };
  }

  /**
   * The address, job and applicator belong to the client and company, and chemicals come from the list. New choices
   * must be active; an edit may keep an applicator or chemicals that have since been deactivated.
   */
  private async checkTreatment(
    tx: Tx,
    companyId: string,
    clientId: string,
    input: TreatmentInput,
    existing?: {
      applicatorId: string | null;
      items: { chemicalId: string | null; name: string; registrationNo: string | null }[];
    },
  ) {
    const existingItems = existing?.items ?? [];
    const kept = new Set(existingItems.flatMap((item) => (item.chemicalId ? [item.chemicalId] : [])));
    if (input.propertyId) {
      if (
        !(await tx.property.findFirst({ where: { id: input.propertyId, companyId, clientId }, select: { id: true } }))
      )
        throw new BadRequestException("Choose one of the client's properties as the service address");
    } else if (await tx.property.count({ where: { companyId, clientId } }))
      throw new BadRequestException('Choose the service address');
    if (
      input.jobId &&
      !(await tx.job.findFirst({ where: { id: input.jobId, companyId, clientId }, select: { id: true } }))
    )
      throw new BadRequestException("Choose one of the client's jobs");
    let applicatorLicenseNo: string | null = null;
    if (input.applicatorId) {
      const applicator = await tx.user.findFirst({
        where: { id: input.applicatorId, companyId },
        select: { active: true, chemicalLicenseNo: true },
      });
      if (!applicator) throw new BadRequestException('Choose a team member as the applicator');
      if (!applicator.active && input.applicatorId !== existing?.applicatorId)
        throw new BadRequestException('The applicator is no longer active');
      applicatorLicenseNo = applicator.chemicalLicenseNo;
    }
    const ids = input.items.map((item) => item.chemicalId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('List each chemical once');
    const chemicals = new Map(
      (
        await tx.chemical.findMany({
          where: { companyId, id: { in: ids } },
          select: { id: true, name: true, registrationNo: true, active: true },
        })
      ).map((chemical) => [chemical.id, chemical]),
    );
    const recorded = new Map(
      existingItems.flatMap((item) => (item.chemicalId ? [[item.chemicalId, item] as const] : [])),
    );
    const items = input.items.map((item, position) => {
      const chemical = chemicals.get(item.chemicalId);
      if (!chemical) throw new BadRequestException('Choose chemicals from your chemicals list');
      if (!chemical.active && !kept.has(chemical.id))
        throw new BadRequestException(`${chemical.name} is no longer active`);
      // A chemical kept from the recorded treatment keeps the name and registration number it was recorded with.
      const snapshot = recorded.get(chemical.id) ?? chemical;
      return {
        chemicalId: chemical.id,
        name: snapshot.name,
        registrationNo: snapshot.registrationNo,
        concentration: item.concentration ?? null,
        position,
      };
    });
    return { applicatorLicenseNo, items };
  }

  private async rows(companyId: string, sort: TreatmentSort, clientId?: string, jobId?: string, propertyId?: string) {
    const rows = await this.db.chemicalTreatment.findMany({
      where: {
        companyId,
        deletedAt: null,
        ...(clientId ? { clientId } : {}),
        ...(jobId ? { jobId } : {}),
        ...(propertyId ? { propertyId } : {}),
      },
      include: treatmentInclude,
      orderBy: [{ appliedOn: 'desc' }, { createdAt: 'desc' }],
      take: TREATMENT_LIST_LIMIT,
    });
    const names = await this.names(
      companyId,
      rows.map((row) => row.recordedById),
    );
    return sortTreatments(
      rows.map((row) => ({ ...row, recordedBy: names.get(row.recordedById) ?? 'Former team member' })),
      sort,
    );
  }
  private async names(companyId: string, ids: string[]) {
    return new Map(
      (
        await this.db.user.findMany({
          where: { companyId, id: { in: [...new Set(ids)] } },
          select: { id: true, name: true },
        })
      ).map((user) => [user.id, user.name]),
    );
  }
  private sortOf(sort?: string): TreatmentSort {
    if (sort === undefined || sort === '') return 'date';
    if (!sorts.has(sort as TreatmentSort)) throw new BadRequestException('Sort by date, client or applicator');
    return sort as TreatmentSort;
  }
  private async uniqueName(tx: Tx, kind: 'chemical' | 'mixture', companyId: string, name: string) {
    const where = { companyId, name: sameText(name) };
    const taken =
      kind === 'chemical'
        ? await tx.chemical.findFirst({ where, select: { name: true } })
        : await tx.tankMixture.findFirst({ where, select: { name: true } });
    if (taken)
      throw new ConflictException({
        code: kind === 'chemical' ? 'CHEMICAL_NAME_TAKEN' : 'MIXTURE_NAME_TAKEN',
        message: `${taken.name} is already on your ${kind === 'chemical' ? 'chemicals list' : 'tank mixtures'}; names are not case-sensitive`,
      });
  }
  private async activeChemicals(tx: Tx, companyId: string, ids: string[]) {
    if (!ids.length) return;
    if ((await tx.chemical.count({ where: { companyId, active: true, id: { in: ids } } })) !== new Set(ids).size)
      throw new BadRequestException('Choose active chemicals from your chemicals list');
  }
  private async ownChemicals(tx: Tx, companyId: string, ids: string[]) {
    if ((await tx.chemical.count({ where: { companyId, id: { in: ids } } })) !== new Set(ids).size)
      throw new BadRequestException('Choose chemicals from your chemicals list');
  }
  /** Two saves racing for the same name: the case-insensitive unique index decides. */
  private duplicate(kind: 'chemical' | 'mixture') {
    return (error: unknown) => {
      if (nameTaken(error))
        throw new ConflictException({
          code: kind === 'chemical' ? 'CHEMICAL_NAME_TAKEN' : 'MIXTURE_NAME_TAKEN',
          message: `That ${kind === 'chemical' ? 'chemical' : 'tank mixture'} name is already used`,
        });
      throw error;
    };
  }
}

@Module({ controllers: [ChemicalsController] })
export class ChemicalsModule {}
