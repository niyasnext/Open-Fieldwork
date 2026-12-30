const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const followUps = load('job-follow-ups');
const plain = (value) => JSON.parse(JSON.stringify(value));
const item = (extra = {}) => ({
  id: 'f',
  createdAt: '2026-10-18T10:00:00Z',
  automatic: false,
  sentBy: 'Asha',
  survey: true,
  question: 'Q?',
  score: null,
  comment: null,
  respondedAt: null,
  status: 'Sent',
  ...extra,
});

test('The job page labels follow-ups and the last survey answer', () => {
  assert.deepEqual(plain(followUps.SCORES), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(
    [
      followUps.surveyLabel(item()),
      followUps.surveyLabel(item({ score: 9, comment: 'Great crew' })),
      followUps.surveyLabel(item({ score: 0 })),
      followUps.surveyLabel(item({ survey: false })),
    ],
    ['Not answered yet', '9/10 · “Great crew”', '0/10', 'No survey'],
  );
  assert.deepEqual(
    [
      followUps.sentLabel(item()),
      followUps.sentLabel(item({ automatic: true, sentBy: null })),
      followUps.sentLabel(item({ sentBy: null })),
    ],
    ['Sent by Asha', 'Sent automatically when the job closed', 'Sent by a former team member'],
  );
  assert.equal(
    followUps.lastSurvey([item({ id: 'plain', survey: false }), item({ id: 'asked' }), item({ id: 'older' })]).id,
    'asked',
  );
  assert.equal(followUps.lastSurvey([item({ survey: false })]), null);
  assert.deepEqual(
    [
      followUps.recipientsLine([]),
      followUps.recipientsLine(['a@example.invalid']),
      followUps.recipientsLine(['a@example.invalid', 'b@example.invalid', 'c@example.invalid']),
    ],
    ['', 'Goes to a@example.invalid', 'Goes to a@example.invalid, b@example.invalid and c@example.invalid'],
  );
});

test('The survey page needs a score; a comment is optional and bounded', () => {
  assert.equal(followUps.answerProblem(null, ''), 'Choose a score from 0 to 10.');
  assert.equal(followUps.answerProblem(0, ''), null);
  assert.equal(followUps.answerProblem(10, 'x'.repeat(2001)), 'A comment is at most 2,000 characters.');
});

test('Reporting: the report summary reads the average and the answers', () => {
  assert.deepEqual(
    [followUps.averageLabel(null), followUps.averageLabel(8.4), followUps.averageLabel(9)],
    ['—', '8.4 out of 10', '9 out of 10'],
  );
  assert.deepEqual(
    [
      followUps.answeredLabel({ sent: 0, answered: 0 }),
      followUps.answeredLabel({ sent: 5, answered: 3 }),
      followUps.answeredLabel({ sent: 3, answered: 3 }),
    ],
    ['No surveys sent', '3 of 5 answered (60%)', '3 of 3 answered (100%)'],
  );
});
