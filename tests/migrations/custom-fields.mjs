// node --env-file=.env tests/migrations/custom-fields.mjs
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
const database = `fieldwork_migration_customfields_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_customfields_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/custom-fields.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const field = (id, company, target, name, type, extra = {}) => {
  const columns = [
    'id',
    '"companyId"',
    'target',
    'name',
    '"valueType"',
    '"createdById"',
    '"updatedAt"',
    ...Object.keys(extra).map((key) => `"${key}"`),
  ];
  const values = [
    quote(id),
    quote(company),
    quote(target),
    quote(name),
    quote(type),
    quote('user-a'),
    'now()',
    ...Object.values(extra),
  ];
  return `INSERT INTO "CustomField" (${columns.join(',')}) VALUES (${values.join(',')});`;
};
const value = (id, company, fieldId, type, entityId, json) =>
  `INSERT INTO "CustomFieldValue" (id,"companyId","fieldId","entityType","entityId",value,"updatedAt") VALUES (${quote(id)},${quote(company)},${quote(fieldId)},${quote(type)},${quote(entityId)},${quote(json)}::jsonb,now());`;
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Custom field fixture A','Asia/Kolkata'), ('co-b','Custom field fixture B','UTC');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',now()), ('client-b','co-b','Client B',now());
    COMMIT;`);
  sql(`BEGIN;
    ${field('f-text', 'co-a', 'CLIENT', 'Gate code', 'TEXT')}
    ${field('f-drop', 'co-a', 'PROPERTY', 'Access', 'DROPDOWN', { options: `'["Front gate","Side lane"]'::jsonb`, defaultValue: `'"Front gate"'::jsonb`, transferable: 'true' })}
    ${field('f-area', 'co-a', 'PROPERTY', 'Lawn area', 'AREA', { transferable: 'true' })}
    ${field('f-bool', 'co-a', 'QUOTE', 'Permit needed', 'BOOLEAN', { transferable: 'true', defaultValue: `'true'::jsonb` })}
    ${field('f-num', 'co-a', 'JOB', 'Crew size', 'NUMBER', { defaultValue: `'2'::jsonb` })}
    ${field('f-po', 'co-a', 'INVOICE', 'PO number', 'TEXT', { clientFacing: 'true' })}
    ${field('f-old', 'co-a', 'CLIENT', 'Old field', 'TEXT')}
    ${field('f-b', 'co-b', 'CLIENT', 'Other company', 'TEXT')}
    ${value('v-1', 'co-a', 'f-text', 'CLIENT', 'client-a', '"4417#"')}
    ${value('v-2', 'co-a', 'f-drop', 'PROPERTY', 'prop-a', '"Side lane"')}
    ${value('v-3', 'co-a', 'f-drop', 'QUOTE', 'quote-a', '"Front gate"')}
    ${value('v-4', 'co-a', 'f-area', 'INVOICE', 'inv-a', '{"length":30,"width":12.5}')}
    ${value('v-5', 'co-a', 'f-bool', 'JOB', 'job-a', 'false')}
    ${value('v-6', 'co-a', 'f-num', 'JOB', 'job-a', '3')}
    ${value('v-7', 'co-a', 'f-old', 'CLIENT', 'client-a', '"legacy"')}
    UPDATE "CustomField" SET name='Gate PIN', "defaultValue"='"0000"'::jsonb, position=1 WHERE id='f-text';
    UPDATE "CustomField" SET "archivedAt"=now() WHERE id='f-old';
    COMMIT;`);
  const state = () =>
    data(
      `SELECT jsonb_build_object('fields', (SELECT count(*) FROM "CustomField"), 'values', (SELECT count(*) FROM "CustomFieldValue"));`,
    );
  assert.deepEqual(state(), { fields: 8, values: 7 });
  evidence.checks.push(
    'Fields of every type and target with options, defaults and transferable flags; values on their own record type and, for transferable fields, on later records; renaming, a new default and archiving are accepted',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(label + ': ' + error.message);
    }
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject('known targets only', field('x1', 'co-a', 'VISIT', 'Visit', 'TEXT'), 'CustomField_definition_check');
  reject(
    'a drop-down lists options',
    field('x2', 'co-a', 'CLIENT', 'Drop', 'DROPDOWN'),
    'CustomField_definition_check',
  );
  reject(
    'only drop-downs have options',
    field('x3', 'co-a', 'CLIENT', 'Text', 'TEXT', { options: `'["a"]'::jsonb` }),
    'CustomField_definition_check',
  );
  reject(
    'client fields are not transferable',
    field('x4', 'co-a', 'CLIENT', 'Moving', 'TEXT', { transferable: 'true' }),
    'CustomField_definition_check',
  );
  reject(
    'archived fields are not client-facing',
    `UPDATE "CustomField" SET "clientFacing"=true WHERE id='f-old';`,
    'CustomField_definition_check',
  );
  reject(
    'the type is fixed',
    `UPDATE "CustomField" SET "valueType"='NUMBER' WHERE id='f-text';`,
    'CustomField_fixed_check',
  );
  reject(
    'the transferable choice is fixed',
    `UPDATE "CustomField" SET transferable=false WHERE id='f-drop';`,
    'CustomField_fixed_check',
  );
  reject(
    'a default fits the type',
    `UPDATE "CustomField" SET "defaultValue"='"two"'::jsonb WHERE id='f-num';`,
    'CustomField_default_check',
  );
  reject(
    'only archived fields are deleted',
    `DELETE FROM "CustomField" WHERE id='f-text';`,
    'CustomField_delete_check',
  );
  reject('a number is a number', value('x5', 'co-a', 'f-num', 'JOB', 'job-b', '"many"'), 'CustomFieldValue_type_check');
  reject(
    'a drop-down value is an option',
    value('x6', 'co-a', 'f-drop', 'PROPERTY', 'prop-b', '"Back door"'),
    'CustomFieldValue_type_check',
  );
  reject(
    'an area has a length and width',
    value('x7', 'co-a', 'f-area', 'PROPERTY', 'prop-b', '{"length":3}'),
    'CustomFieldValue_type_check',
  );
  reject(
    'an area is an object',
    value('x13', 'co-a', 'f-area', 'PROPERTY', 'prop-b', '5'),
    'CustomFieldValue_type_check',
  );
  reject(
    'an area has only a length and width',
    value('x14', 'co-a', 'f-area', 'PROPERTY', 'prop-b', '{"length":1,"width":2,"depth":3}'),
    'CustomFieldValue_type_check',
  );
  reject(
    'a client field stays on clients',
    value('x8', 'co-a', 'f-text', 'PROPERTY', 'prop-b', '"x"'),
    'CustomFieldValue_target_check',
  );
  reject(
    'values never flow backwards',
    value('x9', 'co-a', 'f-bool', 'PROPERTY', 'prop-b', 'true'),
    'CustomFieldValue_target_check',
  );
  reject(
    'non-transferable fields stay put',
    value('x10', 'co-a', 'f-num', 'INVOICE', 'inv-b', '1'),
    'CustomFieldValue_target_check',
  );
  reject(
    'a value belongs to its field company',
    value('x11', 'co-b', 'f-text', 'CLIENT', 'client-b', '"x"'),
    'CustomFieldValue_scope_check',
  );
  reject(
    'one value per field and record',
    value('x12', 'co-a', 'f-text', 'CLIENT', 'client-a', '"again"'),
    'CustomFieldValue_fieldId_entityType_entityId_key',
  );
  assert.deepEqual(state(), { fields: 8, values: 7 }, 'Rejected statements leave rows unchanged');
  sql(`DELETE FROM "CustomField" WHERE id='f-old';`);
  assert.deepEqual(state(), { fields: 7, values: 6 }, 'Deleting an archived field removes its values');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid definitions, fixed choices, defaults, an active-field deletion, typed values, targets, transfer direction, company scope and duplicates rejected by the named checks, triggers and keys; deleting an archived field removes its values`,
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
  const output = resolve(root, 'test-results/evidence/custom-fields-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Custom field rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
