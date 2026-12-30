// node --env-file=.env tests/migrations/job-booking.mjs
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
const database = `fieldwork_migration_jobb_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_jobb_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/job-booking.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Job booking fixture A','Asia/Kolkata'),('co-b','Job booking fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Product" (id,"companyId",name,"unitPriceCents") VALUES ('p-a','co-a','Lawn mowing',4500),('p-a2','co-a','Hedge trim',3000),('p-b','co-b','Other mowing',4000);
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-old','co-a',1,'client-a','Existing job',0,0,0,${at});
    INSERT INTO "RequestForm" (id,"companyId",slug,title,sections,"createdById","updatedAt") VALUES ('f-request','co-a','requestform00001','Lawn request','[]','u-a',${at});
    INSERT INTO "RequestForm" (id,"companyId",slug,title,sections,"createdById","updatedAt","bookingKind","bookingMinutes","bookingInterval","bookingEarliestDays","bookingBuffer","bookingApproval") VALUES ('f-assess','co-a','assessform000001','Book an assessment','[]','u-a',${at},'ASSESSMENT',60,30,1,30,true);
    COMMIT;`);
  const form = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      slug: `jobs${id.replace(/[^a-z0-9]/g, '')}000000000`.slice(0, 16),
      bookingKind: 'JOB',
      bookingMinutes: null,
      bookingInterval: 30,
      bookingEarliestDays: 1,
      bookingBuffer: 0,
      bookingApproval: false,
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "RequestForm" (id,title,sections,"createdById","updatedAt",${columns.map(identifier).join(',')}) VALUES (${quote(id)},'Book a service','[]','u-a',${at},${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'string' ? quote(row[key]) : String(row[key]))).join(',')});`;
  };
  const service = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      formId: 'f-job',
      productId: null,
      name: 'Lawn mowing',
      description: null,
      minutes: 60,
      unitPriceCents: 4500,
      unitCostCents: 0,
      allowQuantity: false,
      minQuantity: 1,
      maxQuantity: 1,
      position: 0,
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "RequestFormService" (id,${columns.map(identifier).join(',')}) VALUES (${quote(id)},${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'string' ? quote(row[key]) : String(row[key]))).join(',')});`;
  };
  sql(form('f-job', { slug: 'jobform000000001' }));
  sql(
    service('s-mow', {
      productId: 'p-a',
      description: 'Front and back lawns',
      allowQuantity: true,
      minQuantity: 1,
      maxQuantity: 4,
    }),
  );
  sql(
    service('s-trim', { productId: null, name: 'Hedge trim (custom)', minutes: 90, unitPriceCents: 3000, position: 1 }),
  );
  sql(`UPDATE "Job" SET "bookedAt" = ${at} WHERE id='job-old';`);
  evidence.checks.push(
    'A job booking form with a catalog-linked service (quantity 1–4) and an unlinked one, and a job marked as booked online, commit',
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
  reject(
    'a job booking form takes its duration from its services',
    form('x1', { bookingMinutes: 60 }),
    'RequestForm_booking_check',
  );
  reject('a job booking form takes no approval', form('x2', { bookingApproval: true }), 'RequestForm_booking_check');
  reject('a job booking form sets its interval', form('x3', { bookingInterval: null }), 'RequestForm_booking_check');
  reject('a job booking form keeps a listed buffer', form('x4', { bookingBuffer: 45 }), 'RequestForm_booking_check');
  reject('only assessment and job booking', form('x5', { bookingKind: 'OTHER' }), 'RequestForm_booking_check');
  reject(
    'an assessment booking form still needs a duration',
    form('x6', { bookingKind: 'ASSESSMENT' }),
    'RequestForm_booking_check',
  );
  reject(
    "a service's catalog item is of the form's company",
    service('x7', { productId: 'p-b', position: 2 }),
    'RequestFormService_product_scope_fkey',
  );
  reject(
    'a service stays with its form in one company',
    service('x8', { companyId: 'co-b', position: 2 }),
    'RequestFormService_form_scope_fkey',
  );
  reject(
    'a service has a trimmed name',
    service('x9', { name: ' Mowing', position: 2 }),
    'RequestFormService_content_check',
  );
  reject('no empty description', service('x10', { description: '', position: 2 }), 'RequestFormService_content_check');
  reject(
    'durations are whole quarter hours',
    service('x11', { minutes: 20, position: 2 }),
    'RequestFormService_content_check',
  );
  reject(
    'durations are at most 12 hours',
    service('x12', { minutes: 735, position: 2 }),
    'RequestFormService_content_check',
  );
  reject(
    'prices are not negative',
    service('x13', { unitPriceCents: -100, position: 2 }),
    'RequestFormService_content_check',
  );
  reject(
    'a quantity range starts at 1',
    service('x14', { allowQuantity: true, minQuantity: 0, maxQuantity: 3, position: 2 }),
    'RequestFormService_content_check',
  );
  reject(
    'a quantity range ends at or above its start',
    service('x15', { allowQuantity: true, minQuantity: 3, maxQuantity: 2, position: 2 }),
    'RequestFormService_content_check',
  );
  reject(
    'a quantity range ends by 99',
    service('x16', { allowQuantity: true, minQuantity: 1, maxQuantity: 100, position: 2 }),
    'RequestFormService_content_check',
  );
  reject(
    'without a choice the quantity is 1',
    service('x17', { maxQuantity: 3, position: 2 }),
    'RequestFormService_content_check',
  );
  reject('at most 100 services by position', service('x18', { position: 100 }), 'RequestFormService_content_check');
  reject(
    'one copy of a catalog item per form',
    service('x19', { productId: 'p-a', position: 2 }),
    'RequestFormService_formId_productId_key',
  );
  assert.equal(sql(`SELECT count(*) FROM "RequestFormService";`), '2', 'rejected statements left rows unchanged');
  sql(`DELETE FROM "Product" WHERE id='p-a';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('product', "productId", 'name', name, 'price', "unitPriceCents") FROM "RequestFormService" WHERE id='s-mow';`,
    ),
    { product: null, name: 'Lawn mowing', price: 4500 },
    'deleting the catalog item keeps the copy',
  );
  sql(service('s-mow-again', { productId: 'p-a2', name: 'Hedge trim', position: 2 }));
  sql(`DELETE FROM "RequestForm" WHERE id='f-job';`);
  assert.equal(sql(`SELECT count(*) FROM "RequestFormService";`), '0', 'deleting the form removes its services');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} bad booking kinds and settings (job forms with a duration, approval, missing interval or odd buffer; unknown kinds; assessment forms without a duration), cross-company services and catalog items, untrimmed names, empty descriptions, durations off the quarter hour or over 12 hours, negative prices, bad quantity ranges, positions past 99 and repeated catalog items rejected; deleting a catalog item keeps its copy and deleting a form removes its services`,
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
  const output = resolve(root, 'test-results/evidence/job-booking-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Job booking rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
