import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { Prisma } = require('@prisma/client');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Online-booking-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  worker;
const delivered = [];
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const weekdayHours = (open, close) => ({
  mon: { open, close },
  tue: { open, close },
  wed: { open, close },
  thu: { open, close },
  fri: { open, close },
  sat: null,
  sun: null,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Online booking verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Online booking isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, passwordHash, active, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, fieldA, fieldB, former, outsider] = await Promise.all([
    user('bk-admin', 'ADMIN'),
    user('bk-office', 'OFFICE'),
    user('bk-field-a', 'FIELD'),
    user('bk-field-b', 'FIELD'),
    user('bk-former', 'FIELD', company.id, false),
    user('bk-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, fieldA, fieldB, former, outsider };
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });
  let ready = false;
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Online booking API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Online booking API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, fieldA, outsider].map(login),
  );
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const row of [company, foreign])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

// The contract in docs/features/online-booking.md.
const contact = (extra = {}) => ({
  firstName: 'Meera',
  lastName: 'Iyer',
  email: `meera-${suffix}@example.invalid`,
  phone: '+91 90000 00000',
  address: '5 Synthetic Road',
  city: 'Pune',
  postalCode: '411 045',
  ...extra,
});
const submit = (slug, body, sender) =>
  api(
    'POST',
    `/public/request-forms/${slug}/submissions`,
    { contact: contact(), consent: true, answers: {}, idempotencyKey: randomUUID(), ...body },
    null,
    { 'X-Forwarded-For': sender },
  );
const formBody = (booking, extra = {}) => ({
  title: 'Book an assessment',
  pages: true,
  active: true,
  isDefault: false,
  sections: [],
  ...(booking ? { booking } : {}),
  ...extra,
});
const deliver = async (type, requestId) => {
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, payload: { path: ['requestId'], equals: requestId } },
    orderBy: { createdAt: 'desc' },
  });
  assert.equal(await worker.runOnce(new Date(Date.now() + 1000), event.id), true);
  return { event: await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }), message: delivered.at(-1) };
};
/** The UTC instant of a Kolkata (UTC+05:30) wall-clock time. */
const kolkata = (date, time) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 330 * 60_000).toISOString();

