// node --env-file=.env tests/migrations/client-hub-approvals.mjs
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
const database = `fieldwork_migration_hub_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_hub_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-hub-approvals.mjs',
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
  const approvedQuote = (id, number) =>
    `('${id}','co-a',${number},'client-a','Hedges ${number}','DRAFT',10000,0,10000,${at},${at})`;
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Client hub fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('user-a','co-a','hub@example.invalid','Admin','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "PortalAccess" (id,"companyId","clientId","tokenHash","expiresAt") VALUES ('portal-a','co-a','client-a','${'a'.repeat(64)}','2026-11-01T00:00:00.000');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","approvedAt","updatedAt") VALUES ${[approvedQuote('q-typed', 1), approvedQuote('q-staff', 2), approvedQuote('q-unsigned', 3), approvedQuote('q-drawn', 4), approvedQuote('q-spare', 5)].join(',')};
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position) SELECT 'l-' || id, id, 'Hedges', 1, 10000, 0, false, true, 10000, 0 FROM "Quote" WHERE "companyId" = 'co-a';
    UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE "companyId" = 'co-a';
    UPDATE "Quote" SET status='APPROVED' WHERE "companyId" = 'co-a';
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","typedName","portalAccessId") VALUES ('qv-typed','co-a','q-typed',1,'{"totalCents":10000}',${at},'PORTAL_TYPED_NAME','Client A','portal-a');
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-staff','co-a','q-staff',1,'{"totalCents":10000}',${at},'STAFF_RECORDED','user-a');
    COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array("portalQuotesInvoicesMenu", "portalRequireSignature", "portalChangeRequests", "portalAppointmentTimes")) FROM "Company";`,
    ),
    [[true, true, true, true]],
    'every client hub setting starts on',
  );
  evidence.checks.push('Every client hub setting starts on');
  const png = "decode('89504e470d0a1a0a0000000d49484452', 'hex')";
  sql(`INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","portalAccessId") VALUES ('qv-unsigned','co-a','q-unsigned',1,'{}',${at},'PORTAL_APPROVED','portal-a');
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","typedName","portalAccessId","signatureImage","signatureType") VALUES ('qv-drawn','co-a','q-drawn',1,'{}',${at},'PORTAL_TYPED_NAME','Asha Rao','portal-a',${png},'image/png');`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "acceptanceMethod", "typedName", "signatureType", octet_length("signatureImage")) ORDER BY id) FROM "QuoteVersion" WHERE id IN ('qv-unsigned','qv-drawn');`,
    ),
    [
      ['qv-drawn', 'PORTAL_TYPED_NAME', 'Asha Rao', 'image/png', 16],
      ['qv-unsigned', 'PORTAL_APPROVED', null, null, null],
    ],
  );
  evidence.checks.push('An approval without a signature (PORTAL_APPROVED) and a typed name with a drawn PNG store');
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes('QuoteVersion_record_check'), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: 'QuoteVersion_record_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  const spare = (columns, values) =>
    `INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod",${columns}) VALUES ('qv-x','co-a','q-spare',1,'{}',${at},${values});`;
  reject(
    'an unsigned approval with a typed name',
    spare('"typedName","portalAccessId"', "'PORTAL_APPROVED','Asha','portal-a'"),
  );
  reject('an unsigned approval without its portal link', spare('"portalAccessId"', "'PORTAL_APPROVED',NULL"));
  reject(
    'a drawn signature on a staff approval',
    spare('"acceptedById","signatureImage","signatureType"', `'STAFF_RECORDED','user-a',${png},'image/png'`),
  );
  reject(
    'a drawn signature on an unsigned approval',
    spare('"portalAccessId","signatureImage","signatureType"', `'PORTAL_APPROVED','portal-a',${png},'image/png'`),
  );
  reject(
    'a JPEG signature',
    spare(
      '"typedName","portalAccessId","signatureImage","signatureType"',
      `'PORTAL_TYPED_NAME','Asha','portal-a',${png},'image/jpeg'`,
    ),
  );
  reject(
    'a signature without its type',
    spare('"typedName","portalAccessId","signatureImage"', `'PORTAL_TYPED_NAME','Asha','portal-a',${png}`),
  );
  reject(
    'a signature type without an image',
    spare('"typedName","portalAccessId","signatureType"', "'PORTAL_TYPED_NAME','Asha','portal-a','image/png'"),
  );
  reject(
    'a signature over 1 MiB',
    spare(
      '"typedName","portalAccessId","signatureImage","signatureType"',
      `'PORTAL_TYPED_NAME','Asha','portal-a',decode(repeat('ab', 1048577), 'hex'),'image/png'`,
    ),
  );
  assert.equal(
    sql(`SELECT count(*) FROM "QuoteVersion" WHERE "quoteId"='q-spare';`),
    '0',
    'nothing was stored for the rejected rows',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unsigned approval with a name or without its link, drawn signatures on staff or unsigned approvals, a JPEG, a missing type or image and over 1 MiB`,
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
  const output = resolve(root, 'test-results/evidence/client-hub-approvals-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client hub approvals rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
