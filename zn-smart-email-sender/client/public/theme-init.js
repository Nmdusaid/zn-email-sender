// Applies the saved theme before first paint (kept as a file so the CSP can forbid inline scripts).
(function () {
  try {
    var t = localStorage.getItem('zn-theme');
    var dark = t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (dark) document.documentElement.classList.add('dark');
  } catch (e) {
    /* ignore */
  }
})();
