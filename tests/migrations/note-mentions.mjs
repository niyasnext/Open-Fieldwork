// node --env-file=.env tests/migrations/note-mentions.mjs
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
const database = `fieldwork_migration_mentions_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_mentions_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/note-mentions.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Mentions fixture','Asia/Kolkata'),('co-b','Other fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('user-a','co-a','mentions-a@example.invalid','Admin A','x','ADMIN'),('user-a2','co-a','mentions-a2@example.invalid','Office A','x','OFFICE'),('user-b','co-b','mentions-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-18T07:00:00.000'),('client-b','co-b','Client B','2026-10-18T07:00:00.000');
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,linked,"linkedTo") VALUES ('note-a','co-a','client-a','user-a','Gate code changed',false,ARRAY[]::text[]),('note-a2','co-a','client-a','user-a','Second',false,ARRAY[]::text[]),('note-b','co-b','client-b','user-b','Other company',false,ARRAY[]::text[]);
    COMMIT;`);
  const mention = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      noteId: 'note-a',
      userId: 'user-a2',
      viaAdmins: false,
      mentionedById: 'user-a',
      createdAt: '2026-10-18T07:00:00.000',
      readAt: null,
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "NoteMention" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'boolean' ? row[key] : quote(row[key]))).join(',')});`;
  };
  sql(
    mention('m-1') +
      mention('m-2', { userId: 'user-a', viaAdmins: true, readAt: '2026-10-18T08:00:00.000' }) +
      mention('m-3', { noteId: 'note-a2' }),
  );
  assert.equal(sql(`SELECT count(*) FROM "NoteMention";`), '3');
  evidence.checks.push('A mention, a read mention through @admins and a mention on a second note store');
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
  reject('the same person twice on a note', mention('bad-1'), /NoteMention_noteId_userId_key/);
  reject("another company's user", mention('bad-2', { userId: 'user-b' }), /NoteMention_user_scope_fkey/);
  reject("another company's note", mention('bad-3', { noteId: 'note-b' }), /NoteMention_note_scope_fkey/);
  reject(
    "another company's mentioner",
    mention('bad-4', { noteId: 'note-a2', userId: 'user-a', mentionedById: 'user-b' }),
    /NoteMention_mentioner_scope_fkey/,
  );
  reject(
    'read before the mention',
    mention('bad-5', { noteId: 'note-a2', userId: 'user-a', readAt: '2026-10-17T07:00:00.000' }),
    /NoteMention_read_check/,
  );
  evidence.rejectedMutations = rejected;
  sql(`DELETE FROM "Note" WHERE id='note-a2';`);
  assert.equal(sql(`SELECT count(*) FROM "NoteMention" WHERE "noteId"='note-a2';`), '0');
  evidence.checks.push(
    `${rejected.length} mutations rejected: a repeated mention, another company's user, note or mentioner, and a read time before the mention; removing a note removes its mentions`,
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
  const output = resolve(root, 'test-results/evidence/note-mentions-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Note mentions rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
