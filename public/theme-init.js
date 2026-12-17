// Runs right after the shell markup, before the first paint: applies the saved theme (or the system one)
// so a dark page never flashes light. Kept as a classic script because modules run only after parsing.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('opros-theme'); } catch (e) { /* storage blocked */ }
  var dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  if (!dark) return;
  document.documentElement.classList.add('theme-dark');
  var control = document.getElementById('theme-switch'); if (control) { control.setAttribute('aria-checked', 'true'); control.setAttribute('aria-label', 'Тёмная тема включена'); }
  ['.site-shell', '#toast', '#confirm'].forEach(function (selector) { var el = document.querySelector(selector); if (el) el.classList.add('dark-scope'); });
  var meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.setAttribute('content', '#292926');
})();
