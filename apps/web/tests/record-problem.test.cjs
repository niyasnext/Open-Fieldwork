const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { recordProblem, noAccess } = load('record-problem');

const jobs = { href: '/jobs', name: 'Jobs' };

test('A refused record says that the role does not include it and who can change that', () => {
  const problem = recordProblem(403, 'Office permission required', jobs);
  assert.deepEqual(problem, noAccess);
  assert.match(problem.text, /Your role does not include this page\. An administrator/);
  assert.equal(problem.href, '/');
});

test('A record that does not exist says so and leads back to its list', () => {
  const problem = recordProblem(404, 'Job not found', jobs);
  assert.equal(problem.title, 'Job not found');
  assert.equal(problem.href, '/jobs');
  assert.equal(problem.link, 'Go to Jobs');
  assert.doesNotMatch(problem.text, /assigned/);
});

test('Somebody who sees only their own work is not told whether other work exists', () => {
  assert.equal(
    recordProblem(404, 'Job not found', jobs, true).text,
    'It may have been deleted, or it is not assigned to you.',
  );
});

test('A failure that may pass keeps its message and the button to try again', () => {
  for (const status of [null, 400, 429, 500, 503]) assert.equal(recordProblem(status, 'Failed', jobs), undefined);
});
