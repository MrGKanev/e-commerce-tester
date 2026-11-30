#!/usr/bin/env node
'use strict';

// Offline source index: dynamic template placeholders are illustrative, never exact selections.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function label(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return (
      node.head.text +
      node.templateSpans
        .map(span => '${' + span.expression.getText() + '}' + span.literal.text)
        .join('')
    );
  return null;
}
function indexSource(source, filename) {
  const file = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const groups = [];
  const arrays = new Map();
  function collectArrays(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    )
      arrays.set(node.name.text, arrays.has(node.name.text) ? null : node.initializer);
    ts.forEachChild(node, collectArrays);
  }
  collectArrays(file);
  function titles(node) {
    const fallback = label(node);
    if (
      !fallback ||
      !ts.isTemplateExpression(node) ||
      node.templateSpans.length !== 1 ||
      !ts.isIdentifier(node.templateSpans[0].expression)
    )
      return fallback ? [fallback] : [];
    const variable = node.templateSpans[0].expression.text;
    for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
      if (
        !ts.isForOfStatement(ancestor) ||
        !ts.isIdentifier(ancestor.expression) ||
        !ts.isVariableDeclarationList(ancestor.initializer)
      )
        continue;
      const binding = ancestor.initializer.declarations[0]?.name;
      if (!binding || !ts.isObjectBindingPattern(binding)) continue;
      const element = binding.elements.find(
        item => ts.isIdentifier(item.name) && item.name.text === variable,
      );
      const values = arrays.get(ancestor.expression.text);
      if (!element || !values) continue;
      const key = element.propertyName?.getText(file) || variable;
      const expanded = values.elements.map(item => {
        if (!ts.isObjectLiteralExpression(item)) return null;
        const property = item.properties.find(
          prop => ts.isPropertyAssignment(prop) && prop.name.getText(file) === key,
        );
        return property && ts.isPropertyAssignment(property) ? label(property.initializer) : null;
      });
      if (expanded.length && expanded.every(value => value !== null))
        return expanded.map(value => node.head.text + value + node.templateSpans[0].literal.text);
    }
    return [fallback];
  }
  function walk(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'test'
    ) {
      const name = label(node.arguments[0]);
      const callback = node.arguments.find(
        arg => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg),
      );
      if (name && callback) {
        const steps = [];
        function findSteps(child) {
          if (
            ts.isCallExpression(child) &&
            ts.isIdentifier(child.expression) &&
            child.expression.text === 'pageCheck'
          ) {
            for (const title of titles(child.arguments[0]))
              if (!steps.includes(title)) steps.push(title);
          }
          ts.forEachChild(child, findSteps);
        }
        findSteps(callback.body);
        if (steps.length) groups.push({ file: filename, group: name, steps });
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(file);
  return groups;
}
function main(args) {
  if (args.length && (args.length !== 2 || args[0] !== '--group' || !args[1])) {
    console.error('Usage: pnpm list:check-steps [--group <text>]');
    process.exitCode = 2;
    return;
  }
  const directory = path.join(__dirname, '..', 'tests');
  const groups = fs
    .readdirSync(directory)
    .filter(name => name.endsWith('.spec.ts'))
    .sort()
    .flatMap(name => indexSource(fs.readFileSync(path.join(directory, name), 'utf8'), name))
    .filter(item => !args.length || item.group.toLowerCase().includes(args[1].toLowerCase()));
  if (!groups.length) {
    console.error('No grouped checks found.');
    process.exitCode = 1;
    return;
  }
  console.log(
    'Offline source index. ${...} denotes a dynamic placeholder, not an exact --check-step value.',
  );
  for (const item of groups) {
    console.log(`\n${item.file} | ${item.group}`);
    for (const step of item.steps) console.log(`  - ${step}`);
  }
}
if (require.main === module) main(process.argv.slice(2));
module.exports = { indexSource };
