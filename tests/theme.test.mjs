import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/appearance/theme.js', import.meta.url), 'utf8');

test('theme follows system initially and remembers a manual choice', () => {
  let saved = null;
  const events = {};
  const media = { matches: true, addEventListener: (name, callback) => { events.system = callback; } };
  const root = { dataset: {}, classList: { add() {}, remove() {} } };
  // theme.js also syncs <meta name="theme-color">; querySelector must exist and return the tag.
  const meta = { attrs: {}, setAttribute(name, value) { this.attrs[name] = value; } };
  const context = {
    document: { documentElement: root, querySelector: selector => selector.includes('theme-color') ? meta : null, querySelectorAll: () => [] },
    matchMedia: query => query.includes('reduced-motion') ? { matches: false } : media,
    localStorage: { getItem: () => saved, setItem: (key, value) => { saved = value; } },
    window: { addEventListener: (name, callback) => { events[name] = callback; } },
    setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: callback => callback(),
  };
  vm.runInNewContext(source, context);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(meta.attrs.content, '#0d1117', 'browser chrome follows the dark surface');
  events['deer-toggle-theme']();
  assert.equal(root.dataset.theme, 'light');
  assert.equal(saved, 'light');
  assert.equal(meta.attrs.content, '#ffffff', 'browser chrome follows the light surface');
  events.system();
  assert.equal(root.dataset.theme, 'light');
  root.dataset.theme = '';
  vm.runInNewContext(source, context);
  assert.equal(root.dataset.theme, 'light');
  context.localStorage = { getItem() { throw Error('disabled'); }, setItem() { throw Error('disabled'); } };
  vm.runInNewContext(source, context);
  assert.equal(root.dataset.theme, 'dark');
  assert.doesNotThrow(() => events['deer-toggle-theme']());
  assert.equal(root.dataset.theme, 'light');
});

test('a page without a theme-color meta tag still applies the theme', () => {
  const root = { dataset: {} };
  const context = {
    document: { documentElement: root, querySelector: () => null, querySelectorAll: () => [] },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: () => null, setItem() {} },
    window: { addEventListener() {} },
    setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: callback => callback(),
  };
  assert.doesNotThrow(() => vm.runInNewContext(source, context));
  assert.equal(root.dataset.theme, 'light');
});
