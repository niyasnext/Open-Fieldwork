// node --env-file=.env tests/migrations/item-images.mjs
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
const database = `fieldwork_migration_iimg_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_iimg_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/item-images.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-17T07:00:00.000'";
const sealed = (id, company) =>
  `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,status,"objectKey","sealedKey",sha256,width,height,"completedAt") VALUES (${quote(id)},${quote(company)},'user-x','item.png','image/png',2048,'READY',${quote(`${company}/items/pending/${id}`)},${quote(`${company}/items/sealed/${id}`)},${quote('a'.repeat(64))},640,480,${at});`;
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Item image fixture A','Asia/Kolkata'),('co-b','Item image fixture B','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Product" (id,"companyId",name,type,"unitPriceCents") VALUES ('p-a','co-a','Cedar planter','PRODUCT',4500),('p-b','co-b','Other planter','PRODUCT',3000);
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Planters',6000,0,6000,${at}),('q-conv','co-a',2,'client-a','Garden bed',1500,0,1500,${at}),('q-b','co-b',1,'client-b','Other quote',3000,0,3000,${at});
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","totalCents",position) VALUES
      ('l-draft-1','q-draft','Cedar planter',1,4500,4500,0),('l-draft-2','q-draft','Soil',1,1500,1500,1),('l-conv-1','q-conv','Garden bed',1,1500,1500,0),('l-b-1','q-b','Other planter',1,3000,3000,0);
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('j-direct','co-a',1,'client-a','Direct job',2000,0,2000,${at});
    INSERT INTO "JobLineItem" (id,"jobId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('jl-direct','j-direct','Mulch',1,2000,2000,0);
    COMMIT;`);
  sql(
    sealed('img-a1', 'co-a') +
      sealed('img-a2', 'co-a') +
      sealed('img-b', 'co-b') +
      `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('img-pending','co-a','user-x','later.jpg','image/jpeg',4096,'co-a/items/pending/img-pending');`,
  );
  sql(
    `UPDATE "Product" SET "imageId"='img-a1' WHERE id='p-a'; UPDATE "QuoteLineItem" SET "imageId"='img-a2' WHERE id='l-draft-1'; UPDATE "QuoteLineItem" SET "imageId"='img-a1' WHERE id='l-conv-1'; UPDATE "QuoteLineItem" SET "imageId"='img-b' WHERE id='l-b-1';`,
  );
  evidence.checks.push('A catalog item and draft quote items use sealed images of their own company');
  sql(
    `UPDATE "ItemImage" SET status='READY',"sealedKey"='co-a/items/sealed/img-pending',sha256=${quote('b'.repeat(64))},width=800,height=600,"completedAt"=${at} WHERE id='img-pending'; UPDATE "Product" SET "imageId"='img-pending' WHERE id='p-a';`,
  );
  evidence.checks.push('A pending upload becomes ready once and can then be used');
  sql(`BEGIN;
    UPDATE "Quote" SET status='AWAITING_RESPONSE',"sentAt"=${at} WHERE id='q-conv';
    UPDATE "Quote" SET status='APPROVED',"approvedAt"=${at} WHERE id='q-conv';
    INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('j-conv','co-a',2,'client-a','q-conv','Garden bed',1500,0,1500,${at});
    INSERT INTO "JobLineItem" (id,"jobId",name,quantity,"unitPriceCents","totalCents",position,"imageId") VALUES ('jl-conv','j-conv','Garden bed',1,1500,1500,0,'img-a1');
    UPDATE "Quote" SET status='CONVERTED' WHERE id='q-conv';
    COMMIT;`);
  assert.equal(sql(`SELECT "imageId" FROM "JobLineItem" WHERE id='jl-conv';`), 'img-a1');
  sql(
    `UPDATE "JobLineItem" SET "imageId"=NULL WHERE id='jl-conv'; UPDATE "JobLineItem" SET "imageId"='img-a1' WHERE id='jl-conv';`,
  );
  evidence.checks.push(
    "Converting a quote copies an item's image to the job line item; the job may drop it and show it again, but only its quote's images",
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
  reject('images are never deleted', `DELETE FROM "ItemImage" WHERE id='img-a2';`, 'ItemImage_append_only');
  reject(
    'a sealed image never changes',
    `UPDATE "ItemImage" SET sha256=${quote('c'.repeat(64))} WHERE id='img-a1';`,
    'ItemImage_append_only',
  );
  reject(
    'a sealed image keeps its company',
    `UPDATE "ItemImage" SET "companyId"='co-b' WHERE id='img-a1';`,
    'ItemImage_append_only',
  );
  reject(
    'a ready image is sealed',
    `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,status,"objectKey") VALUES ('img-x','co-a','user-x','x.png','image/png',10,'READY','co-a/items/pending/img-x');`,
    'ItemImage_sealed_check',
  );
  reject(
    'a pending image has no sealed copy',
    `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey","sealedKey") VALUES ('img-y','co-a','user-x','y.png','image/png',10,'co-a/items/pending/img-y','co-a/items/sealed/img-y');`,
    'ItemImage_sealed_check',
  );
  reject(
    'only PNG or JPEG',
    `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('img-gif','co-a','user-x','x.gif','image/gif',10,'co-a/items/pending/img-gif');`,
    'ItemImage_file_check',
  );
  reject(
    'at most 10 MiB',
    `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('img-big','co-a','user-x','big.png','image/png',10485761,'co-a/items/pending/img-big');`,
    'ItemImage_file_check',
  );
  sql(
    `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('img-wait','co-a','user-x','wait.png','image/png',10,'co-a/items/pending/img-wait');`,
  );
  reject(
    "a catalog item cannot use another company's image",
    `UPDATE "Product" SET "imageId"='img-b' WHERE id='p-a';`,
    'ItemImage_use_check',
  );
  reject(
    'a catalog item cannot use an unsealed image',
    `UPDATE "Product" SET "imageId"='img-wait' WHERE id='p-a';`,
    'ItemImage_use_check',
  );
  reject(
    "a new catalog item cannot use another company's image",
    `INSERT INTO "Product" (id,"companyId",name,"unitPriceCents","imageId") VALUES ('p-x','co-b','Borrowed',100,'img-a1');`,
    'ItemImage_use_check',
  );
  reject(
    "a quote item cannot use another company's image",
    `UPDATE "QuoteLineItem" SET "imageId"='img-b' WHERE id='l-draft-2';`,
    'ItemImage_use_check',
  );
  reject(
    'a quote item cannot use an unsealed image',
    `UPDATE "QuoteLineItem" SET "imageId"='img-wait' WHERE id='l-draft-2';`,
    'ItemImage_use_check',
  );
  reject(
    'a direct job has no item images',
    `UPDATE "JobLineItem" SET "imageId"='img-a1' WHERE id='jl-direct';`,
    'JobLineItem_image_check',
  );
  reject(
    "a converted job shows only its quote's images",
    `UPDATE "JobLineItem" SET "imageId"='img-a2' WHERE id='jl-conv';`,
    'JobLineItem_image_check',
  );
  reject(
    "a new job line item shows only its quote's images",
    `INSERT INTO "JobLineItem" (id,"jobId",name,quantity,"unitPriceCents","totalCents",position,"imageId") VALUES ('jl-x','j-conv','Extra',1,0,0,1,'img-a2');`,
    'JobLineItem_image_check',
  );
  reject(
    "a converted quote's item image is locked",
    `UPDATE "QuoteLineItem" SET "imageId"='img-a2' WHERE id='l-conv-1';`,
    'QuoteLineItem_locked_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array((SELECT "imageId" FROM "Product" WHERE id='p-a'),(SELECT "imageId" FROM "QuoteLineItem" WHERE id='l-draft-2'),(SELECT "imageId" FROM "JobLineItem" WHERE id='jl-conv'),(SELECT "imageId" FROM "QuoteLineItem" WHERE id='l-conv-1'),(SELECT count(*) FROM "ItemImage"));`,
    ),
    ['img-pending', null, 'img-a1', 'img-a1', 5],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: deleting or changing sealed images, unsealed ready rows or sealed pending rows, other file types and sizes, images of another company or not yet sealed on catalog and quote items, images on direct jobs or not from the converted quote, and changing a converted quote's item image`,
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
  const output = resolve(root, 'test-results/evidence/item-images-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Item image rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
