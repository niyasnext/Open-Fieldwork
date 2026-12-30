import assert from 'node:assert/strict';
import test from 'node:test';
import { domainOf, mailConfig, mailDeliveryMode, parseMailFrom, recipientsAllowed } from './mail-config';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import {
  LocalMailAdapter,
  MailProviderConfigurationError,
  MailRecipientNotAllowedError,
  SES_CLIENT_SETTINGS,
  sesFailure,
  sesTransport,
  MailProviderConfigurationError,
} from './local-mail.adapter';
import { DELIVERY_LEASE_MS, safeDeliveryError } from './communications.service';
import { isDelivered } from './delivery-status';

// The provider-neutral SMTP relay beside the local sandbox.
const relay = {
  MAIL_MODE: 'smtp',
  SMTP_HOST: 'smtp.relay.example',
  SMTP_PORT: '587',
  SMTP_USER: 'relay-user',
  SMTP_PASSWORD: 'relay-secret-value',
  MAIL_FROM: 'Greenway Services <billing@open-fieldwork.example>',
  MAIL_ALLOWED_RECIPIENT_DOMAINS: 'example.invalid, Test.Example',
  MAIL_SEND_FROM: '2026-10-19T00:00:00Z',
};

test('mail settings: the local sandbox is unchanged; the relay needs a complete, safe configuration', () => {
  assert.deepEqual(mailConfig({ MAIL_MODE: 'local' }), {
    enabled: true,
    host: '127.0.0.1',
    port: 51025,
    mode: 'LOCAL_MAILPIT',
  });
  assert.deepEqual([mailConfig({}).mode, mailConfig({}).enabled], ['DISABLED', false]);
  const config = mailConfig(relay);
  assert.deepEqual(
    { ...config, sendFrom: config.sendFrom?.toISOString() },
    {
      enabled: true,
      mode: 'SMTP_RELAY',
      host: 'smtp.relay.example',
      port: 587,
      secure: 'starttls',
      auth: { user: 'relay-user', pass: 'relay-secret-value' },
      from: { name: 'Greenway Services', address: 'billing@open-fieldwork.example' },
      systemFrom: null,
      allowedDomains: ['example.invalid', 'test.example'],
      sendFrom: '2026-10-19T00:00:00.000Z',
    },
  );
  const refused: [Record<string, string | undefined>, RegExp][] = [
    [{ SMTP_HOST: '' }, /SMTP_HOST/],
    [{ SMTP_HOST: 'smtp relay' }, /SMTP_HOST/],
    [{ SMTP_PORT: '70000' }, /SMTP_PORT/],
    [{ SMTP_SECURE: 'maybe' }, /SMTP_SECURE must be/],
    [{ SMTP_SECURE: 'none' }, /only for a relay on this machine/],
    [{ SMTP_PASSWORD: '' }, /both SMTP_USER and SMTP_PASSWORD/],
    [{ MAIL_FROM: 'billing' }, /MAIL_FROM/],
    [{ MAIL_FROM: 'Bad "Name" <billing@open-fieldwork.example>' }, /MAIL_FROM/],
    [{ MAIL_ALLOWED_RECIPIENT_DOMAINS: '' }, /Outside production, set MAIL_ALLOWED_RECIPIENT_DOMAINS/],
    [{ MAIL_ALLOWED_RECIPIENT_DOMAINS: 'example.invalid, *.example' }, /must list domain names/],
    [{ MAIL_SEND_FROM: undefined }, /MAIL_SEND_FROM/],
    [{ MAIL_SEND_FROM: 'yesterday' }, /MAIL_SEND_FROM/],
    [{ MAIL_SYSTEM_FROM: 'not an address' }, /MAIL_SYSTEM_FROM/],
  ];
  for (const [change, reason] of refused) {
    const off = mailConfig({ ...relay, ...change });
    assert.deepEqual([off.enabled, off.mode], [false, 'SMTP_RELAY'], JSON.stringify(change));
    assert.match(off.reason!, reason, JSON.stringify(change));
    assert.ok(
      !off.reason!.includes('relay-secret-value') && !JSON.stringify(off).includes('relay-secret-value'),
      'a refused setting never repeats the password',
    );
  }
  // Production may send to anyone; outside it the allowlist is required. A relay on this machine may skip TLS.
  assert.equal(
    mailConfig({ ...relay, MAIL_ALLOWED_RECIPIENT_DOMAINS: '', NODE_ENV: 'production' }).allowedDomains,
    null,
  );
  assert.deepEqual(
    [
      mailConfig({ ...relay, SMTP_HOST: 'localhost', SMTP_SECURE: 'none' }).enabled,
      mailConfig({ ...relay, SMTP_SECURE: 'TLS', SMTP_PORT: '465' }).secure,
    ],
    [true, 'tls'],
  );
  assert.equal(
    mailConfig({ ...relay, SMTP_USER: '', SMTP_PASSWORD: '' }).auth,
    null,
    'a relay that trusts this server needs no login',
  );
  assert.deepEqual(
    mailConfig({ ...relay, MAIL_SYSTEM_FROM: 'Account security <security@open-fieldwork.example>' }).systemFrom,
    { name: 'Account security', address: 'security@open-fieldwork.example' },
  );
});

