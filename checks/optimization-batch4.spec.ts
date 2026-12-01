import path from 'node:path';
import { createRequire } from 'node:module';
const load = createRequire(__filename);
const source = process.env.BATCH4_SOURCE || path.join(__dirname, '..');
for (const file of [
  '02-navigation',
  '04-product',
  '05-cart',
  '08-pages',
  '20-security',
  '27-cross-sell',
])
  load(path.join(source, 'tests', `${file}.spec.ts`));
