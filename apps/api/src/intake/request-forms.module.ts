import { legalLinks } from '../legal/legal-documents';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpException,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { clientAddress } from '../common/client-address';
import { z } from 'zod';
import { AuthRequest, Public } from '../auth/auth.module';
import { attachNewAssessmentChecklists } from '../checklists/checklist-hooks';
import { admin } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse, safeRecord } from '../common/validation';
import { validLocalDate } from '../time/time-policy';
import { bookingContext, slotsFor } from './booking-availability';
import {
  availabilityDays,
  bookingChoice,
  bookingLabel,
  chooseMember,
  inServiceArea,
  MAX_BOOKING_MINUTES,
  pickedServices,
  readHours,
  weekdayOf,
} from './booking-policy';
import { createBookedJob } from './booked-job';
import { BrandingService } from '../documents/branding.service';
import { DocumentsModule } from '../documents/documents.module';
import { hasTracking, trackedLeadSource, trackingInput, utmFields } from './link-tracking';
import {
  checkAnswers,
  contactErrors,
  contactInput,
  contactNameParts,
  formInput,
  starterSections,
  type Answer,
  type FormInput,
  type Section,
} from './request-form-policy';
import { RequestFormImagesService } from './request-form-images';
import { StorageModule } from '../storage/storage.module';
import { setBounded } from '../common/bounded-map';

type Tx = Prisma.TransactionClient;
const slug = () =>
  randomBytes(12)
    .toString('base64url')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 16)
    .padEnd(16, '0');
const serviceSelect = {
  id: true,
  productId: true,
  name: true,
  description: true,
  minutes: true,
  unitPriceCents: true,
  unitCostCents: true,
  taxable: true,
  allowQuantity: true,
  minQuantity: true,
  maxQuantity: true,
} as const;
const formSelect = {
  id: true,
  slug: true,
  title: true,
  description: true,
  sections: true,
  pages: true,
  active: true,
  isDefault: true,
  confirmationTitle: true,
  confirmationMessage: true,
  confirmationUrl: true,
  serviceAreaOnly: true,
  bookingKind: true,
  bookingMinutes: true,
  bookingInterval: true,
  bookingEarliestDays: true,
  bookingBuffer: true,
  bookingApproval: true,
  bookable: { select: { userId: true } },
  services: { select: serviceSelect, orderBy: { position: 'asc' } },
  createdAt: true,
  updatedAt: true,
} as const;
type FormRow = Prisma.RequestFormGetPayload<{ select: typeof formSelect }>;
/** The booking columns read as one `booking` object, null for a request form. */
const formView = ({
  bookingKind,
  bookingMinutes,
  bookingInterval,
  bookingEarliestDays,
  bookingBuffer,
  bookingApproval,
  bookable,
  services,
  ...form
}: FormRow) => ({
  ...form,
  booking: !bookingKind
    ? null
    : {
        kind: bookingKind,
        interval: bookingInterval,
        earliestDays: bookingEarliestDays,
        buffer: bookingBuffer,
        memberIds: bookable.map((row) => row.userId).sort(),
        ...(bookingKind === 'JOB' ? { services } : { minutes: bookingMinutes, approval: bookingApproval }),
      },
});
const submission = z
  .object({
    contact: contactInput,
    consent: z.boolean(),
    answers: safeRecord(z.string().max(24), z.unknown()).refine(
      (value) => Object.keys(value).length <= 300,
      'Too many answers',
    ),
    idempotencyKey: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase()),
    /** The local date and time picked on a booking form. */
    booking: bookingChoice.optional(),
    /** The UTM tags of the link the form was opened from. */
    tracking: trackingInput.optional(),
    /** A hidden field people leave empty; anything in it marks an automated submission. */
    website: z.string().max(500).optional(),
  })
  .strict();
const availabilityQuery = z
  .object({
    from: z.string().refine(validLocalDate, 'Use a YYYY-MM-DD date').optional(),
    days: z.coerce.number().int().min(1).max(14).optional(),
    minutes: z.coerce
      .number()
      .int()
      .min(15)
      .max(MAX_BOOKING_MINUTES)
      .refine((value) => value % 15 === 0, 'Use whole quarter hours')
      .optional(),
  })
  .strict();
