// node --env-file=.env tests/migrations/sales-pipeline.mjs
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
const database = `fieldwork_migration_pipe_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_pipe_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/sales-pipeline.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Pipeline fixture A','Asia/Kolkata'),('co-b','Pipeline fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Seller A','x','OFFICE'),('u-a2','co-a','a2@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','b@example.invalid','Seller B','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-a','co-a','client-a','Hedge trim',${at}),('req-a2','co-a','client-a','Lawn care',${at}),('req-b','co-b','client-b','Other',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Patio',0,0,0,${at}),('q-a2','co-a',2,'client-a','Deck',0,0,0,${at}),('q-b','co-b',1,'client-b','Other',0,0,0,${at});
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"=${at} WHERE id IN ('q-a','q-a2');
    COMMIT;`);
  sql(`BEGIN;
    UPDATE "ServiceRequest" SET "salespersonId"='u-a' WHERE id='req-a';
    INSERT INTO "OpportunityTask" (id,"companyId","requestId",title,instructions,"ownerId","dueOn","createdById","updatedAt") VALUES ('t-1','co-a','req-a','Call back','Ask about the side hedge','u-a','2026-10-20','u-a2',${at});
    INSERT INTO "OpportunityTask" (id,"companyId","quoteId",title,"createdById","completedAt","completedById","updatedAt") VALUES ('t-2','co-a','q-a','Follow up','u-a',${at},'u-a',${at});
    UPDATE "ServiceRequest" SET status='ARCHIVED', "lostAt"=${at}, "lostById"='u-a', "lostReason"='Chose a competitor' WHERE id='req-a2';
    UPDATE "Quote" SET status='ARCHIVED', "lostAt"=${at}, "lostById"='u-a' WHERE id='q-a2';
    COMMIT;`);
  evidence.checks.push(
    'A request salesperson, a request task with an owner and due date, a completed quote task, and lost outcomes on a request (with a reason) and a quote commit',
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
  const task = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      requestId: 'req-a',
      quoteId: null,
      title: 'Task',
      instructions: null,
      ownerId: null,
      dueOn: null,
      completedAt: null,
      completedById: null,
      createdById: 'u-a',
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "OpportunityTask" (id,${columns.map(identifier).join(',')},"updatedAt") VALUES (${quote(id)},${columns.map((key) => (row[key] === null ? 'NULL' : key === 'completedAt' ? row[key] : quote(row[key]))).join(',')},${at});`;
  };
  reject(
    'a salesperson of the same company',
    `UPDATE "ServiceRequest" SET "salespersonId"='u-b' WHERE id='req-a';`,
    'ServiceRequest_salesperson_scope_fkey',
  );
  reject(
    'a lost request is archived',
    `UPDATE "ServiceRequest" SET "lostAt"=now(), "lostById"='u-a' WHERE id='req-a';`,
    'ServiceRequest_lost_check',
  );
  reject(
    'a lost request names who',
    `UPDATE "ServiceRequest" SET status='ARCHIVED', "lostAt"=now() WHERE id='req-a';`,
    'ServiceRequest_lost_check',
  );
  reject(
    'a reason only with a loss',
    `UPDATE "ServiceRequest" SET "lostReason"='Price' WHERE id='req-a';`,
    'ServiceRequest_lost_check',
  );
  reject(
    'a reason of at most 200 characters',
    `UPDATE "ServiceRequest" SET "lostReason"='${'x'.repeat(201)}' WHERE id='req-a2';`,
    'ServiceRequest_lost_check',
  );
  reject(
    'a request loser of the same company',
    `UPDATE "ServiceRequest" SET "lostById"='u-b' WHERE id='req-a2';`,
    'ServiceRequest_lost_by_scope_fkey',
  );
  reject(
    'a lost quote is archived',
    `UPDATE "Quote" SET "lostAt"=now(), "lostById"='u-a' WHERE id='q-a';`,
    'Quote_lost_check',
  );
  reject(
    'a quote loser of the same company',
    `UPDATE "Quote" SET "lostById"='u-b' WHERE id='q-a2';`,
    'Quote_lost_by_scope_fkey',
  );
  reject(
    'a task belongs to a request or a quote',
    task('x1', { requestId: 'req-a', quoteId: 'q-a' }),
    'OpportunityTask_content_check',
  );
  reject('a task belongs to something', task('x2', { requestId: null }), 'OpportunityTask_content_check');
  reject('a task title', task('x3', { title: ' ' }), 'OpportunityTask_content_check');
  reject(
    'a trimmed title of at most 120 characters',
    task('x4', { title: 'x'.repeat(121) }),
    'OpportunityTask_content_check',
  );
  reject('no empty instructions', task('x5', { instructions: '' }), 'OpportunityTask_content_check');
  reject('a real due date format', task('x6', { dueOn: '2026-13-01' }), 'OpportunityTask_content_check');
  reject('a completion names who', task('x7', { completedAt: 'now()' }), 'OpportunityTask_content_check');
  reject(
    "a task on the company's own request",
    task('x8', { requestId: 'req-b' }),
    'OpportunityTask_request_scope_fkey',
  );
  reject(
    "a task on the company's own quote",
    task('x9', { requestId: null, quoteId: 'q-b' }),
    'OpportunityTask_quote_scope_fkey',
  );
  reject('an owner of the same company', task('x10', { ownerId: 'u-b' }), 'OpportunityTask_owner_scope_fkey');
  reject('a creator of the same company', task('x11', { createdById: 'u-b' }), 'OpportunityTask_creator_scope_fkey');
  reject(
    'a completer of the same company',
    task('x12', { completedAt: 'now()', completedById: 'u-b' }),
    'OpportunityTask_completer_scope_fkey',
  );
  assert.equal(sql(`SELECT count(*) FROM "OpportunityTask";`), '2', 'rejected statements left rows unchanged');
  sql(`UPDATE "OpportunityTask" SET "requestId"=NULL, "quoteId"='q-a' WHERE id='t-1';`);
  evidence.checks.push('A task moves from a request to a quote in one statement');
  sql(`DELETE FROM "Quote" WHERE id='q-a';`);
  assert.equal(sql(`SELECT count(*) FROM "OpportunityTask";`), '0', 'tasks go with their quote');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} cross-company salespeople, losers, owners, creators, completers, requests and quotes, losses that are not archived or name no one, reasons without a loss or over 200 characters, tasks with no or two parents, bad titles, instructions, due dates and completions rejected; deleting a quote removes its tasks`,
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
  const output = resolve(root, 'test-results/evidence/sales-pipeline-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Sales pipeline rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
