'use strict';
/* Gemeinsame Darstellung von Apps mit Icon – genutzt von der App (index.html) und der Ansicht (view.html). */
const AppIcons = (() => {
  // Nur selbst erzeugte Bilddaten (PNG/WebP/JPEG als data-URL) werden angezeigt.
  const ICON_RE = /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/;
  const isIcon = s => typeof s === 'string' && s.length < 400000 && ICON_RE.test(s);

  function color(name) {
    let h = 0;
    for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return `hsl(${h % 360} 45% 42%)`;
  }

  // Icon-Bild oder – ohne Bild – ein farbiger Kreis mit Anfangsbuchstaben.
  function icon(app, cls = 'appico') {
    if (app && isIcon(app.icon)) {
      const img = document.createElement('img');
      img.className = cls; img.src = app.icon; img.alt = ''; img.decoding = 'async';
      return img;
    }
    const s = document.createElement('span');
    s.className = cls + ' letter';
    s.textContent = (String((app && app.name) || '?').trim()[0] || '?').toUpperCase();
    s.style.background = color(app && app.name);
    return s;
  }

  function chip(app, tag = 'span') {
    const c = document.createElement(tag);
    c.className = 'appchip';
    const n = document.createElement('span');
    n.className = 'appname';
    n.textContent = app.name;
    c.append(icon(app), n);
    return c;
  }

  // Alle Apps eines Eintrags: ausgewählte Katalog-Apps (mit Icon) + Freitext-Zeilen.
  function list(e, catMap) {
    const out = [];
    for (const id of e.appIds || []) { const a = catMap.get(id); if (a) out.push(a); }
    for (const line of String(e.apps || '').split(/\s*\n\s*/)) {
      const n = line.trim();
      if (n) out.push({ id: '', name: n, icon: '' });
    }
    return out;
  }
  function chips(e, catMap) {
    const d = document.createElement('div');
    d.className = 'appchips';
    list(e, catMap).forEach(a => d.append(chip(a)));
    return d;
  }
  const names = (e, catMap) => list(e, catMap).map(a => a.name);

  function normalizeCatalog(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(x => x && x.id && String(x.name || '').trim()).map(x => ({
      id: String(x.id),
      name: String(x.name).trim().slice(0, 60),
      icon: isIcon(x.icon) ? x.icon : '',
      updatedAt: +x.updatedAt || 0,
    }));
  }

  return { isIcon, icon, chip, chips, list, names, normalizeCatalog };
})();