const areaQuestion = z.object({ postalCode: z.string().trim().max(20) }).strict();
// Image uploads per sender and form (ten images, with room to retry), and their completions.
const WINDOW_MS = 10 * 60_000,
  PER_WINDOW = 10,
  LOOKUPS_PER_WINDOW = 120,
  IMAGES_PER_WINDOW = 30;

/** Administrators build, publish, set the default and delete request forms. Contract: docs/features/request-forms.md. */
@ApiTags('Request forms')
@Controller('request-forms')
export class RequestFormsController {
  constructor(private readonly db: PrismaService) {}

  @Get() async list(@Req() req: AuthRequest) {
    admin(req.actor);
    const forms = await this.db.requestForm.findMany({
      where: { companyId: req.actor.companyId },
      select: { ...formSelect, _count: { select: { requests: true } } },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return {
      forms: forms.map(({ _count, ...form }) => ({ ...formView(form), requestCount: _count.requests })),
      starter: starterSections(),
    };
  }

  @Get(':id') async detail(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    const form = await this.db.requestForm.findFirst({
      where: { id, companyId: req.actor.companyId },
      select: formSelect,
    });
    if (!form) throw new NotFoundException('Request form not found');
    return formView(form);
  }

  @Post() create(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(formInput, body);
    return this.db.serial(async (tx) => {
      await this.checkSettings(tx, req.actor.companyId, input);
      await this.clearDefault(tx, req.actor.companyId, input, null);
      const form = await tx.requestForm.create({
        data: {
          companyId: req.actor.companyId,
          slug: slug(),
          ...this.data(input),
          bookable: {
            create: (input.booking?.memberIds ?? []).map((userId) => ({ companyId: req.actor.companyId, userId })),
          },
          services: { create: this.services(req.actor.companyId, input) },
          createdById: req.actor.id,
        },
        select: formSelect,
      });
      await record(tx, req.actor, 'request_form.created', 'request_form', form.id, this.summary(form));
      return formView(form);
    });
  }

  @Patch(':id') update(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(formInput, body);
    return this.db.serial(async (tx) => {
      if (!(await tx.requestForm.findFirst({ where: { id, companyId: req.actor.companyId }, select: { id: true } })))
        throw new NotFoundException('Request form not found');
      await this.checkSettings(tx, req.actor.companyId, input);
      await this.clearDefault(tx, req.actor.companyId, input, id);
      const form = await tx.requestForm.update({
        where: { id },
        data: {
          ...this.data(input),
          bookable: {
            deleteMany: {},
            create: (input.booking?.memberIds ?? []).map((userId) => ({ companyId: req.actor.companyId, userId })),
          },
          services: { deleteMany: {}, create: this.services(req.actor.companyId, input) },
        },
        select: formSelect,
      });
      await record(tx, req.actor, 'request_form.updated', 'request_form', id, this.summary(form));
      return formView(form);
    });
  }

  /** Deleting a form takes its link down; requests it created keep their answers and bookings. */
  @Delete(':id') remove(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const form = await tx.requestForm.findFirst({
        where: { id, companyId: req.actor.companyId },
        select: { id: true, title: true },
      });
      if (!form) throw new NotFoundException('Request form not found');
      await tx.requestForm.delete({ where: { id } });
      await record(tx, req.actor, 'request_form.deleted', 'request_form', id, { title: form.title });
      return { deleted: true };
    });
  }

