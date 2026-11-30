import path from 'node:path';
import { createRequire } from 'node:module';
const load = createRequire(__filename);
for (const file of ['02-navigation', '07-mobile', '19-filters'])
  load(path.join(__dirname, '..', 'tests', `${file}.spec.ts`));
