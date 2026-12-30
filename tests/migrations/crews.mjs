// node --env-file=.env tests/migrations/crews.mjs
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
const database = `fieldwork_migration_crews_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_crews_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/crews.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-16T07:00:00.000'";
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Crew fixture A','Asia/Kolkata'),('co-b','Crew fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES
      ('u-ana','co-a','ana@example.invalid','Ana','x','FIELD'),('u-ben','co-a','ben@example.invalid','Ben','x','FIELD'),('u-cai','co-a','cai@example.invalid','Cai','x','FIELD'),('u-other','co-b','other@example.invalid','Other','x','FIELD');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Job A','ACTIVE',1000,0,1000,${at});
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"taxBps","updatedAt") VALUES ('visit-a','co-a','job-a','2026-10-20T04:30:00Z','2026-10-20T05:30:00Z','SCHEDULED',0,${at});
    INSERT INTO "VisitAssignment" ("visitId","userId") VALUES ('visit-a','u-ana'),('visit-a','u-ben');
    COMMIT;`);
  sql(`BEGIN;
    INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('crew-n','co-a','North crew',now());
    INSERT INTO "CrewMember" (id,"companyId","crewId","userId") VALUES ('m-ana','co-a','crew-n','u-ana'),('m-ben','co-a','crew-n','u-ben');
    INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('crew-b','co-b','North crew',now());
    COMMIT;`);
  evidence.checks.push('A crew with two members commits; another company may reuse the name');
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
  reject(
    'a name',
    `INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('x1','co-a','  ',now());`,
    'Crew_name_check',
  );
  reject(
    'a trimmed name',
    `INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('x2','co-a',' South',now());`,
    'Crew_name_check',
  );
  reject(
    'at most 80 characters',
    `INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('x3','co-a',repeat('a',81),now());`,
    'Crew_name_check',
  );
  reject(
    'unique names ignoring case',
    `INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('x4','co-a','north CREW',now());`,
    'Crew_company_name_key',
  );
  reject(
    'one crew per member',
    `BEGIN; INSERT INTO "Crew" (id,"companyId",name,"updatedAt") VALUES ('crew-s','co-a','South crew',now()); INSERT INTO "CrewMember" (id,"companyId","crewId","userId") VALUES ('m-x','co-a','crew-s','u-ana'); COMMIT;`,
    'CrewMember_userId_key',
  );
  reject(
    'members of the same company',
    `INSERT INTO "CrewMember" (id,"companyId","crewId","userId") VALUES ('m-y','co-a','crew-n','u-other');`,
    'CrewMember_user_scope_fkey',
  );
  reject(
    'a crew of the same company',
    `INSERT INTO "CrewMember" (id,"companyId","crewId","userId") VALUES ('m-z','co-a','crew-b','u-cai');`,
    'CrewMember_crew_scope_fkey',
  );
  assert.equal(sql(`SELECT count(*) FROM "CrewMember";`), '2', 'rejected statements left rows unchanged');
  // Deleting a crew removes its memberships only; visits keep their assignees.
  sql(`BEGIN; DELETE FROM "Crew" WHERE id='crew-n'; COMMIT;`);
  assert.equal(sql(`SELECT count(*) FROM "CrewMember";`), '0');
  assert.equal(sql(`SELECT count(*) FROM "VisitAssignment" WHERE "visitId"='visit-a';`), '2');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} blank, untrimmed, long and duplicate names, second crews and cross-company members or crews rejected; deleting a crew removes only its memberships`,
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
  const output = resolve(root, 'test-results/evidence/crews-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Crew rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
