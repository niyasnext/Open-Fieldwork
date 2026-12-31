import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConsoleLogger, Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { NextFunction, Request, Response } from 'express';
import { AuthModule, Public } from './auth/auth.module';
import { DatabaseModule, PrismaService } from './common/prisma';
import { ApiExceptionFilter } from './common/errors';
import { stopInTime } from './common/shutdown';
import { CrmModule } from './crm/crm.module';
import { WorkModule } from './work/work.module';
import { SchedulingModule } from './scheduling/scheduling.module';
import { CrewsModule } from './teams/crews.module';
import { ProfitAlertsModule } from './operations/profit-alerts.module';
import { ChemicalsModule } from './chemicals/chemicals.module';
import { PipelineModule } from './sales/pipeline.module';
import { AutomationsModule } from './automations/automations.module';
import { RequestFormsModule } from './intake/request-forms.module';
import { BookingModule } from './intake/booking.module';
import { FinanceModule } from './finance/finance.module';
import { BatchModule } from './finance/batch.module';
import { DeliveryModule } from './finance/delivery.module';
import { DepositsModule } from './finance/deposits.module';
import { TaxesModule } from './finance/taxes.module';
import { OperationsModule } from './operations/operations.module';
import { addApiContracts } from './common/openapi';
import { PortalModule } from './portal/portal.module';
import { LegalModule } from './legal/legal.module';
import { StorageModule } from './storage/storage.module';
import { UploadCleanupModule } from './storage/upload-cleanup';
import { PasswordResetModule } from './auth/password-reset';
import { CommunicationsModule } from './communications/communications.module';
import { RecurrenceModule } from './scheduling/recurrence.module';
import { AssessmentsModule } from './scheduling/assessments.module';
import { DocumentsModule } from './documents/documents.module';
import { TimeModule } from './time/time.module';
import { ChecklistsModule } from './checklists/checklists.module';
import { addChecklistContracts } from './checklists/checklist-openapi';
import { addTimeContracts } from './time/time-openapi';
import { ExpensesModule } from './expenses/expenses.module';
import { RemindersModule } from './reminders/reminders.module';
import { AppointmentRemindersModule } from './reminders/appointment-reminders.module';
import { addReminderContracts } from './reminders/reminder-openapi';
import { InvoicingModule } from './invoicing/invoicing.module';
import { InvoicingExtensionModule } from './invoicing/invoicing-extension';
import { WhatsappModule } from './communications/whatsapp';
import { MapsModule } from './maps/maps.module';
import { AvailabilityModule } from './scheduling/availability';
import { PaymentsModule } from './payments/payments.module';
import { paymentsConfig } from './payments/payment-provider';
import { emailFeedbackConfig } from './communications/email-feedback-policy';
import { trustedProxies } from './common/client-address';
import { hasNullCharacter } from './common/validation';
import { storageConfig } from './storage/storage-config';
import { mapsConfig } from './maps/maps-provider';
import { addInvoicingContracts } from './invoicing/invoicing-openapi';
import { addExpenseContracts } from './expenses/expense-openapi';
import { mfaKey } from './auth/mfa-policy';
@Controller('health')
class HealthController {
  constructor(private readonly db: PrismaService) {}
  @Public() @Get() async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: 'ok', service: 'open-fieldwork-api' };
  }
}
@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    CrmModule,
    WorkModule,
    SchedulingModule,
    CrewsModule,
    ProfitAlertsModule,
    ChemicalsModule,
    PipelineModule,
    AutomationsModule,
    RequestFormsModule,
    BookingModule,
    RecurrenceModule,
    AssessmentsModule,
    FinanceModule,
    BatchModule,
    DeliveryModule,
    DepositsModule,
    TaxesModule,
    OperationsModule,
    PortalModule,
    LegalModule,
    StorageModule,
    UploadCleanupModule,
    PasswordResetModule,
    CommunicationsModule,
    DocumentsModule,
    TimeModule,
    ChecklistsModule,
    ExpensesModule,
    RemindersModule,
    AppointmentRemindersModule,
    InvoicingModule,
    InvoicingExtensionModule,
    WhatsappModule,
    MapsModule,
    AvailabilityModule,
    PaymentsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
/** The version in this package's package.json, shown in the API reference. */
const apiVersion = () =>
  (JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as { version: string }).version;
/** Leaves out Nest's line per module and route at start-up (over 600), so that warnings and errors stay visible. */
class StartupLogger extends ConsoleLogger {
  log(message: unknown, ...rest: unknown[]) {
    if (!['InstanceLoader', 'RouterExplorer', 'RoutesResolver'].includes(String(rest.at(-1))))
      super.log(message, ...rest);
  }
}

async function bootstrap() {
  // A malformed MFA_ENCRYPTION_KEY stops start-up; unset only leaves two-step sign-in unavailable (docs/features/staff-account-security.md).
  mfaKey();
  // A wrong maps setting (MAPS_MODE, or google without its keys) stops start-up too (docs/features/maps.md).
  mapsConfig();
  // A wrong payments setting (PAYMENTS_MODE, or simulated in production) stops start-up (docs/features/payments.md).
  paymentsConfig();
  // A wrong SES_FEEDBACK_TOPIC_ARNS stops start-up too; unset leaves bounce and complaint handling off (docs/features/email-feedback.md).
  emailFeedbackConfig();
  // A malformed TRUSTED_PROXIES stops start-up; unset trusts only loopback (apps/api/src/common/client-address.ts).
  trustedProxies();
  // A wrong storage combination (one S3 key without the other, a bad S3_KEY_PREFIX, bucket management on a shared
  // prefix) stops start-up; storage left unset only makes file features unavailable (docs/features/storage.md).
  storageConfig();
  // Payment webhooks are verified against the exact bytes received, so the raw body is kept beside the parsed one.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger: new StartupLogger(),
  });
  app.use(stopInTime(app.getHttpServer()));
  app.use(helmet());
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '5mb' });
  // Amazon SNS posts its JSON as text/plain; only the routes marked PlainTextBody accept it (AuthGuard).
  app.useBodyParser('text', { type: 'text/plain', limit: '256kb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/v1')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // A null character fits in no text column, so a request with one is refused here instead of failing in the database.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (/%00/.test(req.originalUrl) || (typeof req.body === 'object' && hasNullCharacter(req.body)))
      res.status(400).json({ message: 'Text cannot contain a null character' });
    else next();
  });
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(','),
    credentials: true,
    exposedHeaders: ['X-Total-Count', 'X-Result-Limit', 'X-Result-Offset'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  const config = new DocumentBuilder()
    .setTitle('Open Fieldwork API')
    .setDescription(
      'Single-company field service management. All mutations require application/json and a trusted Origin header.',
    )
    .setVersion(apiVersion())
    .addCookieAuth('open_fieldwork_session')
    .build();
  SwaggerModule.setup(
    'api/docs',
    app,
    addInvoicingContracts(
      addReminderContracts(
        addExpenseContracts(
          addChecklistContracts(addTimeContracts(addApiContracts(SwaggerModule.createDocument(app, config)))),
        ),
      ),
    ),
  );
  // The web app passes requests on over connections it keeps open for up to five seconds. The API must keep an idle one
  // clearly longer: if both stop at about the same time, a request can meet a closing connection and fail with a 500.
  app.getHttpServer().keepAliveTimeout = 65_000;
  await app.listen(Number(process.env.PORT ?? 4100), process.env.HOST ?? '127.0.0.1');
}
void bootstrap();
