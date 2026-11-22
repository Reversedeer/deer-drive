(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  let preference;
  let transition, fallbackTimer;
  try { preference = localStorage.getItem('deer-theme'); } catch { /* Storage may be unavailable. */ }
  // Keep the browser chrome in step with the surface colour, otherwise the address bar stays
  // white in dark mode. Values mirror --paper in styles.css for each theme.
  const chromeColor = { light: '#ffffff', dark: '#0d1117' };
  const selectedTheme = () => preference === 'dark' || (!preference && media.matches) ? 'dark' : 'light';
  const render = () => {
    const theme = selectedTheme();
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', chromeColor[theme]);
  };

  function apply() {
    if (transition) {
      transition.skipTransition();
      render();
      return;
    }
    if (root.dataset.theme === selectedTheme()) return;
    if (reducedMotion.matches || document.visibilityState === 'hidden') { render(); return; }
    if (typeof document.startViewTransition !== 'function') {
      root.dataset.themeTransition = 'fallback';
      clearTimeout(fallbackTimer);
      render();
      fallbackTimer = setTimeout(() => { delete root.dataset.themeTransition; }, 480);
      return;
    }
    root.dataset.themeTransition = 'snapshot';
    const current = document.startViewTransition(render);
    transition = current;
    current.ready.catch(() => {});
    const finish = () => {
      if (transition !== current) return;
      transition = undefined;
      delete root.dataset.themeTransition;
    };
    current.finished.then(finish, finish);
  }

  render(); media.addEventListener('change', apply);
  window.addEventListener('deer-toggle-theme', () => {
    preference = selectedTheme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('deer-theme', preference); } catch { /* Keep the current page functional. */ }
    apply();
  });
})();