  private data(input: FormInput) {
    const booking = input.booking;
    return {
      title: input.title,
      description: input.description,
      sections: input.sections as unknown as Prisma.InputJsonArray,
      pages: input.pages,
      active: input.active,
      isDefault: input.isDefault,
      confirmationTitle: input.confirmationTitle,
      confirmationMessage: input.confirmationMessage,
      confirmationUrl: input.confirmationUrl,
      serviceAreaOnly: input.serviceAreaOnly,
      bookingKind: booking?.kind ?? null,
      bookingMinutes: booking?.kind === 'ASSESSMENT' ? booking.minutes : null,
      bookingInterval: booking?.interval ?? null,
      bookingEarliestDays: booking?.earliestDays ?? null,
      bookingBuffer: booking?.buffer ?? null,
      bookingApproval: booking?.kind === 'ASSESSMENT' ? booking.approval : false,
    };
  }
  /** A job booking form's services in the order given (copies; the catalog link is kept for reference). */
  private services(companyId: string, input: FormInput) {
    return input.booking?.kind === 'JOB'
      ? input.booking.services.map((service, position) => ({ companyId, ...service, position }))
      : [];
  }
  private summary(form: FormRow) {
    return {
      title: form.title,
      active: form.active,
      isDefault: form.isDefault,
      serviceAreaOnly: form.serviceAreaOnly,
      booking: form.bookingKind,
      approval: form.bookingApproval,
      members: form.bookable.length,
      services: form.services.length,
    };
  }
  /**
   * A booking form needs open business hours and active members of the company, and its services' catalog
   * items must be the company's; an area-only form needs an area.
   */
  private async checkSettings(tx: Tx, companyId: string, input: FormInput) {
    if (!input.serviceAreaOnly && !input.booking) return;
    const company = await tx.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { businessHours: true, serviceAreaCodes: true },
    });
    if (input.serviceAreaOnly && !company.serviceAreaCodes.length)
      throw new ConflictException({
        code: 'SERVICE_AREA_MISSING',
        message: 'Add your service area under Requests and bookings before limiting a form to it',
      });
    if (!input.booking) return;
    if (!readHours(company.businessHours))
      throw new ConflictException({
        code: 'BUSINESS_HOURS_MISSING',
        message: 'Set your business hours in Company settings before taking bookings',
      });
    const active = await tx.user.count({ where: { companyId, active: true, id: { in: input.booking.memberIds } } });
    if (active !== input.booking.memberIds.length)
      throw new BadRequestException('Choose active team members of your company');
    if (input.booking.kind !== 'JOB') return;
    const linked = input.booking.services
      .map((service) => service.productId)
      .filter((value): value is string => !!value);
    if (linked.length && (await tx.product.count({ where: { companyId, id: { in: linked } } })) !== linked.length)
      throw new BadRequestException('Choose services from your products and services');
  }
  /** One default form at a time. */
  private async clearDefault(tx: Tx, companyId: string, input: FormInput, except: string | null) {
    if (input.isDefault)
      await tx.requestForm.updateMany({
        where: { companyId, isDefault: true, ...(except ? { NOT: { id: except } } : {}) },
        data: { isDefault: false },
      });
  }
}

const publishedSelect = {
  id: true,
  companyId: true,
  slug: true,
  title: true,
  description: true,
  pages: true,
  sections: true,
  confirmationTitle: true,
  confirmationMessage: true,
  confirmationUrl: true,
  serviceAreaOnly: true,
  bookingKind: true,
  bookingMinutes: true,
  bookingInterval: true,
  bookingEarliestDays: true,
  bookingBuffer: true,
  bookingApproval: true,
  services: { select: serviceSelect, orderBy: { position: 'asc' } },
  company: { select: { name: true, serviceAreaCodes: true, currency: true, brandColor: true, logoId: true } },
} as const;
type Published = Prisma.RequestFormGetPayload<{ select: typeof publishedSelect }>;

/**
 * The published form at its link and anonymous submissions. A submission matches an existing client by email
 * or creates a lead, adds the service address, and creates a request with the answers and the consent choice.
 * A booking form offers times and books an assessment; an area-only form takes postal codes in the
 * company service area only.
 */
@Public()
@ApiTags('Request forms')
@Controller('public/request-forms')
export class PublicRequestFormsController {
  private readonly recent = new Map<string, number[]>();
  constructor(
    private readonly db: PrismaService,
    private readonly branding: BrandingService,
    private readonly images: RequestFormImagesService,
  ) {}

