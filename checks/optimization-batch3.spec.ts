import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from '../tests/fixtures';
const load = createRequire(__filename);
for (const file of [
  '14-structured-data',
  '19-filters',
  '20-security',
  '21-trust',
  '26-currency-i18n',
  '37-store-expectations',
])
  load(path.join(__dirname, '..', 'tests', `${file}.spec.ts`));

test.beforeEach(async ({}, info) => {
  test.fail(
    process.env.BATCH3_NEGATIVE === '1' &&
      !info.title.includes('language') &&
      !info.title.includes('robots.txt'),
    'Owned negative fixture',
  );
});
