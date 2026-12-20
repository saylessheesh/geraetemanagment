'use strict';
/* Geräteübergaben – alles bleibt lokal in IndexedDB. Keine Netzwerkanfragen (per CSP erzwungen). */

const PAGE = 150;
const SOON_DAYS = 3;               // ab wie vielen Tagen vor der Frist eine Kachel orange wird
const BACKUP_KEY = 'geraete.lastBackup';
const $ = s => document.querySelector(s);

let db;
let entries = [];
let mode = 'nr';
let filter = 'all';
let sortBy = 'due';
let query = '';
let limit = PAGE;
let editingId = null;

/* ---------- Hilfsfunktionen ---------- */
const uid = () => (crypto.randomUUID ? crypto.randomUUID()
  : Date.now().toString(36) + Math.random().toString(36).slice(2));
const norm = v => String(v ?? '').toLowerCase().replace(/\s+/g, '');
const touched = e => Math.max(e.createdAt || 0, e.updatedAt || 0, e.accessedAt || 0);
const fmtTs = ts => ts ? new Date(ts).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–';

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/* Datumswerte werden als 'JJJJ-MM-TT' (lokale Zeit) gespeichert. */
function isoDate(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
const today = () => isoDate(new Date());
function fmtDate(s) {
  const d = parseDate(s);
  return d ? d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–';
}
function addDays(s, n) {
  const d = parseDate(s) || new Date();
  d.setDate(d.getDate() + n);
  return isoDate(d);
}
function daysUntil(s) {
  const d = parseDate(s);
  if (!d) return null;
  return Math.round((d - parseDate(today())) / 864e5);
}

function relTime(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'gerade eben';
  if (s < 3600) return `vor ${Math.floor(s / 60)} Min.`;
  if (s < 86400) return `vor ${Math.floor(s / 3600)} Std.`;
  const d = Math.floor(s / 86400);
  if (d === 1) return 'gestern';
  if (d < 30) return `vor ${d} Tagen`;
  if (d < 365) { const m = Math.floor(d / 30); return m === 1 ? 'vor 1 Monat' : `vor ${m} Monaten`; }
  const y = Math.floor(d / 365);
  return y === 1 ? 'vor 1 Jahr' : `vor ${y} Jahren`;
}

/* Status: returned | overdue | today | soon | open | nodue */
function status(e) {
  if (e.returned) return 'returned';
  if (!e.due) return 'nodue';
  const d = daysUntil(e.due);
  if (d < 0) return 'overdue';
  if (d === 0) return 'today';
  if (d <= SOON_DAYS) return 'soon';
  return 'open';
}
function statusText(e) {
  const st = status(e);
  if (st === 'returned') return `Zurückgegeben am ${fmtDate(e.returned)}`;
  if (st === 'nodue') return 'Keine Frist';
  const d = daysUntil(e.due);
  if (st === 'overdue') return d === -1 ? '1 Tag überfällig' : `${-d} Tage überfällig`;
  if (st === 'today') return 'Heute fällig';
  if (d === 1) return 'Morgen fällig';
  return `Fällig in ${d} Tagen`;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
}

function download(content, type, name) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------- IndexedDB ---------- */
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('geraeteapp', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('entries', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function run(m, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction('entries', m);
    const r = fn(t.objectStore('entries'));
    t.oncomplete = () => res(r ? r.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Transaktion abgebrochen'));
  });
}
const dbAll = () => run('readonly', s => s.getAll());
const dbPut = e => run('readwrite', s => { s.put(e); });
const dbDel = id => run('readwrite', s => { s.delete(id); });
const dbBulk = (arr, replace) => run('readwrite', s => { if (replace) s.clear(); arr.forEach(e => s.put(e)); });

async function markAccess(e) {
  e.accessedAt = Date.now();
  try { await dbPut(e); } catch { toast('Speichern fehlgeschlagen'); }
}

/* ---------- Liste ---------- */
const RANK = { overdue: 0, today: 1, soon: 2, open: 3, nodue: 4, returned: 5 };

function matchesFilter(e) {
  const st = status(e);
  switch (filter) {
    case 'overdue': return st === 'overdue';
    case 'soon': return st === 'today' || st === 'soon';
    case 'open': return st !== 'returned';
    case 'returned': return st === 'returned';
    default: return true;
  }
}

function matchesQuery(e, q) {
  if (!q) return true;
  if (mode === 'nr') return norm(e.nr).startsWith(q);
  return [e.nr, e.name, e.recipient, e.apps].some(v => norm(v).includes(q));
}

function compare(a, b) {
  if (sortBy === 'recent') return touched(b) - touched(a);
  if (sortBy === 'handover') return (b.date || '').localeCompare(a.date || '') || touched(b) - touched(a);
  const ra = RANK[status(a)], rb = RANK[status(b)];
  if (ra !== rb) return ra - rb;
  if (ra <= 3) return a.due.localeCompare(b.due) || touched(b) - touched(a);   // früheste Frist zuerst
  if (ra === 4) return (b.date || '').localeCompare(a.date || '');            // ohne Frist: neueste Übergabe zuerst
  return (b.returned || '').localeCompare(a.returned || '');                  // zurück: zuletzt zurückgegeben zuerst
}

function card(e) {
  const st = status(e);
  const li = el('li', `card ${st}`);
  li.dataset.id = e.id;

  const top = el('div', 'top');
  top.append(el('span', 'nr', e.nr), el('span', 'name', e.name || '—'), el('span', 'badge', statusText(e)));
  li.append(top);

  const r1 = el('div', 'row');
  r1.append(el('span', null, 'Empfänger:'), el('strong', null, e.recipient || '—'));
  li.append(r1);

  const r2 = el('div', 'row');
  r2.append(el('span', null, 'Übergabe:'), el('strong', null, fmtDate(e.date)),
    el('span', null, '· Rückgabe bis:'), el('strong', null, e.due ? fmtDate(e.due) : '—'));
  if (e.note) r2.append(el('span', 'notetag', 'Notiz'));
  li.append(r2);

  if (e.apps) {
    const a = el('div', 'apps');
    a.append(el('span', 'lbl', 'Apps: '), document.createTextNode(e.apps.split(/\s*\n\s*/).filter(Boolean).join(', ')));
    li.append(a);
  }
  return li;
}

function updateCounts() {
  const c = { all: entries.length, overdue: 0, soon: 0, open: 0, returned: 0 };
  for (const e of entries) {
    const st = status(e);
    if (st === 'returned') c.returned++; else c.open++;
    if (st === 'overdue') c.overdue++;
    if (st === 'today' || st === 'soon') c.soon++;
  }
  $('#cAll').textContent = c.all;
  $('#cOver').textContent = c.overdue;
  $('#cSoon').textContent = c.soon;
  $('#cOpen').textContent = c.open;
  $('#cRet').textContent = c.returned;
}

function render() {
  const q = norm(query);
  const l = entries.filter(e => matchesFilter(e) && matchesQuery(e, q)).sort(compare);
  const frag = document.createDocumentFragment();
  l.slice(0, limit).forEach(e => frag.append(card(e)));
  $('#list').replaceChildren(frag);

  const more = $('#more');
  more.hidden = l.length <= limit;
  more.textContent = `Weitere anzeigen (${Math.max(0, l.length - limit)})`;

  const filtered = q || filter !== 'all';
  $('#count').textContent = filtered ? `${l.length} von ${entries.length} Übergaben` : `${entries.length} Übergaben`;
  const empty = $('#empty');
  empty.hidden = l.length > 0;
  empty.textContent = entries.length ? 'Keine Treffer.' : 'Noch keine Übergaben. Tippe auf +, um die erste anzulegen.';
  updateCounts();
  updateBackupHint();
}

function updateBackupHint() {
  const h = $('#backupHint');
  if (!entries.length) { h.hidden = true; return; }
  h.hidden = false;
  let lb = 0;
  try { lb = +localStorage.getItem(BACKUP_KEY) || 0; } catch {}
  h.textContent = lb ? `Backup: ${relTime(lb)}` : 'Noch kein Backup!';
  h.classList.toggle('warn', !lb || Date.now() - lb > 14 * 864e5);
}

$('#list').addEventListener('click', ev => {
  const li = ev.target.closest('.card');
  if (!li) return;
  const e = entries.find(x => x.id === li.dataset.id);
  if (e) openEdit(e);
});

/* ---------- Suche, Filter, Sortierung ---------- */
let searchTimer;
$('#q').addEventListener('input', ev => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { query = ev.target.value; limit = PAGE; render(); }, 60);
});
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
  mode = b.dataset.mode;
  document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  $('#q').placeholder = mode === 'nr' ? 'Kundennummer filtern…' : 'Nummer, Kunde, Empfänger, Apps…';
  limit = PAGE; render(); $('#q').focus();
}));
document.querySelectorAll('.chips button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  document.querySelectorAll('.chips button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  limit = PAGE; render();
}));
$('#sort').addEventListener('change', ev => {
  sortBy = ev.target.value;
  try { localStorage.setItem('geraete.sort', sortBy); } catch {}
  render();
});
$('#more').addEventListener('click', () => { limit += PAGE; render(); });

