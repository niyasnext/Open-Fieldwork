// node --env-file=.env tests/migrations/invoice-delivery.mjs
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
const database = `fieldwork_migration_delivery_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_delivery_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const sha = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, target = database, failure = false) {
  assert.ok(target === 'postgres' || target === database);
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
      target,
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
  command: 'node --env-file=.env tests/migrations/invoice-delivery.mjs',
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
  sql(`
    -- These rows start in a later state, which the triggers refuse; they rest during this one statement.
    SET session_replication_role = replica;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Delivery fixture A','Asia/Kolkata'),('co-b','Delivery fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,role,"passwordHash") VALUES
      ('actor-a','co-a','delivery-migration-a@example.invalid','Actor A','OFFICE','not-an-authentication-fixture'),
      ('actor-b','co-b','delivery-migration-b@example.invalid','Actor B','ADMIN','not-an-authentication-fixture');
    INSERT INTO "Client" (id,"companyId",name,email,"billingAddress","updatedAt") VALUES
      ('client-a','co-a','Client A','client-a@example.invalid',E'1 Synthetic Road\\nPune 411001','2026-10-15T06:59:59.123'),
      ('client-a2','co-a','Client A2',null,null,'2026-10-15T06:59:59.123'),
      ('client-b','co-b','Client B','client-b@example.invalid','9 Foreign Street','2026-10-15T05:59:59.789');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","dueAt","issuedAt","updatedAt") VALUES
      ('inv-draft','co-a',1,'client-a','Draft','DRAFT',10000,0,0,0,10000,0,'2026-11-01T00:00:00.000',null,'2026-10-15T07:30:00.456'),
      ('inv-issued','co-a',2,'client-a','Issued','ISSUED',20000,500,1000,1950,21450,0,'2026-09-01T00:00:00.000','2026-08-01T07:30:00.789','2026-10-15T07:30:00.456'),
      ('inv-partial','co-a',3,'client-a2','Partial','PARTIALLY_PAID',5000,0,0,0,5000,1250,null,'2026-08-02T07:30:00.789','2026-10-15T07:30:00.456'),
      ('inv-paid','co-a',4,'client-a','Paid','PAID',3000,0,0,0,3000,3000,null,'2026-08-03T07:30:00.789','2026-10-15T07:30:00.456'),
      ('inv-void','co-a',5,'client-a','Void','VOID',100,0,0,0,100,0,null,null,'2026-10-15T07:30:00.456'),
      ('inv-b','co-b',1,'client-b','Foreign','ISSUED',700,0,0,0,700,0,null,'2026-08-01T07:30:00.789','2026-10-15T07:30:00.456');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","createdAt") VALUES ('pay-partial','co-a','inv-partial',1250,'CASH','historical-payment','2026-08-05T07:30:00.456');
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload,status,attempts,"processedAt","createdAt") VALUES
      ('evt-history','co-a','invoice.send_requested','{"invoiceId":"inv-issued"}','DELIVERED_LOCAL',1,'2026-08-01T07:31:00.000','2026-08-01T07:30:00.789'),
      ('evt-a1','co-a','invoice.send_requested','{"invoiceId":"inv-draft"}','PENDING',0,null,'2026-10-15T08:00:00.000'),
      ('evt-a2','co-a','invoice.send_requested','{"invoiceId":"inv-issued"}','PENDING',0,null,'2026-10-15T08:00:00.000'),
      ('evt-a3','co-a','invoice.send_requested','{"invoiceId":"inv-partial"}','PENDING',0,null,'2026-10-15T08:00:00.000'),
      ('evt-b','co-b','invoice.send_requested','{"invoiceId":"inv-b"}','PENDING',0,null,'2026-10-15T08:00:00.000');
  `);
  const invoices = () => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "Invoice" t;`);
  const before = invoices();
  const fp = (ch) => ch.repeat(64);
  sql(`BEGIN;
    INSERT INTO "InvoiceDelivery" (id,"companyId","actorId",method,"attachPdf","labelFormat","idempotencyKey",fingerprint,result) VALUES
      ('del-email','co-a','actor-a','EMAIL',true,null,'migration-email-key','${fp('a')}','{"items":[]}'),
      ('del-print','co-a','actor-a','PRINT',false,'AVERY_5160','migration-print-key','${fp('b')}','{"items":[]}');
    INSERT INTO "InvoiceDeliveryItem" (id,"companyId","deliveryId",method,"invoiceId","clientId",position,"statusBefore",outcome,reason,"outboxEventId") VALUES
      ('item-1','co-a','del-email','EMAIL','inv-draft','client-a',0,'DRAFT','ISSUED_AND_QUEUED',null,'evt-a1'),
      ('item-2','co-a','del-email','EMAIL','inv-issued','client-a',1,'ISSUED','QUEUED',null,'evt-a2'),
      ('item-3','co-a','del-email','EMAIL','inv-paid','client-a',2,'PAID','SKIPPED','NOT_DELIVERABLE_STATUS',null),
      ('item-4','co-a','del-print','PRINT','inv-partial','client-a2',0,'PARTIALLY_PAID','PRINTED',null,null),
      ('item-5','co-a','del-print','PRINT','inv-draft','client-a',1,'DRAFT','SKIPPED','DRAFT_NOT_PRINTABLE',null);
    COMMIT;`);
  assert.equal(sql('SELECT count(*) FROM "InvoiceDeliveryItem";'), '5');
  evidence.checks.push('Valid email (issue-and-queue, re-send, skipped) and print (printed, skipped) ledgers commit');
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const delivery = (id, values) =>
    `INSERT INTO "InvoiceDelivery" (id,"companyId","actorId",method,"attachPdf","labelFormat","idempotencyKey",fingerprint,result) VALUES ('${id}',${values});`;
  const item = (id, values) =>
    `INSERT INTO "InvoiceDeliveryItem" (id,"companyId","deliveryId",method,"invoiceId","clientId",position,"statusBefore",outcome,reason,"outboxEventId") VALUES ('${id}',${values});`;
  reject(
    'delivery actor belongs to the delivery company',
    delivery('del-x1', `'co-a','actor-b','EMAIL',false,null,'foreign-actor-key','${fp('c')}','{}'`),
    'InvoiceDelivery_actor_scope_fkey',
  );
  reject(
    'email deliveries carry no label format',
    delivery('del-x2', `'co-a','actor-a','EMAIL',false,'AVERY_5160','email-label-key','${fp('c')}','{}'`),
    'InvoiceDelivery_method_check',
  );
  reject(
    'print deliveries never attach PDFs to email',
    delivery('del-x3', `'co-a','actor-a','PRINT',true,'AVERY_7160','print-attach-key','${fp('c')}','{}'`),
    'InvoiceDelivery_method_check',
  );
  reject(
    'label format vocabulary',
    delivery('del-x4', `'co-a','actor-a','PRINT',false,'AVERY_9999','print-format-key','${fp('c')}','{}'`),
    'InvoiceDelivery_method_check',
  );
  reject(
    'request shape',
    delivery('del-x5', `'co-a','actor-a','EMAIL',false,null,'short','not-a-fingerprint','[]'`),
    'InvoiceDelivery_record_check',
  );
  reject(
    'idempotency key unique per company',
    delivery('del-x6', `'co-a','actor-a','EMAIL',false,null,'migration-email-key','${fp('d')}','{}'`),
    'InvoiceDelivery_companyId_idempotencyKey_key',
  );
  reject(
    'item invoice shares the delivery company',
    item('item-x1', `'co-a','del-email','EMAIL','inv-b','client-b',3,'ISSUED','QUEUED',null,'evt-a3'`),
    'InvoiceDeliveryItem_invoice_scope_fkey',
  );
  reject(
    'item client matches the invoice client',
    item('item-x2', `'co-a','del-email','EMAIL','inv-partial','client-a',3,'PARTIALLY_PAID','QUEUED',null,'evt-a3'`),
    'InvoiceDeliveryItem_invoice_scope_fkey',
  );
  reject(
    'item method matches its delivery',
    item('item-x3', `'co-a','del-email','PRINT','inv-partial','client-a2',3,'PARTIALLY_PAID','PRINTED',null,null`),
    'InvoiceDeliveryItem_delivery_scope_fkey',
  );
  reject(
    'email items cannot be printed',
    item('item-x4', `'co-a','del-print','PRINT','inv-issued','client-a',3,'ISSUED','QUEUED',null,'evt-a3'`),
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'skipped items state a reason',
    item('item-x5', `'co-a','del-email','EMAIL','inv-void','client-a',3,'VOID','SKIPPED',null,null`),
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'queued items reference their outbox event',
    item('item-x6', `'co-a','del-email','EMAIL','inv-partial','client-a2',3,'PARTIALLY_PAID','QUEUED',null,null`),
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'only drafts are issued by delivery',
    item(
      'item-x7',
      `'co-a','del-email','EMAIL','inv-partial','client-a2',3,'PARTIALLY_PAID','ISSUED_AND_QUEUED',null,'evt-a3'`,
    ),
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'paid invoices are never re-sent',
    item('item-x8', `'co-a','del-email','EMAIL','inv-void','client-a',3,'PAID','QUEUED',null,'evt-a3'`),
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'position bounded to one hundred invoices',
    item('item-x9', `'co-a','del-email','EMAIL','inv-partial','client-a2',100,'PARTIALLY_PAID','QUEUED',null,'evt-a3'`),
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'outbox event shares the item company',
    item('item-x10', `'co-a','del-email','EMAIL','inv-partial','client-a2',3,'PARTIALLY_PAID','QUEUED',null,'evt-b'`),
    'InvoiceDeliveryItem_outbox_scope_fkey',
  );
  reject(
    'one item per outbox event',
    item('item-x11', `'co-a','del-email','EMAIL','inv-partial','client-a2',3,'PARTIALLY_PAID','QUEUED',null,'evt-a2'`),
    'InvoiceDeliveryItem_outboxEventId_key',
  );
  reject(
    'one item per invoice per delivery',
    item(
      'item-x12',
      `'co-a','del-email','EMAIL','inv-issued','client-a',3,'ISSUED','SKIPPED','NO_EMAIL_RECIPIENTS',null`,
    ),
    'InvoiceDeliveryItem_deliveryId_invoiceId_key',
  );
  reject(
    'delivery records are append-only (update)',
    `UPDATE "InvoiceDelivery" SET result='{"changed":true}' WHERE id='del-email';`,
    'InvoiceDelivery_append_only',
  );
  reject(
    'delivery records are append-only (delete)',
    `DELETE FROM "InvoiceDelivery" WHERE id='del-print';`,
    'InvoiceDelivery_append_only',
  );
  reject(
    'delivery items are append-only (update)',
    `UPDATE "InvoiceDeliveryItem" SET reason='CHANGED' WHERE id='item-3';`,
    'InvoiceDeliveryItem_append_only',
  );
  reject(
    'delivery items are append-only (delete)',
    `DELETE FROM "InvoiceDeliveryItem" WHERE id='item-1';`,
    'InvoiceDeliveryItem_append_only',
  );
  assert.equal(sql('SELECT count(*) FROM "InvoiceDeliveryItem";'), '5');
  assert.equal(sql(`SELECT result::text FROM "InvoiceDelivery" WHERE id='del-email';`), '{"items": []}');
  assert.deepEqual(invoices(), before, 'Ledger writes never change invoices');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid ledger mutations rejected by named constraints or append-only triggers; valid rows and all invoices remained unchanged`,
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
  const output = resolve(root, 'test-results/evidence/invoice-delivery-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Delivery rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: delivery ledger invariants enforced; disposable database cleanup verified.');
