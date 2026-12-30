const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const images = load('item-images');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('An item image is a PNG or JPG of at most 10 MB', () => {
  assert.equal(images.itemImageProblem({ type: 'image/png', size: 10 * 1024 * 1024 }), null);
  assert.equal(images.itemImageProblem({ type: 'image/jpeg', size: 1 }), null);
  assert.equal(images.itemImageProblem({ type: 'image/gif', size: 10 }), 'Choose a PNG or JPG image.');
  assert.equal(images.itemImageProblem({ type: 'image/png', size: 0 }), 'The image file is empty.');
  assert.equal(
    images.itemImageProblem({ type: 'image/png', size: 10 * 1024 * 1024 + 1 }),
    'Choose an image of 10 MB or less.',
  );
  assert.equal(images.itemImageAccept, 'image/png,image/jpeg');
});

test('Staff pages and the client hub read images from their own routes', () => {
  assert.equal(images.itemImageSrc('img 1'), '/api/v1/item-images/img%201');
  assert.equal(images.portalItemImageSrc('q1', 'line/2'), '/api/v1/portal/quotes/q1/items/line%2F2/image');
});

test('A catalog item fills a new line, with its image on quotes only', () => {
  const product = {
    id: 'p1',
    name: 'Cedar planter',
    unitPriceCents: 4500,
    unitCostCents: 2000,
    taxable: false,
    imageId: 'img-1',
  };
  assert.deepEqual(plain(images.catalogLine(product, 'quotes')), {
    name: 'Cedar planter',
    quantity: 1,
    unitPriceCents: 4500,
    unitCostCents: 2000,
    taxable: false,
    imageId: 'img-1',
  });
  assert.deepEqual(plain(images.catalogLine(product, 'jobs')), {
    name: 'Cedar planter',
    quantity: 1,
    unitPriceCents: 4500,
    unitCostCents: 2000,
    taxable: false,
  });
  assert.deepEqual(plain(images.catalogLine({ name: 'Mulch', unitPriceCents: 900 }, 'quotes')), {
    name: 'Mulch',
    quantity: 1,
    unitPriceCents: 900,
    unitCostCents: 0,
    taxable: true,
  });
});

test('Only PNG or JPG client files of at most 10 MB can be chosen', () => {
  const files = [
    { kind: 'ATTACHMENT', id: 'a', contentType: 'image/png', size: 2048 },
    { kind: 'ATTACHMENT', id: 'b', contentType: 'image/webp', size: 2048 },
    { kind: 'ATTACHMENT', id: 'c', contentType: 'application/pdf', size: 2048 },
    { kind: 'CHECKLIST_IMAGE', id: 'd', contentType: 'image/jpeg', size: 10 * 1024 * 1024 },
    { kind: 'ATTACHMENT', id: 'e', contentType: 'image/jpeg', size: 10 * 1024 * 1024 + 1 },
  ];
  assert.deepEqual(
    images.itemImageChoices(files).map((file) => file.id),
    ['a', 'd'],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(images.itemImageCopyBody(files[3]))), {
    kind: 'CHECKLIST_IMAGE',
    id: 'd',
  });
});
