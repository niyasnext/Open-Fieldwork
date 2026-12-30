import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogColumns, catalogCsv, catalogKey, readCatalogRow } from './catalog-transfer';

const headers = [
  'Name',
  'Description',
  'Unit Price',
  'Unit cost',
  'Taxable',
  'Category',
  'Active',
  'Bookable',
  'Colour',
];
const { at, ignored, problems } = catalogColumns(headers);

test('Headings follow the sample file; unknown columns are reported, not imported', () => {
  assert.deepEqual(problems, []);
  // The online-booking columns are imported too.
  assert.deepEqual(at, {
    name: 0,
    description: 1,
    unitPrice: 2,
    unitCost: 3,
    taxable: 4,
    category: 5,
    active: 6,
    bookable: 7,
  });
  assert.deepEqual(ignored, ['Colour']);
  assert.deepEqual(catalogColumns(['Description', 'Price', 'price']).problems, [
    '“price” appears twice.',
    'The file needs a Name column.',
  ]);
  assert.deepEqual(catalogColumns(['Name']).problems, ['The file needs a Unit Price column.']);
});

test('Taxable blank means taxable, Category blank means Product, prices are plain numbers', () => {
  const row = (cells: string[]) => readCatalogRow(at, cells, 0);
  assert.deepEqual(row(['  Lawn   mowing ', 'Weekly', '1,250.50', '', '', '', '']).item, {
    name: 'Lawn mowing',
    description: 'Weekly',
    type: 'PRODUCT',
    unitPriceCents: 125050,
    unitCostCents: null,
    taxable: true,
    active: true,
    booking: {},
  });
  assert.deepEqual(row(['Hedge trim', '', '40', '12.5', 'FALSE', 'service', 'no']).item, {
    name: 'Hedge trim',
    description: null,
    type: 'SERVICE',
    unitPriceCents: 4000,
    unitCostCents: 1250,
    taxable: false,
    active: false,
    booking: {},
  });
  assert.deepEqual(row(['', '', '$40', '-1', 'maybe', 'Tool', 'x']).errors, [
    'Name is empty.',
    'Unit Price must be a number without a currency symbol.',
    'Unit Cost must be zero or more.',
    'Category must be Product or Service.',
    'Taxable must be TRUE or FALSE.',
    'Active must be TRUE or FALSE.',
  ]);
  assert.deepEqual(row(['A', '', '', '', '', '', '']).errors, ['Unit Price is empty.']);
  assert.deepEqual(row(['A', '', '1.234', '', '', '', '']).errors, [
    'Unit Price must be a number with at most two decimals, written like 1250.50 or 1,250.50.',
  ]);
  assert.equal(row(['A', '', '1.5', '', '', '', '']).line, 2);
});

test('An amount is read only when it is clearly written; a decimal comma is an error, never another price', () => {
  const row = (price: string) => readCatalogRow(at, ['A', '', price, '', '', '', ''], 0);
  for (const [price, cents] of [
    ['12.50', 1250],
    ['12.5', 1250],
    ['1250.50', 125050],
    ['1,250.00', 125000],
    ['1,250', 125000],
    ['1 250.50', 125050],
    ['1\u00a0000\u00a0000', 100000000],
    ['1,25,000.50', 12500050],
    ['0.05', 5],
  ] as const)
    assert.equal(row(price).item?.unitPriceCents, cents, price);
  for (const price of ['12,50', '1,5', '1.250,50', '1 250,50', '12 50', '1,2500', '1,250 000', '0,125', '1,25.00', ','])
    assert.deepEqual(
      row(price).errors,
      ['Unit Price must be a number with at most two decimals, written like 1250.50 or 1,250.50.'],
      price,
    );
  assert.deepEqual(readCatalogRow(at, ['A', '', '1', '7,25', '', '', ''], 0).errors, [
    'Unit Cost must be a number with at most two decimals, written like 1250.50 or 1,250.50.',
  ]);
});

test('The export uses the import format and survives a round trip, formula guard included', () => {
  // The online-booking columns follow the catalog import headings.
  const csv = catalogCsv([
    {
      name: '=Discount',
      description: 'Line "one"\nLine two',
      type: 'SERVICE',
      unitPriceCents: 125050,
      unitCostCents: 0,
      taxable: false,
      active: true,
      bookable: true,
      bookingMinutes: 90,
      allowQuantity: true,
      minQuantity: 2,
      maxQuantity: 6,
    },
  ]);
  assert.equal(
    csv,
    '"Name","Description","Unit Price","Unit Cost","Taxable","Category","Active","Bookable","Duration mins","Quantity enabled","Minimum quantity","Maximum quantity"\r\n"\'=Discount","Line ""one""\nLine two","1250.50","0.00","FALSE","Service","TRUE","TRUE","90","TRUE","2","6"\r\n',
  );
  const exported = catalogColumns([
    'Name',
    'Description',
    'Unit Price',
    'Unit Cost',
    'Taxable',
    'Category',
    'Active',
    'Bookable',
    'Duration mins',
    'Quantity enabled',
    'Minimum quantity',
    'Maximum quantity',
  ]);
  assert.deepEqual(
    readCatalogRow(
      exported.at,
      [
        "'=Discount",
        'Line "one"\nLine two',
        '1250.50',
        '0.00',
        'FALSE',
        'Service',
        'TRUE',
        'TRUE',
        '90',
        'TRUE',
        '2',
        '6',
      ],
      0,
    ).item,
    {
      name: '=Discount',
      description: 'Line "one"\nLine two',
      type: 'SERVICE',
      unitPriceCents: 125050,
      unitCostCents: 0,
      taxable: false,
      active: true,
      booking: { bookable: true, bookingMinutes: 90, allowQuantity: true, minQuantity: 2, maxQuantity: 6 },
    },
  );
  assert.deepEqual(
    readCatalogRow(exported.at, ['A', '', '1', '', '', '', '', 'maybe', '50', '', '0', '100'], 0).errors,
    [
      'Bookable must be TRUE or FALSE.',
      'Duration mins must be 15 to 720 in steps of 15.',
      'Minimum quantity must be a whole number from 1 to 99.',
      'Maximum quantity must be a whole number from 1 to 99.',
    ],
  );
  assert.deepEqual(
    readCatalogRow(exported.at, ['A', '', '1', '', '', '', '', '', '', '', '', ''], 0).item?.booking,
    {},
    'blank booking cells change nothing',
  );
  assert.equal(catalogKey('  Lawn  MOWING '), catalogKey('lawn mowing'));
});