/* ---------- Bearbeiten ---------- */
const form = $('#form');
const F = form.elements;

function dupHint() {
  const n = norm(F.nr.value);
  const open = n ? entries.filter(x => x.id !== editingId && norm(x.nr) === n && !x.returned).length : 0;
  const h = $('#dupHint');
  h.hidden = !open;
  h.textContent = open === 1
    ? 'Für diese Kundennummer ist bereits 1 weiteres Gerät ausgegeben (nicht zurück).'
    : `Für diese Kundennummer sind bereits ${open} weitere Geräte ausgegeben (nicht zurück).`;
}
function dueHint() {
  const h = $('#dueHint');
  const bad = F.due.value && F.date.value && F.due.value < F.date.value;
  h.hidden = !bad;
  h.textContent = 'Achtung: Die Frist liegt vor dem Übergabedatum.';
}

function openEdit(e) {
  editingId = e ? e.id : null;
  F.date.value = e ? e.date : today();
  F.recipient.value = e ? e.recipient : '';
  F.nr.value = e ? e.nr : (mode === 'nr' ? $('#q').value.trim() : '');
  F.cname.value = e ? e.name : '';
  F.apps.value = e ? e.apps : '';
  F.due.value = e ? e.due : '';
  F.returned.value = e ? e.returned : '';
  F.note.value = e ? e.note : '';
  $('#dlgTitle').textContent = e ? 'Übergabe' : 'Neue Übergabe';
  $('#delBtn').hidden = !e;
  $('#retBox').hidden = !e;
  const sl = $('#statusLine');
  sl.hidden = !e;
  if (e) { sl.className = `statusline ${status(e)}`; sl.textContent = statusText(e); }
  $('#meta').textContent = e
    ? `Angelegt: ${fmtTs(e.createdAt)} · Geändert: ${fmtTs(e.updatedAt)} · Zuletzt angesehen: ${fmtTs(e.accessedAt)}`
    : '';
  dupHint(); dueHint();
  if (e) markAccess(e);
  $('#editDlg').showModal();
  if (!e) F.nr.focus();
}

