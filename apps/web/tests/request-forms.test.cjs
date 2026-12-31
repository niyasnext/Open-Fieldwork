const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const forms = load('request-forms');
const plain = (value) => JSON.parse(JSON.stringify(value));
const sections = [
  {
    id: 'details',
    title: 'Service details',
    questions: [
      { id: 'describe', type: 'LONG', label: 'What do you need?', required: true },
      { id: 'size', type: 'RADIO', label: 'Size', required: false, options: ['Small', 'Large'] },
      { id: 'trees', type: 'NUMBER', label: 'Trees', required: false },
      { id: 'area', type: 'AREA', label: 'Area', required: true },
      { id: 'pets', type: 'YES_NO', label: 'Pets?', required: true },
    ],
  },
];

test('new keys, questions and moves keep the form valid', () => {
  let n = 0;
  const random = () => [0.5, 0.5, 0.25][n++] ?? 0.75;
  const first = forms.newKey([], random),
    second = forms.newKey([first], random);
  assert.match(first, /^q[a-z0-9]{6}$/);
  assert.notEqual(first, second, 'a taken key is not reused');
  assert.deepEqual(plain(forms.newQuestion('RADIO', [])).options, ['Option 1', 'Option 2']);
  assert.equal(forms.newQuestion('LEAD_SOURCE', []).label, 'How did you hear about us?');
  assert.equal(plain(forms.newQuestion('SHORT', [])).options, undefined);
  assert.deepEqual(plain(forms.moved(['a', 'b', 'c'], 0, 1)), ['b', 'a', 'c']);
  assert.deepEqual(plain(forms.moved(['a', 'b'], 0, -1)), ['a', 'b'], 'the first item stays first');
  assert.deepEqual(plain(forms.allKeys(sections)), ['details', 'describe', 'size', 'trees', 'area', 'pets']);
});

test('Required questions and contact fields are checked before sending, and answers are shaped for the API', () => {
  assert.deepEqual(plain(forms.missing(sections, { describe: '  ', area: { length: '3', width: '', unit: 'm' } })), [
    'describe',
    'area',
    'pets',
  ]);
  assert.deepEqual(
    plain(forms.missing(sections, { describe: 'Mow', area: { length: '3', width: '4', unit: '' }, pets: false })),
    [],
    'no is an answer',
  );
  assert.deepEqual(Object.keys(forms.contactProblems(forms.emptyContact())).sort(), ['address', 'contact', 'name']);
  assert.deepEqual(
    plain(
      forms.contactProblems({
        ...forms.emptyContact(),
        companyName: 'Alder Works',
        phone: '123456',
        address: '1 Synthetic Way',
      }),
    ),
    {},
  );
  assert.deepEqual(
    plain(
      forms.submissionAnswers(sections, {
        describe: ' Mow ',
        size: '',
        trees: '3',
        area: { length: '3', width: '4.5', unit: ' m ' },
        pets: false,
      }),
    ),
    { describe: 'Mow', trees: 3, area: { length: 3, width: 4.5, unit: 'm' }, pets: false },
    'empty answers are left out',
  );
});

test('Answers read by section on the request page, and links carry the form', () => {
  const answers = [
    { questionId: 'a', section: 'Details', label: 'Size', value: 'Large' },
    { questionId: 'b', section: 'About you', label: 'Pets?', value: true },
    { questionId: 'c', section: 'Details', label: 'Area', value: { length: 3, width: 4, unit: 'm' } },
  ];
  assert.deepEqual(
    plain(forms.bySection(answers)).map((group) => [
      group.section,
      group.answers.map((answer) => forms.answerText(answer)),
    ]),
    [
      ['Details', ['Large', '3 × 4 m']],
      ['About you', ['Yes']],
    ],
  );
  assert.equal(forms.answerText({ value: ['Edging', 'Weeding'] }), 'Edging, Weeding');
  assert.equal(forms.formLink('abc123def456', 'http://localhost:3100/'), 'http://localhost:3100/request/abc123def456');
});

