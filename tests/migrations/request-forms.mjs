// node --env-file=.env tests/migrations/request-forms.mjs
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
const database = `fieldwork_migration_form_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_form_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/request-forms.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Form fixture A','Asia/Kolkata'),('co-b','Form fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-old','co-a','client-a','Existing request',${at});
    COMMIT;`);
  const form = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      slug: `link${id.replace(/[^a-z0-9]/g, '')}000000`.slice(0, 16),
      title: 'Lawn care request',
      description: null,
      sections: `'[]'`,
      isDefault: 'false',
      confirmationTitle: null,
      confirmationMessage: null,
      confirmationUrl: null,
      createdById: 'u-a',
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "RequestForm" (id,${columns.map(identifier).join(',')},"updatedAt") VALUES (${quote(id)},${columns.map((key) => (row[key] === null ? 'NULL' : ['sections', 'isDefault'].includes(key) ? row[key] : quote(row[key]))).join(',')},${at});`;
  };
  sql(
    form('f-main', {
      slug: 'mainform00000001',
      isDefault: 'true',
      confirmationUrl: 'https://example.invalid/thanks',
      sections: `'[{"id":"details","title":"Service details","questions":[]}]'`,
    }),
  );
  sql(form('f-two', { slug: 'secondform000001' }));
  sql(
    `INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"formId",answers,"consentGiven","submissionKey","updatedAt") VALUES ('req-form','co-a','client-a','Lawn care request','f-main','[{"questionId":"describe","value":"Mow"}]',true,'0f8fad5b-d9cb-469f-a165-70867728950e',${at});`,
  );
  evidence.checks.push(
    'A default form, a second form and a submitted request with answers, consent and its key commit',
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
  const request = (id, fields) =>
    `INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"formId",answers,"consentGiven","submissionKey","updatedAt") VALUES (${quote(id)},'co-a','client-a','R',${fields.formId === null ? 'NULL' : quote(fields.formId ?? 'f-main')},${fields.answers === null ? 'NULL' : quote(fields.answers ?? '[]')},${fields.consent === null ? 'NULL' : (fields.consent ?? 'false')},${fields.key === null ? 'NULL' : quote(fields.key ?? randomUUID())},${at});`;
  reject('a trimmed title', form('x1', { title: ' Lawn' }), 'RequestForm_content_check');
  reject('a lowercase link of 10–32 characters', form('x2', { slug: 'Short' }), 'RequestForm_content_check');
  reject('no empty description', form('x3', { description: '' }), 'RequestForm_content_check');
  reject(
    'at most ten sections',
    form('x4', {
      sections: `'${JSON.stringify(Array.from({ length: 11 }, (_, index) => ({ id: `s${index}xx`, title: 'S', questions: [] })))}'`,
    }),
    'RequestForm_content_check',
  );
  reject('sections are a list', form('x5', { sections: `'{}'` }), 'RequestForm_content_check');
  reject(
    'an https confirmation link',
    form('x6', { confirmationUrl: 'http://example.invalid' }),
    'RequestForm_content_check',
  );
  reject('one default form per company', form('x7', { isDefault: 'true' }), 'RequestForm_one_default_key');
  reject('a unique link', form('x8', { slug: 'mainform00000001' }), 'RequestForm_slug_key');
  reject("an author of the form's company", form('x9', { createdById: 'u-b' }), 'RequestForm_author_scope_fkey');
  reject(
    "a form of the request's company",
    `INSERT INTO "RequestForm" (id,"companyId",slug,title,sections,"createdById","updatedAt") VALUES ('f-b','co-b','companybform0001','B','[]','u-b',${at}); ${request('x10', { formId: 'f-b' })}`,
    'ServiceRequest_form_scope_fkey',
  );
  reject('answers are a list', request('x11', { answers: '{}' }), 'ServiceRequest_form_answers_check');
  reject(
    'answers come with the consent choice',
    request('x12', { consent: null }),
    'ServiceRequest_form_answers_check',
  );
  reject('a submission key is a UUID', request('x13', { key: 'not-a-uuid' }), 'ServiceRequest_form_answers_check');
  reject(
    'a submission key comes with answers',
    request('x14', { answers: null, consent: null }),
    'ServiceRequest_form_answers_check',
  );
  reject(
    'one request per form and key',
    request('x15', { key: '0f8fad5b-d9cb-469f-a165-70867728950e' }),
    'ServiceRequest_form_submission_key',
  );
  assert.equal(
    sql(`SELECT count(*) FROM "ServiceRequest" WHERE "formId" IS NOT NULL;`),
    '1',
    'rejected statements left rows unchanged',
  );
  sql(request('req-two', { formId: 'f-two', key: '0f8fad5b-d9cb-469f-a165-70867728950e' }));
  evidence.checks.push('The same key on another form is a different submission');
  sql(`DELETE FROM "RequestForm" WHERE id='f-main';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('form', "formId", 'answers', answers, 'consent', "consentGiven", 'company', "companyId") FROM "ServiceRequest" WHERE id='req-form';`,
    ),
    { form: null, answers: [{ questionId: 'describe', value: 'Mow' }], consent: true, company: 'co-a' },
    'deleting the form keeps the request, its company and answers',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} bad titles, links, descriptions, section lists, confirmation links, second defaults, duplicate links, cross-company authors and forms, answers without consent or as objects, malformed or unpaired submission keys and repeated submissions rejected; deleting a form keeps its requests' answers`,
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
  const output = resolve(root, 'test-results/evidence/request-forms-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Request form rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
