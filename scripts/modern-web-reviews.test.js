'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMatrix, validateReviews, renderInventory } = require('./modern-web-reviews');
const matrix = '| [`menu`](https://example.test/menu.md) | Partial | [fixture](../checks/menu.spec.ts) | Keyboard gaps | P1 |\n| [`other`](https://example.test/other.md) | Pending | None | Needs work | P2 |\n';
const revision = 'a'.repeat(40);

test('joins recorded reviews to the current matrix and leaves other versions unknown', () => {
  const rows = parseMatrix(matrix);
  const reviews = validateReviews({ reviews: { menu: { revision, date: '2026-12-02', decision: 'Reviewed; keyboard gaps remain' } } }, rows);
  const report = renderInventory(rows, reviews);
  assert.match(report, new RegExp(`menu \\| Partial \\| P1 \\| \\x60${revision}\\x60 \\| 2026-12-02`));
  assert.match(report, /other \| Pending \| P2 \| Unknown \| Unknown \| Not recorded/);
  assert.match(report, /\[fixture\]\(\.\.\/checks\/menu\.spec\.ts\)/);
});

test('rejects unknown guides and invalid or incomplete review records', () => {
  const rows = parseMatrix(matrix);
  const good = { revision, date: '2026-12-02', decision: 'Reviewed' };
  assert.throws(() => validateReviews({ reviews: { missing: good } }, rows), /Unknown review guide/);
  assert.throws(() => validateReviews({ reviews: { menu: { ...good, revision: 'latest' } } }, rows), /revision/);
  assert.throws(() => validateReviews({ reviews: { menu: { ...good, date: '2026-02-30' } } }, rows), /date/);
  assert.throws(() => validateReviews({ reviews: { menu: { ...good, decision: '' } } }, rows), /decision/);
  assert.throws(() => validateReviews({ reviews: { menu: { ...good, extra: true } } }, rows), /fields/);
  assert.throws(() => parseMatrix(matrix + matrix), /Duplicate/);
});
