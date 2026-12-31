import {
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
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { AuthRequest } from '../auth/auth.module';
import { office, type Actor } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { invoiceDocumentInclude, invoiceProjection } from './billing-ledger';
import { applyDepositInput, editDepositInput, recordDepositInput, voidDepositInput } from './deposit-policy';
import {
  applyDeposit,
  clientBilling,
  depositSelect,
  depositView,
  editDeposit,
  recordDeposit,
  refundDeposit,
  removeDeposit,
} from './deposits';
import { refundInput } from './refunds';
import { RequirePermission, viewsArea } from '../common/permissions';
import { recordClientPayment } from './client-payments';
import { initialBalanceInput, removeInitialBalance, setInitialBalance } from './initial-balances';
import { paymentLedger } from './payment-ledger';
import { ApiProduces } from '@nestjs/swagger';
import { clientStatement, statementFilename } from './statements';
import { statementInput } from './statement-policy';
import { renderStatementPdf } from '../documents/statement-pdf';
import { BrandingService } from '../documents/branding.service';
import { DocumentsModule } from '../documents/documents.module';

/** Deposits and client credit. OFFICE/ADMIN only; other companies' records are 404. */
@ApiTags('Deposits and client credit')
@Controller()
class DepositsController {
  constructor(
    private readonly db: PrismaService,
    private readonly branding: BrandingService,
  ) {}

  private async client(companyId: string, clientId: string) {
    const client = await this.db.client.findFirst({ where: { id: clientId, companyId }, select: { id: true } });
    if (!client) throw new NotFoundException('Client not found');
  }

  @Get('clients/:id/billing') async billing(@Req() req: AuthRequest, @Param('id') clientId: string) {
    office(req.actor);
    await this.client(req.actor.companyId, clientId);
    return this.db.serial((tx) => clientBilling(tx, req.actor.companyId, clientId));
  }

  /** The billing card after a change, for those who may see it. */
  private async billingFor(tx: Prisma.TransactionClient, actor: Actor, clientId: string) {
    return viewsArea(actor, 'invoices') ? { billing: await clientBilling(tx, actor.companyId, clientId) } : {};
  }

  // The client's account statement for its lifetime, since the last zero balance, or from a date.
  @RequirePermission({ switch: 'showPricing' })
  @Get('clients/:id/statement')
  statement(@Req() req: AuthRequest, @Param('id') clientId: string, @Query() query: unknown) {
    office(req.actor);
    return this.db.serial((tx) => clientStatement(tx, req.actor.companyId, clientId, query));
  }

  @RequirePermission({ switch: 'showPricing' })
  @Get('clients/:id/statement/pdf')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  async statementPdf(@Req() req: AuthRequest, @Param('id') clientId: string, @Query() query: unknown) {
    office(req.actor);
    const statement = await this.db.serial((tx) => clientStatement(tx, req.actor.companyId, clientId, query));
    const buffer = await renderStatementPdf(statement, await this.branding.documentBrand(req.actor.companyId));
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${statementFilename(statement)}"`,
      length: buffer.length,
    });
  }

  // Emailing a statement sends a billing document, so it also needs invoice editing.
  @RequirePermission({ switch: 'showPricing' }, { area: 'invoices', level: 'EDIT' })
  @Post('clients/:id/statement/email')
  emailStatement(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(statementInput, body ?? {});
    return this.db.serial(async (tx) => {
      const statement = await clientStatement(tx, req.actor.companyId, clientId, input);
      if (
        !statement.client.email &&
        !(await tx.clientContact.count({
          where: {
            clientId,
            companyId: req.actor.companyId,
            active: true,
            isBillingContact: true,
            email: { not: null },
          },
        }))
      )
        throw new ConflictException('The client has no email address for statements');
      const event = await enqueue(tx, req.actor.companyId, 'client.statement_requested', {
        clientId,
        senderId: req.actor.id,
        range: input.range,
        ...(input.from ? { from: input.from } : {}),
      });
      await record(tx, req.actor, 'client.statement_emailed', 'client', clientId, {
        range: input.range,
        from: input.from ?? null,
        closingCents: statement.closingCents,
        outboxEventId: event.id,
      });
      return { queued: true, closingCents: statement.closingCents };
    });
  }

  // Every payment and deposit received, filterable, with totals over all matching rows.
  @RequirePermission({ switch: 'showPricing' })
  @Get('payments')
  ledger(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.serial((tx) => paymentLedger(tx, req.actor.companyId, query));
  }

  // One offline payment allocated across several of the client's open invoices.
  @RequirePermission({ switch: 'payments' })
  @Post('clients/:id/payments')
  recordPayment(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const result = await recordClientPayment(tx, req.actor, clientId, body);
      return { ...result, billing: await clientBilling(tx, req.actor.companyId, clientId) };
    });
  }

  // What the client owed before Open Fieldwork, outstanding until removed.
  @RequirePermission({ switch: 'payments' })
  @Post('clients/:id/initial-balances')
  setInitialBalance(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      if (
        !(await tx.client.findFirst({ where: { id: clientId, companyId: req.actor.companyId }, select: { id: true } }))
      )
        throw new NotFoundException('Client not found');
      const initialBalance = await setInitialBalance(tx, req.actor, clientId, parse(initialBalanceInput, body));
      return { initialBalance, ...(await this.billingFor(tx, req.actor, clientId)) };
    });
  }

  @RequirePermission({ switch: 'payments' })
  @Delete('clients/:id/initial-balances/:balanceId')
  removeInitialBalance(@Req() req: AuthRequest, @Param('id') clientId: string, @Param('balanceId') balanceId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const initialBalance = await removeInitialBalance(tx, req.actor, clientId, balanceId);
      return { initialBalance, ...(await this.billingFor(tx, req.actor, clientId)) };
    });
  }

  @RequirePermission({ switch: 'payments' })
  @Post('clients/:id/deposits')
  recordForClient(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(recordDepositInput, body);
    return this.db.serial(async (tx) => {
      if (
        !(await tx.client.findFirst({ where: { id: clientId, companyId: req.actor.companyId }, select: { id: true } }))
      )
        throw new NotFoundException('Client not found');
      return recordDeposit(tx, req.actor, { clientId }, input);
    });
  }

  @RequirePermission({ switch: 'payments' })
  @Post('quotes/:id/deposits')
  recordForQuote(@Req() req: AuthRequest, @Param('id') quoteId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(recordDepositInput, body);
    return this.db.serial(async (tx) => {
      const quote = await tx.quote.findFirst({
        where: { id: quoteId, companyId: req.actor.companyId },
        select: { id: true, clientId: true },
      });
      if (!quote) throw new NotFoundException('Quote not found');
      return recordDeposit(tx, req.actor, { clientId: quote.clientId, quoteId }, input);
    });
  }

  // Record money returned to the client from a deposit's unapplied credit.
  @RequirePermission({ switch: 'payments' })
  @Post('deposits/:id/refunds')
  refundDeposit(@Req() req: AuthRequest, @Param('id') depositId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(refundInput, body);
    return this.db.serial((tx) => refundDeposit(tx, req.actor, depositId, input));
  }

  // Correct a deposit's method, reference or date received.
  @RequirePermission({ switch: 'payments' })
  @Patch('deposits/:id')
  editDeposit(@Req() req: AuthRequest, @Param('id') depositId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(editDepositInput, body);
    return this.db.serial((tx) => editDeposit(tx, req.actor, depositId, input));
  }

  @RequirePermission({ switch: 'payments' })
  @Post('deposits/:id/void')
  voidDeposit(@Req() req: AuthRequest, @Param('id') depositId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(voidDepositInput, body);
    return this.db.serial(async (tx) => {
      const deposit = await tx.deposit.findFirst({
        where: { id: depositId, companyId: req.actor.companyId },
        select: depositSelect,
      });
      if (!deposit) throw new NotFoundException('Deposit not found');
      if (deposit.voidedAt) return depositView(deposit);
      if (depositView(deposit).appliedCents > 0)
        throw new ConflictException('Remove this deposit from its invoices before voiding it');
      // Money taken online was really received; when it is returned through the provider, record a refund.
      if (deposit.onlinePayment)
        throw new ConflictException('A deposit paid online is not voided; record a refund once the money is returned');
      // Once part of it is refunded, the rest is refunded too rather than voided.
      if (deposit.refunds.length)
        throw new ConflictException('Part of this deposit is refunded; refund the rest instead of voiding it');
      const result = await tx.deposit.update({
        where: { id: depositId },
        data: { voidedAt: new Date(), voidReason: input.reason },
        select: depositSelect,
      });
      await record(tx, req.actor, 'deposit.voided', 'deposit', depositId, {
        reason: input.reason,
        amountCents: deposit.amountCents,
      });
      return depositView(result);
    });
  }

  @RequirePermission({ switch: 'payments' })
  @Post('invoices/:id/deposits')
  apply(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(applyDepositInput, body);
    return this.db.serial(async (tx) => {
      const existing = await tx.depositApplication.findUnique({
        where: { companyId_idempotencyKey: { companyId: req.actor.companyId, idempotencyKey: input.idempotencyKey } },
      });
      if (existing) {
        if (
          existing.invoiceId !== invoiceId ||
          existing.depositId !== input.depositId ||
          (input.amountCents !== undefined && existing.amountCents !== input.amountCents)
        )
          throw new ConflictException('Idempotency key already used with different deposit details');
      } else await applyDeposit(tx, req.actor, invoiceId, input.depositId, input.idempotencyKey, input.amountCents);
      return invoiceProjection(
        await tx.invoice.findUniqueOrThrow({
          where: { id: invoiceId },
          include: { ...invoiceDocumentInclude, payments: { orderBy: { createdAt: 'desc' } } },
        }),
      );
    });
  }

  @RequirePermission({ switch: 'payments' })
  @Post('invoices/:id/deposits/:applicationId/remove')
  remove(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Param('applicationId') applicationId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      if (
        !(await tx.invoice.findFirst({
          where: { id: invoiceId, companyId: req.actor.companyId },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Invoice not found');
      await removeDeposit(tx, req.actor, invoiceId, applicationId);
      return invoiceProjection(
        await tx.invoice.findUniqueOrThrow({
          where: { id: invoiceId },
          include: { ...invoiceDocumentInclude, payments: { orderBy: { createdAt: 'desc' } } },
        }),
      );
    });
  }
}

@Module({ imports: [DocumentsModule], controllers: [DepositsController] })
export class DepositsModule {}