F.nr.addEventListener('input', dupHint);
F.due.addEventListener('input', dueHint);
F.date.addEventListener('input', dueHint);
document.querySelectorAll('.quick button').forEach(b => b.addEventListener('click', () => {
  const n = +b.dataset.add;
  F.due.value = n ? addDays(F.date.value || today(), n) : '';
  dueHint();
}));
$('#retToday').addEventListener('click', () => { F.returned.value = today(); });
$('#addBtn').addEventListener('click', () => openEdit(null));
$('#cancelBtn').addEventListener('click', () => $('#editDlg').close());
$('#editDlg').addEventListener('close', render);

const FIELDS = ['date', 'recipient', 'nr', 'name', 'apps', 'due', 'returned', 'note'];

form.addEventListener('submit', async ev => {
  ev.preventDefault();
  const now = Date.now();
  const data = {
    date: F.date.value, recipient: F.recipient.value.trim(), nr: F.nr.value.trim(),
    name: F.cname.value.trim(), apps: F.apps.value.trim(), due: F.due.value,
    returned: editingId ? F.returned.value : '', note: F.note.value.trim(),
  };
  if (!data.nr) { toast('Bitte Kundennummer eingeben'); F.nr.focus(); return; }
  if (!data.date) { toast('Bitte Übergabedatum eingeben'); F.date.focus(); return; }
  try {
    if (editingId) {
      const e = entries.find(x => x.id === editingId);
      const changed = FIELDS.some(k => (e[k] || '') !== data[k]);
      Object.assign(e, data);
      if (changed) e.updatedAt = now;
      e.accessedAt = now;
      await dbPut(e);
    } else {
      const e = { id: uid(), ...data, createdAt: now, updatedAt: now, accessedAt: now };
      await dbPut(e);
      entries.push(e);
    }
    $('#editDlg').close();
    toast('Gespeichert');
  } catch (err) {
    alert('Speichern fehlgeschlagen: ' + err.message);
  }
});

$('#delBtn').addEventListener('click', async () => {
  const e = entries.find(x => x.id === editingId);
  if (!e) return;
  if (!confirm(`Übergabe „${e.nr}${e.name ? ' – ' + e.name : ''}“ vom ${fmtDate(e.date)} wirklich löschen?`)) return;
  await dbDel(e.id);
  entries = entries.filter(x => x.id !== e.id);
  $('#editDlg').close();
  toast('Gelöscht');
});

/* ---------- Menü: Backup & Export ---------- */
$('#menuBtn').addEventListener('click', openMenu);
$('#backupHint').addEventListener('click', openMenu);
$('#menuClose').addEventListener('click', () => $('#menuDlg').close());
function openMenu() { storageInfo(); $('#menuDlg').showModal(); }

