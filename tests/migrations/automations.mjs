// node --env-file=.env tests/migrations/automations.mjs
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
const database = `fieldwork_migration_auto_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_auto_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/automations.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Automation fixture A','Asia/Kolkata'),('co-b','Automation fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Tag" (id,"companyId",name,"normalizedName") VALUES ('tag-a','co-a','VIP','vip'),('tag-b','co-b','VIP','vip');
    COMMIT;`);
  const rule = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      title: 'Archive stale quotes',
      entity: 'QUOTE',
      event: 'SENT',
      timing: 'DAYS_AFTER',
      days: 30,
      conditions: `'[{"type":"STATUS","op":"IS","value":"AWAITING_RESPONSE"}]'`,
      action: 'ARCHIVE_QUOTE',
      actionTagId: null,
      subject: null,
      message: null,
      createdById: 'u-a',
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "AutomationRule" (id,${columns.map(identifier).join(',')},"activatedAt","updatedAt") VALUES (${quote(id)},${columns.map((key) => (row[key] === null ? 'NULL' : key === 'conditions' || key === 'days' ? row[key] : typeof row[key] === 'object' ? row[key].sql : quote(row[key]))).join(',')},${at},${at});`;
  };
  sql(rule('r-archive'));
  sql(
    rule('r-tag', {
      entity: 'INVOICE',
      event: 'DUE',
      days: 30,
      conditions: `'[]'`,
      action: 'ADD_TAG',
      actionTagId: 'tag-a',
    }),
  );
  sql(
    rule('r-notify', {
      entity: 'INVOICE',
      event: 'PAID',
      timing: 'EVENING',
      days: null,
      conditions: `'[]'`,
      action: 'NOTIFY',
      subject: 'Keep pets off the lawn',
      message: 'For 14 days after the treatment.',
    }),
  );
  sql(
    `INSERT INTO "AutomationRun" (id,"companyId","ruleId","entityId","eventAt","triggerAt",outcome) VALUES ('run-1','co-a','r-notify','inv-1',${at},'2026-10-17T13:30:00.000','DONE');`,
  );
  sql(`UPDATE "AutomationRun" SET "outboxEventId"='out-1' WHERE id='run-1';`);
  evidence.checks.push('Archive, tag and notify rules and a run commit; the run gains its outbox link once');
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
  reject('a trimmed title', rule('x1', { title: ' Archive' }), 'AutomationRule_content_check');
  reject('a quote rule runs on sent or approved', rule('x2', { event: 'PAID' }), 'AutomationRule_content_check');
  reject(
    'an invoice rule runs on due or paid',
    rule('x3', { entity: 'INVOICE', event: 'SENT', action: 'ADD_TAG', actionTagId: 'tag-a' }),
    'AutomationRule_content_check',
  );
  reject('days after needs days', rule('x4', { days: null }), 'AutomationRule_content_check');
  reject('at most 90 days', rule('x5', { days: 91 }), 'AutomationRule_content_check');
  reject('morning takes no days', rule('x6', { timing: 'MORNING', days: 2 }), 'AutomationRule_content_check');
  reject(
    'at most six conditions',
    rule('x7', {
      conditions: `'${JSON.stringify(Array.from({ length: 7 }, () => ({ type: 'STATUS', op: 'IS', value: 'APPROVED' })))}'`,
    }),
    'AutomationRule_content_check',
  );
  reject('conditions are a list', rule('x8', { conditions: `'{}'` }), 'AutomationRule_content_check');
  reject('only quotes are archived', rule('x9', { entity: 'INVOICE', event: 'DUE' }), 'AutomationRule_content_check');
  reject('a tag action names a tag', rule('x10', { action: 'ADD_TAG' }), 'AutomationRule_content_check');
  reject(
    'a notify action has a subject and message',
    rule('x11', { action: 'NOTIFY', subject: 'Hello' }),
    'AutomationRule_content_check',
  );
  reject(
    'a one-line subject',
    rule('x12', { action: 'NOTIFY', subject: { sql: "'Two' || chr(10) || 'lines'" }, message: 'Hi' }),
    'AutomationRule_content_check',
  );
  reject('no stray fields on an archive', rule('x13', { subject: 'Hello' }), 'AutomationRule_content_check');
  reject(
    "a tag of the rule's company",
    rule('x14', { action: 'ADD_TAG', actionTagId: 'tag-b' }),
    'AutomationRule_tag_scope_fkey',
  );
  reject("an author of the rule's company", rule('x15', { createdById: 'u-b' }), 'AutomationRule_author_scope_fkey');
  reject(
    'a known run outcome',
    `INSERT INTO "AutomationRun" (id,"companyId","ruleId","entityId","eventAt","triggerAt",outcome) VALUES ('x16','co-a','r-tag','inv-2',${at},${at},'MAYBE');`,
    'AutomationRun_content_check',
  );
  reject(
    'a trigger at or after its event',
    `INSERT INTO "AutomationRun" (id,"companyId","ruleId","entityId","eventAt","triggerAt",outcome) VALUES ('x17','co-a','r-tag','inv-2',${at},'2026-10-16T00:00:00.000','DONE');`,
    'AutomationRun_content_check',
  );
  reject(
    "a run of the company's own rule",
    `INSERT INTO "AutomationRun" (id,"companyId","ruleId","entityId","eventAt","triggerAt",outcome) VALUES ('x18','co-b','r-tag','inv-2',${at},${at},'DONE');`,
    'AutomationRun_rule_scope_fkey',
  );
  reject(
    'one run per rule, record and event',
    `INSERT INTO "AutomationRun" (id,"companyId","ruleId","entityId","eventAt","triggerAt",outcome) VALUES ('x19','co-a','r-notify','inv-1',${at},${at},'SKIPPED');`,
    'AutomationRun_ruleId_entityId_eventAt_key',
  );
  reject(
    'a run is not rewritten',
    `UPDATE "AutomationRun" SET outcome='FAILED' WHERE id='run-1';`,
    'AutomationRun_append_only_check',
  );
  reject(
    'its outbox link is set once',
    `UPDATE "AutomationRun" SET "outboxEventId"='out-2' WHERE id='run-1';`,
    'AutomationRun_append_only_check',
  );
  reject('a tag used by a rule stays', `DELETE FROM "Tag" WHERE id='tag-a';`, 'AutomationRule_');
  assert.equal(sql(`SELECT count(*) FROM "AutomationRule";`), '3', 'rejected statements left rows unchanged');
  sql(`DELETE FROM "AutomationRule" WHERE id='r-notify';`);
  assert.equal(sql(`SELECT count(*) FROM "AutomationRun";`), '0', 'runs go with their rule');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} bad titles, event pairs, timings, condition lists, action fields, cross-company tags, authors and rules, unknown outcomes, triggers before events, repeated runs, rewritten runs and deleting a tag in use rejected; runs go with their rule`,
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
  const output = resolve(root, 'test-results/evidence/automations-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Automation rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
