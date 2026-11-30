import path from 'node:path';
import { createRequire } from 'node:module';
const load = createRequire(__filename);
for (const file of ['02-navigation', '04-product', '05-cart', '20-security', '27-cross-sell'])
  load(path.join(__dirname, '..', 'tests', `${file}.spec.ts`));
