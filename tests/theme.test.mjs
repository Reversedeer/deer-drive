import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/theme.js', import.meta.url), 'utf8');

test('theme follows system initially and remembers a manual choice', () => {
  let saved = null;
  const events = {};
  const media = { matches: true, addEventListener: (name, callback) => { events.system = callback; } };
  const root = { dataset: {}, classList: { add() {}, remove() {} } };
  const context = {
    document: { documentElement: root, querySelectorAll: () => [] },
    matchMedia: query => query.includes('reduced-motion') ? { matches: false } : media,
    localStorage: { getItem: () => saved, setItem: (key, value) => { saved = value; } },
    window: { addEventListener: (name, callback) => { events[name] = callback; } },
    setTimeout: () => 1, clearTimeout() {}, requestAnimationFrame: callback => callback(),
  };
  vm.runInNewContext(source, context);
  assert.equal(root.dataset.theme, 'dark');
  events['deer-toggle-theme']();
  assert.equal(root.dataset.theme, 'light');
  assert.equal(saved, 'light');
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