  /** An upload address and one-time token for an image question's file. */
  @Post(':slug/images')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Start uploading an image for an image question (PNG or JPEG, at most 10 MB): a five-minute upload address and a token',
  })
  async beginImage(@Param('slug') value: string, @Body() body: unknown, @Req() req: Request) {
    const form = await this.published(value);
    this.limit(`img:${this.sender(req)}:${form.id}`, IMAGES_PER_WINDOW);
    return this.images.begin(form, body);
  }
  @Post(':slug/images/:id/complete')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Finish an image upload with its token: the bytes are checked and a sealed copy kept' })
  async completeImage(
    @Param('slug') value: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: Request,
  ) {
    const form = await this.published(value);
    this.limit(`img-done:${this.sender(req)}:${form.id}`, IMAGES_PER_WINDOW);
    return this.images.complete(form, id, body);
  }

  @Get(':slug')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'A published request form: its sections and questions after the built-in contact section, and its booking step',
  })
  async form(@Param('slug') value: string) {
    const form = await this.published(value);
    const leadSources = this.asksLeadSource(form.sections as unknown as Section[])
      ? await this.db.leadSource.findMany({
          where: { companyId: form.companyId, active: true },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        })
      : [];
    const context = form.bookingKind ? await bookingContext(this.db, form, new Date()) : null;
    const booking = form.bookingKind
      ? {
          kind: form.bookingKind,
          minutes: form.bookingMinutes,
          approval: form.bookingApproval,
          available: !!context,
          ...(context
            ? {
                timeZone: context.timeZone,
                earliest: context.earliest,
                last: context.last,
                openDays: Object.entries(context.hours)
                  .filter(([, day]) => day)
                  .map(([day]) => day),
              }
            : {}),
          // Clients see each service's description, estimated price and duration; costs stay private.
          ...(form.bookingKind === 'JOB'
            ? {
                currency: form.company.currency,
                services: form.services.map(({ productId: _, unitCostCents: __, taxable: ___, ...service }) => service),
              }
            : {}),
        }
      : null;
    // Links to the documents in effect.
    const legal = await legalLinks(this.db, form.companyId);
    return {
      slug: form.slug,
      title: form.title,
      description: form.description,
      pages: form.pages,
      sections: form.sections,
      company: { name: form.company.name, logo: !!form.company.logoId, brandColor: form.company.brandColor },
      leadSources,
      serviceAreaOnly: form.serviceAreaOnly,
      booking,
      legal,
    };
  }

  /** The company logo for a published form's header (404 without one). */
  @Get(':slug/logo')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('image/png', 'image/jpeg')
  @ApiOperation({ summary: 'The company logo shown on a published request or booking form' })
  async logo(@Param('slug') value: string) {
    const form = await this.published(value);
    const logo = await this.branding.currentLogo(form.companyId);
    if (!logo) throw new NotFoundException('No logo');
    return new StreamableFile(logo.bytes, { type: logo.contentType, disposition: 'inline', length: logo.bytes.length });
  }

  @Get(':slug/availability')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'The times a booking form offers, by local day (up to 14 days from `from`)' })
  async availability(@Param('slug') value: string, @Query() query: unknown, @Req() req: Request) {
    const form = await this.published(value);
    const input = parse(availabilityQuery, query);
    if (!form.bookingKind) throw new NotFoundException('This form does not take bookings');
    // A job booking's length comes from the services the client is choosing.
    if (form.bookingKind === 'JOB' && !input.minutes)
      throw new BadRequestException('Choose services first: give their total length in minutes');
    this.limit(`look:${this.sender(req)}:${form.id}`, LOOKUPS_PER_WINDOW);
    const context = await bookingContext(
      this.db,
      form,
      new Date(),
      form.bookingKind === 'JOB' ? input.minutes : undefined,
    );
    if (!context) return { timeZone: null, days: [] };
    const dates = availabilityDays(
      input.from && input.from > context.earliest ? input.from : context.earliest,
      input.days ?? 7,
      context.earliest,
      context.last,
    );
    const days = await slotsFor(this.db, form, context, dates);
    return {
      timeZone: context.timeZone,
      earliest: context.earliest,
      last: context.last,
      days: days.map(({ date, slots }) => ({ date, weekday: weekdayOf(date), times: slots.map((slot) => slot.time) })),
    };
  }

  @Post(':slug/service-area')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Whether a postal code is in the company service area (forms that accept only clients there)',
  })
  async serviceArea(@Param('slug') value: string, @Body() body: unknown, @Req() req: Request) {
    const form = await this.published(value);
    const input = parse(areaQuestion, body);
    this.limit(`look:${this.sender(req)}:${form.id}`, LOOKUPS_PER_WINDOW);
    return { inArea: !form.serviceAreaOnly || inServiceArea(form.company.serviceAreaCodes, input.postalCode) };
  }

  @Post(':slug/submissions')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Submit a request through a published form, booking an assessment on a booking form (no account; local notification only)',
  })
  async submit(@Param('slug') value: string, @Body() body: unknown, @Req() req: Request) {
    const form = await this.published(value);
    const input = parse(submission, body);
    this.limit(`${this.sender(req)}:${form.id}`, PER_WINDOW);
    const confirmation = this.confirmation(form, null);
    // An automated submission (the hidden field filled) gets the same answer and creates nothing.
    if (input.website?.trim()) return confirmation;
    const contactProblems = contactErrors(input.contact);
    if (form.serviceAreaOnly && !contactProblems.address) {
      if (!input.contact.postalCode) contactProblems.postalCode = 'Enter the postal code of the service address';
      else if (!inServiceArea(form.company.serviceAreaCodes, input.contact.postalCode))
        contactProblems.postalCode = `${form.company.name} does not take online requests in this area. Contact them by phone or email instead.`;
    }
    const leadSources = this.asksLeadSource(form.sections as unknown as Section[])
      ? await this.db.leadSource.findMany({
          where: { companyId: form.companyId, active: true },
          select: { id: true, name: true },
        })
      : [];
    const checked = checkAnswers(form.sections as unknown as Section[], input.answers, leadSources);
    // A job booking names its services and quantities; the API prices and times them from the form.
    const picked =
      form.bookingKind === 'JOB' && input.booking ? pickedServices(form.services, input.booking.services ?? []) : null;
    const bookingProblem =
      form.bookingKind && !input.booking
        ? 'Choose a date and time'
        : !form.bookingKind && input.booking
          ? 'This form does not take bookings'
          : form.bookingKind === 'ASSESSMENT' && input.booking?.services
            ? 'This form books an assessment, not services'
            : picked && 'problem' in picked
              ? picked.problem
              : null;
    if (Object.keys(contactProblems).length || Object.keys(checked.errors).length || bookingProblem)
      throw new BadRequestException({
        message: 'Check the highlighted answers',
        contact: contactProblems,
        answers: checked.errors,
        ...(bookingProblem ? { booking: bookingProblem } : {}),
      });
    const services = picked && !('problem' in picked) ? picked : null;
    return this.db.serial(
      async (tx) => {
        const repeat = await tx.serviceRequest.findFirst({
          where: { companyId: form.companyId, formId: form.id, submissionKey: input.idempotencyKey },
          select: { id: true },
        });
        if (repeat) return this.confirmation(form, await this.bookedTime(tx, form.companyId, repeat.id));
        // The images named are sealed uploads of this form and question, with their tokens; the snapshot
        // keeps their file names.
        const pictures = await this.images.check(tx, form, checked.images);
        if (Object.keys(pictures.errors).length)
          throw new BadRequestException({
            message: 'Check the highlighted answers',
            contact: {},
            answers: pictures.errors,
          });
        for (const answer of checked.snapshot as Answer[])
          if (answer.type === 'IMAGE' && typeof answer.value === 'object' && 'images' in answer.value)
            answer.value = {
              images: answer.value.images.map((image) => ({
                id: image.id,
                fileName: pictures.names.get(image.id) ?? '',
              })),
            };
        const now = new Date();
        // The picked time is checked again here, so two clients never take the same member's time.
        const booking =
          form.bookingKind && input.booking
            ? await this.reserve(tx, form, input.booking, now, services?.minutes)
            : null;
        const contact = input.contact;
        const email = contact.email.toLowerCase();
        let client = email
          ? await tx.client.findFirst({
              where: { companyId: form.companyId, email: { equals: email, mode: 'insensitive' } },
              select: { id: true, archived: true },
              orderBy: [{ archived: 'asc' }, { createdAt: 'asc' }],
            })
          : null;
        const isNew = !client;
        if (client?.archived) {
          await tx.client.update({ where: { id: client.id }, data: { archived: false, archivedAt: null } });
          await record(tx, { id: null, companyId: form.companyId }, 'client.reactivated', 'client', client.id, {
            origin: 'ONLINE_FORM',
            formId: form.id,
          });
        }
        // A link's utm_source fills a new client's lead source unless the form's own lead source question was answered.
        const fromLink =
          !client && !checked.leadSourceId && input.tracking?.source
            ? await trackedLeadSource(tx, form.companyId, input.tracking.source)
            : null;
        if (!client)
          client = await tx.client.create({
            data: {
              companyId: form.companyId,
              ...contactNameParts(contact),
              email: email || null,
              phone: contact.phone || null,
              leadSourceId: checked.leadSourceId ?? fromLink?.leadSourceId ?? null,
              ...(hasTracking(input.tracking) ? utmFields(input.tracking) : {}),
            },
            select: { id: true, archived: true },
          });
        const sameAddress = await tx.property.findFirst({
          where: {
            companyId: form.companyId,
            clientId: client.id,
            address: { equals: contact.address, mode: 'insensitive' },
            ...(contact.postalCode ? { postalCode: { equals: contact.postalCode, mode: 'insensitive' } } : {}),
          },
          select: { id: true },
        });
        const property =
          sameAddress ??
          (await tx.property.create({
            data: {
              companyId: form.companyId,
              clientId: client.id,
              name: 'Service address',
              address: contact.address,
              city: contact.city || null,
              postalCode: contact.postalCode || null,
            },
            select: { id: true },
          }));
        const request = await tx.serviceRequest.create({
          data: {
            companyId: form.companyId,
            clientId: client.id,
            propertyId: property.id,
            title: form.title,
            fromPortal: false,
            formId: form.id,
            answers: checked.snapshot as unknown as Prisma.InputJsonArray,
            consentGiven: input.consent,
            submissionKey: input.idempotencyKey,
            ...(booking ? { bookedAt: now } : {}),
          },
          select: { id: true },
        });
        await this.images.claim(tx, form, request.id, checked.images);
        const pending = form.bookingKind === 'ASSESSMENT' && form.bookingApproval;
        let booked: Prisma.InputJsonObject = {};
        if (booking && services) {
          // The request is converted straight into a one-off job with one visit at the booked time.
          const { job, visit } = await createBookedJob(tx, {
            companyId: form.companyId,
            clientId: client.id,
            propertyId: property.id,
            formTitle: form.title,
            now,
            lines: services.lines,
            startAt: booking.startAt,
            endAt: booking.endAt,
            userId: booking.userId,
          });
          await tx.serviceRequest.update({
            where: { id: request.id },
            data: { status: 'CONVERTED', convertedJobId: job.id },
          });
          booked = {
            kind: 'JOB',
            jobId: job.id,
            jobNumber: job.number,
            visitId: visit.id,
            services: services.lines.map((line) => ({ name: line.name, quantity: line.quantity })),
          };
        } else if (booking) {
          // A request starts as new; the booked assessment moves it on and, with approval on, holds the time.
          const assessment = await tx.requestAssessment.create({
            data: {
              companyId: form.companyId,
              requestId: request.id,
              startAt: booking.startAt,
              endAt: booking.endAt,
              anytime: false,
              assignments: { create: [{ userId: booking.userId }] },
            },
            select: { id: true },
          });
          await attachNewAssessmentChecklists(tx, { id: null, companyId: form.companyId }, assessment.id);
          await tx.serviceRequest.update({
            where: { id: request.id },
            data: { status: 'ASSESSMENT', approvalPending: pending },
          });
          booked = { kind: 'ASSESSMENT', assessmentId: assessment.id, approvalPending: pending };
        }
        await tx.auditLog.create({
          data: {
            companyId: form.companyId,
            actorId: null,
            action: booking ? 'request.booked_online' : 'request.submitted_online',
            entityType: 'request',
            entityId: request.id,
            metadata: {
              formId: form.id,
              form: form.title,
              newClient: isNew,
              newProperty: !sameAddress,
              consentGiven: input.consent,
              ...(checked.images.length ? { images: checked.images.length } : {}),
              ...(hasTracking(input.tracking)
                ? { tracking: input.tracking, ...(fromLink ? { leadSourceFromLink: fromLink } : {}) }
                : {}),
              ...(booking
                ? {
                    ...booked,
                    assignedUserId: booking.userId,
                    startAt: booking.startAt.toISOString(),
                    endAt: booking.endAt.toISOString(),
                  }
                : {}),
            },
          },
        });
        await enqueue(tx, form.companyId, 'request.form_submitted', { requestId: request.id });
        if (booking && !pending && email)
          await enqueue(tx, form.companyId, 'request.booking_confirmed', { requestId: request.id });
        // The client hears that the request arrived. A
        // booking is confirmed (or held for approval) by its own emails instead.
        if (!booking && email)
          await enqueue(tx, form.companyId, 'request.received_confirmation', { requestId: request.id });
        return this.confirmation(
          form,
          booking ? { startAt: booking.startAt, timeZone: booking.timeZone, pending } : null,
        );
      },
      { timeout: 30_000 },
    );
  }

  /** The member and times for a picked slot, or 409 when it is no longer offered. A job booking passes its length. */
  private async reserve(tx: Tx, form: Published, choice: z.infer<typeof bookingChoice>, now: Date, minutes?: number) {
    const context = await bookingContext(tx, form, now, minutes);
    if (!context)
      throw new ConflictException({
        code: 'BOOKING_UNAVAILABLE',
        message: `Online booking is not available right now. Contact ${form.company.name} directly.`,
      });
    const [day] = await slotsFor(tx, form, context, [choice.date]);
    const slot = day.slots.find((row) => row.time === choice.time);
    if (!slot)
      throw new ConflictException({
        code: 'SLOT_TAKEN',
        message: 'That time is no longer available. Choose another time.',
      });
    const member = chooseMember(slot, choice.date, {
      timeZone: context.timeZone,
      members: context.members,
      busy: day.busy,
    });
    return { userId: member.id, startAt: slot.startAt, endAt: slot.endAt, timeZone: context.timeZone };
  }
  /** A repeated submission's booked time: the assessment, or the first visit of the job it was converted to. */
  private async bookedTime(tx: Tx, companyId: string, requestId: string) {
    const request = await tx.serviceRequest.findFirst({
      where: { id: requestId, companyId },
      select: {
        bookedAt: true,
        approvalPending: true,
        assessment: { select: { startAt: true } },
        convertedJobId: true,
        company: { select: { timeZone: true } },
      },
    });
    if (!request?.bookedAt) return null;
    const visit = request.convertedJobId
      ? await tx.visit.findFirst({
          where: { jobId: request.convertedJobId, companyId },
          orderBy: { createdAt: 'asc' },
          select: { startAt: true },
        })
      : null;
    const startAt = request.assessment?.startAt ?? visit?.startAt;
    return startAt ? { startAt, timeZone: request.company.timeZone, pending: request.approvalPending } : null;
  }
  /** What the client sees: the form's own message, or a booking message; a booking also shows its time. */
  private confirmation(form: Published, booked: { startAt: Date; timeZone: string; pending: boolean } | null) {
    const label = booked ? bookingLabel(booked.startAt, booked.timeZone) : null;
    const title = form.confirmationTitle ?? (booked?.pending ? 'Request sent' : booked ? "You're booked" : 'Thank you');
    const message =
      form.confirmationMessage ??
      (booked?.pending
        ? `${form.company.name} will confirm your appointment for ${label}.`
        : booked
          ? `${form.company.name} will see you ${label}.`
          : `${form.company.name} has your request and will be in touch.`);
    return {
      companyName: form.company.name,
      title,
      message,
      url: form.confirmationUrl,
      booking: booked ? { label, pending: booked.pending } : null,
    };
  }
  private async published(value: string) {
    if (!/^[a-z0-9]{10,32}$/.test(value)) throw new NotFoundException('This form is not available');
    const form = await this.db.requestForm.findFirst({ where: { slug: value, active: true }, select: publishedSelect });
    if (!form) throw new NotFoundException('This form is not available');
    return form;
  }
  private asksLeadSource(sections: Section[]) {
    return sections.some((row) => row.questions.some((item) => item.type === 'LEAD_SOURCE'));
  }
  /** The sender behind the web proxy (loopback, or TRUSTED_PROXIES in containers), else the direct peer. */
  private sender(req: Request) {
    return clientAddress(req);
  }
  /** At most `max` calls per key in ten minutes: ten submissions per sender and form, more for availability lookups. */
  private limit(key: string, max: number) {
    const now = Date.now();
    const times = (this.recent.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
    if (times.length >= max) throw new HttpException('Too many submissions; please try again in a few minutes', 429);
    setBounded(this.recent, key, [...times, now], (list) => list.every((at) => Date.now() - at >= WINDOW_MS));
  }
}

/** Staff open the images a request's form submission included (office users with the requests area). */
@ApiTags('Request forms')
@Controller('requests')
export class RequestFormImagesController {
  constructor(private readonly images: RequestFormImagesService) {}
  @Get(':id/form-images/:imageId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: "A one-minute link to an image the request's form submission included" })
  download(@Req() req: AuthRequest, @Param('id') id: string, @Param('imageId') imageId: string) {
    return this.images.download(req.actor, id, imageId);
  }
}

@Module({
  imports: [DocumentsModule, StorageModule],
  controllers: [RequestFormsController, PublicRequestFormsController, RequestFormImagesController],
  providers: [RequestFormImagesService],
})
export class RequestFormsModule {}