test('Image questions take up to ten JPEG or PNG files of at most 10 MB', () => {
  assert.ok(forms.questionTypes.some(([type, label]) => type === 'IMAGE' && label === 'Image upload'));
  assert.equal(forms.imageProblem({ name: 'yard.jpg', type: 'image/jpeg', size: 2_000_000 }, 0), null);
  assert.equal(
    forms.imageProblem({ name: 'yard.png', type: 'image/png', size: 10 * 1024 * 1024 }, 9),
    null,
    'exactly 10 MB, the tenth image',
  );
  assert.equal(
    forms.imageProblem({ name: 'yard.jpg', type: 'image/jpeg', size: 10 * 1024 * 1024 + 1 }, 0),
    'yard.jpg: each image must be at most 10 MB',
  );
  assert.equal(
    forms.imageProblem({ name: 'yard.heic', type: 'image/heic', size: 1000 }, 0),
    'yard.heic: use a JPEG or PNG image',
  );
  assert.equal(forms.imageProblem({ name: 'yard.jpg', type: 'image/jpeg', size: 1000 }, 10), 'Add up to 10 images');
  const sections = [
    { id: 'photos', title: 'Photos', questions: [{ id: 'site', type: 'IMAGE', label: 'Photos', required: true }] },
  ];
  const images = [{ id: 'cimage1', token: 'a'.repeat(64), fileName: 'yard.jpg' }];
  assert.deepEqual(
    JSON.parse(JSON.stringify(forms.submissionAnswers(sections, { site: images }))),
    { site: [{ id: 'cimage1', token: 'a'.repeat(64) }] },
    'file names stay in the browser',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(forms.missing(sections, { site: [] }))), ['site']);
  assert.equal(
    forms.answerText({
      value: {
        images: [
          { id: 'a', fileName: 'a.jpg' },
          { id: 'b', fileName: 'b.jpg' },
        ],
      },
    }),
    '2 images',
  );
});

test('Several files at once: those that fit are uploaded, and the reason for the rest is told', () => {
  const file = (name, type = 'image/png') => ({ name, type, size: 1000 });
  assert.deepEqual(plain(forms.acceptedImages([file('a.png'), file('b.png')], 0)), {
    accepted: [file('a.png'), file('b.png')],
    problem: '',
  });
  assert.deepEqual(
    plain(forms.acceptedImages([file('a.png'), file('plan.pdf', 'application/pdf'), file('b.png')], 0)),
    {
      accepted: [file('a.png'), file('b.png')],
      problem: 'plan.pdf: use a JPEG or PNG image',
    },
  );
  assert.deepEqual(
    plain(forms.acceptedImages([file('ninth.png'), file('tenth.png'), file('eleventh.png')], 8)),
    { accepted: [file('ninth.png'), file('tenth.png')], problem: 'Add up to 10 images' },
    'images on their way count too',
  );
});

test('A refused submission goes back to the first step that shows an error', () => {
  const question = (id) => ({ id, type: 'SHORT', label: id, required: false });
  const paged = {
    pages: true,
    booking: { kind: 'ASSESSMENT' },
    sections: [
      { id: 'garden', title: 'Garden', questions: [question('lawn'), question('hedge')] },
      { id: 'other', title: 'Other', questions: [question('notes')] },
    ],
  };
  assert.deepEqual(plain(forms.formPages(paged)), ['contact', 0, 1, 'booking']);
  const step = (form, refusal) => forms.refusedStep(form, { contact: {}, answers: {}, ...refusal });
  assert.equal(step(paged, { contact: { phone: 'Enter a valid phone number' }, answers: { hedge: 'x' } }), 0);
  assert.equal(step(paged, { answers: { notes: 'x', hedge: 'Enter a number' } }), 1, 'the earlier of two');
  assert.equal(step(paged, { answers: { notes: 'x' } }), 2);
  assert.equal(step(paged, { booking: 'Choose another time' }), 3);
  assert.equal(step(paged, { answers: { removed: 'This question is not on the form' } }), -1);

  const short = { ...paged, pages: false };
  assert.deepEqual(plain(forms.formPages(short)), ['contact', 'booking']);
  assert.equal(step(short, { answers: { notes: 'x' } }), 0, 'the questions are with the contact details');
  assert.equal(step({ ...short, booking: null }, { booking: 'x' }), -1);
});

test('A question names its field, and its help text and error are announced with it', () => {
  const ids = (question, error) => JSON.parse(JSON.stringify(forms.questionIds(question, error)));
  assert.deepEqual(ids({ id: 'size', type: 'SHORT' }), { field: 'question-size', label: 'question-size-label' });
  assert.equal(ids({ id: 'size', type: 'SHORT', help: 'In metres' }).describedBy, 'question-size-help');
  assert.equal(ids({ id: 'size', type: 'SHORT' }, 'This question is required').describedBy, 'question-size-error');
  assert.deepEqual(ids({ id: 'size', type: 'SHORT', help: 'In metres' }, 'This question is required'), {
    field: 'question-size',
    label: 'question-size-label',
    help: 'question-size-help',
    error: 'question-size-error',
    describedBy: 'question-size-help question-size-error',
  });
  assert.deepEqual(
    Object.fromEntries(forms.questionTypes.map(([type]) => [type, ids({ id: 'q', type }).role ?? 'label'])),
    {
      SHORT: 'label',
      LONG: 'label',
      SELECT: 'label',
      MULTISELECT: 'label',
      CHECKBOXES: 'group',
      RADIO: 'radiogroup',
      NUMBER: 'label',
      AREA: 'group',
      YES_NO: 'radiogroup',
      DATE: 'label',
      LEAD_SOURCE: 'label',
      IMAGE: 'group',
    },
    'one field has a label, several controls are a group',
  );
});
