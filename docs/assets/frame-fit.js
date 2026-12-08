(function () {
  'use strict';
  function fit(el) {
    var style = getComputedStyle(el);
    var width = Number(style.getPropertyValue('--em-desktop-width'));
    var height = Number(style.getPropertyValue('--em-desktop-height'));
    var rect = el.getBoundingClientRect();
    if (!width || !height || !rect.width) return;
    el.style.setProperty('--em-frame-scale', Math.min(rect.width / width, rect.height / height));
  }
  var observer = new ResizeObserver(function (entries) {
    entries.forEach(function (entry) { fit(entry.target); });
  });
  document.querySelectorAll('.em-frame-fit').forEach(function (el) {
    fit(el);
    observer.observe(el);
  });
})();
