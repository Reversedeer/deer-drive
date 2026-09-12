(() => {
  const media = matchMedia('(prefers-color-scheme: dark)');
  let preference;
  try { preference = localStorage.getItem('deer-theme'); } catch { /* Storage may be unavailable. */ }
  const apply = () => { document.documentElement.dataset.theme = preference === 'dark' || (!preference && media.matches) ? 'dark' : 'light'; };
  apply(); media.addEventListener('change', apply);
  window.addEventListener('deer-toggle-theme', () => {
    preference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('deer-theme', preference); } catch { /* Keep the current page functional. */ }
    apply();
  });
})();
