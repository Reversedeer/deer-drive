import test from 'node:test';
import assert from 'node:assert/strict';
import { applySidebarWidth, initSidebarResize } from '../public/workspace/sidebar-resize.js';

const fakeRoot = () => {
  const values = new Map();
  return { values, style: { setProperty: (name, value) => values.set(name, value) } };
};

test('sidebar width is applied, rounded and clamped to a usable range', () => {
  const root = fakeRoot();
  assert.equal(applySidebarWidth(root, 300), 300);
  assert.equal(root.values.get('--sidebar-w'), '300px');
  // Rounds fractional drag positions.
  assert.equal(applySidebarWidth(root, 300.6), 301);
  // Below the minimum the navigation would be unusable.
  assert.equal(applySidebarWidth(root, 20), 256);
  assert.equal(applySidebarWidth(root, -500), 256);
  // Above the maximum the content area would collapse.
  assert.equal(applySidebarWidth(root, 5000), 480);
  assert.equal(root.values.get('--sidebar-w'), '480px');
});

function stubSidebar(root) {
  const listeners = new Map();
  const names = new Set();
  const handle = {
    classList: { add: name => names.add(name), remove: name => names.delete(name) },
    addEventListener: (type, fn) => listeners.set(type, fn),
    setPointerCapture() {},
  };
  const sidebar = {
    querySelector: () => handle,
    // Mirror the applied custom property so keyboard/pointer deltas accumulate like a browser.
    getBoundingClientRect: () => ({ width: Number.parseFloat(root.values.get('--sidebar-w')) || 256 }),
  };
  return { sidebar, handle, listeners, names };
}

test('dragging the handle updates the width and keyboard arrows nudge it', () => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousStorage = globalThis.localStorage;
  const winListeners = new Map();
  const saved = new Map();
  globalThis.window = {
    addEventListener: (type, fn) => winListeners.set(type, fn),
    removeEventListener: type => winListeners.delete(type),
  };
  const bodyClasses = new Set();
  globalThis.document = {
    documentElement: fakeRoot(),
    body: { classList: { add: name => bodyClasses.add(name), remove: name => bodyClasses.delete(name) } },
  };
  globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };

  try {
    const { sidebar, handle, listeners, names } = stubSidebar(globalThis.document.documentElement);
    initSidebarResize(sidebar, globalThis.document.documentElement);

    // pointerdown starts the drag.
    listeners.get('pointerdown')({ button: 0, clientX: 256, pointerId: 1, preventDefault() {} });
    assert.equal(names.has('dragging'), true);
    assert.equal(bodyClasses.has('resizing-sidebar'), true);
    assert.equal(winListeners.has('pointermove'), true);
    winListeners.get('pointermove')({ clientX: 150 });
    assert.equal(globalThis.document.documentElement.values.get('--sidebar-w'), '256px');

    // Moving right grows the sidebar by the pointer delta.
    winListeners.get('pointermove')({ clientX: 332 });
    assert.equal(globalThis.document.documentElement.values.get('--sidebar-w'), '332px');

    // Releasing persists the new width and stops tracking.
    winListeners.get('pointerup')();
    assert.equal(names.has('dragging'), false);
    assert.equal(bodyClasses.has('resizing-sidebar'), false);
    assert.equal(winListeners.has('pointermove'), false);
    assert.equal(saved.get('deer-sidebar-width'), '332', 'the dragged width is persisted');

    // The drag left the sidebar at 332px. Arrow keys resize from there; shift widens the step.
    listeners.get('keydown')({ key: 'ArrowRight', shiftKey: true, preventDefault() {} });
    assert.equal(globalThis.document.documentElement.values.get('--sidebar-w'), '372px');
    listeners.get('keydown')({ key: 'ArrowLeft', shiftKey: false, preventDefault() {} });
    assert.equal(globalThis.document.documentElement.values.get('--sidebar-w'), '362px');
    assert.equal(saved.get('deer-sidebar-width'), '362', 'keyboard resize is persisted too');
    // An unrelated key must not change anything.
    listeners.get('keydown')({ key: 'Enter', shiftKey: false, preventDefault() {} });
    assert.equal(globalThis.document.documentElement.values.get('--sidebar-w'), '362px');
  } finally {
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.localStorage = previousStorage;
  }
});

test('missing handle or unavailable storage does not throw', () => {
  assert.doesNotThrow(() => initSidebarResize(null));
  assert.doesNotThrow(() => initSidebarResize({ querySelector: () => null }));
});
