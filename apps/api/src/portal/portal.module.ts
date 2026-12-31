import { acknowledgeInput } from '../legal/legal-policy';
import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { signatureDataUrl } from '../operations/client-hub-settings';
import { DocumentsService } from '../documents/documents.service';
import { ApiBody, ApiHeader, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest, Public } from '../auth/auth.module';
import { date, id, optionalText, parse, text } from '../common/validation';
import { PortalService, validPortalToken } from './portal.service';
import { unknownPortalLink } from './portal-links';
import { quoteSelectionInput } from '../work/quote-options';
import { RequirePermission } from '../common/permissions';
import { BrandingService } from '../documents/branding.service';
import { DocumentsModule } from '../documents/documents.module';
import { ItemImagesService } from '../documents/item-images';
import { ClientHubSignInSettingsController, PublicClientHubController } from './client-hub-sign-in';

@ApiTags('Client portal access')
@Controller('clients')
export class PortalAccessController {
  constructor(private readonly portal: PortalService) {}
  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post(':id/portal-access')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Rotate client portal access and return an expiring link; no message is sent' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { expiresInHours: { type: 'integer', minimum: 1, maximum: 336, default: 168 } },
    },
  })
  issue(@Req() req: AuthRequest, @Param('id') clientId: string, @Body() body: unknown) {
    const input = parse(
      z.object({ expiresInHours: z.number().int().min(1).max(336).default(168) }).strict(),
      body ?? {},
    );
    return this.portal.issue(req.actor, clientId, input.expiresInHours);
  }
  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post(':id/portal-access/revoke')
  revoke(@Req() req: AuthRequest, @Param('id') clientId: string) {
    return this.portal.revoke(req.actor, clientId);
  }
  /** What the client's portal shows, read-only for staff; `document` also includes that quote or invoice. */
  // The portal is mostly prices, so staff who may not see prices cannot preview it.
  @RequirePermission({ area: 'clients', level: 'VIEW' }, { switch: 'showPricing' })
  @Get(':id/portal-preview')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Read-only preview of the client portal; issues no portal link and allows no portal actions',
  })
  preview(@Req() req: AuthRequest, @Param('id') clientId: string, @Query() query: unknown) {
    const input = parse(z.object({ document: id.optional() }).strict(), query ?? {});
    return this.portal.preview(req.actor, clientId, input.document);
  }
}

/** A missing or malformed portal link is refused before the body is validated (the service checks the link fully). */
function portalLink(token: unknown) {
  if (!validPortalToken(token)) throw new UnauthorizedException(unknownPortalLink);
}