test('the From address, domains and the allowlist', () => {
  assert.deepEqual(parseMailFrom('billing@open-fieldwork.example'), {
    name: null,
    address: 'billing@open-fieldwork.example',
  });
  assert.deepEqual(parseMailFrom('  Greenway Services <billing@open-fieldwork.example> '), {
    name: 'Greenway Services',
    address: 'billing@open-fieldwork.example',
  });
  for (const value of [
    undefined,
    '',
    'billing',
    'a@b',
    '<billing@open-fieldwork.example',
    'Name <billing@open-fieldwork.example',
    'x@-bad.example',
  ])
    assert.equal(parseMailFrom(value), null, String(value));
  assert.equal(domainOf('Client@Example.Invalid'), 'example.invalid');
  assert.equal(recipientsAllowed(['a@example.invalid', 'B@EXAMPLE.INVALID'], ['example.invalid']), true);
  assert.equal(recipientsAllowed(['a@example.invalid', 'b@real.example'], ['example.invalid']), false);
  assert.equal(recipientsAllowed(['b@real.example'], null), true);
  assert.deepEqual(
    [isDelivered('DELIVERED_LOCAL'), isDelivered('DELIVERED'), isDelivered('PENDING'), isDelivered(null)],
    [true, true, false, false],
  );
});

