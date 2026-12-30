// node --env-file=.env tests/migrations/email-feedback.mjs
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
const database = `fieldwork_migration_email_feedback_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_email_feedback_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/email-feedback.mjs',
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
  const digest = 'a'.repeat(64);
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Email feedback fixture A','Asia/Kolkata'),('co-b','Email feedback fixture B','UTC');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','feedback-admin-a@example.invalid','Admin A','x','ADMIN'),('u-office','co-a','feedback-office-a@example.invalid','Office A','x','OFFICE'),('u-b','co-b','feedback-admin-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload,status) VALUES ('o-a','co-a','client.general_email','{"clientId":"c"}','DELIVERED'),('o-a2','co-a','client.general_email','{"clientId":"c"}','DELIVERED'),('o-b','co-b','client.general_email','{"clientId":"c"}','PENDING');
    COMMIT;`);

  const feedback = (id, kind, recipients, extra = '') =>
    `INSERT INTO "EmailFeedbackEvent" (id,provider,"providerEventId",kind,detail,recipients,"companyId","outboxEventId","occurredAt","payloadSha256") VALUES (${quote(id)},'ses',${quote(`sns-${id}`)},${quote(kind)},${kind === 'SUBSCRIPTION' ? "'CONFIRMED'" : kind === 'BOUNCE' ? "'PERMANENT/General'" : "'abuse'"},${recipients},${extra || "'co-a','o-a'"},CURRENT_TIMESTAMP,'${digest}');`;
  sql(`BEGIN;
    ${feedback('f-bounce', 'BOUNCE', `ARRAY['gone@example.invalid']`)}
    ${feedback('f-complaint', 'COMPLAINT', `ARRAY['angry@example.invalid']`, "'co-a','o-a2'")}
    ${feedback('f-unmatched', 'BOUNCE', `ARRAY['lost@example.invalid']`, 'NULL,NULL')}
    ${feedback('f-sub', 'SUBSCRIPTION', `ARRAY[]::text[]`, 'NULL,NULL')}
    INSERT INTO "EmailSuppression" (id,"companyId",address,reason,"feedbackEventId") VALUES ('s-gone','co-a','gone@example.invalid','HARD_BOUNCE','f-bounce'),('s-angry','co-a','angry@example.invalid','COMPLAINT','f-complaint');
    COMMIT;`);
  sql(
    `BEGIN; UPDATE "EmailSuppression" SET "liftedAt"=CURRENT_TIMESTAMP + interval '1 second',"liftedById"='u-a',"liftReason"='The client fixed their mailbox' WHERE id='s-gone'; COMMIT;`,
  );
  sql(
    `BEGIN; INSERT INTO "EmailSuppression" (id,"companyId",address,reason,"feedbackEventId") VALUES ('s-gone-again','co-a','gone@example.invalid','HARD_BOUNCE','f-bounce'); COMMIT;`,
  );
  sql(`BEGIN; DELETE FROM "OutboxEvent" WHERE id='o-a2'; COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "companyId", "outboxEventId", kind) ORDER BY id) FROM "EmailFeedbackEvent";`,
    ),
    [
      ['f-bounce', 'co-a', 'o-a', 'BOUNCE'],
      ['f-complaint', 'co-a', null, 'COMPLAINT'],
      ['f-sub', null, null, 'SUBSCRIPTION'],
      ['f-unmatched', null, null, 'BOUNCE'],
    ],
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, address, "liftedAt" IS NOT NULL, "liftedById", "liftReason") ORDER BY id) FROM "EmailSuppression";`,
    ),
    [
      ['s-angry', 'angry@example.invalid', false, null, null],
      ['s-gone', 'gone@example.invalid', true, 'u-a', 'The client fixed their mailbox'],
      ['s-gone-again', 'gone@example.invalid', false, null, null],
    ],
  );
  evidence.checks.push(
    "Bounces, a complaint, unmatched feedback and a subscription message are recorded; addresses are suppressed, one is lifted by an administrator with a reason and suppressed again; deleting an outbox row only clears the feedback's link to it",
  );

  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(`BEGIN; ${statement} COMMIT;`, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(new RegExp(constraint).test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'the same provider message twice',
    feedback('f-dup', 'BOUNCE', `ARRAY['x@example.invalid']`).replace("'sns-f-dup'", "'sns-f-bounce'"),
    'EmailFeedbackEvent_provider_providerEventId_key',
  );
  reject(
    'an unknown provider',
    feedback('f-p', 'BOUNCE', `ARRAY['x@example.invalid']`).replace(",'ses',", ",'postmark',"),
    'EmailFeedbackEvent_record_check',
  );
  reject('an unknown kind', feedback('f-k', 'OPEN', `ARRAY['x@example.invalid']`), 'EmailFeedbackEvent_record_check');
  reject(
    'an upper-case recipient',
    feedback('f-u', 'BOUNCE', `ARRAY['Gone@example.invalid']`),
    'EmailFeedbackEvent_record_check',
  );
  reject('a null recipient', feedback('f-n', 'BOUNCE', `ARRAY[NULL]::text[]`), 'EmailFeedbackEvent_record_check');
  reject(
    'more than 50 recipients',
    feedback('f-many', 'BOUNCE', `(SELECT array_agg('r' || g || '@example.invalid') FROM generate_series(1, 51) g)`),
    'EmailFeedbackEvent_record_check',
  );
  reject(
    'an email without its company',
    feedback('f-nc', 'BOUNCE', `ARRAY['x@example.invalid']`, "NULL,'o-a'"),
    'EmailFeedbackEvent_(record_check|company)',
  );
  reject(
    'an email of another company',
    feedback('f-xc', 'BOUNCE', `ARRAY['x@example.invalid']`, "'co-a','o-b'"),
    'EmailFeedbackEvent_company',
  );
  reject(
    'a subscription message for a company',
    feedback('f-sc', 'SUBSCRIPTION', `ARRAY[]::text[]`, "'co-a',NULL"),
    'EmailFeedbackEvent_record_check',
  );
  reject(
    'changing recorded feedback',
    `UPDATE "EmailFeedbackEvent" SET detail='TRANSIENT/General' WHERE id='f-bounce';`,
    'EmailFeedbackEvent_fixed',
  );
  reject(
    'moving feedback to another email',
    `UPDATE "EmailFeedbackEvent" SET "outboxEventId"='o-a' WHERE id='f-complaint';`,
    'EmailFeedbackEvent_fixed',
  );
  reject('deleting feedback', `DELETE FROM "EmailFeedbackEvent" WHERE id='f-unmatched';`, 'EmailFeedbackEvent_fixed');
  const suppress = (id, address, reason, source, company = 'co-a') =>
    `INSERT INTO "EmailSuppression" (id,"companyId",address,reason,"feedbackEventId") VALUES (${quote(id)},${quote(company)},${quote(address)},${quote(reason)},${quote(source)});`;
  reject(
    'a second suppression in force',
    suppress('s-2', 'angry@example.invalid', 'COMPLAINT', 'f-complaint'),
    'EmailSuppression_active_key',
  );
  reject(
    'an address the feedback does not name',
    suppress('s-3', 'other@example.invalid', 'HARD_BOUNCE', 'f-bounce'),
    'EmailSuppression_source',
  );
  reject(
    'a reason that does not match the feedback',
    suppress('s-4', 'gone2@example.invalid', 'COMPLAINT', 'f-bounce').replace(
      "'gone2@example.invalid'",
      "'gone@example.invalid'",
    ),
    'EmailSuppression_(source|active_key)',
  );
  reject(
    "another company's feedback",
    suppress('s-5', 'gone@example.invalid', 'HARD_BOUNCE', 'f-bounce', 'co-b'),
    'EmailSuppression_source',
  );
  reject(
    'unmatched feedback',
    suppress('s-6', 'lost@example.invalid', 'HARD_BOUNCE', 'f-unmatched'),
    'EmailSuppression_source',
  );
  reject(
    'an upper-case address',
    suppress('s-7', 'Angry@example.invalid', 'COMPLAINT', 'f-complaint'),
    'EmailSuppression_(record_check|source)',
  );
  reject(
    'starting lifted',
    `INSERT INTO "EmailSuppression" (id,"companyId",address,reason,"feedbackEventId","liftedAt","liftedById","liftReason") VALUES ('s-8','co-a','angry@example.invalid','COMPLAINT','f-complaint',CURRENT_TIMESTAMP,'u-a','x');`,
    'EmailSuppression_lift',
  );
  reject(
    'lifting without a reason',
    `UPDATE "EmailSuppression" SET "liftedAt"=CURRENT_TIMESTAMP + interval '1 second',"liftedById"='u-a' WHERE id='s-angry';`,
    'EmailSuppression_record_check',
  );
  reject(
    'a reason with surrounding spaces',
    `UPDATE "EmailSuppression" SET "liftedAt"=CURRENT_TIMESTAMP + interval '1 second',"liftedById"='u-a',"liftReason"=' Fixed ' WHERE id='s-angry';`,
    'EmailSuppression_record_check',
  );
  reject(
    'lifted by an office user',
    `UPDATE "EmailSuppression" SET "liftedAt"=CURRENT_TIMESTAMP + interval '1 second',"liftedById"='u-office',"liftReason"='Fixed' WHERE id='s-angry';`,
    'EmailSuppression_lift',
  );
  reject(
    "lifted by another company's administrator",
    `UPDATE "EmailSuppression" SET "liftedAt"=CURRENT_TIMESTAMP + interval '1 second',"liftedById"='u-b',"liftReason"='Fixed' WHERE id='s-angry';`,
    'EmailSuppression_lift',
  );
  reject(
    'lifting again',
    `UPDATE "EmailSuppression" SET "liftReason"='Another reason' WHERE id='s-gone';`,
    'EmailSuppression_fixed',
  );
  reject(
    'putting a lifted suppression back in force',
    `UPDATE "EmailSuppression" SET "liftedAt"=NULL,"liftedById"=NULL,"liftReason"=NULL WHERE id='s-gone';`,
    'EmailSuppression_(fixed|active_key)',
  );
  reject(
    'changing the address',
    `UPDATE "EmailSuppression" SET address='angry2@example.invalid' WHERE id='s-angry';`,
    'EmailSuppression_fixed',
  );
  reject('deleting a suppression', `DELETE FROM "EmailSuppression" WHERE id='s-angry';`, 'EmailSuppression_fixed');
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, address, "liftedAt" IS NOT NULL, "liftedById", "liftReason") ORDER BY id) FROM "EmailSuppression";`,
    ),
    [
      ['s-angry', 'angry@example.invalid', false, null, null],
      ['s-gone', 'gone@example.invalid', true, 'u-a', 'The client fixed their mailbox'],
      ['s-gone-again', 'gone@example.invalid', false, null, null],
    ],
    'rejected writes changed no suppression',
  );
  assert.equal(sql(`SELECT count(*) FROM "EmailFeedbackEvent";`), '4', 'rejected writes added no feedback');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(`${rejected.length} mutations rejected: ${rejected.map((row) => row.label).join('; ')}`);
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
  const output = resolve(root, 'test-results/evidence/email-feedback-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Email feedback rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