$('#exportBtn').addEventListener('click', () => {
  const data = { app: 'geraeteapp', version: 1, exportedAt: new Date().toISOString(), entries };
  download(JSON.stringify(data, null, 1), 'application/json', `geraete-backup-${today()}.json`);
  try { localStorage.setItem(BACKUP_KEY, String(Date.now())); } catch {}
  updateBackupHint();
  toast(`${entries.length} Übergaben exportiert`);
});

$('#csvBtn').addEventListener('click', () => {
  const head = ['Übergabe', 'Empfänger', 'Kundennummer', 'Kundenname', 'Applikationen', 'Rückgabe bis', 'Zurückgegeben am', 'Status', 'Notiz'];
  const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = entries.slice().sort(compare).map(e => [
    fmtDate(e.date), e.recipient, e.nr, e.name, e.apps, e.due ? fmtDate(e.due) : '',
    e.returned ? fmtDate(e.returned) : '', statusText(e), e.note,
  ].map(cell).join(';'));
  download('\uFEFF' + [head.map(cell).join(';'), ...rows].join('\r\n'), 'text/csv', `geraeteuebergaben-${today()}.csv`);
  toast('CSV exportiert');
});

let importMode = 'merge';
$('#impMerge').addEventListener('click', () => { importMode = 'merge'; $('#file').click(); });
$('#impReplace').addEventListener('click', () => { importMode = 'replace'; $('#file').click(); });

$('#file').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const arr = Array.isArray(data) ? data : data && data.entries;
    if (!Array.isArray(arr)) throw new Error('Datei ist kein gültiges Backup.');
    const now = Date.now();
    const ds = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
    const clean = arr.filter(x => x && x.nr != null && String(x.nr).trim() !== '').map(x => ({
      id: String(x.id || uid()),
      date: ds(x.date) || today(),
      recipient: String(x.recipient ?? ''),
      nr: String(x.nr).trim(),
      name: String(x.name ?? ''),
      apps: String(x.apps ?? ''),
      due: ds(x.due),
      returned: ds(x.returned),
      note: String(x.note ?? ''),
      createdAt: +x.createdAt || now,
      updatedAt: +x.updatedAt || +x.createdAt || now,
      accessedAt: +x.accessedAt || 0,
    }));

    if (importMode === 'replace') {
      if (!confirm(`Alle ${entries.length} vorhandenen Übergaben löschen und durch ${clean.length} aus der Datei ersetzen?`)) return;
      await dbBulk(clean, true);
      entries = clean;
      toast(`${clean.length} Übergaben geladen`);
    } else {
      const map = new Map(entries.map(e => [e.id, e]));
      const toPut = [];
      let added = 0, updated = 0;
      for (const x of clean) {
        const cur = map.get(x.id);
        if (!cur) { map.set(x.id, x); toPut.push(x); added++; }
        else if (touched(x) > touched(cur)) { map.set(x.id, x); toPut.push(x); updated++; }
      }
      await dbBulk(toPut, false);
      entries = [...map.values()];
      toast(`${added} neu, ${updated} aktualisiert`);
    }
    $('#menuDlg').close();
    render();
  } catch (err) {
    alert('Import fehlgeschlagen: ' + err.message);
  }
});

async function requestPersist() {
  if (!navigator.storage || !navigator.storage.persist) return null;
  try {
    let p = await navigator.storage.persisted();
    if (!p) p = await navigator.storage.persist();
    return p;
  } catch { return null; }
}
async function storageInfo() {
  const p = await requestPersist();
  $('#persistState').textContent = p === null
    ? 'Dauerhafter Speicher: wird von diesem Browser nicht unterstützt.'
    : p ? 'Dauerhafter Speicher: aktiv ✓ (Browser löscht die Daten nicht von selbst)'
        : 'Dauerhafter Speicher: noch nicht gewährt – App installieren und erneut öffnen.';
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const { usage } = await navigator.storage.estimate();
      $('#storageState').textContent = `Belegter Speicher: ca. ${(usage / 1024 / 1024).toFixed(1)} MB`;
    } catch {}
  }
}

/* ---------- Start ---------- */
// Status hängt vom heutigen Datum ab: beim Zurückkehren in die App und um Mitternacht neu zeichnen.
let lastDay = today();
function refreshIfNewDay() { if (today() !== lastDay) { lastDay = today(); render(); } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfNewDay(); });
setInterval(refreshIfNewDay, 60000);

(async () => {
  try { const s = localStorage.getItem('geraete.sort'); if (s) { sortBy = s; $('#sort').value = s; } } catch {}
  try {
    db = await openDB();
    entries = (await dbAll()) || [];
    render();
    requestPersist();
  } catch (err) {
    const empty = $('#empty');
    empty.hidden = false;
    empty.textContent = 'Datenbank konnte nicht geöffnet werden: ' + err.message;
  }
  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if ('serviceWorker' in navigator && secure) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
