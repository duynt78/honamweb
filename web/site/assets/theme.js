// Applies the saved theme before first paint. Loaded as a classic script in <head>.
(function () {
  try {
    var saved = localStorage.getItem('hw.theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  } catch (e) { /* storage unavailable: follow the system setting */ }
})();
