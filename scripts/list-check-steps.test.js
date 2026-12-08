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

for (const scenario of [
  {
    name: 'renamed destructured property',
    declarations: "const options = [{ value: 'a' }, { value: 'b' }];",
    loop: 'for (const { value: param } of options)',
    title: '`sort=${param}`', steps: ['sort=a', 'sort=b'],
  },
  {
    name: 'one dynamic option withholds the entire expansion',
    declarations: "const options = [{ param: 'a' }, { param: runtimeValue }];",
    loop: 'for (const { param } of options)',
    title: '`sort=${param}`', steps: ['sort=${param}'],
  },
  {
    name: 'duplicate array names cannot borrow values from another scope',
    declarations: "const options = [{ param: 'a' }]; function other() { const options = [{ param: 'b' }]; }",
    loop: 'for (const { param } of options)',
    title: '`sort=${param}`', steps: ['sort=${param}'],
  },
  {
    name: 'multiple substitutions remain illustrative',
    declarations: "const options = [{ param: 'a' }];",
    loop: 'for (const { param } of options)',
    title: '`sort=${param}&page=${pageNumber}`', steps: ['sort=${param}&page=${pageNumber}'],
  },
  {
    name: 'empty option list does not invent an exact selection',
    declarations: 'const options = [];',
    loop: 'for (const { param } of options)',
    title: '`sort=${param}`', steps: ['sort=${param}'],
  },
  {
    name: 'non-destructured iteration remains illustrative',
    declarations: "const options = ['a', 'b'];",
    loop: 'for (const param of options)',
    title: '`sort=${param}`', steps: ['sort=${param}'],
  },
]) {
  test(`offline check-step index: ${scenario.name}`, () => {
    const source = `${scenario.declarations} test('Sort', async () => { ${scenario.loop} await pageCheck(${scenario.title}, async () => {}); });`;
    assert.deepEqual(indexSource(source, 'sort.spec.ts'), [
      { file: 'sort.spec.ts', group: 'Sort', steps: scenario.steps },
    ]);
  });
}

test('comments, strings and other receivers cannot invent executable step groups', () => {
  const source = [
    "// test('Comment', () => pageCheck('Fake', () => {}));",
    'const text = "test(\'String\', () => pageCheck(\'Fake\', () => {}))";',
    "other.test('Receiver', () => other.pageCheck('Fake', () => {}));",
    "test('Real', async () => { other.pageCheck('Ignore', () => {}); await pageCheck('Keep', async () => {}); });",
  ].join('\n');
  assert.deepEqual(indexSource(source, 'source.spec.ts'), [
    { file: 'source.spec.ts', group: 'Real', steps: ['Keep'] },
  ]);
});

test('a dynamic step expression is omitted while sibling literal steps stay indexed', () => {
  const source = "test('Group', async function () { await pageCheck(runtimeTitle, async () => {}); await pageCheck(`Literal`, async () => {}); });";
  assert.deepEqual(indexSource(source, 'source.spec.ts'), [
    { file: 'source.spec.ts', group: 'Group', steps: ['Literal'] },
  ]);
});
