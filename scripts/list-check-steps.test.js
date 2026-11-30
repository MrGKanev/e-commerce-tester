'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { indexSource } = require('./list-check-steps');
test('indexes named groups, template placeholders and nested checks without treating other calls as groups', () => {
  const input =
    "test('Group', async () => { await pageCheck('First', async () => {}); await pageCheck(`sort ${param}`, async () => {}); await pageCheck('First', async () => {}); }); test('Single', async () => {});";
  assert.deepEqual(indexSource(input, 'example.spec.ts'), [
    { file: 'example.spec.ts', group: 'Group', steps: ['First', 'sort ${param}'] },
  ]);
});
test('expands literal sort options without presenting unknown expressions as exact values', () => {
  const input =
    "const options = [{ param: 'a' }, { param: 'b' }]; test('Sort', async () => { for (const { param } of options) await pageCheck(`sort=${param}`, async () => {}); });";
  assert.deepEqual(indexSource(input, 'sort.spec.ts'), [
    { file: 'sort.spec.ts', group: 'Sort', steps: ['sort=a', 'sort=b'] },
  ]);
});
