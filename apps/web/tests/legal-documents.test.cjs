const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { dayText, documentStatus, effectiveText, legalBlocks, legalPath, placeholdersIn } = load('legal-documents');

test('Plain text becomes headings, paragraphs and lists, never markup', () => {
  const blocks = legalBlocks(
    '## Who we are\nExample Services\ncollects details.\n\n- Names\n- Emails\nAfter the list\n\n<script>alert(1)</script>',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(blocks)), [
    { kind: 'heading', text: 'Who we are' },
    { kind: 'paragraph', text: 'Example Services collects details.' },
    { kind: 'list', items: ['Names', 'Emails'] },
    { kind: 'paragraph', text: 'After the list' },
    { kind: 'paragraph', text: '<script>alert(1)</script>' },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(legalBlocks('\r\n\r\n'))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(legalBlocks('نص عربي\n- بند'))), [
    { kind: 'paragraph', text: 'نص عربي' },
    { kind: 'list', items: ['بند'] },
  ]);
});

test('Placeholders, dates and the settings status line', () => {
  assert.deepEqual([...placeholdersIn('[[Legal name]] and [[Legal name]]', 'Open [[ only')], ['[[Legal name]]', '[[']);
  assert.deepEqual([...placeholdersIn('No placeholders [here]')], []);
  assert.equal(dayText('2026-11-01'), '1 November 2026');
  assert.equal(dayText(null), '—');
  assert.equal(dayText('1 Nov'), '—');
  assert.equal(effectiveText({ effectiveDate: '2026-11-01' }, '2026-10-20'), 'Takes effect on 1 November 2026');
  assert.equal(effectiveText({ effectiveDate: '2026-10-20' }, '2026-10-20'), 'In effect since 20 October 2026');
  const version = (number, effectiveDate) => ({ version: number, effectiveDate });
  assert.equal(
    documentStatus({ current: null, upcoming: null, draft: null }, '2026-10-20'),
    'Not published: clients see no link.',
  );
  assert.equal(
    documentStatus(
      { current: version(1, '2026-10-01'), upcoming: version(2, '2026-12-01'), draft: { version: 3 } },
      '2026-10-20',
    ),
    'Version 1 in effect since 1 October 2026; version 2 takes effect on 1 December 2026; draft version 3 in progress.',
  );
  assert.equal(legalPath('http://localhost:3100/legal/abc/privacy-policy'), '/legal/abc/privacy-policy');
});
