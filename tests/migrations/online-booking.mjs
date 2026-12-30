// node --env-file=.env tests/migrations/online-booking.mjs
// Checks the rules of these tables in one exactly named throwaway local database with every migration applied, never
// the main database.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const connection = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname));
assert.equal(connection.protocol, 'postgresql:');
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
const username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
const database = `fieldwork_migration_book_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_book_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const sha = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, db = database, failure = false) {
  assert.ok(db === 'postgres' || db === database);
  const result = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'VERBOSITY=verbose',
      '-U',
      username,
      '-d',
      db,
    ],
    { input: text, encoding: 'utf8' },
  );
  if (failure) {
    assert.notEqual(result.status, 0, 'Expected database invariant rejection');
    return result.stderr;
  }
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1800));
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/online-booking.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-17T07:00:00.000'";
try {
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
  sql(`CREATE DATABASE ${identifier(database)};`, 'postgres');
  created = true;
  evidence.postgresqlVersion = sql('SHOW server_version;');
  const apply = (name) => {
    const source = readFileSync(resolve(dir, name, 'migration.sql'), 'utf8');
    sql(source);
    evidence.migrationSha256[name] = sha(source);
  };
  migrations.forEach(apply);
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Booking fixture A','Asia/Kolkata'),('co-b','Booking fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin A','x','ADMIN'),('u-f','co-a','f@example.invalid','Field F','x','FIELD'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "RequestForm" (id,"companyId",slug,title,sections,"createdById","updatedAt") VALUES ('f-old','co-a','oldform000000001','Lawn request','[]','u-a',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-old','co-a','client-a','Existing request',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"formId",answers,"consentGiven","submissionKey","updatedAt") VALUES ('req-online','co-a','client-a','Lawn request','f-old','[]',true,'0f8fad5b-d9cb-469f-a165-70867728950e',${at});
    COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('areas', (SELECT jsonb_agg(DISTINCT cardinality("serviceAreaCodes")) FROM "Company"), 'hours', (SELECT count(*) FROM "User" WHERE "bookingHours" IS NOT NULL), 'booking', (SELECT count(*) FROM "RequestForm" WHERE "bookingKind" IS NOT NULL OR "bookingApproval" OR "serviceAreaOnly"), 'booked', (SELECT count(*) FROM "ServiceRequest" WHERE "bookedAt" IS NOT NULL OR "approvalPending" OR "approvedAt" IS NOT NULL));`,
    ),
    { areas: [0], hours: 0, booking: 0, booked: 0 },
  );
  evidence.checks.push(
    'A company starts without a service area, a user without booking hours, a form without booking and a request not booked',
  );
  sql(`UPDATE "Company" SET "serviceAreaCodes" = ARRAY['411001','4110*','SW1A1AA'] WHERE id='co-a';`);
  sql(
    `UPDATE "User" SET "bookingHours" = '{"mon":{"open":"09:00","close":"17:00"},"tue":null,"wed":null,"thu":null,"fri":null,"sat":null,"sun":null}' WHERE id='u-f';`,
  );
  const form = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      slug: `book${id.replace(/[^a-z0-9]/g, '')}000000000`.slice(0, 16),
      bookingKind: 'ASSESSMENT',
      bookingMinutes: 60,
      bookingInterval: 30,
      bookingEarliestDays: 1,
      bookingBuffer: 30,
      bookingApproval: true,
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "RequestForm" (id,title,sections,"createdById","updatedAt",${columns.map(identifier).join(',')}) VALUES (${quote(id)},'Book an assessment','[]','u-a',${at},${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'string' ? quote(row[key]) : String(row[key]))).join(',')});`;
  };
  sql(form('f-book', { slug: 'bookform00000001', serviceAreaOnly: true }));
  sql(
    `INSERT INTO "RequestFormBookable" ("companyId","formId","userId") VALUES ('co-a','f-book','u-a'),('co-a','f-book','u-f');`,
  );
  const request = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      clientId: 'client-a',
      title: 'Book an assessment',
      formId: 'f-book',
      answers: '[]',
      consentGiven: true,
      submissionKey: randomUUID(),
      status: 'ASSESSMENT',
      bookedAt: '2026-10-17T07:00:00.000',
      approvalPending: true,
      approvedAt: null,
      approvedById: null,
      ...fields,
    };
    // A request is created as new and then booked, as the API does.
    const { status, approvalPending, approvedAt, approvedById, ...insert } = row;
    const value = (item) => (item === null ? 'NULL' : typeof item === 'boolean' ? String(item) : quote(item));
    const columns = Object.keys(insert);
    return `BEGIN; INSERT INTO "ServiceRequest" (id,"updatedAt",${columns.map(identifier).join(',')}) VALUES (${quote(id)},${at},${columns.map((key) => value(insert[key])).join(',')}); UPDATE "ServiceRequest" SET status=${quote(status)}, "approvalPending"=${approvalPending}, "approvedAt"=${value(approvedAt)}, "approvedById"=${value(approvedById)} WHERE id=${quote(id)}; COMMIT;`;
  };
  sql(request('req-pending'));
  sql(request('req-approved', { approvalPending: false, approvedAt: '2026-10-17T08:00:00.000', approvedById: 'u-a' }));
  sql(request('req-confirmed', { approvalPending: false }));
  evidence.checks.push(
    'A service area with exact and prefix codes, member booking hours, an assessment booking form with two bookable members, and pending, approved and automatically confirmed bookings commit',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const area = (codes) => `UPDATE "Company" SET "serviceAreaCodes" = ${codes} WHERE id='co-b';`;
  reject('service area codes are stored upper case', area(`ARRAY['sw1a1aa']`), 'Company_service_area_check');
  reject('service area codes have no spaces', area(`ARRAY['SW1A 1AA']`), 'Company_service_area_check');
  reject('service area codes have at least two characters', area(`ARRAY['4*']`), 'Company_service_area_check');
  reject('a star only ends a prefix', area(`ARRAY['41*1']`), 'Company_service_area_check');
  reject('no empty entries in the service area', area(`ARRAY['411001', NULL]`), 'Company_service_area_check');
  reject(
    'at most 500 service area codes',
    area(`(SELECT array_agg(lpad(n::text, 6, '0')) FROM generate_series(1, 501) n)`),
    'Company_service_area_check',
  );
  reject('a service area is never null', area('NULL'), 'Company_service_area_check');
  reject(
    'booking hours are an object',
    `UPDATE "User" SET "bookingHours" = '[]' WHERE id='u-b';`,
    'User_booking_hours_check',
  );
  reject('a request form has no booking settings', form('x1', { bookingKind: null }), 'RequestForm_booking_check');
  reject(
    'a request form does not require approval',
    form('x2', {
      bookingKind: null,
      bookingMinutes: null,
      bookingInterval: null,
      bookingEarliestDays: null,
      bookingBuffer: null,
    }),
    'RequestForm_booking_check',
  );
  reject('only assessment booking for now', form('x3', { bookingKind: 'JOB' }), 'RequestForm_booking_check');
  reject('durations are whole quarter hours', form('x4', { bookingMinutes: 20 }), 'RequestForm_booking_check');
  reject('durations are at most 12 hours', form('x5', { bookingMinutes: 735 }), 'RequestForm_booking_check');
  reject('slot intervals are 30 minutes to 4 hours', form('x6', { bookingInterval: 45 }), 'RequestForm_booking_check');
  reject(
    'the earliest day is at most 30 open days away',
    form('x7', { bookingEarliestDays: 31 }),
    'RequestForm_booking_check',
  );
  reject('buffers are 0, 30 or 60 minutes', form('x8', { bookingBuffer: 15 }), 'RequestForm_booking_check');
  reject('a booking form sets every booking setting', form('x9', { bookingBuffer: null }), 'RequestForm_booking_check');
  reject(
    "bookable members are of the form's company",
    `INSERT INTO "RequestFormBookable" ("companyId","formId","userId") VALUES ('co-a','f-book','u-b');`,
    'RequestFormBookable_user_scope_fkey',
  );
  reject(
    'bookable rows keep the form in its company',
    `INSERT INTO "RequestFormBookable" ("companyId","formId","userId") VALUES ('co-b','f-book','u-b');`,
    'RequestFormBookable_form_scope_fkey',
  );
  reject(
    'only online submissions are booked',
    request('x10', { formId: null, answers: null, consentGiven: null, submissionKey: null, approvalPending: false }),
    'ServiceRequest_booking_check',
  );
  reject('a pending booking was booked online', request('x11', { bookedAt: null }), 'ServiceRequest_booking_check');
  reject('a pending booking has an assessment', request('x12', { status: 'NEW' }), 'ServiceRequest_booking_check');
  reject(
    'a pending booking is not approved',
    request('x13', { approvedAt: '2026-10-17T08:00:00.000', approvedById: 'u-a' }),
    'ServiceRequest_booking_check',
  );
  reject(
    'an approval names the approver',
    request('x14', { approvalPending: false, approvedAt: '2026-10-17T08:00:00.000' }),
    'ServiceRequest_booking_check',
  );
  reject(
    'only booked requests are approved',
    request('x15', {
      bookedAt: null,
      approvalPending: false,
      approvedAt: '2026-10-17T08:00:00.000',
      approvedById: 'u-a',
    }),
    'ServiceRequest_booking_check',
  );
  reject(
    "the approver is of the request's company",
    request('x16', { approvalPending: false, approvedAt: '2026-10-17T08:00:00.000', approvedById: 'u-b' }),
    'ServiceRequest_approver_scope_fkey',
  );
  reject(
    'archiving a pending booking also releases it',
    `UPDATE "ServiceRequest" SET status='ARCHIVED' WHERE id='req-pending';`,
    'ServiceRequest_booking_check',
  );
  reject('a bookable member cannot be deleted', `DELETE FROM "User" WHERE id='u-f';`, 'RequestFormBookable_');
  assert.equal(
    sql(`SELECT count(*) FROM "ServiceRequest" WHERE "bookedAt" IS NOT NULL;`),
    '3',
    'rejected statements left rows unchanged',
  );
  sql(`UPDATE "ServiceRequest" SET status='ARCHIVED', "approvalPending"=false WHERE id='req-pending';`);
  evidence.checks.push('Archiving a pending booking commits once the hold is released');
  sql(`DELETE FROM "RequestForm" WHERE id='f-book';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('bookable', (SELECT count(*) FROM "RequestFormBookable"), 'requests', (SELECT count(*) FROM "ServiceRequest" WHERE "bookedAt" IS NOT NULL AND "formId" IS NULL));`,
    ),
    { bookable: 0, requests: 3 },
    'deleting the form drops its bookable members and keeps its bookings',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} bad service-area codes and lists, booking hours that are not an object, incomplete or out-of-range booking settings, job booking, cross-company bookable members and approvers, pending bookings that are not online, open or unapproved, approvals without an approver or booking, archiving a held booking and deleting a bookable member rejected; deleting a form drops its bookable members and keeps its bookings`,
  );
  evidence.status = 'PASS';
} catch (error) {
  failure = error;
  evidence.status = 'FAIL';
  evidence.error = String(error.message ?? error).slice(0, 1800);
} finally {
  if (created) {
    try {
      assert.match(database, exactName);
      sql(`DROP DATABASE ${identifier(database)} WITH (FORCE);`, 'postgres');
      assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
      evidence.cleanup = 'EXACT_DATABASE_DROPPED_AND_ABSENCE_VERIFIED';
    } catch (error) {
      evidence.cleanup = 'FAILED';
      evidence.status = 'FAIL';
      evidence.cleanupError = String(error.message).slice(0, 1000);
      failure ??= error;
    }
  } else evidence.cleanup = 'DATABASE_NOT_CREATED';
  evidence.completedAt = new Date().toISOString();
  const output = resolve(root, 'test-results/evidence/online-booking-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Online booking rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
