// node --env-file=.env tests/migrations/pipeline-custom-stages.mjs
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
const database = `fieldwork_migration_pipeline_stages_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_pipeline_stages_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/pipeline-custom-stages.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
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
  const at = "'2026-10-18T07:00:00.000'";
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Stages fixture A','Asia/Kolkata'),('co-b','Stages fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','stages-a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','stages-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-a','co-a','client-a','Hedge trim',${at}),('req-b','co-b','client-b','Other',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Patio',0,0,0,${at}),('q-a2','co-a',2,'client-a','Deck',0,0,0,${at}),('q-b','co-b',1,'client-b','Other',0,0,0,${at});
    COMMIT;`);
  const stage = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      section: 'REQUEST',
      name: `Stage ${id}`,
      afterStage: 'NEW_REQUEST',
      position: 0,
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "PipelineCustomStage" (${columns.map(identifier).join(',')},"updatedAt") VALUES (${columns.map((key) => (typeof row[key] === 'number' ? row[key] : quote(row[key]))).join(',')},${at});`;
  };
  const place = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      requestId: 'req-a',
      quoteId: null,
      stageId: 's-1',
      systemStage: 'NEW_REQUEST',
      placedById: 'u-a',
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "PipelinePlacement" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => (row[key] === null ? 'NULL' : quote(row[key]))).join(',')});`;
  };
  sql(
    stage('s-1') +
      stage('s-2', { position: 1 }) +
      stage('s-3', { section: 'QUOTE', afterStage: 'AWAITING_RESPONSE', name: 'Site visit booked' }) +
      stage('s-b', { companyId: 'co-b' }),
  );
  sql(
    place('p-1') + place('p-2', { requestId: null, quoteId: 'q-a', stageId: 's-3', systemStage: 'AWAITING_RESPONSE' }),
  );
  evidence.checks.push('Custom stages in both sections and placements of a request and a quote store');
  sql(
    `BEGIN; UPDATE "PipelineCustomStage" SET position = 1 WHERE id = 's-1'; UPDATE "PipelineCustomStage" SET position = 0 WHERE id = 's-2'; COMMIT;`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(id ORDER BY position) FROM "PipelineCustomStage" WHERE "afterStage" = 'NEW_REQUEST' AND "companyId" = 'co-a';`,
    ),
    ['s-2', 's-1'],
  );
  evidence.checks.push('Two stages swap positions in one transaction (the order key is deferred)');
  const rejected = [];
  const reject = (label, statement, expected) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  reject('an unknown section', stage('bad-1', { section: 'JOB' }), /PipelineCustomStage_(section|after)_check/);
  reject(
    'a quote stage after a request stage',
    stage('bad-2', { section: 'QUOTE', afterStage: 'NEW_REQUEST' }),
    /PipelineCustomStage_after_check/,
  );
  reject('an untrimmed name', stage('bad-3', { name: ' Spaced ', position: 5 }), /PipelineCustomStage_name_check/);
  reject('an empty name', stage('bad-4', { name: '', position: 5 }), /PipelineCustomStage_name_check/);
  reject(
    'a name over 40 characters',
    stage('bad-5', { name: 'x'.repeat(41), position: 5 }),
    /PipelineCustomStage_name_check/,
  );
  reject('a negative position', stage('bad-6', { position: -1 }), /PipelineCustomStage_position_check/);
  reject('two stages in one place', stage('bad-7', { position: 0 }), /PipelineCustomStage_order_key/);
  sql(
    Array.from({ length: 22 }, (_, index) =>
      stage(`fill-${index}`, { afterStage: 'ASSESSMENT_COMPLETED', position: index }),
    ).join(''),
  );
  assert.equal(sql(`SELECT count(*) FROM "PipelineCustomStage" WHERE "companyId" = 'co-a';`), '25');
  reject('a 26th stage', stage('bad-8', { afterStage: 'ASSESSMENT_SCHEDULED' }), /PipelineCustomStage_limit/);
  reject(
    "another company's stage",
    place('bad-p1', { requestId: null, quoteId: 'q-a2', stageId: 's-b' }),
    /PipelinePlacement_stage_scope_fkey/,
  );
  reject("another company's request", place('bad-p2', { requestId: 'req-b' }), /PipelinePlacement_request_scope_fkey/);
  reject(
    "another company's placer",
    place('bad-p3', { requestId: null, quoteId: 'q-a2', placedById: 'u-b' }),
    /PipelinePlacement_placer_scope_fkey/,
  );
  reject('a request and a quote at once', place('bad-p4', { quoteId: 'q-a' }), /PipelinePlacement_one_target_check/);
  reject('neither', place('bad-p5', { requestId: null }), /PipelinePlacement_one_target_check/);
  reject(
    'an unknown built-in stage',
    `DELETE FROM "PipelinePlacement" WHERE id = 'p-1';` + place('bad-p6', { systemStage: 'WON' }),
    /PipelinePlacement_system_stage_check/,
  );
  reject(
    'a second placement for a request',
    `UPDATE "PipelinePlacement" SET "requestId" = 'req-a', "quoteId" = NULL WHERE id = 'p-2';` + place('bad-p7'),
    /PipelinePlacement_requestId_key/,
  );
  evidence.rejectedMutations = rejected;
  // The failed statements above ran one by one, so p-1 is gone and p-2 now places req-a in s-3.
  assert.equal(sql(`SELECT "requestId" FROM "PipelinePlacement" WHERE "stageId" = 's-3';`), 'req-a');
  sql(`DELETE FROM "PipelineCustomStage" WHERE id = 's-3';`);
  assert.equal(sql(`SELECT count(*) FROM "PipelinePlacement" WHERE "stageId" = 's-3';`), '0');
  sql(place('p-3', { stageId: 's-2' }));
  sql(`DELETE FROM "ServiceRequest" WHERE id = 'req-a';`);
  assert.equal(sql(`SELECT count(*) FROM "PipelinePlacement" WHERE "requestId" = 'req-a';`), '0');
  evidence.checks.push(
    `${rejected.length} mutations rejected: bad sections, built-in stages, names and positions, a duplicate order, a 26th stage, cross-company stages, records and placers, two targets or none, an unknown built-in stage and a second placement; deleting a stage or a request removes its placements`,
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
  const output = resolve(root, 'test-results/evidence/pipeline-custom-stages-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Pipeline custom stages rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
