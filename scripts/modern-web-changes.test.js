'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reportChanges, renderMarkdown } = require('./modern-web-changes');

const matrix = '| [`menu`](https://example.test/menu.md) | Partial | evidence | gap | P2 |\n';
const prefix = 'skills/modern-web-guidance/guides/ui-components/';

test('reports changed, added and removed guides with local status and without treating moves as coverage', () => {
  const changes = reportChanges(`M\0${prefix}menu.md\0A\0${prefix}new.md\0D\0${prefix}old.md\0`, matrix);
  assert.deepEqual(changes.map(({ change, id, status }) => [change, id, status]), [
    ['modified', 'menu', 'Partial'], ['added', 'new', 'Unmapped'], ['removed', 'old', 'Unmapped'],
  ]);
});

test('rejects malformed or rename-enabled diffs and ambiguous matrices', () => {
  assert.throws(() => reportChanges('M\0missing', matrix), /NUL-terminated/);
  assert.throws(() => reportChanges('R100\0old\0new\0', matrix), /Unsupported/);
  assert.throws(() => reportChanges('', ''), /No guide statuses/);
  assert.throws(() => reportChanges('', matrix + matrix), /Duplicate/);
});

test('accepts empty diffs and ignores non-guide files', () => {
  assert.deepEqual(reportChanges('', matrix), []);
  assert.deepEqual(reportChanges('M\0README.md\0', matrix), []);
});

test('markdown review joins local evidence and gaps without claiming review or a known version', () => {
  const changes = reportChanges(`M\0${prefix}menu.md\0A\0${prefix}new.md\0`, matrix);
  const report = renderMarkdown(changes, matrix, 'old', 'new');
  assert.match(report, /`old` → `new`/);
  assert.match(report, /\| menu \| modified \| Partial \| P2 \| Unknown \| evidence \| gap \| Pending manual review \|/);
  assert.match(report, /\| new \| added \| Unmapped \| — \| Unknown \| Not mapped \| Determine scope and disposition \| Pending manual review \|/);
  assert.match(renderMarkdown([], matrix, 'a', 'b'), /No guide file changes/);
});
