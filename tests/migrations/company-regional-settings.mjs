// node --env-file=.env tests/migrations/company-regional-settings.mjs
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
const database = `fieldwork_migration_companyreg_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_companyreg_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/company-regional-settings.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const hours = `'{"mon":{"open":"08:00","close":"17:00"},"tue":{"open":"08:00","close":"17:00"},"wed":{"open":"08:00","close":"17:00"},"thu":{"open":"08:00","close":"17:00"},"fri":{"open":"08:00","close":"16:30"},"sat":{"open":"09:00","close":"13:00"},"sun":null}'`;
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
    INSERT INTO "Company" (id,name,email,phone,address,currency,"timeZone","taxBps","quoteDisclaimer") VALUES ('co-a','Regional fixture A','office@example.invalid','+91 20 5550 0100','12 Synthetic Road, Pune','INR','Asia/Kolkata',1800,'Prices valid for 30 days.'),('co-b','Regional fixture B',null,null,null,'USD','America/New_York',0,null);
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('office-a','co-a','office-a@example.invalid','Office A','x','OFFICE');
    UPDATE "Company" SET "quoteReplyUserId"='office-a' WHERE id='co-a';
    COMMIT;`);
  const after = data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "Company" t;`);
  assert.ok(
    after.every(
      (row) =>
        row.website === null &&
        row.keepAddressPrivate === false &&
        row.businessHours === null &&
        row.showBusinessHours === false &&
        row.taxRegistrationName === null &&
        row.taxRegistrationNumber === null &&
        row.dateFormat === null &&
        row.timeFormat === null,
    ),
    'A company starts without these settings',
  );
  evidence.checks.push(
    'A company starts with no website, shown address, no hours, no tax registration and automatic formats',
  );
  sql(`UPDATE "Company" SET website='https://greenway.example.invalid', "keepAddressPrivate"=true, "businessHours"=${hours}::jsonb, "showBusinessHours"=true, "taxRegistrationName"='GSTIN', "taxRegistrationNumber"='27ABCDE1234F1Z5', "dateFormat"='DMY', "timeFormat"='24' WHERE id='co-a';
    UPDATE "Company" SET "dateFormat"='MDY', "timeFormat"='12' WHERE id='co-b';`);
  evidence.checks.push(
    'A website, private address, seven-day business hours with Sunday closed, a GSTIN registration and DMY/24-hour formats are stored; MDY/12-hour too',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a website is an http(s) address',
    `UPDATE "Company" SET website='greenway.example' WHERE id='co-b';`,
    'Company_website_check',
  );
  reject(
    'a website has no spaces',
    `UPDATE "Company" SET website='https://green way.example' WHERE id='co-b';`,
    'Company_website_check',
  );
  reject(
    'business hours list all seven days',
    `UPDATE "Company" SET "businessHours"='{"mon":null}'::jsonb WHERE id='co-b';`,
    'Company_business_hours_check',
  );
  reject(
    'business hours use known days',
    `UPDATE "Company" SET "businessHours"=(${hours}::jsonb - 'sun') || '{"holiday":null}'::jsonb WHERE id='co-b';`,
    'Company_business_hours_check',
  );
  reject(
    'a day opens before it closes',
    `UPDATE "Company" SET "businessHours"=jsonb_set(${hours}::jsonb, '{mon}', '{"open":"17:00","close":"08:00"}') WHERE id='co-b';`,
    'Company_business_hours_check',
  );
  reject(
    'times are HH:MM',
    `UPDATE "Company" SET "businessHours"=jsonb_set(${hours}::jsonb, '{tue}', '{"open":"8am","close":"17:00"}') WHERE id='co-b';`,
    'Company_business_hours_check',
  );
  reject(
    'a day has only open and close',
    `UPDATE "Company" SET "businessHours"=jsonb_set(${hours}::jsonb, '{wed}', '{"open":"08:00","close":"17:00","note":"x"}') WHERE id='co-b';`,
    'Company_business_hours_check',
  );
  reject(
    'hours are shown only when set',
    `UPDATE "Company" SET "showBusinessHours"=true WHERE id='co-b';`,
    'Company_business_hours_check',
  );
  reject(
    'a registration has a name and a number',
    `UPDATE "Company" SET "taxRegistrationNumber"='12-3456789' WHERE id='co-b';`,
    'Company_tax_registration_check',
  );
  reject(
    'a registration number is bounded',
    `UPDATE "Company" SET "taxRegistrationName"='EIN', "taxRegistrationNumber"=repeat('9', 61) WHERE id='co-b';`,
    'Company_tax_registration_check',
  );
  reject(
    'date formats are from the list',
    `UPDATE "Company" SET "dateFormat"='YDM' WHERE id='co-b';`,
    'Company_regional_format_check',
  );
  reject(
    'time formats are 12 or 24',
    `UPDATE "Company" SET "timeFormat"='am/pm' WHERE id='co-b';`,
    'Company_regional_format_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('a', (SELECT jsonb_build_array(website, "keepAddressPrivate", "businessHours"->'sun', "showBusinessHours", "taxRegistrationName", "dateFormat", "timeFormat") FROM "Company" WHERE id='co-a'), 'b', (SELECT jsonb_build_array(website, "businessHours", "taxRegistrationNumber", "dateFormat", "timeFormat") FROM "Company" WHERE id='co-b'));`,
    ),
    {
      a: ['https://greenway.example.invalid', true, null, true, 'GSTIN', 'DMY', '24'],
      b: [null, null, null, 'MDY', '12'],
    },
    'Rejected statements leave rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid websites, business hours, registrations and formats rejected by named constraints; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/company-regional-settings-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Company settings rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
