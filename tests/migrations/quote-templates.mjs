// node --env-file=.env tests/migrations/quote-templates.mjs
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
const database = `fieldwork_migration_templates_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_templates_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/quote-templates.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const templateRow = (id, name, deposit = "'NONE',0") =>
  `INSERT INTO "QuoteTemplate" (id,"companyId",name,title,"depositKind","depositValue","createdById","updatedAt") VALUES ('${id}','co-a',${quote(name)},'Spring clean-up',${deposit},'user-a',now());`;
const lineRow = (id, template, position, price, extra = '') =>
  `INSERT INTO "QuoteTemplateLine" (id,"templateId",name,quantity,"unitPriceCents",position${extra ? ',' + extra.split('=')[0] : ''}) VALUES ('${id}','${template}','Line ${position}',1,${price},${position}${extra ? ',' + extra.split('=')[1] : ''});`;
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Template fixture A','Asia/Kolkata'), ('co-b','Template fixture B','UTC');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',now());
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Quote',0,0,0,now());
    COMMIT;`);
  sql(`BEGIN;
    ${templateRow('t-1', 'Spring clean-up', "'PERCENT',2500")}
    ${lineRow('l-1', 't-1', 0, 4000)}
    ${lineRow('l-2', 't-1', 1, 2500, 'taxable=false')}
    ${lineRow('l-3', 't-1', 2, 3000, 'optional,selected=true,false')}
    ${lineRow('l-4', 't-1', 3, -500)}
    ${templateRow('t-2', 'Fixed deposit', "'FIXED',10000")}
    ${lineRow('l-5', 't-2', 0, 1000)}
    COMMIT;`);
  const many = Array.from({ length: 28 }, (_, i) => templateRow(`t-bulk-${i}`, `Bulk ${i}`)).join('\n');
  sql(`BEGIN; ${many} COMMIT;`);
  sql(`BEGIN; ${templateRow('t-b', 'Spring clean-up')} COMMIT;`.replaceAll("'co-a'", "'co-b'"));
  const state = () =>
    data(
      `SELECT jsonb_build_object('a', (SELECT count(*) FROM "QuoteTemplate" WHERE "companyId"='co-a'), 'b', (SELECT count(*) FROM "QuoteTemplate" WHERE "companyId"='co-b'), 'lines', (SELECT count(*) FROM "QuoteTemplateLine"));`,
    );
  assert.deepEqual(state(), { a: 30, b: 1, lines: 5 });
  evidence.checks.push(
    'Thirty templates for one company (percentage, fixed and no deposit; optional, tax-exempt and discount lines) and a same-named template in another company are accepted',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a 31st template is refused',
    `BEGIN; ${templateRow('t-31', 'One too many')} COMMIT;`,
    'QuoteTemplate_limit_check',
  );
  reject(
    'names are unique per company',
    `UPDATE "QuoteTemplate" SET name='Spring clean-up' WHERE id='t-2';`,
    'QuoteTemplate_companyId_name_key',
  );
  reject('a template has a name', `UPDATE "QuoteTemplate" SET name='  ' WHERE id='t-2';`, 'QuoteTemplate_fields_check');
  reject('a template has a title', `UPDATE "QuoteTemplate" SET title='' WHERE id='t-2';`, 'QuoteTemplate_fields_check');
  reject(
    'deposits follow the quote rules',
    `UPDATE "QuoteTemplate" SET "depositKind"='PERCENT', "depositValue"=10001 WHERE id='t-2';`,
    'QuoteTemplate_fields_check',
  );
  reject(
    'no deposit has no value',
    `UPDATE "QuoteTemplate" SET "depositKind"='NONE', "depositValue"=5 WHERE id='t-2';`,
    'QuoteTemplate_fields_check',
  );
  reject(
    'quantities are positive',
    `UPDATE "QuoteTemplateLine" SET quantity=0 WHERE id='l-1';`,
    'QuoteTemplateLine_amounts_check',
  );
  reject(
    'a discount line is never optional',
    `UPDATE "QuoteTemplateLine" SET optional=true WHERE id='l-4';`,
    'QuoteTemplateLine_amounts_check',
  );
  reject(
    'only optional items are left out',
    `UPDATE "QuoteTemplateLine" SET selected=false WHERE id='l-1';`,
    'QuoteTemplateLine_amounts_check',
  );
  reject(
    'costs are non-negative',
    `UPDATE "QuoteTemplateLine" SET "unitCostCents"=-1 WHERE id='l-1';`,
    'QuoteTemplateLine_amounts_check',
  );
  reject(
    'positions are unique in a template',
    `UPDATE "QuoteTemplateLine" SET position=0 WHERE id='l-2';`,
    'QuoteTemplateLine_position_key',
  );
  assert.deepEqual(state(), { a: 30, b: 1, lines: 5 }, 'Rejected statements leave rows unchanged');
  sql(`DELETE FROM "QuoteTemplate" WHERE id='t-1';`);
  assert.deepEqual(state(), { a: 29, b: 1, lines: 1 }, 'Deleting a template removes its lines');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid templates and lines rejected by the named checks, keys and the limit trigger; deleting a template removes its lines and leaves quotes alone`,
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
  const output = resolve(root, 'test-results/evidence/quote-templates-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Quote template rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
