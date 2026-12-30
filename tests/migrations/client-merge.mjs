// node --env-file=.env tests/migrations/client-merge.mjs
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
const database = `fieldwork_migration_merge_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_merge_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-merge.mjs',
  migrationSha256: {},
  checks: [],
};
const guards = [
  'fieldwork_attachment_owner_guard',
  'fieldwork_attachment_removal_guard',
  'fieldwork_chemical_treatment_guard',
  'fieldwork_client_payment_reconcile',
  'fieldwork_client_payment_guard',
  'fieldwork_deposit_guard',
  'fieldwork_deposit_reconcile',
  'fieldwork_progress_invoice_check',
  'fieldwork_invoice_source_totals',
  'fieldwork_invoice_status_guard',
  'fieldwork_invoice_void_guard',
  'invoice_delivery_append_only',
  'fieldwork_job_quote_link_guard',
  'fieldwork_job_schedule_guard',
  'fieldwork_note_guard',
  'fieldwork_tax_use_guard',
  'fieldwork_quote_acceptance_guard',
  'fieldwork_check_quote_schedule',
  'fieldwork_quote_totals',
  'fieldwork_quote_status_guard',
  'fieldwork_request_status_guard',
  'OnlinePayment_guard',
];
const deferred = [
  'InvoiceJob_property_scope_fkey',
  'InvoiceJob_job_scope_fkey',
  'InvoiceJob_invoice_scope_fkey',
  'InvoiceDeliveryItem_invoice_scope_fkey',
  'Deposit_quote_scope_fkey',
  'DepositApplication_invoice_scope_fkey',
  'DepositApplication_deposit_scope_fkey',
  'ChemicalTreatment_property_scope_fkey',
  'ChemicalTreatment_job_scope_fkey',
];
const moved = [
  'Property',
  'ServiceRequest',
  'Quote',
  'Job',
  'Invoice',
  'InvoiceJob',
  'InvoiceDeliveryItem',
  'Deposit',
  'DepositApplication',
  'ClientPayment',
  'ChemicalTreatment',
  'Note',
  'Attachment',
  'ClientContact',
  'OnlinePayment',
];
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
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Merge fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('user-a','co-a','merge@example.invalid','Admin','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-p','co-a','Primary',${at}),('client-s','co-a','Secondary',${at}),('client-x','co-a','Other',${at});
    INSERT INTO "Property" (id,"companyId","clientId",name,address,"updatedAt") VALUES ('prop-s','co-a','client-s','Home','1 Example Road',${at}),('prop-x','co-a','client-x','Other','2 Example Road',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-s','co-a','client-s','Hedges',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","approvedAt","updatedAt") VALUES ('q-s','co-a',1,'client-s','Hedges','DRAFT',10000,0,10000,${at},${at});
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position) VALUES ('l-q-s','q-s','Hedges',1,10000,0,false,true,10000,0);
    UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-s';
    UPDATE "Quote" SET status='APPROVED' WHERE id='q-s';
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-s','co-a','q-s',1,'{"totalCents":10000}',${at},'STAFF_RECORDED','user-a');
    INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-s','co-a','client-s','q-s',2000,'CASH',${at},'merge-deposit-1');
    INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-o','co-a','client-s','q-s',3000,'CARD',${at},'online:op-paid');
    INSERT INTO "OnlinePayment" (id,"companyId","quoteId","clientId",provider,"sessionId","amountCents",currency,status,method,"depositId","completedAt","expiresAt","updatedAt") VALUES
      ('op-paid','co-a','q-s','client-s','simulated','sim_merge_paid',3000,'INR','SUCCEEDED','CARD','dep-o',${at},${at},${at}),
      ('op-canceled','co-a','q-s','client-s','simulated','sim_merge_canceled',3000,'INR','CANCELED',NULL,NULL,${at},${at},${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId","propertyId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-s','co-a',1,'client-s','prop-s','Hedges',10000,0,10000,${at});
    INSERT INTO "ChemicalTreatment" (id,"companyId","clientId","propertyId","jobId","appliedOn","recordedById","updatedAt") VALUES ('ct-s','co-a','client-s','prop-s','job-s','2026-10-18','user-a',${at});
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,linked,"linkedTo") VALUES ('note-s','co-a','client-s','user-a','Gate code is with the office',true,ARRAY['JOB']);
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,"deletedAt","deletedById") VALUES ('note-d','co-a','client-s','user-a','Old note',${at},'user-a');
    INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('att-s','co-a','client-s','user-a','plan.pdf','application/pdf',100,'co-a/att-s');
    INSERT INTO "ClientContact" (id,"companyId","clientId",name,"updatedAt") VALUES ('contact-s','co-a','client-s','Asha',${at});
    COMMIT;`);
  const snapshot = () =>
    Object.fromEntries(
      moved
        .concat(['Client'])
        .map((table) => [
          table,
          data(`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id),'[]') FROM ${identifier(table)} t;`),
        ]),
    );
  const before = snapshot();
  for (const name of guards) {
    const definition = sql(
      `SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ${quote(name)};`,
    );
    assert.equal((definition.match(/fieldwork_client_merge_move/g) ?? []).length, 1, `${name} checks for a merge once`);
  }
  const keys = data(
    `SELECT jsonb_object_agg(conname, jsonb_build_array(condeferrable, condeferred)) FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace;`,
  );
  for (const name of deferred) assert.deepEqual(keys[name], [true, false], `${name} deferrability`);
  evidence.checks.push(
    `Each of the ${guards.length} guards checks for a merge; the ${deferred.length} composite client keys are deferrable (initially immediate)`,
  );
  const rejected = [];
  const reject = (label, statement, expected) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    const sqlState = output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null;
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    assert.ok(sqlState && !sqlState.startsWith('42'), `${label}: not a statement error ${output.slice(0, 300)}`);
    rejected.push({ label, sqlState, reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null });
  };
  const marker = (pair) => `SELECT set_config('fieldwork.client_merge', ${quote(pair)}, true);`;
  reject(
    'a note moved without a merge',
    `UPDATE "Note" SET "clientId"='client-p' WHERE id='note-s';`,
    /Note_owner_fixed/,
  );
  reject(
    'an approved quote and its deposit moved without a merge',
    `BEGIN; SET CONSTRAINTS ALL DEFERRED; UPDATE "Quote" SET "clientId"='client-p' WHERE id='q-s'; UPDATE "Deposit" SET "clientId"='client-p' WHERE id='dep-s'; COMMIT;`,
    /Quote_acceptance_locked_check/,
  );
  reject(
    'a deposit moved without a merge',
    `BEGIN; SET CONSTRAINTS ALL DEFERRED; UPDATE "Deposit" SET "clientId"='client-p' WHERE id='dep-s'; COMMIT;`,
    /Deposit_append_only/,
  );
  reject(
    'a note moved under another merge pair',
    `BEGIN; ${marker('client-s>client-x')} UPDATE "Note" SET "clientId"='client-p' WHERE id='note-s'; COMMIT;`,
    /Note_owner_fixed/,
  );
  reject(
    'a merge move that also edits the note',
    `BEGIN; ${marker('client-s>client-p')} UPDATE "Note" SET "clientId"='client-p', body='Changed' WHERE id='note-s'; COMMIT;`,
    /Note_owner_fixed/,
  );
  reject(
    'a deleted note restored during a merge',
    `BEGIN; ${marker('client-s>client-p')} UPDATE "Note" SET "clientId"='client-p', "deletedAt"=NULL, "deletedById"=NULL WHERE id='note-d'; COMMIT;`,
    /Note_owner_fixed/,
  );
  reject(
    'an approved quote moved during a merge with its accepted description changed',
    `BEGIN; ${marker('client-s>client-p')} SET CONSTRAINTS ALL DEFERRED; UPDATE "Quote" SET "clientId"='client-p', description='Changed' WHERE id='q-s'; UPDATE "Deposit" SET "clientId"='client-p' WHERE id='dep-s'; COMMIT;`,
    /Quote_acceptance_locked_check/,
  );
  reject(
    'an online payment moved without a merge',
    `UPDATE "OnlinePayment" SET "clientId"='client-p' WHERE id='op-paid';`,
    /OnlinePayment_guard/,
  );
  reject(
    'an online payment moved during a merge with its amount changed',
    `BEGIN; ${marker('client-s>client-p')} SET CONSTRAINTS ALL DEFERRED; UPDATE "Quote" SET "clientId"='client-p' WHERE id='q-s'; UPDATE "Deposit" SET "clientId"='client-p' WHERE "clientId"='client-s'; UPDATE "OnlinePayment" SET "clientId"='client-p',"amountCents"=1 WHERE id='op-canceled'; COMMIT;`,
    /OnlinePayment_guard/,
  );
  reject(
    'an online payment moved ahead of its quote',
    `BEGIN; ${marker('client-s>client-p')} UPDATE "OnlinePayment" SET "clientId"='client-p' WHERE id='op-paid'; COMMIT;`,
    /OnlinePayment_guard/,
  );
  reject(
    'a property moved without its treatment (the key checks at once)',
    `BEGIN; ${marker('client-s>client-p')} UPDATE "Property" SET "clientId"='client-p' WHERE id='prop-s'; COMMIT;`,
    /ChemicalTreatment_property_scope_fkey/,
  );
  reject(
    'a merge that leaves the treatment behind (the deferred key checks at commit)',
    `BEGIN; ${marker('client-s>client-p')} SET CONSTRAINTS ALL DEFERRED; UPDATE "Property" SET "clientId"='client-p' WHERE id='prop-s'; UPDATE "Job" SET "clientId"='client-p' WHERE id='job-s'; COMMIT;`,
    /ChemicalTreatment_(property|job)_scope_fkey/,
  );
  reject(
    'a marker from an earlier transaction',
    `${marker('client-s>client-p')} UPDATE "Note" SET "clientId"='client-p' WHERE id='note-s';`,
    /Note_owner_fixed/,
  );
  assert.deepEqual(snapshot(), before, 'nothing changed for the rejected moves');
  sql(`BEGIN; ${marker('client-s>client-p')} SET CONSTRAINTS ALL DEFERRED;
    ${moved.map((table) => `UPDATE ${identifier(table)} SET "clientId"='client-p' WHERE "clientId"='client-s' AND "companyId"='co-a';`).join('\n    ')}
    DELETE FROM "Client" WHERE id='client-s';
    COMMIT;`);
  const merged = snapshot();
  for (const table of moved) {
    const expected = before[table].map((row) => (row.clientId === 'client-s' ? { ...row, clientId: 'client-p' } : row));
    assert.deepEqual(merged[table], expected, `${table}: only the client changed`);
  }
  assert.deepEqual(
    merged.Client.map((client) => client.id),
    ['client-p', 'client-x'],
  );
  evidence.mergedRows = Object.fromEntries(
    moved
      .map((table) => [table, before[table].filter((row) => row.clientId === 'client-s').length])
      .filter(([, count]) => count > 0),
  );
  evidence.checks.push(
    'One merge transaction moved the property, request, approved quote, deposits, online payments, job, treatment, both notes, the file and the contact to the primary with nothing else changed, then deleted the secondary; the other client is untouched',
  );
  reject(
    'a later move without a merge',
    `UPDATE "Note" SET "clientId"='client-x' WHERE id='note-s';`,
    /Note_owner_fixed/,
  );
  assert.equal(
    sql(
      `SELECT current_setting('fieldwork.client_merge', true) IS NULL OR current_setting('fieldwork.client_merge', true) = '';`,
    ),
    't',
    'no session keeps a merge marker',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: moves without a merge, under another pair, with another column changed, a deleted note restored, an online payment moved ahead of its quote, a property moved ahead of its treatment (at once and at commit), a marker from an earlier transaction and a move after the merge`,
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
  const output = resolve(root, 'test-results/evidence/client-merge-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client merge rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
