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
    const r = indexedDB.open('geraeteapp', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('entries')) d.createObjectStore('entries', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('apps')) d.createObjectStore('apps', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function run(m, fn, store = 'entries') {
  return new Promise((res, rej) => {
    const t = db.transaction(store, m);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => res(r ? r.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Transaktion abgebrochen'));
  });
}
const dbAll = () => run('readonly', s => s.getAll());
const dbPut = e => run('readwrite', s => { s.put(e); });
const dbDel = id => run('readwrite', s => { s.delete(id); });
const dbBulk = (arr, replace) => run('readwrite', s => { if (replace) s.clear(); arr.forEach(e => s.put(e)); });
const catAll = () => run('readonly', s => s.getAll(), 'apps');
const catPut = a => run('readwrite', s => { s.put(a); }, 'apps');
const catDel = id => run('readwrite', s => { s.delete(id); }, 'apps');
const catBulk = (arr, replace) => run('readwrite', s => { if (replace) s.clear(); arr.forEach(a => s.put(a)); }, 'apps');

/* App-Katalog im Speicher */
let catalog = [];
let CAT = new Map();
function setCatalog(list) { catalog = list; CAT = new Map(catalog.map(a => [a.id, a])); }
function appUsage() {
  const u = new Map();
  for (const e of entries) for (const id of e.appIds || []) u.set(id, (u.get(id) || 0) + 1);
  return u;
}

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
  return [e.nr, e.name, e.recipient, ...AppIcons.names(e, CAT)].some(v => norm(v).includes(q));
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

  if ((e.appIds && e.appIds.length) || e.apps) {
    const chips = AppIcons.chips(e, CAT);
    if (chips.childElementCount) li.append(chips);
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
  pickSel = new Set(e ? (e.appIds || []).filter(id => CAT.has(id)) : []);
  renderPicker();
  $('#freeApps').open = !!(e && e.apps);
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
    name: F.cname.value.trim(), apps: F.apps.value.trim(), appIds: [...pickSel], due: F.due.value,
    returned: editingId ? F.returned.value : '', note: F.note.value.trim(),
  };
  if (!data.nr) { toast('Bitte Kundennummer eingeben'); F.nr.focus(); return; }
  if (!data.date) { toast('Bitte Übergabedatum eingeben'); F.date.focus(); return; }
  try {
    if (editingId) {
      const e = entries.find(x => x.id === editingId);
      const changed = FIELDS.some(k => (e[k] || '') !== data[k]) ||
        JSON.stringify(e.appIds || []) !== JSON.stringify(data.appIds);
      Object.assign(e, data);
      if (changed) { e.updatedAt = now; markDirty(); }
      e.accessedAt = now;
      await dbPut(e);
    } else {
      const e = { id: uid(), ...data, createdAt: now, updatedAt: now, accessedAt: now };
      await dbPut(e);
      entries.push(e);
      markDirty();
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
  markDirty();
  $('#editDlg').close();
  toast('Gelöscht');
});

/* ---------- Menü: Backup & Export ---------- */
$('#menuBtn').addEventListener('click', openMenu);
$('#backupHint').addEventListener('click', openMenu);
$('#menuClose').addEventListener('click', () => $('#menuDlg').close());
function openMenu() { storageInfo(); updatePubState(); $('#menuDlg').showModal(); }

$('#exportBtn').addEventListener('click', () => {
  const data = { app: 'geraeteapp', version: 2, exportedAt: new Date().toISOString(), entries, apps: catalog };
  download(JSON.stringify(data, null, 1), 'application/json', `geraete-backup-${today()}.json`);
  try { localStorage.setItem(BACKUP_KEY, String(Date.now())); } catch {}
  updateBackupHint();
  toast(`${entries.length} Übergaben exportiert`);
});

$('#csvBtn').addEventListener('click', () => {
  const head = ['Übergabe', 'Empfänger', 'Kundennummer', 'Kundenname', 'Applikationen', 'Rückgabe bis', 'Zurückgegeben am', 'Status', 'Notiz'];
  const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = entries.slice().sort(compare).map(e => [
    fmtDate(e.date), e.recipient, e.nr, e.name, AppIcons.names(e, CAT).join(', '), e.due ? fmtDate(e.due) : '',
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
    const clean = normalizeAll(arr);
    const cat = AppIcons.normalizeCatalog(data && data.apps);

    if (importMode === 'replace') {
      if (!confirm(`Alle ${entries.length} vorhandenen Übergaben löschen und durch ${clean.length} aus der Datei ersetzen?`)) return;
      await dbBulk(clean, true);
      entries = clean;
      if (cat.length) { await catBulk(cat, true); setCatalog(cat); }
      markDirty();
      toast(`${clean.length} Übergaben geladen`);
    } else {
      await mergeCatalog(cat);
      const { added, updated } = await mergeIn(clean);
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

/* ---------- Import-Hilfen (Backup und veröffentlichter Stand) ---------- */
function normalizeAll(arr) {
  const now = Date.now();
  const ds = v => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return arr.filter(x => x && x.nr != null && String(x.nr).trim() !== '').map(x => ({
    id: String(x.id || uid()),
    date: ds(x.date) || today(),
    recipient: String(x.recipient ?? ''),
    nr: String(x.nr).trim(),
    name: String(x.name ?? ''),
    apps: String(x.apps ?? ''),
    appIds: Array.isArray(x.appIds) ? x.appIds.map(String) : [],
    due: ds(x.due),
    returned: ds(x.returned),
    note: String(x.note ?? ''),
    createdAt: +x.createdAt || +x.updatedAt || now,
    updatedAt: +x.updatedAt || +x.createdAt || now,
    accessedAt: +x.accessedAt || 0,
  }));
}

// Pro id gewinnt der neuere Stand. Gibt die Anzahl neuer und aktualisierter Einträge zurück.
async function mergeIn(clean) {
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
  if (toPut.length) markDirty();
  return { added, updated };
}

/* ---------- Veröffentlichen über GitHub ---------- */
const GH_KEY = 'geraete.github';
const PUB_FIELDS = ['date', 'recipient', 'nr', 'name', 'apps', 'due', 'returned', 'note'];
const GH_DEFAULTS = {
  owner: '', repo: '', branch: 'main', path: 'daten.json', token: '',
  fields: { date: true, recipient: true, nr: true, name: true, apps: true, due: true, returned: true, note: false },
  incReturned: true,
  viewPassword: '', viewSalt: '',
};

function ghLoad() {
  try {
    const s = JSON.parse(localStorage.getItem(GH_KEY) || '{}');
    return { ...GH_DEFAULTS, ...s, fields: { ...GH_DEFAULTS.fields, ...(s.fields || {}) } };
  } catch { return { ...GH_DEFAULTS, fields: { ...GH_DEFAULTS.fields } }; }
}
function ghSave(cfg) { try { localStorage.setItem(GH_KEY, JSON.stringify(cfg)); } catch {} }
const ghReady = c => c.owner && c.repo && c.token;

function markDirty() { try { localStorage.setItem('geraete.dirty', '1'); } catch {} updatePubDot(); }
function isDirty() { try { return localStorage.getItem('geraete.dirty') === '1'; } catch { return false; } }
function updatePubDot() { $('#pubDot').hidden = !isDirty(); }

function updatePubState() {
  const c = ghLoad();
  let lp = 0;
  try { lp = +localStorage.getItem('geraete.lastPublished') || 0; } catch {}
  const s = $('#pubState');
  if (!ghReady(c)) { s.textContent = 'Noch nicht eingerichtet – tippe auf „Einstellungen für GitHub…“.'; return; }
  s.textContent = `Ziel: ${c.owner}/${c.repo} → ${c.path} (${c.viewPassword ? 'mit Passwort verschlüsselt' : 'ohne Passwort, für alle lesbar'}). ` +
    (lp ? `Zuletzt veröffentlicht: ${fmtTs(lp)}. ` : 'Noch nie veröffentlicht. ') +
    (isDirty() ? 'Es gibt unveröffentlichte Änderungen.' : 'Alles veröffentlicht.');
}

function ghUrl(c) {
  const path = c.path.split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/contents/${path}`;
}
function ghHeaders(c, accept = 'application/vnd.github+json') {
  return { Authorization: `Bearer ${c.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
}
async function ghError(res) {
  let msg = '';
  try { msg = (await res.json()).message || ''; } catch {}
  const hints = {
    401: 'Token ungültig oder abgelaufen.',
    403: 'Keine Berechtigung – hat der Token „Contents: Read and write“ für dieses Repository?',
    404: 'Repository, Branch oder Datei nicht gefunden – oder der Token hat keinen Zugriff auf dieses Repository.',
    409: 'Konflikt beim Schreiben – bitte nochmal versuchen.',
    422: 'GitHub hat die Anfrage abgelehnt (z. B. falscher Branch-Name).',
  };
  return new Error(`${hints[res.status] || 'Fehler ' + res.status + '.'}${msg ? ' (' + msg + ')' : ''}`);
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function buildPublic(c) {
  const fields = PUB_FIELDS.filter(f => c.fields[f]);
  const list = entries.filter(e => c.incReturned || !e.returned).map(e => {
    const o = { id: e.id, updatedAt: e.updatedAt };
    fields.forEach(f => { o[f] = e[f] || ''; });
    if (c.fields.apps) o.appIds = (e.appIds || []).filter(id => CAT.has(id));
    return o;
  });
  const used = new Set(list.flatMap(o => o.appIds || []));
  const apps = catalog.filter(a => used.has(a.id)).map(a => ({ id: a.id, name: a.name, icon: a.icon, updatedAt: a.updatedAt }));
  return { app: 'geraeteapp', kind: 'public', version: 2, publishedAt: new Date().toISOString(), fields, apps, entries: list };
}

async function ghGetSha(c) {
  const res = await fetch(`${ghUrl(c)}?ref=${encodeURIComponent(c.branch)}&t=${Date.now()}`, { headers: ghHeaders(c), cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw await ghError(res);
  return (await res.json()).sha || null;
}

// Schlüssel aus dem Ansichts-Passwort ableiten (dauert ca. 1 Sekunde, daher zwischengespeichert).
let keyCache = { id: '', key: null };
async function viewKey(c) {
  const id = c.viewPassword + '|' + c.viewSalt;
  if (keyCache.id !== id) keyCache = { id, key: await PubCrypto.deriveKey(c.viewPassword, c.viewSalt) };
  return keyCache.key;
}

let publishing = false;
async function publish() {
  const c = ghLoad();
  if (!ghReady(c)) { openGhSettings(); toast('Bitte zuerst GitHub einrichten'); return; }
  if (!navigator.onLine) { toast('Keine Internetverbindung'); return; }
  if (publishing) return;
  publishing = true;
  $('#pubBtn').disabled = $('#pubNow').disabled = true;
  toast('Veröffentliche …');
  try {
    const data = buildPublic(c);
    const payload = c.viewPassword ? await PubCrypto.encrypt(data, await viewKey(c), c.viewSalt) : data;
    const content = utf8ToBase64(JSON.stringify(payload));
    for (let attempt = 0; attempt < 2; attempt++) {
      const sha = await ghGetSha(c);
      const message = c.viewPassword ? 'Daten aktualisiert (verschlüsselt)' : `Daten aktualisiert (${data.entries.length} Einträge)`;
      const body = { message, content, branch: c.branch };
      if (sha) body.sha = sha;
      const res = await fetch(ghUrl(c), {
        method: 'PUT', headers: { ...ghHeaders(c), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (res.ok) {
        try {
          localStorage.setItem('geraete.lastPublished', String(Date.now()));
          localStorage.removeItem('geraete.dirty');
        } catch {}
        updatePubDot(); updatePubState();
        toast(`${data.entries.length} Einträge veröffentlicht – in 1–2 Min. sichtbar`);
        return;
      }
      if ((res.status === 409 || res.status === 422) && attempt === 0) continue;   // sha veraltet: einmal neu versuchen
      throw await ghError(res);
    }
  } catch (err) {
    alert('Veröffentlichen fehlgeschlagen: ' + (err.message || err));
  } finally {
    publishing = false;
    $('#pubBtn').disabled = $('#pubNow').disabled = false;
  }
}

async function pullPublished() {
  const c = ghLoad();
  if (!ghReady(c)) { openGhSettings(); return; }
  try {
    const res = await fetch(`${ghUrl(c)}?ref=${encodeURIComponent(c.branch)}&t=${Date.now()}`,
      { headers: ghHeaders(c, 'application/vnd.github.raw+json'), cache: 'no-store' });
    if (res.status === 404) { alert('Es wurde noch nichts veröffentlicht.'); return; }
    if (!res.ok) throw await ghError(res);
    let data = await res.json();
    if (PubCrypto.isEncrypted(data)) {
      if (!c.viewPassword) throw new Error('Die veröffentlichten Daten sind verschlüsselt – bitte zuerst das Passwort in den Einstellungen eintragen.');
      const key = await PubCrypto.deriveKey(c.viewPassword, data.kdf.salt, data.kdf.iterations);
      try { data = await PubCrypto.decrypt(data, key); }
      catch { throw new Error('Das eingetragene Passwort passt nicht zu den veröffentlichten Daten.'); }
    }
    if (!data || !Array.isArray(data.entries)) throw new Error('Unerwartetes Dateiformat.');
    const missing = PUB_FIELDS.filter(f => !(data.fields || []).includes(f));
    const msg = `${data.entries.length} veröffentlichte Einträge mit den vorhandenen zusammenführen?` +
      (missing.length ? `\n\nHinweis: Nicht veröffentlichte Felder (${missing.join(', ')}) sind darin nicht enthalten.` : '');
    if (!confirm(msg)) return;
    await mergeCatalog(AppIcons.normalizeCatalog(data.apps));
    const { added, updated } = await mergeIn(normalizeAll(data.entries));
    $('#menuDlg').close();
    render();
    toast(`${added} neu, ${updated} aktualisiert`);
  } catch (err) {
    alert('Laden fehlgeschlagen: ' + (err.message || err));
  }
}

/* Einstellungen-Dialog */
const G = $('#ghForm').elements;
function openGhSettings() {
  const c = ghLoad();
  G.owner.value = c.owner; G.repo.value = c.repo; G.branch.value = c.branch; G.path.value = c.path; G.token.value = c.token;
  PUB_FIELDS.forEach(f => { G['f_' + f].checked = !!c.fields[f]; });
  G.incReturned.checked = !!c.incReturned;
  G.viewPassword.value = c.viewPassword || '';
  G.viewPassword.classList.add('masked'); $('#vpToggle').textContent = 'Zeigen';
  G.token.classList.add('masked'); $('#tokToggle').textContent = 'Zeigen';
  $('#ghTestState').textContent = '';
  $('#ghDlg').showModal();
}
function readGhForm() {
  const fields = {};
  PUB_FIELDS.forEach(f => { fields[f] = G['f_' + f].checked; });
  return {
    owner: G.owner.value.trim(), repo: G.repo.value.trim(),
    branch: G.branch.value.trim() || 'main',
    path: G.path.value.trim().replace(/^\/+/, '') || 'daten.json',
    token: G.token.value.trim(), fields, incReturned: G.incReturned.checked,
    viewPassword: G.viewPassword.value,
  };
}
$('#tokToggle').addEventListener('click', () => {
  const show = G.token.classList.toggle('masked') === false;
  $('#tokToggle').textContent = show ? 'Verbergen' : 'Zeigen';
});
$('#ghCancel').addEventListener('click', () => $('#ghDlg').close());
$('#vpToggle').addEventListener('click', () => {
  const show = G.viewPassword.classList.toggle('masked') === false;
  $('#vpToggle').textContent = show ? 'Verbergen' : 'Zeigen';
});
$('#ghForm').addEventListener('submit', ev => {
  ev.preventDefault();
  const old = ghLoad();
  const c = readGhForm();
  if (c.viewPassword && c.viewPassword.length < 12 &&
      !confirm('Das Passwort ist kürzer als 12 Zeichen und damit leichter zu erraten. Trotzdem verwenden?')) return;
  // Neues Passwort → neues Salt; ohne Passwort kein Salt.
  c.viewSalt = !c.viewPassword ? '' : (c.viewPassword === old.viewPassword && old.viewSalt ? old.viewSalt : PubCrypto.randomB64(16));
  ghSave(c);
  const changed = JSON.stringify([c.fields, c.incReturned, c.viewPassword]) !== JSON.stringify([old.fields, old.incReturned, old.viewPassword]);
  if (changed) markDirty();
  $('#ghDlg').close();
  updatePubState();
  toast('Einstellungen gespeichert');
});
$('#ghTest').addEventListener('click', async () => {
  const c = readGhForm();
  const s = $('#ghTestState');
  if (!ghReady(c)) { s.textContent = 'Bitte Benutzername, Repository und Token ausfüllen.'; return; }
  s.textContent = 'Teste …';
  try {
    const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`,
      { headers: ghHeaders(c), cache: 'no-store' });
    if (!res.ok) throw await ghError(res);
    const repo = await res.json();
    const canWrite = repo.permissions ? repo.permissions.push : true;
    s.textContent = canWrite
      ? `✓ Verbunden mit ${repo.full_name}${repo.private ? ' (privat – GitHub Pages braucht im kostenlosen Plan ein öffentliches Repository)' : ''}.`
      : '✗ Repository gefunden, aber der Token darf nicht schreiben.';
  } catch (err) {
    s.textContent = '✗ ' + (err.message || err);
  }
});

$('#pubBtn').addEventListener('click', publish);
$('#pubNow').addEventListener('click', publish);
$('#pullBtn').addEventListener('click', pullPublished);
$('#ghSettingsBtn').addEventListener('click', openGhSettings);

/* ---------- App-Katalog ---------- */
async function mergeCatalog(clean) {
  const put = [];
  for (const a of clean) {
    const cur = CAT.get(a.id);
    if (!cur || (a.updatedAt || 0) > (cur.updatedAt || 0)) put.push(a);
  }
  if (!put.length) return 0;
  await catBulk(put, false);
  const map = new Map(CAT);
  put.forEach(a => map.set(a.id, a));
  setCatalog([...map.values()]);
  return put.length;
}

// Auswahl im Eintrag-Dialog
let pickSel = new Set();
function sortedCatalog() {
  const u = appUsage();
  return catalog.slice().sort((a, b) => (u.get(b.id) || 0) - (u.get(a.id) || 0) || a.name.localeCompare(b.name, 'de'));
}
function renderPicker() {
  const box = $('#appPicker');
  box.replaceChildren();
  if (!catalog.length) box.append(el('p', 'meta pickhint', 'Noch keine Apps gespeichert. Lege häufig genutzte Apps einmal an – danach wählst du sie hier einfach per Tipp aus.'));
  for (const a of sortedCatalog()) {
    const b = AppIcons.chip(a, 'button');
    b.type = 'button';
    b.dataset.id = a.id;
    b.setAttribute('aria-pressed', String(pickSel.has(a.id)));
    box.append(b);
  }
  const add = el('button', 'appchip addchip', '+ Neue App');
  add.type = 'button';
  add.dataset.act = 'new';
  box.append(add);
}
$('#appPicker').addEventListener('click', ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.dataset.act === 'new') { openAppEdit(null, id => { pickSel.add(id); renderPicker(); }); return; }
  const id = b.dataset.id;
  if (pickSel.has(id)) pickSel.delete(id); else pickSel.add(id);
  b.setAttribute('aria-pressed', String(pickSel.has(id)));
});

// Verwaltung
function renderAppsList() {
  const ul = $('#appsList');
  ul.replaceChildren();
  const u = appUsage();
  if (!catalog.length) { ul.append(el('li', 'meta', 'Noch keine Apps angelegt.')); return; }
  for (const a of sortedCatalog()) {
    const li = el('li', 'approw');
    li.dataset.id = a.id;
    const n = u.get(a.id) || 0;
    const txt = el('div', 'apptxt');
    txt.append(el('strong', null, a.name), el('span', 'meta', n === 1 ? '1 Übergabe' : `${n} Übergaben`));
    const ed = el('button', 'iconbtn', '✎'); ed.type = 'button'; ed.dataset.act = 'edit'; ed.setAttribute('aria-label', `${a.name} bearbeiten`); ed.title = 'Bearbeiten';
    const del = el('button', 'iconbtn danger', '✕'); del.type = 'button'; del.dataset.act = 'del'; del.setAttribute('aria-label', `${a.name} löschen`); del.title = 'Löschen';
    li.append(AppIcons.icon(a, 'appico big'), txt, ed, del);
    ul.append(li);
  }
}
function openAppsDlg() { renderAppsList(); $('#appsDlg').showModal(); }
$('#menuApps').addEventListener('click', openAppsDlg);
$('#manageAppsBtn').addEventListener('click', openAppsDlg);
$('#appsClose').addEventListener('click', () => $('#appsDlg').close());
$('#appsDlg').addEventListener('close', () => { if ($('#editDlg').open) renderPicker(); render(); });
$('#appNewBtn').addEventListener('click', () => openAppEdit(null, () => renderAppsList()));
$('#appsList').addEventListener('click', async ev => {
  const row = ev.target.closest('.approw');
  if (!row) return;
  const a = CAT.get(row.dataset.id);
  if (!a) return;
  const b = ev.target.closest('button[data-act]');
  if (!b || b.dataset.act === 'edit') { openAppEdit(a, () => renderAppsList()); return; }
  const n = appUsage().get(a.id) || 0;
  if (!confirm(`App „${a.name}“ löschen?` + (n ? `\n\nSie ist bei ${n} Übergabe(n) ausgewählt und wird dort entfernt.` : ''))) return;
  const now = Date.now();
  const changed = entries.filter(e => (e.appIds || []).includes(a.id));
  changed.forEach(e => { e.appIds = e.appIds.filter(id => id !== a.id); e.updatedAt = now; });
  await dbBulk(changed, false);
  await catDel(a.id);
  setCatalog(catalog.filter(x => x.id !== a.id));
  pickSel.delete(a.id);
  markDirty();
  renderAppsList();
  toast('App gelöscht');
});

// Bearbeiten / Anlegen einer App
let appEditing = null, appIcon = '', appOnSaved = null;
const AF = $('#appForm').elements;
function showIconPreview() {
  const p = $('#iconPreview');
  p.replaceChildren(AppIcons.icon({ name: AF.appname.value || '?', icon: appIcon }, 'appico huge'));
  $('#iconClear').hidden = !appIcon;
}
function openAppEdit(a, onSaved) {
  appEditing = a; appIcon = a ? a.icon : ''; appOnSaved = onSaved;
  AF.appname.value = a ? a.name : '';
  $('#appEditTitle').textContent = a ? 'App bearbeiten' : 'Neue App';
  $('#appErr').hidden = true;
  showIconPreview();
  $('#appEditDlg').showModal();
  AF.appname.focus();
}
AF.appname.addEventListener('input', () => { if (!appIcon) showIconPreview(); });
$('#iconPick').addEventListener('click', () => $('#iconFile').click());
$('#iconClear').addEventListener('click', () => { appIcon = ''; showIconPreview(); });
$('#iconFile').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try { appIcon = await fileToIcon(file); showIconPreview(); }
  catch (err) { $('#appErr').hidden = false; $('#appErr').textContent = err.message; }
});
$('#appCancel').addEventListener('click', () => $('#appEditDlg').close());
$('#appForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const name = AF.appname.value.trim();
  const err = $('#appErr');
  if (!name) { err.hidden = false; err.textContent = 'Bitte einen Namen eingeben.'; return; }
  const dup = catalog.find(x => x.name.toLowerCase() === name.toLowerCase() && (!appEditing || x.id !== appEditing.id));
  if (dup) { err.hidden = false; err.textContent = `„${dup.name}“ gibt es schon.`; return; }
  const a = { id: appEditing ? appEditing.id : uid(), name, icon: appIcon, updatedAt: Date.now() };
  await catPut(a);
  const map = new Map(CAT); map.set(a.id, a); setCatalog([...map.values()]);
  markDirty();
  $('#appEditDlg').close();
  if (appOnSaved) appOnSaved(a.id);
  toast('App gespeichert');
});

// Bild einlesen und auf 96×96 px verkleinern (Seitenverhältnis bleibt, transparenter Rand).
function fileToIcon(file) {
  return new Promise((res, rej) => {
    if (file.size > 15 * 1024 * 1024) { rej(new Error('Das Bild ist zu groß (max. 15 MB).')); return; }
    const fr = new FileReader();
    fr.onerror = () => rej(new Error('Die Datei konnte nicht gelesen werden.'));
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const S = 96;
        const c = document.createElement('canvas');
        c.width = c.height = S;
        const x = c.getContext('2d');
        const w = img.naturalWidth || S, h = img.naturalHeight || S;
        const k = Math.min(S / w, S / h);
        x.imageSmoothingQuality = 'high';
        x.drawImage(img, (S - w * k) / 2, (S - h * k) / 2, w * k, h * k);
        res(c.toDataURL('image/png'));
      };
      img.onerror = () => rej(new Error('Dieses Bildformat wird nicht unterstützt (PNG, JPG, WebP oder SVG verwenden).'));
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// Bisherigen Freitext in den Katalog übernehmen
$('#appImportFree').addEventListener('click', async () => {
  const split = t => String(t || '').split(/\s*\n\s*|\s*,\s*/).map(x => x.trim()).filter(Boolean);
  const byName = new Map(catalog.map(a => [a.name.toLowerCase(), a]));
  const found = new Map();
  for (const e of entries) for (const n of split(e.apps)) if (!found.has(n.toLowerCase())) found.set(n.toLowerCase(), n.slice(0, 60));
  if (!found.size) { alert('In den bisherigen Übergaben steht kein Freitext bei den Apps.'); return; }
  const fresh = [...found].filter(([k]) => !byName.has(k));
  if (!confirm(`${found.size} verschiedene Apps im Freitext gefunden, davon ${fresh.length} neu:\n\n${[...found.values()].join(', ')}\n\nIn den Katalog übernehmen und bei den Übergaben als Auswahl setzen? Icons kannst du danach ergänzen.`)) return;
  const now = Date.now();
  const added = fresh.map(([k, n]) => { const a = { id: uid(), name: n, icon: '', updatedAt: now }; byName.set(k, a); return a; });
  await catBulk(added, false);
  setCatalog([...catalog, ...added]);
  const changed = [];
  for (const e of entries) {
    const names = split(e.apps);
    if (!names.length) continue;
    const ids = new Set(e.appIds || []);
    names.forEach(n => ids.add(byName.get(n.toLowerCase()).id));
    e.appIds = [...ids]; e.apps = ''; e.updatedAt = now;
    changed.push(e);
  }
  await dbBulk(changed, false);
  markDirty();
  renderAppsList();
  render();
  toast(`${added.length} Apps angelegt, ${changed.length} Übergaben umgestellt`);
});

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
    setCatalog(AppIcons.normalizeCatalog((await catAll()) || []));
    render();
    updatePubDot();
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
