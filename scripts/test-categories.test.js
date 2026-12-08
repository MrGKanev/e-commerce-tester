'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { TEST_CATEGORIES, normalizeCategories, categoryFiles, categoryMatch } = require('./test-categories');
const { resolveSchedule } = require('./scheduler-model');
const { manualRun } = require('./run-queue');

test('every existing numbered suite has an explicit category and every category targets real suites', () => {
  const directory = path.join(__dirname, '../tests');
  const files = fs.readdirSync(directory).filter(file => /^\d{2}-.*\.spec\.ts$/.test(file)).sort();
  assert.deepEqual([...new Set(TEST_CATEGORIES.flatMap(category => category.files))].sort(), files);
  assert.equal(new Set(TEST_CATEGORIES.map(category => category.id)).size, TEST_CATEGORIES.length);
  for (const category of TEST_CATEGORIES) {
    assert.ok(category.label && category.files.length);
    assert.equal(new Set(category.files).size, category.files.length);
    for (const file of category.files) assert.match(file, /^\d{2}-[a-z0-9-]+\.spec\.ts$/);
  }
});

for (const value of [null, 'seo', {}, [null], ['unknown'], ['__proto__'], ['seo', 'seo'], ['seo|.*'], ['../tests'], ['--grep=@full'], ['$(touch /tmp/unwanted)']]) {
  test(`category input rejects ${JSON.stringify(value)}`, () => {
    assert.throws(() => normalizeCategories(value), /Choose unique test categories/);
    assert.throws(() => categoryFiles(value), /Choose unique test categories/);
  });
}

test('empty categories retain the preset and overlapping categories select each suite once', () => {
  assert.throws(() => normalizeCategories(new Array(1)), /Choose unique test categories/);
  assert.deepEqual(normalizeCategories(), []);
  assert.deepEqual(categoryFiles([]), []);
  assert.equal(categoryMatch([]), undefined);
  assert.deepEqual(normalizeCategories(['accessibility', 'seo', 'ux']), ['seo', 'ux', 'accessibility']);
  assert.deepEqual(categoryFiles(['ux', 'accessibility']), categoryFiles(['ux']));
  assert.ok(categoryFiles(['ux']).includes('07-mobile.spec.ts'));
  assert.ok(categoryFiles(['ux']).includes('11-accessibility.spec.ts'));
  assert.ok(categoryFiles(['ux']).includes('02-navigation.spec.ts'));
  assert.ok(!categoryFiles(['ux']).includes('43-modern-web.spec.ts'));
  assert.deepEqual(categoryFiles(['modern-web']), ['43-modern-web.spec.ts']);
});

test('category matching intersects browser/platform support rather than broadening its files', () => {
  assert.deepEqual(categoryMatch(['seo']), ['**/14-structured-data.spec.ts', '**/35-seo-inventory.spec.ts']);
  assert.deepEqual(categoryMatch(['seo', 'ux'], /(?:07-mobile|35-seo-inventory)\.spec\.ts$/),
    ['**/35-seo-inventory.spec.ts', '**/07-mobile.spec.ts']);
  const empty = categoryMatch(['seo'], /43-modern-web\.spec\.ts$/);
  assert.ok(empty instanceof RegExp);
  for (const file of TEST_CATEGORIES.flatMap(category => category.files)) assert.equal(empty.test(file), false);
  assert.equal(categoryMatch([], /43-modern-web\.spec\.ts$/), undefined);
});

