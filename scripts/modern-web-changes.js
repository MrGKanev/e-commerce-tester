'use strict';

// Consume a NUL-delimited git diff, so this offline report never fetches guidance.
const fs = require('node:fs');
const path = require('node:path');
const { parseMatrix, validateReviews, renderInventory } = require('./modern-web-reviews');

function reportChanges(diff, matrix) {
  const statuses = new Map();
  for (const match of matrix.matchAll(/^\|\s*\[`([^`]+)`\]\([^)]+\)\s*\|\s*(Covered|Partial|Pending|Not applicable)\s*\|/gm)) {
    if (statuses.has(match[1])) throw new Error(`Duplicate matrix ID: ${match[1]}`);
    statuses.set(match[1], match[2]);
  }
  if (!statuses.size) throw new Error('No guide statuses found in matrix');
  const parts = diff.split('\0');
  if (parts.pop() !== '') throw new Error('Expected NUL-terminated git diff');
  const changes = [];
  for (let i = 0; i < parts.length;) {
    const kind = parts[i++];
    if (!/^[AMD]$/.test(kind) || i >= parts.length)
      throw new Error(`Unsupported or malformed diff status: ${kind}`);
    const file = parts[i++];
    if (!file.startsWith('skills/modern-web-guidance/guides/') || !file.endsWith('.md')) continue;
    const id = path.posix.basename(file, '.md');
    changes.push({ change: { A: 'added', M: 'modified', D: 'removed' }[kind], id, file, status: statuses.get(id) || 'Unmapped' });
  }
  return changes;
}

// Render the existing matrix fields without inventing per-guide review revisions.
function renderMarkdown(changes, matrix, from, to, reviews = {}) {
  const rows = new Map();
  for (const line of matrix.split(/\r?\n/)) {
    const match = /^\|\s*\[`([^`]+)`\]\([^)]+\)\s*\|\s*([^|]+?)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*([^|]+?)\s*\|\s*$/.exec(line);
    if (match) rows.set(match[1], { evidence: match[3], gap: match[4], priority: match[5] });
  }
  const escape = value => String(value).replace(/[\r\n|]/g, ' ');
  const output = [
    '# Modern Web guidance change review', '',
    `Compared revisions (supplied by operator): \`${escape(from)}\` → \`${escape(to)}\`.`, '',
    'File changes require manual review; the comparison does not establish that either revision was installed or reviewed.', '',
    '| Guide | Change | Local status | Priority | Last reviewed revision | Implementation / fixtures | Remaining work | Review |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const change of changes) {
    const row = rows.get(change.id);
    output.push(`| ${escape(change.id)} | ${escape(change.change)} | ${escape(change.status)} | ${escape(row?.priority || '—')} | ${reviews[change.id]?.revision || 'Unknown'} | ${escape(row?.evidence || 'Not mapped')} | ${escape(row?.gap || 'Determine scope and disposition')} | Pending manual review |`);
  }
  if (!changes.length) output.push('| — | No guide file changes | — | — | — | — | — | — |');
  return output.join('\n') + '\n';
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 1 && !(args.length === 4 && args[1] === '--markdown' && args[2] && args[3]))
      throw new Error('Usage: node scripts/modern-web-changes.js --inventory | <git-diff-z-file> [--markdown <from-revision> <to-revision>]');
    const matrix = fs.readFileSync(path.join(__dirname, '../docs/MODERN-WEB.md'), 'utf8');
    const rows = parseMatrix(matrix);
    const reviews = validateReviews(JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/modern-web-reviews.json'), 'utf8')), rows);
    if (args[0] === '--inventory' && args.length === 1) process.stdout.write(renderInventory(rows, reviews));
    else {
      const changes = reportChanges(fs.readFileSync(args[0], 'utf8'), matrix);
      if (args.length === 4) process.stdout.write(renderMarkdown(changes, matrix, args[2], args[3], reviews));
      else console.log(JSON.stringify({ changes, note: 'File changes require manual review; statuses are local and are not changed by this report.' }, null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { reportChanges, renderMarkdown };