@Public()
@ApiTags('Client portal')
@ApiHeader({
  name: 'x-portal-token',
  required: true,
  description: 'Opaque client access token from the portal URL fragment',
})
@Controller('portal')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly branding: BrandingService,
    private readonly images: ItemImagesService,
    private readonly documents: DocumentsService,
  ) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  overview(@Headers('x-portal-token') token: unknown) {
    return this.portal.overview(token);
  }
  /** The company logo for the portal header (404 when the company has none). */
  @Get('logo')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('image/png', 'image/jpeg')
  async logo(@Headers('x-portal-token') token: unknown) {
    portalLink(token);
    const access = await this.portal.authenticate(token);
    const logo = await this.branding.currentLogo(access.companyId);
    if (!logo) throw new NotFoundException('No logo');
    return new StreamableFile(logo.bytes, { type: logo.contentType, disposition: 'inline', length: logo.bytes.length });
  }
  /** The PDFs staff send, for what the client sees. */
  @Get('quotes/:id/pdf')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('application/pdf')
  async quotePdf(@Headers('x-portal-token') token: unknown, @Param('id') id: string) {
    portalLink(token);
    const access = await this.portal.visibleDocument(token, 'quote', id);
    const { buffer, filename } = await this.documents.quotePdf(access.companyId, id);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  @Get('invoices/:id/pdf')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('application/pdf')
  async invoicePdf(@Headers('x-portal-token') token: unknown, @Param('id') id: string) {
    portalLink(token);
    const access = await this.portal.visibleDocument(token, 'invoice', id);
    const { buffer, filename } = await this.documents.invoicePdf(access.companyId, id);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  @Get('payments/:id/receipt')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('application/pdf')
  async receipt(@Headers('x-portal-token') token: unknown, @Param('id') id: string) {
    portalLink(token);
    const { access, where } = await this.portal.receiptScope(token);
    const { buffer, filename } = await this.documents.receiptPdf(access.companyId, id, where);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  /** A line item's image on a quote the client can see (not on the PDF). */
  @Get('quotes/:id/items/:itemId/image')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('image/png', 'image/jpeg')
  async itemImage(
    @Headers('x-portal-token') token: unknown,
    @Param('id') quoteId: string,
    @Param('itemId') itemId: string,
  ) {
    portalLink(token);
    const found = await this.portal.quoteItemImage(token, quoteId, itemId);
    const image = found ? await this.images.bytes(found.companyId, found.imageId) : null;
    if (!image) throw new NotFoundException('No image');
    return new StreamableFile(image.bytes, {
      type: image.contentType,
      disposition: 'inline',
      length: image.bytes.length,
    });
  }
  @Post('quotes/:id/approve')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Approve the current quote: a typed name (and optionally a drawn PNG signature), or no signature when the company does not require one; not a payment or signing-provider operation',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['expectedSentAt'],
      properties: {
        expectedSentAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
          description: 'The `sentAt` of the quote the client was shown; 409 QUOTE_UPDATED when it was sent again since',
        },
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Required when the company requires client signatures, and with a drawn signature',
        },
        signature: { type: 'string', description: 'A drawn signature as a PNG data URL of at most 1 MiB' },
        selectedItemIds: {
          type: 'array',
          maxItems: 200,
          items: { type: 'string' },
          description:
            'Optional items the client includes, applied with the approval in one transaction. Omit to approve the current selection.',
        },
      },
    },
  })
  approve(@Headers('x-portal-token') token: unknown, @Param('id') quoteId: string, @Body() body: unknown) {
    portalLink(token);
    const input = parse(
      z
        .object({
          expectedSentAt: date.nullable(),
          name: z.string().trim().min(1).max(200).optional(),
          signature: signatureDataUrl.optional(),
          selectedItemIds: quoteSelectionInput.shape.selectedItemIds.optional(),
        })
        .strict(),
      body,
    );
    return this.portal.approve(
      token,
      quoteId,
      input.expectedSentAt,
      input.name,
      input.selectedItemIds,
      input.signature,
    );
  }
  @Post('quotes/:id/selection')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Choose which optional items of a quote awaiting approval are included; returns the recalculated quote',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['selectedItemIds'],
      properties: { selectedItemIds: { type: 'array', maxItems: 200, items: { type: 'string' } } },
    },
  })
  select(@Headers('x-portal-token') token: unknown, @Param('id') quoteId: string, @Body() body: unknown) {
    portalLink(token);
    return this.portal.selectItems(token, quoteId, parse(quoteSelectionInput, body).selectedItemIds);
  }
  @Post('assessments/:id/confirm')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Confirm an upcoming scheduled assessment; repeating keeps the first confirmation' })
  confirmAssessment(@Headers('x-portal-token') token: unknown, @Param('id') assessmentId: string) {
    return this.portal.confirmAssessment(token, assessmentId);
  }
  @Post('visits/:id/confirm')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Confirm an upcoming scheduled visit; repeating keeps the first confirmation' })
  confirmVisit(@Headers('x-portal-token') token: unknown, @Param('id') visitId: string) {
    return this.portal.confirmVisit(token, visitId);
  }
  @Post('quotes/:id/request-changes')
  @Header('Cache-Control', 'no-store')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['expectedSentAt', 'message'],
      properties: {
        expectedSentAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
          description: 'The `sentAt` of the quote the client was shown; 409 QUOTE_UPDATED when it was sent again since',
        },
        message: { type: 'string', minLength: 1, maxLength: 5000 },
      },
    },
  })
  requestChanges(@Headers('x-portal-token') token: unknown, @Param('id') quoteId: string, @Body() body: unknown) {
    portalLink(token);
    const input = parse(
      z.object({ expectedSentAt: date.nullable(), message: z.string().trim().min(1).max(5000) }).strict(),
      body,
    );
    return this.portal.requestChanges(token, quoteId, input.expectedSentAt, input.message);
  }
  /** Accept the Client Hub Terms in effect, when the company asks clients to accept them. */
  @Post('legal/accept')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Accept the Client Hub Terms version in effect (recorded once per client and version); until then approving, confirming, requesting and paying wait',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['versionId'],
      properties: { versionId: { type: 'string', maxLength: 64 } },
    },
  })
  acceptTerms(@Headers('x-portal-token') token: unknown, @Body() body: unknown) {
    portalLink(token);
    return this.portal.acceptTerms(token, parse(acknowledgeInput, body).versionId);
  }
  @Post('requests')
  @Header('Cache-Control', 'no-store')
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['title'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 500 },
        description: { type: 'string', maxLength: 5000 },
        propertyId: { type: 'string', minLength: 1, maxLength: 100 },
      },
    },
  })
  request(@Headers('x-portal-token') token: unknown, @Body() body: unknown) {
    portalLink(token);
    return this.portal.createRequest(
      token,
      parse(z.object({ title: text, description: optionalText, propertyId: id.optional() }).strict(), body),
    );
  }
}

@Module({
  imports: [DocumentsModule],
  controllers: [PortalAccessController, PortalController, PublicClientHubController, ClientHubSignInSettingsController],
  providers: [PortalService],
  exports: [PortalService],
})
export class PortalModule {}
