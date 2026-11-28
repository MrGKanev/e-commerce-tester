import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from '../tests/fixtures';
const source = process.env.EFFICIENCY_GROUPS_SOURCE || path.resolve(__dirname, '..');
const requireSource = createRequire(__filename);
for (const file of ['02-navigation', '06-search', '21-trust', '27-cross-sell'])
  requireSource(path.join(source, 'tests', `${file}.spec.ts`));

test.beforeEach(async ({}) => {
  test.fail(process.env.EFFICIENCY_GROUPS_NEGATIVE === '1', 'Deliberate broken local fixture');
});