/** An adapter built from the given settings, with a transport that records what it is asked to send. */
function adapter(env: Record<string, string>) {
  const saved = { ...process.env };
  for (const key of [
    'MAIL_MODE',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'MAIL_FROM',
    'MAIL_SYSTEM_FROM',
    'MAIL_ALLOWED_RECIPIENT_DOMAINS',
    'MAIL_SEND_FROM',
  ])
    delete process.env[key];
  Object.assign(process.env, env);
  try {
    const mail = new LocalMailAdapter();
    const sent: Record<string, unknown>[] = [];
    (mail as unknown as { transport: unknown }).transport = {
      sendMail: async (message: { to: string[]; bcc?: string[] }) => {
        sent.push(message);
        return { accepted: [...message.to, ...(message.bcc ?? [])], rejected: [], messageId: 'relay-id' };
      },
    };
    return { mail, sent };
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test('through the relay an email goes out as written, from MAIL_FROM, to allowed recipients only', async () => {
  const { mail, sent } = adapter(relay);
  const result = await mail.deliver({
    eventId: 'evt-1',
    to: ['client@example.invalid'],
    subject: 'Invoice #4',
    text: 'Hello',
    replyTo: 'office@open-fieldwork.example',
    bcc: ['owner@test.example'],
  });
  assert.deepEqual(result, { destination: 'SMTP_RELAY', messageId: 'relay-id' });
  assert.deepEqual(
    [sent[0].from, sent[0].subject, sent[0].text, sent[0].messageId, sent[0].replyTo, sent[0].bcc],
    [
      { name: 'Greenway Services', address: 'billing@open-fieldwork.example' },
      'Invoice #4',
      'Hello',
      '<outbox-evt-1@open-fieldwork.example>',
      'office@open-fieldwork.example',
      ['owner@test.example'],
    ],
  );
  await assert.rejects(
    mail.deliver({ eventId: 'evt-2', to: ['client@real.example'], subject: 'S', text: 'T' }),
    MailRecipientNotAllowedError,
  );
  await assert.rejects(
    mail.deliver({
      eventId: 'evt-3',
      to: ['client@example.invalid'],
      subject: 'S',
      text: 'T',
      bcc: ['owner@real.example'],
    }),
    MailRecipientNotAllowedError,
    'a blind copy counts too',
  );
  assert.equal(sent.length, 1, 'nothing is sent to a recipient outside the allowlist');

  // Account-security email uses MAIL_SYSTEM_FROM when it is set.
  const system = adapter({ ...relay, MAIL_SYSTEM_FROM: 'Account security <security@open-fieldwork.example>' });
  await system.mail.deliver({
    eventId: 'evt-5',
    system: true,
    to: ['staff@example.invalid'],
    subject: 'Reset your password',
    text: 'Link',
  });
  await system.mail.deliver({ eventId: 'evt-6', to: ['client@example.invalid'], subject: 'Invoice', text: 'Hello' });
  assert.deepEqual(
    system.sent.map((message) => [message.from, message.messageId]),
    [
      [
        { name: 'Account security', address: 'security@open-fieldwork.example' },
        '<outbox-evt-5@open-fieldwork.example>',
      ],
      [
        { name: 'Greenway Services', address: 'billing@open-fieldwork.example' },
        '<outbox-evt-6@open-fieldwork.example>',
      ],
    ],
  );

  const local = adapter({ MAIL_MODE: 'local' });
  assert.deepEqual(
    await local.mail.deliver({ eventId: 'evt-4', to: ['anyone@real.example'], subject: 'Invoice #4', text: 'Hello' }),
    { destination: 'LOCAL_MAILPIT', messageId: 'relay-id' },
  );
  assert.deepEqual(
    [local.sent[0].subject, String(local.sent[0].text).endsWith('This is not evidence of delivery to a customer.')],
    ['[Local sandbox] Invoice #4', true],
    'the local sandbox keeps its marks',
  );
});

test('an address the server refuses is reported, and the email is not sent again to the others', async () => {
  const email = { eventId: 'evt-7', subject: 'Invoice #4', text: 'Hello' };
  const refusing = (...refused: string[]) => {
    const { mail } = adapter(relay);
    (mail as unknown as { transport: unknown }).transport = {
      sendMail: async (message: { to: string[]; bcc?: string[] }) => {
        const all = [...message.to, ...(message.bcc ?? [])];
        return {
          accepted: all.filter((address) => !refused.includes(address.toLowerCase())),
          rejected: all.filter((address) => refused.includes(address.toLowerCase())),
          messageId: 'relay-id',
        };
      },
    };
    return mail;
  };
  const to = ['client@example.invalid', 'Gone@example.invalid'];
  assert.deepEqual(await refusing('gone@example.invalid').deliver({ ...email, to }), {
    destination: 'SMTP_RELAY',
    messageId: 'relay-id',
    refused: ['Gone@example.invalid'],
  });
  assert.deepEqual(
    (await refusing('owner@test.example').deliver({ ...email, to, bcc: ['owner@test.example'] })).refused,
    ['owner@test.example'],
    "the sender's own copy is not needed for the clients' email",
  );
  await assert.rejects(
    refusing('client@example.invalid', 'gone@example.invalid').deliver({ ...email, to, bcc: ['owner@test.example'] }),
    (error: unknown) =>
      error instanceof MailProviderConfigurationError && error.message === 'RELAY_RECIPIENT_NOT_ACCEPTED',
    "only the sender's copy was accepted: it needs a person, not more copies",
  );
});

// The session tells screens how email leaves, so they stop always saying "local test mailbox".
test('the delivery mode screens are told: the local test mailbox, the relay, or not set up', () => {
  assert.equal(mailDeliveryMode(mailConfig({ MAIL_MODE: 'local' })), 'LOCAL_MAILPIT');
  assert.equal(mailDeliveryMode(mailConfig({})), 'DISABLED');
  assert.equal(mailDeliveryMode(mailConfig({ MAIL_MODE: 'disabled' })), 'DISABLED');
  assert.equal(mailDeliveryMode(mailConfig(relay)), 'SMTP_RELAY');
  assert.equal(
    mailDeliveryMode(mailConfig({ ...relay, MAIL_FROM: '' })),
    'DISABLED',
    'a relay that is not set up completely sends nothing',
  );
});

// 2026-10-21 (MAIL_MODE=ses): the Amazon SES API with the instance role. A fake SESv2 client stands in for AWS; the real
// nodemailer SES transport builds the raw message, so the test sees exactly what SES would receive.
const ses = {
  MAIL_MODE: 'ses',
  SES_REGION: 'ap-south-1',
  MAIL_FROM: 'Open Fieldwork <no-reply@open-fieldwork.example>',
  MAIL_ALLOWED_RECIPIENT_DOMAINS: 'example.invalid',
  MAIL_SEND_FROM: '2026-10-21T00:00:00Z',
};
function sesAdapter(
  env: Record<string, string>,
  reply: (input: {
    Content: { Raw: { Data: Uint8Array } };
    FromEmailAddress: string;
    Destination: { ToAddresses: string[] };
  }) => Promise<unknown>,
) {
  const saved = { ...process.env };
  for (const key of [
    'MAIL_MODE',
    'SES_REGION',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'MAIL_FROM',
    'MAIL_SYSTEM_FROM',
    'MAIL_ALLOWED_RECIPIENT_DOMAINS',
    'MAIL_SEND_FROM',
  ])
    delete process.env[key];
  Object.assign(process.env, env);
  try {
    const mail = new LocalMailAdapter();
    const commands: { input: Parameters<typeof reply>[0] }[] = [];
    (mail as unknown as { transport: unknown }).transport = sesTransport({
      config: { region: async () => 'ap-south-1' },
      send: async (command: unknown) => {
        commands.push(command as { input: Parameters<typeof reply>[0] });
        return reply((command as { input: Parameters<typeof reply>[0] }).input);
      },
    });
    return { mail, commands };
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test('SES API settings: a region and the provider sender rules, no SMTP settings; screens word it as an email provider', () => {
  const config = mailConfig(ses);
  assert.equal(config.sendFrom?.toISOString(), '2026-10-21T00:00:00.000Z');
  assert.deepEqual(
    { ...config, sendFrom: undefined },
    {
      enabled: true,
      mode: 'SES_API',
      host: 'email.ap-south-1.amazonaws.com',
      port: 443,
      region: 'ap-south-1',
      from: { name: 'Open Fieldwork', address: 'no-reply@open-fieldwork.example' },
      systemFrom: null,
      allowedDomains: ['example.invalid'],
      sendFrom: undefined,
    },
  );
  assert.equal(config.auth, undefined, 'no SMTP credentials');
  for (const [change, reason] of [
    [{ SES_REGION: '' }, /SES_REGION/],
    [{ SES_REGION: 'mumbai' }, /SES_REGION/],
    [{ MAIL_FROM: 'nobody' }, /MAIL_FROM/],
    [{ MAIL_ALLOWED_RECIPIENT_DOMAINS: '' }, /MAIL_ALLOWED_RECIPIENT_DOMAINS/],
    [{ MAIL_SEND_FROM: '' }, /MAIL_SEND_FROM/],
  ] as const) {
    const off = mailConfig({ ...ses, ...change });
    assert.deepEqual([off.enabled, off.mode], [false, 'SES_API']);
    assert.match(off.reason ?? '', reason);
  }
  assert.equal(
    mailConfig({ ...ses, MAIL_ALLOWED_RECIPIENT_DOMAINS: '', NODE_ENV: 'production' }).enabled,
    true,
    'production may send to anyone, like the relay',
  );
  assert.equal(mailDeliveryMode(mailConfig(ses)), 'SMTP_RELAY', 'screens: sent through the email provider');
  assert.equal(mailDeliveryMode(mailConfig({ ...ses, SES_REGION: '' })), 'DISABLED');
});

test('through the SES API an email goes out as the relay would send it, once, to allowed recipients only', async () => {
  const { mail, commands } = sesAdapter(ses, async () => ({ MessageId: '0109019a-ses-message' }));
  const result = await mail.deliver({
    eventId: 'evt-9',
    to: ['client@example.invalid'],
    subject: 'Invoice #9',
    text: 'Hello',
    replyTo: 'office@example.invalid',
    bcc: ['owner@example.invalid'],
    attachments: [
      { filename: 'invoice-9.pdf', content: Buffer.from('%PDF-1.4 synthetic'), contentType: 'application/pdf' },
    ],
  });
  assert.equal(result.destination, 'SES_API');
  assert.equal(commands.length, 1, 'one SendEmail call');
  const input = commands[0].input,
    raw = Buffer.from(input.Content.Raw.Data).toString('utf8');
  assert.match(input.FromEmailAddress, /no-reply@open-fieldwork.example/);
  assert.deepEqual(
    [...input.Destination.ToAddresses].sort(),
    ['client@example.invalid', 'owner@example.invalid'],
    'the blind copy is delivered through the envelope',
  );
  assert.match(
    raw,
    /^Message-ID: <outbox-evt-9@open-fieldwork\.example>$/m,
    'the stable Message-ID that bounce reports are matched by',
  );
  assert.match(raw, /^Subject: Invoice #9$/m);
  assert.match(raw, /^Reply-To: office@example\.invalid$/m);
  assert.doesNotMatch(raw, /^Bcc:/m, 'blind copies are not written into the message');
  assert.doesNotMatch(raw, /Local sandbox|not evidence of delivery/, 'no sandbox marks');
  assert.match(raw, /filename=invoice-9\.pdf/);
  await assert.rejects(
    mail.deliver({ eventId: 'evt-10', to: ['client@real.example'], subject: 'S', text: 'T' }),
    MailRecipientNotAllowedError,
  );
  assert.equal(commands.length, 1, 'nothing reaches SES for a recipient outside the allowlist');
});

test('SES API refusals: permanent ones need attention (never resent), throttling and outages are retried with a code', async () => {
  const failing = (name: string) =>
    sesAdapter(ses, async () => {
      throw Object.assign(new Error('synthetic'), { name, $metadata: { httpStatusCode: 400 } });
    });
  for (const [name, code] of [
    ['MessageRejected', 'SES_MESSAGE_REJECTED'],
    ['MailFromDomainNotVerifiedException', 'SES_MAIL_FROM_DOMAIN_NOT_VERIFIED'],
    ['SendingPausedException', 'SES_SENDING_PAUSED'],
    ['AccessDeniedException', 'SES_ACCESS_DENIED'],
  ] as const) {
    const { mail } = failing(name);
    await assert.rejects(
      mail.deliver({ eventId: 'evt-11', to: ['client@example.invalid'], subject: 'S', text: 'T' }),
      (error: unknown) => error instanceof MailProviderConfigurationError && (error as { code: string }).code === code,
      name,
    );
  }
  for (const [name, code] of [
    ['TooManyRequestsException', 'SES_TOO_MANY_REQUESTS'],
    ['LimitExceededException', 'SES_LIMIT_EXCEEDED'],
    ['CredentialsProviderError', 'SES_CREDENTIALS_PROVIDER_ERROR'],
    ['TimeoutError', 'SES_TIMEOUT_ERROR'],
  ] as const) {
    const { mail } = failing(name);
    await assert.rejects(
      mail.deliver({ eventId: 'evt-12', to: ['client@example.invalid'], subject: 'S', text: 'T' }),
      (error: unknown) =>
        !(error instanceof MailProviderConfigurationError) &&
        (error as { code: string }).code === code &&
        safeDeliveryError(error) === code,
      name,
    );
  }
  assert.equal(sesFailure(Object.assign(new Error('x'), { name: 'Some Strange Name!' })).message.length <= 40, true);
});

test('SES client: one request per outbox attempt, and a hung connection fails within the deadline, inside the lease', async () => {
  assert.equal(SES_CLIENT_SETTINGS.maxAttempts, 1, 'the SDK never resends SendEmail by itself');
  const { connectionTimeout, requestTimeout, socketTimeout, throwOnRequestTimeout } =
    SES_CLIENT_SETTINGS.requestHandler;
  assert.equal(throwOnRequestTimeout, true);
  assert.ok(
    connectionTimeout + Math.max(requestTimeout, socketTimeout) < DELIVERY_LEASE_MS,
    'the call ends before another worker may claim the email',
  );
  // A server that accepts the request and never answers, with the same handler settings but a short deadline.
  const sockets = new Set<import('node:net').Socket>();
  const server = createServer(() => {
    /* never answers */
  });
  server.on('connection', (socket) => sockets.add(socket));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const port = (server.address() as AddressInfo).port;
    const client = new SESv2Client({
      region: 'ap-south-1',
      endpoint: `http://127.0.0.1:${port}`,
      credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'synthetic-secret' },
      ...SES_CLIENT_SETTINGS,
      requestHandler: { ...SES_CLIENT_SETTINGS.requestHandler, requestTimeout: 300, socketTimeout: 300 },
    });
    const started = Date.now();
    const error = await sesTransport(client)
      .sendMail({
        from: 'Open Fieldwork <no-reply@open-fieldwork.example>',
        to: 'client@example.invalid',
        subject: 'S',
        text: 'T',
      })
      .then(
        () => null,
        (failure: unknown) => failure,
      );
    assert.ok(error, 'the hung request fails');
    assert.ok(Date.now() - started < 5_000, 'within the deadline');
    assert.equal(
      (sesFailure(error) as Error & { code: string }).code,
      'SES_TIMEOUT_ERROR',
      'and is retried later by the outbox, not by the SDK',
    );
    client.destroy();
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((done) => server.close(done));
  }
});
