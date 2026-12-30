// node --env-file=.env tests/migrations/job-follow-ups.mjs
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
const database = `fieldwork_migration_job_follow_ups_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_job_follow_ups_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/job-follow-ups.mjs',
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
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Follow-ups fixture A','Asia/Kolkata'),('co-b','Follow-ups fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','follow-ups-a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','follow-ups-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,email,"updatedAt") VALUES ('client-a','co-a','Client A','client-a@example.invalid','2026-10-18'),('client-b','co-b','Client B',null,'2026-10-18');
    INSERT INTO "ClientContact" (id,"companyId","clientId",name,email,"updatedAt") VALUES ('contact-a','co-a','client-a','Site contact','site-a@example.invalid','2026-10-18');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedge trim',0,0,0,'2026-10-18'),('job-b','co-b',1,'client-b','Other company job',0,0,0,'2026-10-18');
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES ('out-1','co-a','job.follow_up','{}'),('out-2','co-a','job.follow_up','{}'),('out-3','co-a','job.follow_up','{}'),('out-b','co-b','job.follow_up','{}');
    INSERT INTO "EmailTemplate" ("companyId",kind,subject,body,"updatedById") VALUES ('co-a','QUOTE','Quote #{{document_number}}','Hi {{client_name}}','u-a');
    COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('auto', bool_or("jobFollowUpAuto"), 'survey', bool_and("jobFollowUpSurvey"), 'question', min("jobFollowUpQuestion")) FROM "Company";`,
    ),
    { auto: false, survey: true, question: 'How likely are you to recommend us to a friend or colleague?' },
  );
  assert.equal(sql(`SELECT bool_and("jobFollowUpsEnabled")::text FROM "Client";`), 'true');
  assert.equal(sql(`SELECT bool_and("jobFollowUpsEnabled")::text FROM "ClientContact";`), 'true');
  evidence.checks.push(
    'A company starts with automatic follow-ups off, the survey on and the default question; clients and contacts start opted in',
  );
  const hash = 'a'.repeat(64),
    renewed = 'b'.repeat(64);
  sql(`INSERT INTO "EmailTemplate" ("companyId",kind,subject,body,"updatedById") VALUES ('co-a','JOB_FOLLOW_UP','Thanks from {{company_name}}','Hi {{client_name}}','u-a');
    INSERT INTO "JobFollowUp" (id,"companyId","jobId","outboxId",automatic,survey,question) VALUES ('fu-auto','co-a','job-a','out-1',true,true,'How likely are you to recommend us?');
    INSERT INTO "JobFollowUp" (id,"companyId","jobId","outboxId",automatic,"sentById",survey) VALUES ('fu-manual','co-a','job-a','out-2',false,'u-a',false);
    UPDATE "JobFollowUp" SET "tokenHash" = '${hash}', "tokenExpiresAt" = '2026-12-17' WHERE id = 'fu-auto';
    UPDATE "JobFollowUp" SET "tokenHash" = '${renewed}' WHERE id = 'fu-auto';
    UPDATE "JobFollowUp" SET score = 9, comment = 'Great work', "respondedAt" = '2026-10-19' WHERE id = 'fu-auto';`);
  assert.equal(sql(`SELECT count(*) FROM "JobFollowUp";`), '2');
  evidence.checks.push(
    'A JOB_FOLLOW_UP template, an automatic follow-up with the survey (its link renewed before an answer, then answered 9 with a comment) and a manual one without it store',
  );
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
  const insert = (values) => {
    const item = {
      id: 'fu-x',
      companyId: 'co-a',
      jobId: 'job-a',
      outboxId: 'out-3',
      automatic: true,
      survey: false,
      ...values,
    };
    const columns = Object.keys(item);
    const literal = (value) => (typeof value === 'boolean' || typeof value === 'number' ? String(value) : quote(value));
    return `INSERT INTO "JobFollowUp" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => literal(item[key])).join(',')});`;
  };
  const answered = { survey: true, question: 'Q?', tokenExpiresAt: '2026-12-17' };
  reject('an automatic follow-up with a sender', insert({ sentById: 'u-a' }), /JobFollowUp_shape_check/);
  reject('a survey without its question', insert({ survey: true }), /JobFollowUp_shape_check/);
  reject(
    'a question over two lines',
    insert({ survey: true, question: 'Line one\nline two' }),
    /JobFollowUp_shape_check/,
  );
  reject(
    'a link on a follow-up without the survey',
    insert({ tokenHash: 'c'.repeat(64), tokenExpiresAt: '2026-12-17' }),
    /JobFollowUp_shape_check/,
  );
  reject('a link that is not a hash', insert({ ...answered, tokenHash: 'plain-token' }), /JobFollowUp_shape_check/);
  reject(
    'a score of 11',
    insert({ ...answered, tokenHash: 'd'.repeat(64), score: 11, respondedAt: '2026-10-19' }),
    /JobFollowUp_shape_check/,
  );
  reject(
    'a comment without a score',
    insert({ ...answered, tokenHash: 'e'.repeat(64), comment: 'Hi' }),
    /JobFollowUp_shape_check/,
  );
  reject("another company's job", insert({ jobId: 'job-b' }), /JobFollowUp_job_scope_fkey/);
  reject("another company's outbox event", insert({ outboxId: 'out-b' }), /JobFollowUp_outbox_scope_fkey/);
  reject(
    'a sender from another company',
    insert({ automatic: false, sentById: 'u-b' }),
    /JobFollowUp_sender_scope_fkey/,
  );
  reject('a second follow-up for one email', insert({ outboxId: 'out-1' }), /JobFollowUp_outboxId_key/);
  reject(
    'changing what was sent',
    `UPDATE "JobFollowUp" SET question = 'Another question?' WHERE id = 'fu-auto';`,
    /keeps what was sent/,
  );
  reject('changing an answer', `UPDATE "JobFollowUp" SET score = 3 WHERE id = 'fu-auto';`, /answer is kept as given/);
  reject('deleting a follow-up', `DELETE FROM "JobFollowUp" WHERE id = 'fu-manual';`, /is kept/);
  reject(
    'a two-line company question',
    `UPDATE "Company" SET "jobFollowUpQuestion" = ${quote('Line one\nline two')} WHERE id = 'co-a';`,
    /Company_jobFollowUpQuestion_check/,
  );
  evidence.rejectedMutations = rejected;
  assert.equal(sql(`SELECT count(*) FROM "JobFollowUp";`), '2', 'refused writes change nothing');
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('score', score, 'comment', comment, 'tokenHash', "tokenHash") FROM "JobFollowUp" WHERE id = 'fu-auto';`,
    ),
    { score: 9, comment: 'Great work', tokenHash: renewed },
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: the follow-up shape (sender, question, link, score, comment), the company scope of job, email and sender, one follow-up per email, what was sent, an answer, deletion and the company question`,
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
  const output = resolve(root, 'test-results/evidence/job-follow-ups-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Job follow-ups rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
