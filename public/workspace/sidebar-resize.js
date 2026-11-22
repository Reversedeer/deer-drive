// Drag-to-resize for the sidebar, shared by the download site and the admin surface.
// Width is applied as the --sidebar-w custom property, remembered per browser, and clamped
// so the navigation stays usable while leaving room for the content area.
const STORAGE_KEY = 'deer-sidebar-width';
const MIN_WIDTH = 256;
const MAX_WIDTH = 480;

const readStored = () => {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(value) && value >= MIN_WIDTH && value <= MAX_WIDTH ? value : null;
  } catch { return null; }
};

export function applySidebarWidth(root, width) {
  const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)));
  root.style.setProperty('--sidebar-w', `${clamped}px`);
  return clamped;
}

/** Wire the drag handle inside `sidebar`. Safe to call once per rendered shell. */
export function initSidebarResize(sidebar, root) {
  const handle = sidebar?.querySelector('.sidebar-resize');
  // Bail before touching `document` so a shell without a sidebar cannot throw at startup.
  if (!handle) return;
  const host = root ?? document.documentElement;
  const stored = readStored();
  if (stored) applySidebarWidth(host, stored);

  let startX = 0, startWidth = 0;
  const width = () => Math.round(sidebar.getBoundingClientRect().width);

  const onMove = event => {
    // Allow a few pixels of pointer travel outside the handle once dragging has begun.
    applySidebarWidth(host, startWidth + (event.clientX - startX));
  };
  const onUp = () => {
    handle.classList.remove('dragging');
    document.body.classList.remove('resizing-sidebar');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    try { localStorage.setItem(STORAGE_KEY, String(width())); } catch { /* storage may be unavailable */ }
  };
  const onDown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    startX = event.clientX;
    startWidth = width();
    handle.classList.add('dragging');
    document.body.classList.add('resizing-sidebar');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    handle.setPointerCapture?.(event.pointerId);
  };
  handle.addEventListener('pointerdown', onDown);

  // Keyboard equivalent so the handle is not mouse-only.
  handle.addEventListener('keydown', event => {
    const step = event.shiftKey ? 40 : 10;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = applySidebarWidth(host, width() + (event.key === 'ArrowRight' ? step : -step));
      try { localStorage.setItem(STORAGE_KEY, String(next)); } catch { /* ignore */ }
    }
  });
}
