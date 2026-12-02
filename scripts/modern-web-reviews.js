'use strict';

// Review records are explicit human decisions, not inferred from a skill sync.
function parseMatrix(matrix) {
  const rows = new Map();
  for (const match of matrix.matchAll(/^\|\s*\[`([^`]+)`\]\([^)]+\)\s*\|\s*(Covered|Partial|Pending|Not applicable)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*([^|]+?)\s*\|\s*$/gm)) {
    if (rows.has(match[1])) throw new Error(`Duplicate matrix ID: ${match[1]}`);
    rows.set(match[1], { status: match[2], evidence: match[3], gap: match[4], priority: match[5] });
  }
  if (!rows.size) throw new Error('No guide statuses found in matrix');
  return rows;
}

function validateReviews(data, rows) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).join() !== 'reviews' || !data.reviews || typeof data.reviews !== 'object' || Array.isArray(data.reviews))
    throw new Error('Expected an object containing only a reviews object');
  for (const [id, record] of Object.entries(data.reviews)) {
    if (!rows.has(id)) throw new Error(`Unknown review guide: ${id}`);
    if (!record || typeof record !== 'object' || Array.isArray(record) || Object.keys(record).sort().join() !== 'date,decision,revision')
      throw new Error(`Invalid review fields for ${id}`);
    if (typeof record.revision !== 'string' || !/^[a-f0-9]{40}$/.test(record.revision))
      throw new Error(`Invalid upstream revision for ${id}`);
    if (typeof record.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.date) || Number.isNaN(Date.parse(record.date)) || new Date(record.date).toISOString().slice(0, 10) !== record.date)
      throw new Error(`Invalid review date for ${id}`);
    if (typeof record.decision !== 'string' || !record.decision.trim() || /[\r\n]/.test(record.decision))
      throw new Error(`Invalid review decision for ${id}`);
  }
  return data.reviews;
}

function renderInventory(rows, reviews) {
  const cell = value => String(value).replace(/[\r\n|]/g, ' ');
  const lines = ['# Modern Web per-guide review inventory', '',
    'Local status and evidence come from the matrix. A recorded review does not certify complete implementation or freshness against upstream.', '',
    '| Guide | Local status | Priority | Upstream revision reviewed | Review date | Decision | Implementation / fixtures | Remaining work |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const [id, row] of rows) {
    const review = reviews[id];
    lines.push(`| ${cell(id)} | ${cell(row.status)} | ${cell(row.priority)} | ${review ? '`' + review.revision + '`' : 'Unknown'} | ${review ? review.date : 'Unknown'} | ${review ? cell(review.decision) : 'Not recorded'} | ${cell(row.evidence)} | ${cell(row.gap)} |`);
  }
  return lines.join('\n') + '\n';
}

module.exports = { parseMatrix, validateReviews, renderInventory };
