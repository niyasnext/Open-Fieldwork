import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { ChecklistPdfModel, checklistImageSize, renderChecklistPdf } from './checklist-pdf';
import { progressFor } from './checklist-policy';

function crc32(bytes: Buffer) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function png(width: number, height: number) {
  const chunk = (name: string, data: Buffer) => {
    const kind = Buffer.from(name),
      result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length);
    kind.copy(result, 4);
    data.copy(result, 8);
    result.writeUInt32BE(crc32(Buffer.concat([kind, data])), result.length - 4);
    return result;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(width * 3 + 1, 92);
  row[0] = 0;
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function fixture(): ChecklistPdfModel {
  const definition: ChecklistPdfModel['definition'] = {
    sections: [
      {
        id: 'inspection',
        title: 'Service inspection',
        fields: [
          { id: 'name', type: 'SHORT_TEXT', label: 'Client acknowledgement', required: true },
          { id: 'count', type: 'NUMBER', label: 'Issues found', required: true },
          { id: 'safe', type: 'CHECKBOX', label: 'Area made safe', required: true },
          {
            id: 'condition',
            type: 'DROPDOWN',
            label: 'Condition',
            options: ['Good', 'Needs attention'],
            required: false,
          },
          { id: 'date', type: 'DATE', label: 'Inspection date', required: false },
          { id: 'notes', type: 'LONG_TEXT', label: 'Visit findings', required: false },
          { id: 'photo', type: 'IMAGE', label: 'Completed work', required: true },
          { id: 'sign', type: 'SIGNATURE', label: 'Customer signature', required: true },
        ],
      },
    ],
  };
  const answers = {
    name: 'Zoë / कविता / தமிழ்',
    count: 0,
    safe: true,
    condition: 'Good',
    date: '2026-10-15',
    notes: 'Inspection complete.',
    photo: { assetIds: ['photo-a'] },
    sign: { assetId: 'signature-a', signerName: 'Zoë García' },
  };
  return {
    company: {
      name: 'Greenway Services',
      email: 'office@example.test',
      address: '12 Garden Road',
      timeZone: 'Asia/Kolkata',
    },
    title: 'Property service record',
    description: 'A saved record of the completed inspection.',
    revision: 2,
    target: {
      type: 'VISIT',
      label: 'Job #17',
      scheduledAt: new Date('2026-10-15T08:00Z'),
      clientName: 'Zoë García',
      serviceAddress: '26 Park Street, Chennai',
    },
    submission: {
      id: 'submission-a',
      version: 3,
      savedAt: new Date('2026-10-15T09:00Z'),
      savedBy: 'Private staff identity',
    },
    definition,
    answers,
    progress: progressFor(definition, answers),
  };
}

test('checklist PDF renders saved answers and actual image/signature streams', async () => {
  const data = fixture(),
    loaded: string[] = [];
  const output = await renderChecklistPdf(data, async (id) => {
    loaded.push(id);
    return png(40, 20);
  });
  assert.equal(output.subarray(0, 5).toString(), '%PDF-');
  assert.ok(output.toString('latin1').includes('/Subtype /Image'));
  assert.deepEqual(loaded, ['photo-a', 'signature-a']);
  assert.ok(output.subarray(-16).toString().includes('%%EOF'));
});

test('a checklist name of the longest allowed length still prints, whatever its letters', async () => {
  for (const title of ['W'.repeat(200), 'कविता '.repeat(33).trim(), 'Annual safety inspection '.repeat(8).trim()]) {
    const output = await renderChecklistPdf({ ...fixture(), title }, async () => png(40, 20));
    assert.equal(output.subarray(0, 5).toString(), '%PDF-', title);
  }
});

test('a company logo heads the checklist record; a broken one is left out and the record still renders', async () => {
  const images = (output: Buffer) => (output.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length;
  const plain = await renderChecklistPdf(fixture(), async () => png(40, 20));
  const branded = await renderChecklistPdf(
    { ...fixture(), logo: { bytes: png(120, 40), contentType: 'image/png' } },
    async () => png(40, 20),
  );
  assert.equal(images(branded), images(plain) + 1, 'one more image: the logo');
  const broken = await renderChecklistPdf(
    { ...fixture(), logo: { bytes: Buffer.from('not an image'), contentType: 'image/png' } },
    async () => png(40, 20),
  );
  assert.equal(images(broken), images(plain));
  assert.ok(broken.subarray(-16).toString().includes('%%EOF'));
});

test('long saved text paginates and unsupported glyphs fail explicitly', async () => {
  const data = fixture();
  data.answers.notes = Array.from(
    { length: 120 },
    (_, index) => `Inspection detail ${index + 1}: drainage, planting and safe access were reviewed.`,
  ).join('\n');
  const output = await renderChecklistPdf(data, async () => png(40, 20));
  const count = (output.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  assert.ok(count >= 4 && count <= 8, `Unexpected page count ${count}`);
  data.answers.name = 'Unsupported 😀';
  await assert.rejects(() => renderChecklistPdf(data, async () => png(40, 20)), /supports Latin/);
});

test('image metadata limits reject oversized dimensions before decoding and malformed PNGs fail', async () => {
  const large = png(2, 2);
  large.writeUInt32BE(10001, 16);
  assert.throws(() => checklistImageSize(large), /dimensions/);
  const excessivePixels = png(2, 2);
  excessivePixels.writeUInt32BE(6000, 16);
  excessivePixels.writeUInt32BE(6000, 20);
  assert.throws(() => checklistImageSize(excessivePixels), /dimensions/);
  assert.throws(() => checklistImageSize(Buffer.from('<svg></svg>')), /format/);
  const corrupt = png(2, 2).subarray(0, 24);
  await assert.rejects(() => renderChecklistPdf(fixture(), async () => corrupt));
  await assert.rejects(
    () =>
      renderChecklistPdf(fixture(), async () => {
        throw new Error('SEALED_ASSET_MISSING');
      }),
    /SEALED_ASSET_MISSING/,
  );
});

test('aggregate decoded pixels count repeated rendered images, not only unique stored assets', async () => {
  const data = fixture();
  data.definition.sections[0]!.fields = Array.from({ length: 26 }, (_, index) => ({
    id: `photo-${index}`,
    type: 'IMAGE',
    label: 'Saved photograph',
    required: false,
  }));
  data.answers = Object.fromEntries(
    data.definition.sections[0]!.fields.map((field) => [field.id, { assetIds: ['same-image'] }]),
  );
  data.progress = progressFor(data.definition, data.answers);
  const image = png(1000, 1000);
  let loads = 0;
  await assert.rejects(
    () =>
      renderChecklistPdf(data, async () => {
        loads++;
        return image;
      }),
    /aggregate pixel/,
  );
  assert.equal(loads, 1);
});
