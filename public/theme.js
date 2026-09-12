(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  let preference;
  try { preference = localStorage.getItem('deer-theme'); } catch { /* Storage may be unavailable. */ }
  // Keep the browser chrome in step with the surface colour, otherwise the address bar stays
  // white in dark mode. Values mirror --paper in styles.css for each theme.
  const chromeColor = { light: '#ffffff', dark: '#142333' };
  const apply = () => {
    const theme = preference === 'dark' || (!preference && media.matches) ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', chromeColor[theme]);
  };
  apply(); media.addEventListener('change', apply);
  window.addEventListener('deer-toggle-theme', () => {
    preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('deer-theme', preference); } catch { /* Keep the current page functional. */ }
    apply();
  });
})();