test('online booking, approval and service areas', async (t) => {
  let form, shown, day, held, second, third;
  const booking = () => ({
    kind: 'ASSESSMENT',
    minutes: 60,
    interval: 60,
    earliestDays: 1,
    buffer: 0,
    approval: true,
    memberIds: [users.fieldA.id, users.fieldB.id],
  });

  await t.test(
    'administrators set the service area and member hours; booking forms need business hours, an area and active members',
    async () => {
      const settings = await ok('GET', '/booking/settings');
      assert.deepEqual([settings.timeZone, settings.businessHours, settings.serviceArea], ['Asia/Kolkata', null, []]);
      assert.ok(
        settings.members.every((member) => member.hours === null) &&
          !settings.members.some((member) => member.id === users.former.id),
        'active members, following business hours',
      );
      assert.equal((await api('POST', '/request-forms', formBody(booking()))).data.code, 'BUSINESS_HOURS_MISSING');
      assert.equal(
        (await api('POST', '/request-forms', formBody(null, { serviceAreaOnly: true }))).data.code,
        'SERVICE_AREA_MISSING',
      );
      await db.company.update({ where: { id: company.id }, data: { businessHours: weekdayHours('09:00', '17:00') } });
      assert.equal((await api('PUT', '/booking/service-area', { codes: ['411 001', 'bad code!'] })).status, 400);
      assert.deepEqual(
        (await ok('PUT', '/booking/service-area', { codes: ['411 001', '4110*', 'sw1a 1aa', '411001'] })).serviceArea,
        ['4110*', '411001', 'SW1A1AA'],
      );
      assert.deepEqual(
        (await ok('PUT', `/booking/members/${users.fieldB.id}/hours`, { hours: weekdayHours('13:00', '17:00') })).hours
          .mon,
        { open: '13:00', close: '17:00' },
      );
      assert.equal(
        (
          await api('PUT', `/booking/members/${users.fieldB.id}/hours`, {
            hours: { ...weekdayHours('13:00', '17:00'), mon: { open: '17:00', close: '13:00' } },
          })
        ).status,
        400,
        'opening before closing',
      );
      for (const memberIds of [[users.former.id], [users.outsider.id], []])
        assert.equal(
          (await api('POST', '/request-forms', formBody({ ...booking(), memberIds }))).status,
          400,
          'active members of the company',
        );
      for (const change of [{ interval: 45 }, { minutes: 20 }, { buffer: 15 }, { kind: 'JOB' }])
        assert.equal(
          (await api('POST', '/request-forms', formBody({ ...booking(), ...change }))).status,
          400,
          JSON.stringify(change),
        );
      form = await ok('POST', '/request-forms', formBody(booking(), { serviceAreaOnly: true }));
      assert.deepEqual(
        [form.serviceAreaOnly, form.booking],
        [
          true,
          {
            kind: 'ASSESSMENT',
            minutes: 60,
            interval: 60,
            earliestDays: 1,
            buffer: 0,
            approval: true,
            memberIds: [users.fieldA.id, users.fieldB.id].sort(),
          },
        ],
      );
      assert.equal(
        (await api('PUT', '/booking/service-area', { codes: [] })).data.code,
        'SERVICE_AREA_IN_USE',
        'the area stays while a form needs it',
      );
      for (const [method, path, body] of [
        ['GET', '/booking/settings'],
        ['PUT', '/booking/service-area', { codes: ['411001'] }],
        ['PUT', `/booking/members/${users.fieldA.id}/hours`, { hours: null }],
      ])
        assert.equal(
          (await api(method, path, body, officeCookie)).status,
          403,
          `${method} ${path} is for administrators`,
        );
      assert.equal(
        (await api('PUT', `/booking/members/${users.fieldA.id}/hours`, { hours: null }, foreignCookie)).status,
        404,
        "another company's member",
      );
    },
  );

  await t.test(
    "the public form offers times from opening, at the interval, within each member's hours, and checks postal codes",
    async () => {
      shown = await ok('GET', `/public/request-forms/${form.slug}`, undefined, null);
      assert.deepEqual(
        [
          shown.serviceAreaOnly,
          shown.booking.kind,
          shown.booking.minutes,
          shown.booking.approval,
          shown.booking.available,
          shown.booking.timeZone,
          shown.booking.openDays,
        ],
        [true, 'ASSESSMENT', 60, true, true, 'Asia/Kolkata', ['mon', 'tue', 'wed', 'thu', 'fri']],
      );
      assert.equal(shown.booking.memberIds, undefined, 'members stay private');
      assert.deepEqual(
        await ok('POST', `/public/request-forms/${form.slug}/service-area`, { postalCode: '411 045' }, null),
        { inArea: true },
      );
      assert.deepEqual(
        await ok('POST', `/public/request-forms/${form.slug}/service-area`, { postalCode: '560001' }, null),
        { inArea: false },
      );
      const week = await ok('GET', `/public/request-forms/${form.slug}/availability?days=7`, undefined, null);
      assert.equal(
        week.days[0].date,
        shown.booking.earliest,
        'from the earliest day: one open business day after today',
      );
      assert.ok(
        week.days.length === 7 &&
          week.days.every((row) =>
            ['sat', 'sun'].includes(row.weekday) ? row.times.length === 0 : row.times.length === 8,
          ),
        JSON.stringify(week.days),
      );
      day = week.days.find((row) => row.times.length === 8).date;
      assert.deepEqual(week.days.find((row) => row.date === day).times, [
        '09:00',
        '10:00',
        '11:00',
        '12:00',
        '13:00',
        '14:00',
        '15:00',
        '16:00',
      ]);
      assert.equal(
        (await api('GET', `/public/request-forms/${form.slug}/availability?from=2026-13-01`, undefined, null)).status,
        400,
      );
      const plain = await ok('POST', '/request-forms', formBody(null, { title: 'Plain request' }));
      assert.equal(
        (await api('GET', `/public/request-forms/${plain.slug}/availability`, undefined, null)).status,
        404,
        'request forms take no bookings',
      );
    },
  );

  await t.test(
    'a booking holds an assessment for approval, goes to a free member, and a taken time is refused',
    async () => {
      const missing = await submit(form.slug, {}, '10.1.0.1');
      assert.deepEqual([missing.status, missing.data.booking], [400, 'Choose a date and time']);
      const outside = await submit(
        form.slug,
        { contact: contact({ postalCode: '560001' }), booking: { date: day, time: '09:00' } },
        '10.1.0.1',
      );
      assert.equal(outside.status, 400);
      assert.match(outside.data.contact.postalCode, /does not take online requests in this area/);
      const first = await submit(form.slug, { booking: { date: day, time: '09:00' } }, '10.1.0.1');
      assert.equal(first.status, 201, JSON.stringify(first.data));
      assert.deepEqual([first.data.title, first.data.booking.pending], ['Request sent', true]);
      assert.match(first.data.message, /will confirm your appointment for .* at 09:00 \(Asia\/Kolkata\)\./);
      held = await db.serviceRequest.findFirstOrThrow({
        where: { companyId: company.id, formId: form.id },
        include: { assessment: { include: { assignments: true } } },
      });
      assert.deepEqual(
        [
          held.status,
          held.approvalPending,
          !!held.bookedAt,
          held.approvedAt,
          held.assessment.startAt.toISOString(),
          held.assessment.anytime,
          held.assessment.assignments.map((row) => row.userId),
        ],
        ['ASSESSMENT', true, true, null, kolkata(day, '09:00'), false, [users.fieldA.id]],
      );
      assert.equal((await ok('GET', `/requests/${held.id}`, undefined, officeCookie)).displayStatus, 'NEEDS_APPROVAL');
      // The client hub shows the held time as awaiting approval, and the client cannot confirm it yet.
      const heldToken = new URLSearchParams(
        new URL((await ok('POST', `/clients/${held.clientId}/portal-access`, {}, officeCookie)).url).hash.slice(1),
      ).get('token');
      const heldHub = await api('GET', '/portal', undefined, null, { 'x-portal-token': heldToken });
      assert.equal(heldHub.data.assessments.find((row) => row.id === held.assessment.id).awaitingApproval, true);
      const heldConfirm = await api('POST', `/portal/assessments/${held.assessment.id}/confirm`, {}, null, {
        'x-portal-token': heldToken,
      });
      assert.deepEqual(
        [heldConfirm.status, heldConfirm.data.message],
        [409, 'This booking is waiting for the business to accept it'],
      );
      assert.equal(
        (await ok('GET', '/requests?status=NEEDS_APPROVAL', undefined, officeCookie)).some((row) => row.id === held.id),
        true,
      );
      assert.equal(
        (await ok('GET', '/requests?status=UPCOMING', undefined, officeCookie)).some((row) => row.id === held.id),
        false,
      );
      const board = await ok('GET', '/pipeline', undefined, officeCookie);
      assert.ok(
        board.stages.find((stage) => stage.key === 'NEW_REQUEST').items.some((item) => item.id === held.id),
        'pending bookings sit in the New column',
      );
      const after09 = (
        await ok('GET', `/public/request-forms/${form.slug}/availability?from=${day}&days=1`, undefined, null)
      ).days[0].times;
      assert.deepEqual(after09.slice(0, 2), ['10:00', '11:00'], 'the held time is no longer offered');
      const before = await db.serviceRequest.count({ where: { companyId: company.id } });
      const taken = await submit(
        form.slug,
        { contact: contact({ email: `late-${suffix}@example.invalid` }), booking: { date: day, time: '09:00' } },
        '10.1.0.2',
      );
      assert.deepEqual([taken.status, taken.data.code], [409, 'SLOT_TAKEN']);
      assert.equal(
        await db.serviceRequest.count({ where: { companyId: company.id } }),
        before,
        'nothing is created for a taken time',
      );
      // At 13:00 both are free: bk-field-b has booked nothing that day, so the booking goes to them, and the next to bk-field-a.
      const b = await submit(
        form.slug,
        { contact: contact({ email: `second-${suffix}@example.invalid` }), booking: { date: day, time: '13:00' } },
        '10.1.0.3',
      );
      const a = await submit(
        form.slug,
        { contact: contact({ email: `third-${suffix}@example.invalid` }), booking: { date: day, time: '13:00' } },
        '10.1.0.4',
      );
      assert.deepEqual([b.status, a.status], [201, 201]);
      second = await db.serviceRequest.findFirstOrThrow({
        where: { companyId: company.id, client: { email: `second-${suffix}@example.invalid` } },
        include: { assessment: { include: { assignments: true } } },
      });
      third = await db.serviceRequest.findFirstOrThrow({
        where: { companyId: company.id, client: { email: `third-${suffix}@example.invalid` } },
        include: { assessment: { include: { assignments: true } } },
      });
      assert.deepEqual(
        [second.assessment.assignments[0].userId, third.assessment.assignments[0].userId],
        [users.fieldB.id, users.fieldA.id],
        'the member with fewer booked minutes first',
      );
      assert.equal(
        (
          await submit(
            form.slug,
            { contact: contact({ email: `fourth-${suffix}@example.invalid` }), booking: { date: day, time: '13:00' } },
            '10.1.0.5',
          )
        ).status,
        409,
        'both members are taken at 13:00',
      );
      assert.equal(
        await db.outboxEvent.count({ where: { companyId: company.id, type: 'request.booking_confirmed' } }),
        0,
        'no confirmation while a booking awaits approval',
      );
      const { message } = await deliver('request.form_submitted', held.id);
      assert.match(message.subject, /^Booking needs approval: Meera Iyer, .* at 09:00 \(Asia\/Kolkata\)$/);
      assert.ok(
        message.text.includes('with bk-field-a') && message.text.includes('held until you accept or decline'),
        message.text,
      );
      assert.equal((await ok('GET', '/dashboard', undefined, officeCookie)).stats.requestsNeedingApproval, 3);
    },
  );

  await t.test(
    'a held booking cannot be moved, converted or timed; accepting confirms it once and emails the client',
    async () => {
      assert.equal(
        (await api('PATCH', `/assessments/${held.assessment.id}`, { schedule: 'ANYTIME', date: day })).data.code,
        'BOOKING_PENDING',
      );
      assert.equal(
        (await api('POST', `/requests/${held.id}/convert`, { target: 'quote' })).data.code,
        'BOOKING_PENDING',
      );
      assert.equal(
        (
          await api(
            'POST',
            '/timers/start',
            { assessmentId: held.assessment.id, expectedActiveId: null, idempotencyKey: randomUUID() },
            fieldCookie,
          )
        ).data.code,
        'BOOKING_PENDING',
      );
      assert.equal((await api('POST', `/requests/${held.id}/booking/accept`, {}, fieldCookie)).status, 403);
      assert.equal((await api('POST', `/requests/${held.id}/booking/accept`, {}, foreignCookie)).status, 404);
      const accepted = await ok('POST', `/requests/${held.id}/booking/accept`, {}, officeCookie);
      assert.deepEqual([accepted.accepted, accepted.emailed], [true, true]);
      const row = await db.serviceRequest.findUniqueOrThrow({ where: { id: held.id } });
      assert.deepEqual(
        [row.approvalPending, row.approvedById, !!row.approvedAt, row.status],
        [false, users.office.id, true, 'ASSESSMENT'],
      );
      assert.notEqual(
        (await ok('GET', `/requests/${held.id}`, undefined, officeCookie)).displayStatus,
        'NEEDS_APPROVAL',
      );
      assert.deepEqual(
        (await ok('POST', `/requests/${held.id}/booking/accept`, {}, officeCookie)).emailed,
        false,
        'accepting again changes nothing',
      );
      assert.equal(
        await db.outboxEvent.count({ where: { companyId: company.id, type: 'request.booking_confirmed' } }),
        1,
      );
      const { event, message } = await deliver('request.booking_confirmed', held.id);
      assert.equal(event.status, 'DELIVERED_LOCAL');
      assert.deepEqual(
        [message.to, message.subject],
        [[`meera-${suffix}@example.invalid`], `Your appointment with ${company.name} is booked`],
      );
      assert.ok(
        message.text.includes('at 09:00 (Asia/Kolkata) at 5 Synthetic Road, Pune.') &&
          message.text.includes('bk-field-a will visit.'),
        message.text,
      );
      assert.equal(
        (await api('POST', `/requests/${held.id}/booking/decline`, {}, officeCookie)).data.code,
        'NOT_PENDING',
      );
      const internal = await ok('POST', '/requests', { title: 'Phoned in', clientId: held.clientId }, officeCookie);
      assert.equal(
        (await api('POST', `/requests/${internal.id}/booking/accept`, {}, officeCookie)).data.code,
        'NOT_BOOKED',
      );
    },
  );

  await t.test(
    'declining marks the request lost, frees the time and emails the note; marking lost also releases a hold',
    async () => {
      const declined = await ok(
        'POST',
        `/requests/${second.id}/booking/decline`,
        { message: 'Sorry, we cannot make 13:00 that day. Please call us to find another time.' },
        officeCookie,
      );
      assert.deepEqual([declined.declined, declined.emailed], [true, true]);
      const row = await db.serviceRequest.findUniqueOrThrow({
        where: { id: second.id },
        include: { assessment: true },
      });
      assert.deepEqual(
        [row.status, row.approvalPending, row.lostReason, row.lostById, row.assessment.status],
        ['ARCHIVED', false, 'Booking declined', users.office.id, 'CANCELLED'],
      );
      const { message } = await deliver('request.booking_declined', second.id);
      assert.deepEqual(
        [message.to, message.subject, message.text],
        [
          [`second-${suffix}@example.invalid`],
          `Your booking with ${company.name}`,
          'Sorry, we cannot make 13:00 that day. Please call us to find another time.',
        ],
      );
      assert.ok(
        (
          await ok('GET', `/public/request-forms/${form.slug}/availability?from=${day}&days=1`, undefined, null)
        ).days[0].times.includes('13:00'),
        'the declined time is offered again',
      );
      assert.deepEqual(
        (await ok('POST', `/requests/${second.id}/booking/decline`, {}, officeCookie)).emailed,
        false,
        'declining again changes nothing',
      );
      await ok('POST', `/pipeline/requests/${third.id}/lost`, { reason: 'Client went elsewhere' }, officeCookie);
      const lost = await db.serviceRequest.findUniqueOrThrow({
        where: { id: third.id },
        include: { assessment: true },
      });
      assert.deepEqual([lost.status, lost.approvalPending, lost.assessment.status], ['ARCHIVED', false, 'CANCELLED']);
      assert.equal(
        await db.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'request.booking_declined',
            payload: { path: ['requestId'], equals: third.id },
          },
        }),
        0,
        'Mark as lost sends no note',
      );
      assert.equal((await ok('GET', '/dashboard', undefined, officeCookie)).stats.requestsNeedingApproval, 0);
    },
  );

  await t.test(
    'without approval a booking is confirmed at once; buffers keep space around work; stale confirmations are not sent',
    async () => {
      const direct = await ok(
        'POST',
        '/request-forms',
        formBody(
          {
            kind: 'ASSESSMENT',
            minutes: 90,
            interval: 30,
            earliestDays: 1,
            buffer: 30,
            approval: false,
            memberIds: [users.fieldA.id],
          },
          { title: 'Book straight away' },
        ),
      );
      const times = (
        await ok('GET', `/public/request-forms/${direct.slug}/availability?from=${day}&days=1`, undefined, null)
      ).days[0].times;
      // bk-field-a holds 09:00–10:00 (accepted) on that day: 90 minutes plus a 30-minute buffer starts at 10:30 at the earliest.
      assert.deepEqual(times.slice(0, 3), ['10:30', '11:00', '11:30']);
      assert.equal(times.at(-1), '15:30', 'the last 90 minutes end at 17:00');
      const booked = await submit(
        direct.slug,
        { contact: contact({ email: `direct-${suffix}@example.invalid` }), booking: { date: day, time: '10:30' } },
        '10.1.0.6',
      );
      assert.equal(booked.status, 201, JSON.stringify(booked.data));
      assert.deepEqual([booked.data.title, booked.data.booking.pending], ["You're booked", false]);
      const row = await db.serviceRequest.findFirstOrThrow({ where: { companyId: company.id, formId: direct.id } });
      assert.deepEqual(
        [row.status, row.approvalPending, row.approvedAt, !!row.bookedAt],
        ['ASSESSMENT', false, null, true],
      );
      assert.equal(
        await db.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'request.booking_confirmed',
            payload: { path: ['requestId'], equals: row.id },
          },
        }),
        1,
        'the client is confirmed at once',
      );
      const repeat = await submit(
        direct.slug,
        {
          contact: contact({ email: `direct-${suffix}@example.invalid` }),
          booking: { date: day, time: '10:30' },
          idempotencyKey: row.submissionKey,
        },
        '10.1.0.6',
      );
      assert.deepEqual(
        [repeat.status, repeat.data.booking.pending, await db.serviceRequest.count({ where: { formId: direct.id } })],
        [201, false, 1],
        'a repeated submission is the same booking',
      );
      // Archived before the worker ran: the queued confirmation is not sent.
      await ok('PATCH', `/requests/${row.id}`, { action: 'archive' });
      const { event } = await deliver('request.booking_confirmed', row.id);
      assert.deepEqual([event.status, event.lastError], ['NEEDS_CONFIGURATION', 'BOOKING_NOT_CONFIRMED']);
      await db.company.update({ where: { id: company.id }, data: { businessHours: Prisma.DbNull } });
      const closed = await ok('GET', `/public/request-forms/${direct.slug}`, undefined, null);
      assert.equal(closed.booking.available, false, 'without business hours the form takes no bookings');
      assert.equal(
        (await submit(direct.slug, { booking: { date: day, time: '11:00' } }, '10.1.0.7')).data.code,
        'BOOKING_UNAVAILABLE',
      );
      // Open one day a week, 30 open days of notice end after the last day clients may book.
      const closedDay = { tue: null, wed: null, thu: null, fri: null };
      await db.company.update({
        where: { id: company.id },
        data: { businessHours: { ...weekdayHours('09:00', '17:00'), ...closedDay } },
      });
      const far = await ok(
        'POST',
        '/request-forms',
        formBody({ ...booking(), earliestDays: 30 }, { title: 'Far ahead' }),
      );
      assert.equal(
        (await ok('GET', `/public/request-forms/${far.slug}`, undefined, null)).booking.available,
        false,
        'a form that can never offer a time says so',
      );
      assert.equal(
        (await ok('GET', `/public/request-forms/${direct.slug}`, undefined, null)).booking.available,
        true,
        'one day of notice still fits',
      );
      await db.company.update({ where: { id: company.id }, data: { businessHours: weekdayHours('09:00', '17:00') } });
    },
  );
});
