import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { ConflictException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../common/prisma';
import { PortalService, assertActivePortalAccess, hashPortalToken, validPortalToken } from './portal.service';

const token = randomBytes(32).toString('base64url');
const sentAt = '2031-03-04T09:00:00.000Z';
function fixture() {
  const access = {
    id: 'access-a',
    companyId: 'company-a',
    clientId: 'client-a',
    revokedAt: null as Date | null,
    expiresAt: new Date(Date.now() + 60_000),
    client: { companyId: 'company-a', archived: false },
  };
  const quote = {
    id: 'quote-b',
    companyId: 'company-a',
    clientId: 'client-b',
    number: 17,
    status: 'AWAITING_RESPONSE',
    sentAt: new Date(sentAt),
    totalCents: 10000,
    taxBps: 0,
    discountCents: 0,
    lineItems: [
      {
        id: 'line-a',
        name: 'Service',
        quantity: 1,
        unitPriceCents: 10000,
        unitCostCents: 0,
        taxable: true,
        optional: false,
        selected: true,
        position: 0,
      },
    ],
  };
  let updated = false;
  let audit: unknown;
  const audits: unknown[] = [];
  const versions: {
    acceptanceMethod: string;
    typedName: string | null;
    portalAccessId: string | null;
    version: number;
  }[] = [];
  const events: { type: string; payload: unknown }[] = [];
  let createdRequest: unknown;
  let reactivated = false;
  type Scope = { id: string; companyId: string; clientId: string; status?: { notIn: string[] } };
  const db = {
    portalAccess: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === hashPortalToken(token) ? access : null,
    },
    quote: {
      findFirst: async ({ where }: { where: Scope }) =>
        quote.id === where.id &&
        quote.companyId === where.companyId &&
        quote.clientId === where.clientId &&
        !where.status?.notIn.includes(quote.status)
          ? quote
          : null,
      update: async ({ data }: { data: object }) => {
        updated = true;
        return { ...quote, ...data };
      },
      findUniqueOrThrow: async () => quote,
    },
    property: {
      findFirst: async ({ where }: { where: Scope }) =>
        where.id === 'property-a' && where.companyId === access.companyId && where.clientId === access.clientId
          ? { id: 'property-a' }
          : null,
    },
    client: {
      update: async ({ data }: { data: { archived: boolean; archivedAt: null } }) => {
        assert.deepEqual(data, { archived: false, archivedAt: null });
        reactivated = true;
        return {};
      },
      // The confirmation of a new request goes to the client's email.
      findUnique: async () => ({ email: 'client-a@example.invalid' }),
    },
    auditLog: {
      create: async ({ data }: { data: unknown }) => {
        audit = data;
        audits.push(data);
        return data;
      },
    },
    serviceRequest: {
      create: async ({ data }: { data: unknown }) => {
        createdRequest = data;
        return { id: 'new-request' };
      },
    },
    reminderOccurrence: { findMany: async () => [] },
    // Client hub settings, as every company starts.
    company: {
      findUniqueOrThrow: async () => ({
        portalRequireSignature: true,
        portalChangeRequests: true,
        id: 'company-a',
        name: 'Company A',
        timeZone: 'Asia/Kolkata',
        clientHubKey: 'a'.repeat(32),
      }),
    },
    // No legal documents are published, so client hub actions need no accepted terms.
    legalDocumentVersion: { findMany: async () => [] },
    legalAcknowledgment: { findFirst: async () => null },
    quoteVersion: {
      findFirst: async () => null,
      create: async ({ data }: { data: (typeof versions)[number] }) => {
        versions.push(data);
        return data;
      },
    },
    outboxEvent: {
      create: async ({ data }: { data: { type: string; payload: unknown } }) => {
        events.push(data);
        return { id: `event-${events.length}`, ...data };
      },
    },
    serial: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  return {
    service: new PortalService(db as unknown as PrismaService),
    access,
    quote,
    audits,
    versions,
    events,
    get updated() {
      return updated;
    },
    get audit() {
      return audit;
    },
    get createdRequest() {
      return createdRequest;
    },
    get reactivated() {
      return reactivated;
    },
  };
}

test('portal credentials use 256-bit opaque tokens and only hashed lookup values', () => {
  assert.equal(validPortalToken(token), true);
  assert.equal(hashPortalToken(token).length, 64);
  assert.notEqual(hashPortalToken(token), token);
  for (const invalid of [undefined, [], '', token.slice(1), `${token}\n`, 'x'.repeat(10_000)])
    assert.equal(validPortalToken(invalid), false);
});

test('revoked, expired and mismatched-company access is rejected', async () => {
  for (const change of ['revoke', 'expire', 'company'] as const) {
    const f = fixture();
    if (change === 'revoke') f.access.revokedAt = new Date();
    if (change === 'expire') f.access.expiresAt = new Date(Date.now() - 1);
    if (change === 'company') f.access.client.companyId = 'company-b';
    await assert.rejects(() => f.service.authenticate(token), UnauthorizedException);
    await assert.rejects(() => f.service.createRequest(token, { title: 'New service' }), UnauthorizedException);
    assert.equal(f.createdRequest, undefined);
  }
  assert.throws(() => assertActivePortalAccess(null), UnauthorizedException);
});

test('archived clients retain portal access and valid new requests reactivate them with an audit record', async () => {
  const f = fixture();
  f.access.client.archived = true;
  await f.service.authenticate(token);
  assert.equal(f.reactivated, false);
  await assert.rejects(
    () => f.service.createRequest(token, { title: 'New service', propertyId: 'property-b' }),
    NotFoundException,
  );
  assert.equal(f.reactivated, false);
  await f.service.createRequest(token, { title: 'New service', propertyId: 'property-a' });
  assert.equal(f.reactivated, true);
  assert.deepEqual(f.audits[0], {
    companyId: 'company-a',
    action: 'client.reactivated',
    entityType: 'client',
    entityId: 'client-a',
    metadata: { origin: 'PORTAL_REQUEST', portalAccessId: 'access-a' },
  });
  // The client is told the request arrived.
  assert.deepEqual(
    f.events.map((event) => [event.type, event.payload]),
    [['request.received_confirmation', { requestId: 'new-request' }]],
  );
});

test('unknown or malformed tokens cannot access the portal', async () => {
  const f = fixture();
  // A cut-off link gets the same helpful answer as an unknown one.
  for (const unknown of [randomBytes(32).toString('base64url'), token.slice(1), [token]])
    await assert.rejects(
      () => f.service.authenticate(unknown),
      (error: Error) =>
        error instanceof UnauthorizedException &&
        error.message === 'Portal link is invalid or expired. Ask the company for a new link.',
    );
});

test('another client quote cannot be approved or changed even within same company', async () => {
  const f = fixture();
  await assert.rejects(() => f.service.approve(token, f.quote.id, sentAt, 'Customer A'), NotFoundException);
  await assert.rejects(() => f.service.requestChanges(token, f.quote.id, sentAt, 'Change scope'), NotFoundException);
  assert.equal(f.updated, false);
  assert.equal(f.audit, undefined);
});

test('another client property cannot be attached to a portal request', async () => {
  const f = fixture();
  await assert.rejects(
    () => f.service.createRequest(token, { title: 'New service', propertyId: 'property-b' }),
    NotFoundException,
  );
  assert.equal(f.createdRequest, undefined);
  await f.service.createRequest(token, { title: 'New service', propertyId: 'property-a' });
  assert.deepEqual(f.createdRequest, {
    title: 'New service',
    propertyId: 'property-a',
    companyId: 'company-a',
    clientId: 'client-a',
    fromPortal: true,
  });
});

test('approval records typed acknowledgement and quote snapshot only for eligible quote', async () => {
  const f = fixture();
  f.quote.clientId = 'client-a';
  const result = await f.service.approve(token, f.quote.id, sentAt, 'Customer A');
  assert.equal(result.status, 'APPROVED');
  const audit = f.audit as {
    action: string;
    metadata: { typedName: string; method: string; quoteSnapshot: { number: number }; portalAccessId: string };
  };
  assert.equal(audit.action, 'quote.portal_approved');
  assert.equal(audit.metadata.typedName, 'Customer A');
  assert.equal(audit.metadata.method, 'TYPED_NAME_ACKNOWLEDGEMENT');
  assert.equal(audit.metadata.quoteSnapshot.number, 17);
  assert.equal(JSON.stringify(audit).includes(token), false);
  assert.deepEqual(
    f.events.map((row) => [row.type, row.payload]),
    [
      ['quote.approval_confirmation', { quoteId: f.quote.id }],
      ['quote.reply_notification', { quoteId: f.quote.id, kind: 'APPROVED' }],
    ],
    ': client confirmation and staff notification are queued',
  );
  assert.deepEqual(
    f.versions.map((row) => [row.version, row.acceptanceMethod, row.typedName, row.portalAccessId]),
    [[1, 'PORTAL_TYPED_NAME', 'Customer A', 'access-a']],
    ': the approval stores an accepted version',
  );
  f.quote.status = 'CONVERTED';
  await assert.rejects(() => f.service.approve(token, f.quote.id, sentAt, 'Customer A'), ConflictException);
});

test('an answer counts only for the version of the quote the client was shown', async () => {
  const f = fixture();
  f.quote.clientId = 'client-a';
  f.quote.sentAt = new Date('2031-03-05T09:00:00.000Z');
  const updated = (error: ConflictException) =>
    error.getStatus() === 409 && (error.getResponse() as { code?: string }).code === 'QUOTE_UPDATED';
  for (const shown of [sentAt, null]) {
    await assert.rejects(() => f.service.approve(token, f.quote.id, shown, 'Customer A'), updated);
    await assert.rejects(() => f.service.requestChanges(token, f.quote.id, shown, 'Change scope'), updated);
  }
  assert.deepEqual([f.updated, f.audits.length, f.versions.length, f.events.length], [false, 0, 0, 0]);
  // The same moment written with another offset is the same version.
  const approved = await f.service.approve(token, f.quote.id, '2031-03-05T14:30:00.000+05:30', 'Customer A');
  assert.equal(approved.status, 'APPROVED');
});

test('draft and archived quotes remain inaccessible to the customer', async () => {
  const f = fixture();
  f.quote.clientId = 'client-a';
  for (const status of ['DRAFT', 'ARCHIVED']) {
    f.quote.status = status;
    await assert.rejects(() => f.service.approve(token, f.quote.id, sentAt, 'Customer A'), NotFoundException);
  }
});
