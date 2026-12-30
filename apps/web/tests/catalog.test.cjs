const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { catalogQuery, formMarkup, markupLabel } = load('catalog');

test('catalog query carries status, sort and optional filters', () => {
  assert.equal(catalogQuery({ search: '', type: '', status: 'all', sort: 'name' }), 'status=all&sort=name');
  assert.equal(
    catalogQuery({ search: ' mulch ', type: 'PRODUCT', status: 'inactive', sort: 'type' }),
    'status=inactive&sort=type&search=mulch&type=PRODUCT',
  );
});

test('markup labels and live form markup', () => {
  assert.equal(markupLabel(5000), '50%');
  assert.equal(markupLabel(1250), '12.5%');
  assert.equal(markupLabel(-1000), '-10%');
  assert.equal(markupLabel(null), '—');
  assert.equal(formMarkup('150', '100'), 5000);
  assert.equal(formMarkup('150', '0'), null);
  assert.equal(formMarkup('abc', '10'), null);
});

const plainJson = (value) => JSON.parse(JSON.stringify(value));
test('Online booking defaults need a duration to be bookable and a sensible quantity range', () => {
  const catalog = load('catalog');
  assert.deepEqual(
    plainJson(
      catalog.bookingDefaults({ bookable: true, minutes: 90, allowQuantity: true, minQuantity: 2, maxQuantity: 6 }),
    ),
    { body: { bookable: true, bookingMinutes: 90, allowQuantity: true, minQuantity: 2, maxQuantity: 6 } },
  );
  assert.deepEqual(
    plainJson(
      catalog.bookingDefaults({ bookable: false, minutes: null, allowQuantity: false, minQuantity: 4, maxQuantity: 9 }),
    ),
    { body: { bookable: false, bookingMinutes: null, allowQuantity: false, minQuantity: 1, maxQuantity: 1 } },
    'no quantity range without quantities',
  );
  assert.equal(
    catalog.bookingDefaults({ bookable: true, minutes: null, allowQuantity: false, minQuantity: 1, maxQuantity: 1 })
      .problem,
    'Choose how long the service takes before making it bookable.',
  );
  assert.equal(
    catalog.bookingDefaults({ bookable: false, minutes: 60, allowQuantity: true, minQuantity: 5, maxQuantity: 2 })
      .problem,
    'The most a client can book must be at least the fewest.',
  );
});

test('A typed line with a new name can be added to the catalog, with its price, cost, tax and image', () => {
  const catalog = load('catalog');
  const items = [{ name: 'Lawn  Mowing' }, { name: 'Mulch (bag)' }];
  assert.equal(
    catalog.canAddToCatalog({ name: ' lawn mowing ', unitPriceCents: 4500 }, items),
    false,
    'already there, ignoring case and spaces',
  );
  assert.equal(catalog.canAddToCatalog({ name: 'Gutter clean', unitPriceCents: 6000 }, items), true);
  assert.equal(catalog.canAddToCatalog({ name: '  ', unitPriceCents: 6000 }, items), false, 'no name yet');
  assert.equal(
    catalog.canAddToCatalog({ name: 'Loyalty discount', unitPriceCents: -500 }, items),
    false,
    'discount lines stay custom',
  );
  assert.deepEqual(
    plainJson(
      catalog.catalogItemFromLine({
        name: ' Gutter   clean ',
        unitPriceCents: 6000,
        unitCostCents: 1500,
        taxable: false,
        imageId: 'img-1',
      }),
    ),
    {
      name: 'Gutter clean',
      type: 'SERVICE',
      unitPriceCents: 6000,
      unitCostCents: 1500,
      taxable: false,
      imageId: 'img-1',
    },
  );
  assert.deepEqual(plainJson(catalog.catalogItemFromLine({ name: 'Soil', unitPriceCents: 900 })), {
    name: 'Soil',
    type: 'SERVICE',
    unitPriceCents: 900,
    unitCostCents: 0,
    taxable: true,
  });
  const allowed = (granted) => (requirement) =>
    granted.includes('switch' in requirement ? requirement.switch : requirement.area);
  assert.deepEqual(
    [
      catalog.catalogEditorRule(allowed(['showPricing', 'jobs'])),
      catalog.catalogEditorRule(allowed(['showPricing'])),
      catalog.catalogEditorRule(allowed(['quotes'])),
    ],
    [true, false, false],
  );
});
