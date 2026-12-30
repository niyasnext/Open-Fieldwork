// node --env-file=.env tests/migrations/request-form-images.mjs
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
const database = `fieldwork_migration_request_images_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_request_images_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/request-form-images.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const token = sha('fixture-token');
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
    INSERT INTO "Company" ("id","name","timeZone","currency") VALUES ('co-a','Images fixture A','Asia/Kolkata','INR'),('co-b','Images fixture B','Asia/Kolkata','INR');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP),('client-b','co-b','Client B',CURRENT_TIMESTAMP);
    INSERT INTO "RequestForm" (id,"companyId",slug,title,sections,"createdById","updatedAt") VALUES ('f-a','co-a','companyaform0001','A','[]','u-a',CURRENT_TIMESTAMP),('f-a2','co-a','companyaform0002','A2','[]','u-a',CURRENT_TIMESTAMP),('f-b','co-b','companybform0001','B','[]','u-b',CURRENT_TIMESTAMP);
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-plain','co-a','client-a','Phoned in',CURRENT_TIMESTAMP);
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"formId",answers,"consentGiven","submissionKey","updatedAt") VALUES
      ('req-a','co-a','client-a','From A','f-a','[]',true,'0f8fad5b-d9cb-469f-a165-70867728950e',CURRENT_TIMESTAMP),
      ('req-a2','co-a','client-a','From A2','f-a2','[]',true,'1f8fad5b-d9cb-469f-a165-70867728950e',CURRENT_TIMESTAMP),
      ('req-a3','co-a','client-a','From A again','f-a','[]',true,'3f8fad5b-d9cb-469f-a165-70867728950e',CURRENT_TIMESTAMP),
      ('req-b','co-b','client-b','From B','f-b','[]',true,'2f8fad5b-d9cb-469f-a165-70867728950e',CURRENT_TIMESTAMP);
    COMMIT;`);

  const pending = (id, form = 'f-a', company = 'co-a', question = 'photos') =>
    `INSERT INTO "RequestFormImage" (id,"companyId","formId","questionId","fileName","contentType",size,"objectKey","tokenHash") VALUES ('${id}','${company}','${form}','${question}','${id}.jpg','image/jpeg',1000,'${company}/request-forms/${form}/pending/${id}','${token}');`;
  const seal = (id) =>
    `UPDATE "RequestFormImage" SET status='READY',"sealedKey"='sealed/${id}',sha256='${sha(id)}',width=800,height=600,"completedAt"=CURRENT_TIMESTAMP WHERE id='${id}';`;
  const claim = (id, request = 'req-a') =>
    `UPDATE "RequestFormImage" SET "requestId"='${request}',"claimedAt"=CURRENT_TIMESTAMP WHERE id='${id}';`;
  // The lifecycle: upload, seal, claim; an unclaimed pending and an unclaimed sealed image may be deleted.
  sql(
    `BEGIN; ${pending('img-1')} ${seal('img-1')} ${claim('img-1')} ${pending('img-gone')} ${pending('img-unclaimed')} ${seal('img-unclaimed')} COMMIT;`,
  );
  sql(`BEGIN; DELETE FROM "RequestFormImage" WHERE id IN ('img-gone','img-unclaimed'); COMMIT;`);
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, status, "requestId") ORDER BY id) FROM "RequestFormImage";`),
    [['img-1', 'READY', 'req-a']],
  );
  evidence.checks.push(
    'An image is uploaded, sealed and claimed by a request from its form; unclaimed pending and sealed images are deleted',
  );
  // Ten images per question on one request.
  sql(
    `BEGIN; ${Array.from({ length: 9 }, (_, index) => `${pending(`img-q${index}`)} ${seal(`img-q${index}`)} ${claim(`img-q${index}`)}`).join(' ')} COMMIT;`,
  );
  sql(
    `BEGIN; ${pending('img-other-question', 'f-a', 'co-a', 'other')} ${seal('img-other-question')} ${claim('img-other-question')} COMMIT;`,
  );
  evidence.checks.push('Ten images are claimed for one question of a request, and another question takes its own');
  sql(
    `BEGIN; ${pending('img-11')} ${seal('img-11')} ${pending('img-pending')} ${pending('img-ready')} ${seal('img-ready')} ${pending('img-b', 'f-b', 'co-b')} ${seal('img-b')} COMMIT;`,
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
  const insert = (values) =>
    `INSERT INTO "RequestFormImage" (id,"companyId","formId","questionId","fileName","contentType",size,"objectKey","tokenHash",status,"sealedKey",sha256,width,height,"completedAt") VALUES (${values});`;
  reject(
    'an image inserted already sealed',
    insert(
      `'x1','co-a','f-a','photos','a.jpg','image/jpeg',1000,'k-x1','${token}','READY','s-x1','${sha('x1')}',10,10,CURRENT_TIMESTAMP`,
    ),
    'starts as an unclaimed upload',
  );
  reject(
    'an image without a form',
    `INSERT INTO "RequestFormImage" (id,"companyId","questionId","fileName","contentType",size,"objectKey","tokenHash") VALUES ('x2','co-a','photos','a.jpg','image/jpeg',1000,'k-x2','${token}');`,
    'starts as an unclaimed upload',
  );
  reject("an image for another company's form", pending('x3', 'f-b', 'co-a'), 'belongs to a form of its company');
  reject(
    'another file type',
    `INSERT INTO "RequestFormImage" (id,"companyId","formId","questionId","fileName","contentType",size,"objectKey","tokenHash") VALUES ('x4','co-a','f-a','photos','a.gif','image/gif',1000,'k-x4','${token}');`,
    'RequestFormImage_content_check',
  );
  reject(
    'an empty file',
    `INSERT INTO "RequestFormImage" (id,"companyId","formId","questionId","fileName","contentType",size,"objectKey","tokenHash") VALUES ('x5','co-a','f-a','photos','a.jpg','image/jpeg',0,'k-x5','${token}');`,
    'RequestFormImage_content_check',
  );
  reject(
    'a file over 10 MiB',
    `INSERT INTO "RequestFormImage" (id,"companyId","formId","questionId","fileName","contentType",size,"objectKey","tokenHash") VALUES ('x6','co-a','f-a','photos','a.jpg','image/jpeg',10485761,'k-x6','${token}');`,
    'RequestFormImage_content_check',
  );
  reject(
    'a token that is not a hash',
    `INSERT INTO "RequestFormImage" (id,"companyId","formId","questionId","fileName","contentType",size,"objectKey","tokenHash") VALUES ('x7','co-a','f-a','photos','a.jpg','image/jpeg',1000,'k-x7','plain-token');`,
    'RequestFormImage_content_check',
  );
  reject(
    'sealed without a hash',
    `UPDATE "RequestFormImage" SET status='READY',"sealedKey"='s-p',width=10,height=10,"completedAt"=CURRENT_TIMESTAMP WHERE id='img-pending';`,
    'RequestFormImage_state_check',
  );
  reject(
    'sealed beyond 25 million pixels',
    `UPDATE "RequestFormImage" SET status='READY',"sealedKey"='s-p',sha256='${sha('p')}',width=10000,height=3000,"completedAt"=CURRENT_TIMESTAMP WHERE id='img-pending';`,
    'RequestFormImage_state_check',
  );
  reject(
    'a renamed upload',
    `UPDATE "RequestFormImage" SET "fileName"='renamed.jpg' WHERE id='img-ready';`,
    'upload is immutable',
  );
  reject(
    'a resealed image',
    `UPDATE "RequestFormImage" SET "sealedKey"='sealed/other' WHERE id='img-ready';`,
    'sealed request form image is immutable',
  );
  reject(
    'a sealed image made pending again',
    `UPDATE "RequestFormImage" SET status='PENDING',"sealedKey"=NULL,sha256=NULL,width=NULL,height=NULL,"completedAt"=NULL WHERE id='img-ready';`,
    'sealed request form image is immutable',
  );
  reject(
    'an image moved to another form',
    `UPDATE "RequestFormImage" SET "formId"='f-a2' WHERE id='img-ready';`,
    'keeps its form',
  );
  reject(
    'a pending image claimed',
    `UPDATE "RequestFormImage" SET "requestId"='req-a',"claimedAt"=CURRENT_TIMESTAMP WHERE id='img-pending';`,
    'RequestFormImage_state_check|Only a sealed image',
  );
  reject('a claim by a request from another form', claim('img-ready', 'req-a2'), 'claimed by a request from its form');
  reject('a claim by a request not from a form', claim('img-ready', 'req-plain'), 'claimed by a request from its form');
  reject("a claim by another company's request", claim('img-ready', 'req-b'), 'claimed by a request from its form');
  reject(
    'a claim without its time',
    `UPDATE "RequestFormImage" SET "requestId"='req-a3' WHERE id='img-ready';`,
    'RequestFormImage_state_check',
  );
  reject('an eleventh image for one question', claim('img-11'), 'At most ten images per question');
  reject(
    'a claimed image moved to another request',
    `UPDATE "RequestFormImage" SET "requestId"='req-a2' WHERE id='img-1';`,
    'claimed once',
  );
  reject(
    'a claimed image released',
    `UPDATE "RequestFormImage" SET "requestId"=NULL,"claimedAt"=NULL WHERE id='img-1';`,
    'claimed once',
  );
  reject('a claimed image deleted', `DELETE FROM "RequestFormImage" WHERE id='img-1';`, 'kept with its request');
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, status, "requestId", "fileName", "formId") ORDER BY id) FROM "RequestFormImage" WHERE id IN ('img-1','img-ready','img-pending','img-11');`,
    ),
    [
      ['img-1', 'READY', 'req-a', 'img-1.jpg', 'f-a'],
      ['img-11', 'READY', null, 'img-11.jpg', 'f-a'],
      ['img-pending', 'PENDING', null, 'img-pending.jpg', 'f-a'],
      ['img-ready', 'READY', null, 'img-ready.jpg', 'f-a'],
    ],
    'refused changes leave the rows unchanged',
  );
  // Deleting a form clears it from its images; claimed images stay with their requests.
  sql(
    `BEGIN; UPDATE "ServiceRequest" SET "formId"=NULL WHERE "formId"='f-a'; DELETE FROM "RequestForm" WHERE id='f-a'; COMMIT;`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array(count(*) FILTER (WHERE "formId" IS NULL), count(*) FILTER (WHERE "requestId"='req-a')) FROM "RequestFormImage" WHERE "companyId"='co-a';`,
    ),
    [14, 11],
  );
  evidence.checks.push('Deleting a form clears it from all 14 of its images; the 11 claimed ones keep their request');
  reject(
    'a formless image claimed',
    claim('img-ready', 'req-a3'),
    'Only a sealed image of a form|claimed by a request from its form',
  );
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
  const output = resolve(root, 'test-results/evidence/request-form-images-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Request form images rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
