// node --env-file=.env tests/migrations/chemical-tracking.mjs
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
const database = `fieldwork_migration_chem_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_chem_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/chemical-tracking.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Chemical fixture A','Asia/Kolkata'),('co-b','Chemical fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Applicator A','x','FIELD'),('u-a2','co-a','a2@example.invalid','Office A','x','OFFICE'),('u-b','co-b','b@example.invalid','Office B','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-a2','co-a','Client A2',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Property" (id,"companyId","clientId",name,address,"updatedAt") VALUES ('prop-a','co-a','client-a','Home','1 Synthetic Way',${at}),('prop-a2','co-a','client-a2','Other','2 Synthetic Way',${at}),('prop-a3','co-a','client-a','Back garden','4 Synthetic Way',${at}),('prop-b','co-b','client-b','B','3 Synthetic Way',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId","propertyId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-a','co-a',1,'client-a','prop-a','Lawn treatment','ACTIVE',1000,0,1000,${at}),('job-a2','co-a',2,'client-a2','prop-a2','Other job','ACTIVE',1000,0,1000,${at}),('job-b','co-b',1,'client-b','prop-b','Job B','ACTIVE',1000,0,1000,${at});
    COMMIT;`);
  assert.equal(
    sql(`SELECT count(*) FROM "Company" WHERE "chemicalTrackingEnabled" OR "chemicalLicenseNo" IS NOT NULL;`),
    '0',
    'Chemical tracking starts off',
  );
  evidence.checks.push('Chemical tracking starts off, with no license numbers');
  sql(`BEGIN;
    UPDATE "Company" SET "chemicalTrackingEnabled"=true, "chemicalLicenseNo"='PCO-1234' WHERE id='co-a';
    UPDATE "User" SET "chemicalLicenseNo"='APP-77' WHERE id='u-a';
    INSERT INTO "Chemical" (id,"companyId",name,"registrationNo","defaultPest","updatedAt") VALUES ('chem-a','co-a','Glyphosate 41%','REG-100','Broadleaf weeds',${at}),('chem-a2','co-a','Neem oil',NULL,NULL,${at}),('chem-b','co-b','Other',NULL,NULL,${at});
    INSERT INTO "TankMixture" (id,"companyId",name,"updatedAt") VALUES ('mix-a','co-a','Spring weed mix',${at});
    INSERT INTO "TankMixtureItem" (id,"companyId","mixtureId","chemicalId",concentration,position) VALUES ('mi-1','co-a','mix-a','chem-a','2%',0),('mi-2','co-a','mix-a','chem-a2','0.5%',1);
    INSERT INTO "ChemicalTreatment" (id,"companyId","clientId","propertyId","jobId","applicatorId","applicatorLicenseNo","companyLicenseNo","appliedOn","startTime","endTime","targetedPest","totalApplied",units,"windDirection","recordedById","updatedAt") VALUES
      ('t-1','co-a','client-a','prop-a','job-a','u-a','APP-77','PCO-1234','2026-10-16','09:00','09:45','Broadleaf weeds','4','L','NW','u-a2',${at}),
      ('t-2','co-a','client-a','prop-a3',NULL,NULL,NULL,'PCO-1234','2026-10-15',NULL,NULL,NULL,NULL,NULL,NULL,'u-a2',${at});
    INSERT INTO "ChemicalTreatmentItem" (id,"companyId","treatmentId","chemicalId",name,"registrationNo",concentration,position) VALUES ('ti-1','co-a','t-1','chem-a','Glyphosate 41%','REG-100','2%',0);
    COMMIT;`);
  evidence.checks.push(
    'License numbers, chemicals, a two-chemical tank mixture and a treatment with its job, address, applicator and a chemical commit',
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
  const treatment = (id, fields = {}) => {
    const row = {
      companyId: 'co-a',
      clientId: 'client-a',
      propertyId: 'prop-a',
      jobId: 'job-a',
      applicatorId: 'u-a',
      appliedOn: '2026-10-16',
      startTime: null,
      endTime: null,
      targetedPest: null,
      recordedById: 'u-a2',
      deletedAt: null,
      deletedById: null,
      ...fields,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "ChemicalTreatment" (id,${columns.map(identifier).join(',')},"updatedAt") VALUES (${quote(id)},${columns.map((key) => (row[key] === null ? 'NULL' : key === 'deletedAt' ? row[key] : quote(row[key]))).join(',')},${at});`;
  };
  reject(
    'a trimmed company license',
    `UPDATE "Company" SET "chemicalLicenseNo"=' PCO' WHERE id='co-b';`,
    'Company_chemical_license_check',
  );
  reject(
    'an applicator license of at most 60 characters',
    `UPDATE "User" SET "chemicalLicenseNo"='${'x'.repeat(61)}' WHERE id='u-b';`,
    'User_chemical_license_check',
  );
  reject(
    'a chemical name',
    `INSERT INTO "Chemical" (id,"companyId",name,"updatedAt") VALUES ('x1','co-a','  ',${at});`,
    'Chemical_content_check',
  );
  reject(
    'chemical names are unique ignoring case',
    `INSERT INTO "Chemical" (id,"companyId",name,"updatedAt") VALUES ('x2','co-a','NEEM OIL',${at});`,
    'Chemical_company_name_key',
  );
  reject(
    'no empty registration number',
    `INSERT INTO "Chemical" (id,"companyId",name,"registrationNo","updatedAt") VALUES ('x3','co-a','Copper','',${at});`,
    'Chemical_content_check',
  );
  reject(
    'mixture names are unique ignoring case',
    `INSERT INTO "TankMixture" (id,"companyId",name,"updatedAt") VALUES ('x4','co-a','spring WEED mix',${at});`,
    'TankMixture_company_name_key',
  );
  reject(
    "a mixture uses its own company's chemicals",
    `INSERT INTO "TankMixtureItem" (id,"companyId","mixtureId","chemicalId",position) VALUES ('x5','co-a','mix-a','chem-b',2);`,
    'TankMixtureItem_chemical_scope_fkey',
  );
  reject('a real date', treatment('x6', { appliedOn: '2026-13-01' }), 'ChemicalTreatment_content_check');
  reject('a 24-hour time', treatment('x7', { startTime: '24:00' }), 'ChemicalTreatment_content_check');
  reject(
    'the end after the start',
    treatment('x8', { startTime: '10:00', endTime: '09:59' }),
    'ChemicalTreatment_content_check',
  );
  reject('no empty text', treatment('x9', { targetedPest: '' }), 'ChemicalTreatment_content_check');
  reject('a removal names who removed it', treatment('x10', { deletedAt: 'now()' }), 'ChemicalTreatment_content_check');
  reject(
    'a client of the same company',
    treatment('x11', { clientId: 'client-b', propertyId: null, jobId: null }),
    'ChemicalTreatment_client_scope_fkey',
  );
  reject(
    'a service address of the client',
    treatment('x12', { propertyId: 'prop-a2' }),
    'ChemicalTreatment_property_scope_fkey',
  );
  reject('a job of the client', treatment('x13', { jobId: 'job-a2' }), 'ChemicalTreatment_job_scope_fkey');
  reject(
    'an applicator of the same company',
    treatment('x14', { applicatorId: 'u-b' }),
    'ChemicalTreatment_applicator_scope_fkey',
  );
  reject(
    'a recorder of the same company',
    treatment('x15', { recordedById: 'u-b' }),
    'ChemicalTreatment_recorder_scope_fkey',
  );
  reject(
    'a treatment chemical of the same company',
    `INSERT INTO "ChemicalTreatmentItem" (id,"companyId","treatmentId","chemicalId",name,position) VALUES ('x16','co-a','t-1','chem-b','Other',1);`,
    'ChemicalTreatmentItem_chemical_scope_fkey',
  );
  reject('a chemical in use is not deleted', `DELETE FROM "Chemical" WHERE id='chem-a';`, '_chemical');
  reject('a treated job is not deleted', `DELETE FROM "Job" WHERE id='job-a';`, 'ChemicalTreatment_');
  reject('a treated address is not deleted', `DELETE FROM "Property" WHERE id='prop-a3';`, 'ChemicalTreatment_');
  reject(
    'a treatment is never deleted',
    `DELETE FROM "ChemicalTreatment" WHERE id='t-1';`,
    'ChemicalTreatment_retention_check',
  );
  sql(`UPDATE "ChemicalTreatment" SET "deletedAt"=now(), "deletedById"='u-a2' WHERE id='t-1';`);
  reject(
    'a removed treatment never changes',
    `UPDATE "ChemicalTreatment" SET notes='Changed' WHERE id='t-1';`,
    'ChemicalTreatment_retention_check',
  );
  reject(
    'a removed treatment is not restored',
    `UPDATE "ChemicalTreatment" SET "deletedAt"=NULL, "deletedById"=NULL WHERE id='t-1';`,
    'ChemicalTreatment_retention_check',
  );
  reject(
    'chemicals of a removed treatment never change',
    `UPDATE "ChemicalTreatmentItem" SET concentration='3%' WHERE id='ti-1';`,
    'ChemicalTreatment_retention_check',
  );
  reject(
    'no chemical is added to a removed treatment',
    `INSERT INTO "ChemicalTreatmentItem" (id,"companyId","treatmentId",name,position) VALUES ('x17','co-a','t-1','Neem oil',1);`,
    'ChemicalTreatment_retention_check',
  );
  assert.equal(sql(`SELECT count(*) FROM "ChemicalTreatment";`), '2', 'rejected statements left rows unchanged');
  sql(`DELETE FROM "TankMixture" WHERE id='mix-a';`);
  assert.equal(sql(`SELECT count(*) FROM "TankMixtureItem";`), '0', 'a mixture takes its items with it');
  sql(`DELETE FROM "Chemical" WHERE id='chem-a2';`);
  sql(`DELETE FROM "Job" WHERE id='job-a2';`);
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid licenses, names, dates, times, text and removals, duplicate names ignoring case, cross-company or cross-client references, deleting chemicals, jobs and addresses in use, and deleting, changing or restoring removed treatments rejected; a mixture and an unused chemical or job can still be deleted`,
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
  const output = resolve(root, 'test-results/evidence/chemical-tracking-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Chemical tracking rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
