(() => {
  const root = document.documentElement;
  const key = 'juee-theme';
  let button;

  function apply(value) {
    const dark = value === 'dark';
    root.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#161129' : '#fbfafc';
    button?.setAttribute('aria-pressed', String(dark));
  }

  try { apply(localStorage.getItem(key)); } catch { apply('light'); }

  document.addEventListener('DOMContentLoaded', () => {
    button = document.querySelector('.site-theme');
    apply(root.dataset.theme);
    button.hidden = false;
    button.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      apply(next);
      try { localStorage.setItem(key, next); } catch { /* The website can still switch themes for this page. */ }
    });
  });

  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
})();
