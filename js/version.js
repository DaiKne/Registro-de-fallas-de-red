(function () {
  var VERSION = '76';
  try {
    if (localStorage.getItem('nocMovil_theme') === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    }
  } catch (e) {}
  if (location.search.indexOf('v=' + VERSION) < 0) {
    location.replace(location.pathname + '?v=' + VERSION + location.hash);
  }
})();
