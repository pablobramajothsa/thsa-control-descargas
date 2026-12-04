/* =====================================================================
   THSA · Comportamiento del shell (sin dependencias)
   - Escritorio (>=1024px): sidebar expandido <-> colapsado (riel de íconos)
   - Móvil/tablet (<1024px): sidebar como cajón con fondo oscurecido
   - Submenús en acordeón (expandido) o flyout flotante (colapsado)
   - Tooltips con el nombre de cada opción en modo colapsado
   - Persistencia de la preferencia (localStorage, con fallback silencioso)
   - Atajo de teclado: tecla "[" (fuera de campos de texto)
   ===================================================================== */
(function () {
  'use strict';

  var STORAGE_KEY = 'th.sidebar';
  var app = document.querySelector('.th-app');
  if (!app) return;

  var sidebar = app.querySelector('.th-sidebar');
  var toggles = app.querySelectorAll('[data-th-toggle]');
  var mqMobile = window.matchMedia('(max-width: 1023px)');

  // --- Persistencia segura (en entornos sin storage simplemente no persiste) ---
  function readPref() { try { return window.localStorage.getItem(STORAGE_KEY); } catch (e) { return null; } }
  function savePref(v) { try { window.localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* sin storage */ } }

  function isMobile() { return mqMobile.matches; }
  function isCollapsed() { return app.dataset.sidebar === 'collapsed'; }

  function syncToggles() {
    var expanded = isMobile() ? app.dataset.drawer === 'open' : !isCollapsed();
    toggles.forEach(function (b) {
      b.setAttribute('aria-expanded', String(expanded));
      b.setAttribute('aria-label', isMobile()
        ? (expanded ? 'Cerrar menú' : 'Abrir menú')
        : (expanded ? 'Contraer menú' : 'Expandir menú'));
    });
  }

  function setCollapsed(collapsed, persist) {
    app.dataset.sidebar = collapsed ? 'collapsed' : 'expanded';
    if (persist) savePref(app.dataset.sidebar);
    hideFlyout();
    syncToggles();
  }

  function setDrawer(open) {
    app.dataset.drawer = open ? 'open' : 'closed';
    document.body.style.overflow = open ? 'hidden' : '';
    syncToggles();
    if (open) { var first = sidebar.querySelector('.th-nav__link'); if (first) first.focus(); }
  }

  function toggle() {
    if (isMobile()) setDrawer(app.dataset.drawer !== 'open');
    else setCollapsed(!isCollapsed(), true);
  }

  // --- Estado inicial: preferencia guardada; si no hay, arranca COLAPSADO ---
  app.classList.add('th-no-anim');
  var pref = readPref();
  setCollapsed(pref ? pref === 'collapsed' : true, false);
  setDrawer(false);
  requestAnimationFrame(function () { requestAnimationFrame(function () { app.classList.remove('th-no-anim'); }); });

  toggles.forEach(function (b) { b.addEventListener('click', toggle); });
  var backdrop = app.querySelector('.th-backdrop');
  if (backdrop) backdrop.addEventListener('click', function () { setDrawer(false); });
  mqMobile.addEventListener('change', function () { setDrawer(false); hideFlyout(); syncToggles(); });

  // --- Marcar el grupo que contiene la página actual ---
  sidebar.querySelectorAll('.th-nav__sub [aria-current="page"]').forEach(function (a) {
    var group = a.closest('.th-nav__group');
    var btn = group && group.querySelector(':scope > .th-nav__link');
    if (btn) btn.classList.add('is-parent-active');
  });

  // --- Submenús ---
  sidebar.querySelectorAll('.th-nav__group > .th-nav__link').forEach(function (btn) {
    var sub = btn.nextElementSibling;
    btn.addEventListener('click', function () {
      if (!isMobile() && isCollapsed()) { showFlyout(btn, true); return; }
      var open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      if (sub) sub.hidden = open;
    });
  });

  // --- Flyout / tooltip para el modo colapsado ---
  var flyout = document.createElement('div');
  flyout.className = 'th-flyout';
  flyout.hidden = true;
  document.body.appendChild(flyout);
  var hideTimer = null;
  var flyoutOwner = null;

  function labelOf(el) {
    var l = el.querySelector('.th-nav__label');
    return l ? l.textContent.trim() : (el.getAttribute('aria-label') || '');
  }

  function place(anchor) {
    var r = anchor.getBoundingClientRect();
    var sr = sidebar.getBoundingClientRect();
    flyout.style.left = (sr.right + 8) + 'px';
    var top = r.top;
    var maxTop = window.innerHeight - flyout.offsetHeight - 8;
    flyout.style.top = Math.max(8, Math.min(top, maxTop)) + 'px';
  }

  function showFlyout(anchor, sticky) {
    clearTimeout(hideTimer);
    flyoutOwner = anchor;
    var group = anchor.closest('.th-nav__group');
    flyout.innerHTML = '';
    if (group) {
      flyout.className = 'th-flyout';
      flyout.setAttribute('role', 'menu');
      var title = document.createElement('div');
      title.className = 'th-flyout__title';
      title.textContent = labelOf(anchor);
      flyout.appendChild(title);
      group.querySelectorAll('.th-nav__sub .th-nav__link').forEach(function (a) {
        var c = a.cloneNode(true);
        c.setAttribute('role', 'menuitem');
        flyout.appendChild(c);
      });
    } else {
      flyout.className = 'th-flyout th-flyout--tip';
      flyout.removeAttribute('role');
      flyout.textContent = labelOf(anchor);
    }
    flyout.hidden = false;
    place(anchor);
    if (sticky && group) { var f = flyout.querySelector('.th-nav__link'); if (f) f.focus(); }
  }

  function hideFlyout() { clearTimeout(hideTimer); if (flyout) flyout.hidden = true; flyoutOwner = null; }
  function scheduleHide() { clearTimeout(hideTimer); hideTimer = setTimeout(hideFlyout, 180); }

  sidebar.querySelectorAll('.th-nav > ul > li > .th-nav__link, .th-sidebar__footer [data-th-tip]').forEach(function (el) {
    el.addEventListener('mouseenter', function () { if (!isMobile() && isCollapsed()) showFlyout(el, false); });
    el.addEventListener('mouseleave', function () { if (!isMobile() && isCollapsed()) scheduleHide(); });
    el.addEventListener('focus', function () { if (!isMobile() && isCollapsed() && !el.closest('.th-nav__group')) showFlyout(el, false); });
    el.addEventListener('blur', function () { if (!el.closest('.th-nav__group')) scheduleHide(); });
  });
  flyout.addEventListener('mouseenter', function () { clearTimeout(hideTimer); });
  flyout.addEventListener('mouseleave', scheduleHide);
  flyout.addEventListener('focusout', function (e) { if (!flyout.contains(e.relatedTarget)) scheduleHide(); });
  document.addEventListener('click', function (e) {
    if (!flyout.hidden && !flyout.contains(e.target) && (!flyoutOwner || !flyoutOwner.contains(e.target))) hideFlyout();
  });
  sidebar.querySelector('.th-nav').addEventListener('scroll', hideFlyout, { passive: true });

  // --- Teclado ---
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (!flyout.hidden) { var owner = flyoutOwner; hideFlyout(); if (owner) owner.focus(); }
      else if (app.dataset.drawer === 'open') setDrawer(false);
      return;
    }
    var t = e.target;
    var typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (e.key === '[' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); toggle(); }
  });

  // API mínima para integrarlo con otros scripts
  window.THApp = { toggle: toggle, collapse: function () { setCollapsed(true, true); }, expand: function () { setCollapsed(false, true); } };
})();
