'use strict';

// Consume a NUL-delimited git diff, so this offline report never fetches guidance.
const fs = require('node:fs');
const path = require('node:path');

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

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node scripts/modern-web-changes.js <git-diff-z-file>');
    const changes = reportChanges(fs.readFileSync(process.argv[2], 'utf8'), fs.readFileSync(path.join(__dirname, '../docs/MODERN-WEB.md'), 'utf8'));
    console.log(JSON.stringify({ changes, note: 'File changes require manual review; statuses are local and are not changed by this report.' }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { reportChanges };
