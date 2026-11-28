import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from '../tests/fixtures';
const requireSource = createRequire(__filename);
for (const file of ['07-mobile', '19-filters', '20-security', '22-newsletter'])
  requireSource(path.join(__dirname, '..', 'tests', `${file}.spec.ts`));

test.beforeEach(async ({}) => {
  test.fail(process.env.OPTIMIZATION_NEGATIVE === '1', 'Deliberate local negative fixture');
});