test('real Playwright configuration retains every project and platform restriction for category selections', () => {
  const source = fs.readFileSync(path.join(__dirname, '../playwright.config.ts'), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const registry = require('./test-categories');
  function readConfig(platform, categories) {
    const exports = {};
    const dependencies = {
      './scripts/artifact-privacy': { privateResultsFile: file => file },
      '@playwright/test': { defineConfig: value => value, devices: new Proxy({}, { get: () => ({}) }) },
      './config/global-setup': { STORAGE_STATE: 'fixture-state' },
      './tests/helpers': { BASE: 'https://fixture.test', USER_AGENT: 'fixture', LOCALE: 'en-US', TIMEZONE_ID: 'UTC' },
      './scripts/visual-baselines': { pin: () => ({ revision: null }), baselineRoot: () => 'fixture-baselines' },
      './config/site-settings': { readSiteSettings: () => ({ platform }) },
      './scripts/test-categories': registry,
    };
    const requireFixture = name => {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected config dependency: ${name}`);
      return dependencies[name];
    };
    requireFixture.resolve = name => name;
    vm.runInNewContext(compiled, { exports, require: requireFixture, process: { env: { RUN_CATEGORIES: categories.join(',') } }, URL });
    return exports.default;
  }
  const matches = (matcher, file) => matcher === undefined || (Array.isArray(matcher)
    ? matcher.some(pattern => typeof pattern === 'string' ? pattern === `**/${file}` : new RegExp(pattern.source, pattern.flags).test(file))
    : typeof matcher === 'string' ? matcher === `**/${file}` : new RegExp(matcher.source, matcher.flags).test(file));
  const allFiles = categoryFiles(TEST_CATEGORIES.map(category => category.id));
  for (const platform of ['shopify', 'woocommerce']) {
    const baseline = readConfig(platform, []);
    for (const categories of [...TEST_CATEGORIES.map(category => [category.id]), ['ux', 'accessibility']]) {
      const selected = readConfig(platform, categories);
      for (const project of selected.projects) {
        const original = baseline.projects.find(value => value.name === project.name);
        const allowed = categoryFiles(categories).filter(file => matches(original.testMatch || baseline.testMatch, file) && !matches(original.testIgnore || baseline.testIgnore || /(?!)/, file));
        const actual = allFiles.filter(file => matches(project.testMatch || selected.testMatch, file) && !matches(project.testIgnore || selected.testIgnore || /(?!)/, file));
        assert.deepEqual(actual.sort(), allowed.sort(), `${platform}/${project.name}/${categories.join(',')}`);
      }
    }
  }
});

function configuration() {
  const site = { slug: 'fixture', url: 'https://fixture.test' };
  const data = { scheduler: { sites: { fixture: { enabled: false } } } };
  return { data, sites: [site] };
}

test('manual and scheduled selections use the same validated categories and preserve empty legacy jobs', () => {
  const configured = configuration();
  const run = manualRun(configured, { site: 'fixture', mode: 'full', categories: ['ux', 'seo'], projects: ['Desktop Chrome'] });
  assert.deepEqual(run.categories, ['seo', 'ux']);
  assert.deepEqual(run.job.categories, run.categories);
  assert.equal(run.mode, 'full');
  const legacy = manualRun(configured, { site: 'fixture', mode: 'smoke', projects: ['Desktop Chrome'], categories: [] });
  assert.equal(Object.hasOwn(legacy, 'categories'), false);
  assert.equal(Object.hasOwn(legacy.job, 'categories'), false);
  assert.equal(legacy.mode, 'smoke');
  const scheduled = resolveSchedule({ defaults: { jobs: [{ id: 'selected', mode: 'full', categories: ['ux', 'seo'], intervalMinutes: [1, 1] }] } }, configured.sites);
  assert.deepEqual(scheduled.jobs[0].categories, ['seo', 'ux']);
  for (const categories of [['unknown'], ['seo', 'seo'], 'seo']) {
    assert.throws(() => manualRun(configured, { site: 'fixture', mode: 'full', projects: ['Desktop Chrome'], categories }));
    assert.throws(() => resolveSchedule({ defaults: { jobs: [{ id: 'bad', mode: 'full', categories, intervalMinutes: [1, 1] }] } }, configured.sites));
  }
  assert.throws(() => manualRun(configured, { site: 'fixture', mode: 'smoke', projects: ['Desktop Chrome'], categories: ['seo'] }), /require full mode/);
});
