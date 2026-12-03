// Effets continus du hub (sable qui dérive + légère parallaxe). Désactivés si « réduire les animations ».
(function () {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var small = matchMedia('(max-width:640px)').matches || matchMedia('(hover:none)').matches;
  var box = document.createElement('div'); box.className = 'sand'; box.setAttribute('aria-hidden', 'true');
  var n = small ? 11 : 26;
  for (var i = 0; i < n; i++) {
    var g = document.createElement('span'), s = 2 + Math.random() * 3;
    g.className = 'grain';
    g.style.cssText = 'left:' + (Math.random() * 100) + '%;width:' + s + 'px;height:' + s + 'px;--t:' + (20 + Math.random() * 22) + 's;--d:-' + (Math.random() * 30) + 's;--dx:' + (20 + Math.random() * 90) + 'px;opacity:' + (0.14 + Math.random() * 0.26);
    box.appendChild(g);
  }
  document.body.insertBefore(box, document.body.firstChild);
  document.addEventListener('visibilitychange', function () { box.style.display = document.hidden ? 'none' : ''; });
  if (small) return;
  var raf = 0, px = 0, py = 0;
  addEventListener('pointermove', function (e) {
    px = e.clientX / innerWidth - 0.5; py = e.clientY / innerHeight - 0.5;
    if (!raf) raf = requestAnimationFrame(function () { raf = 0; box.style.transform = 'translate3d(' + (px * -26).toFixed(1) + 'px,' + (py * -18).toFixed(1) + 'px,0)'; });
  }, { passive: true });
})();
