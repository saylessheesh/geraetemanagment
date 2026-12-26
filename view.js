'use strict';
/* Öffentliche, schreibgeschützte Ansicht der Geräteübergaben (Deutsch / English). */

const DATA_URL = 'daten.json';
const PAGE = 150;
const SOON_DAYS = 3;
const $ = s => document.querySelector(s);

const T = {
  de: {
    title: 'Geräteübergaben', refresh: 'Aktualisieren', modeNr: 'Kd-Nr.', modeAll: 'Alles',
    phNr: 'Kundennummer filtern…', phAll: 'Nummer, Kunde, Empfänger, Apps…',
    fAll: 'Alle', fOver: 'Überfällig', fSoon: 'Bald fällig', fOpen: 'Offen', fRet: 'Zurück',
    sort: 'Sortierung', sortDue: 'Nach Dringlichkeit', sortHandover: 'Übergabedatum (neueste zuerst)', sortUpdated: 'Zuletzt geändert',
    close: 'Schließen', count: n => `${n} Übergaben`, countOf: (n, m) => `${n} von ${m} Übergaben`,
    stamp: d => `Stand: ${d}`, loading: 'Lade Daten …', empty: 'Keine Treffer.',
    noData: 'Es wurden noch keine Daten veröffentlicht.', loadErr: 'Daten konnten nicht geladen werden.',
    offline: 'Offline – angezeigt wird der zuletzt geladene Stand.', more: n => `Weitere anzeigen (${n})`,
    recipient: 'Empfänger', handover: 'Übergabe', dueBy: 'Rückgabe bis', returnedOn: 'Zurückgegeben am',
    nr: 'Kundennummer', name: 'Kundenname', apps: 'Applikationen', note: 'Notiz', appsShort: 'Apps',
    stReturned: d => `Zurückgegeben am ${d}`, stNoDue: 'Keine Frist', stOver: n => n === 1 ? '1 Tag überfällig' : `${n} Tage überfällig`,
    stToday: 'Heute fällig', stTomorrow: 'Morgen fällig', stIn: n => `Fällig in ${n} Tagen`, langBtn: 'EN',
    lock: 'Sperren (Passwort vergessen)', pwTitle: 'Passwort erforderlich',
    pwText: 'Diese Übersicht ist geschützt. Bitte gib das Passwort ein, das du erhalten hast.',
    pwLabel: 'Passwort', pwRemember: 'Auf diesem Gerät merken', pwUnlock: 'Entsperren', pwChecking: 'Prüfe …',
    pwWrong: 'Falsches Passwort.', pwChanged: 'Das Passwort wurde geändert. Bitte das neue eingeben.',
    locked: 'Gesperrt – tippe auf ⟳, um das Passwort einzugeben.', noCrypto: 'Dieser Browser unterstützt die Entschlüsselung nicht (nur über https möglich).',
  },
  en: {
    title: 'Device handovers', refresh: 'Refresh', modeNr: 'Cust. no.', modeAll: 'All',
    phNr: 'Filter by customer number…', phAll: 'Number, customer, recipient, apps…',
    fAll: 'All', fOver: 'Overdue', fSoon: 'Due soon', fOpen: 'Open', fRet: 'Returned',
    sort: 'Sort', sortDue: 'By urgency', sortHandover: 'Handover date (newest first)', sortUpdated: 'Recently changed',
    close: 'Close', count: n => `${n} handovers`, countOf: (n, m) => `${n} of ${m} handovers`,
    stamp: d => `Updated: ${d}`, loading: 'Loading data …', empty: 'No matches.',
    noData: 'No data has been published yet.', loadErr: 'Could not load the data.',
    offline: 'Offline – showing the last loaded data.', more: n => `Show more (${n})`,
    recipient: 'Recipient', handover: 'Handover', dueBy: 'Return by', returnedOn: 'Returned on',
    nr: 'Customer number', name: 'Customer name', apps: 'Applications', note: 'Note', appsShort: 'Apps',
    stReturned: d => `Returned on ${d}`, stNoDue: 'No deadline', stOver: n => n === 1 ? '1 day overdue' : `${n} days overdue`,
    stToday: 'Due today', stTomorrow: 'Due tomorrow', stIn: n => `Due in ${n} days`, langBtn: 'DE',
    lock: 'Lock (forget password)', pwTitle: 'Password required',
    pwText: 'This overview is protected. Please enter the password you were given.',
    pwLabel: 'Password', pwRemember: 'Remember on this device', pwUnlock: 'Unlock', pwChecking: 'Checking …',
    pwWrong: 'Wrong password.', pwChanged: 'The password has changed. Please enter the new one.',
    locked: 'Locked – tap ⟳ to enter the password.', noCrypto: 'This browser cannot decrypt the data (only possible over https).',
  },
};
const LOCALE = { de: 'de-DE', en: 'en-GB' };

let lang = pickLang();
let data = null;            // { publishedAt, fields, entries, apps }
let CAT = new Map();        // App-Katalog: id → { name, icon }
let mode = 'nr', filter = 'all', sortBy = 'due', query = '', limit = PAGE;
let loadState = 'loading';  // loading | ok | nodata | error | locked

function pickLang() {
  const p = new URLSearchParams(location.search).get('lang');
  if (p === 'de' || p === 'en') return p;
  try { const s = localStorage.getItem('geraete.view.lang'); if (s === 'de' || s === 'en') return s; } catch {}
  return (navigator.language || 'de').toLowerCase().startsWith('de') ? 'de' : 'en';
}
const t = k => T[lang][k];

/* ---------- Datum & Status ---------- */
const norm = v => String(v ?? '').toLowerCase().replace(/\s+/g, '');
function isoDate(d) { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }
function parseDate(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
const today = () => isoDate(new Date());
function fmtDate(s) { const d = parseDate(s); return d ? d.toLocaleDateString(LOCALE[lang], { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–'; }
function daysUntil(s) { const d = parseDate(s); return d ? Math.round((d - parseDate(today())) / 864e5) : null; }
const has = f => !data || (data.fields || []).includes(f);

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
  if (st === 'returned') return t('stReturned')(fmtDate(e.returned));
  if (st === 'nodue') return t('stNoDue');
  const d = daysUntil(e.due);
  if (st === 'overdue') return t('stOver')(-d);
  if (st === 'today') return t('stToday');
  return d === 1 ? t('stTomorrow') : t('stIn')(d);
}
const RANK = { overdue: 0, today: 1, soon: 2, open: 3, nodue: 4, returned: 5 };

function compare(a, b) {
  if (sortBy === 'updated') return (b.updatedAt || 0) - (a.updatedAt || 0);
  if (sortBy === 'handover') return (b.date || '').localeCompare(a.date || '');
  const ra = RANK[status(a)], rb = RANK[status(b)];
  if (ra !== rb) return ra - rb;
  if (ra <= 3) return a.due.localeCompare(b.due);
  if (ra === 4) return (b.date || '').localeCompare(a.date || '');
  return (b.returned || '').localeCompare(a.returned || '');
}
function matchesFilter(e) {
  const st = status(e);
  if (filter === 'overdue') return st === 'overdue';
  if (filter === 'soon') return st === 'today' || st === 'soon';
  if (filter === 'open') return st !== 'returned';
  if (filter === 'returned') return st === 'returned';
  return true;
}
function matchesQuery(e, q) {
  if (!q) return true;
  if (mode === 'nr') return norm(e.nr).startsWith(q);
  return [e.nr, e.name, e.recipient, ...AppIcons.names(e, CAT)].some(v => norm(v).includes(q));
}

/* ---------- Darstellung ---------- */
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function card(e) {
  const li = el('li', `card ${status(e)}`);
  li.dataset.id = e.id;
  const top = el('div', 'top');
  top.append(el('span', 'nr', e.nr || ''), el('span', 'name', e.name || (has('name') ? '—' : '')), el('span', 'badge', statusText(e)));
  li.append(top);
  if (has('recipient')) {
    const r = el('div', 'row');
    r.append(el('span', null, t('recipient') + ':'), el('strong', null, e.recipient || '—'));
    li.append(r);
  }
  if (has('date') || has('due')) {
    const r = el('div', 'row');
    if (has('date')) r.append(el('span', null, t('handover') + ':'), el('strong', null, fmtDate(e.date)));
    if (has('due')) r.append(el('span', null, (has('date') ? '· ' : '') + t('dueBy') + ':'), el('strong', null, e.due ? fmtDate(e.due) : '—'));
    li.append(r);
  }
  if (has('apps')) {
    const chips = AppIcons.chips(e, CAT);
    if (chips.childElementCount) li.append(chips);
  }
  return li;
}

function updateCounts(list) {
  const c = { all: list.length, over: 0, soon: 0, open: 0, ret: 0 };
  for (const e of list) {
    const st = status(e);
    if (st === 'returned') c.ret++; else c.open++;
    if (st === 'overdue') c.over++;
    if (st === 'today' || st === 'soon') c.soon++;
  }
  $('#cAll').textContent = c.all; $('#cOver').textContent = c.over; $('#cSoon').textContent = c.soon;
  $('#cOpen').textContent = c.open; $('#cRet').textContent = c.ret;
  // Filter ohne Inhalt ausblenden, wenn Felder nicht veröffentlicht sind
  document.querySelector('[data-filter="returned"]').hidden = !has('returned') && !c.ret;
}

function render() {
  const all = data ? data.entries : [];
  const q = norm(query);
  const l = all.filter(e => matchesFilter(e) && matchesQuery(e, q)).sort(compare);
  const frag = document.createDocumentFragment();
  l.slice(0, limit).forEach(e => frag.append(card(e)));
  $('#list').replaceChildren(frag);

  const more = $('#more');
  more.hidden = l.length <= limit;
  more.textContent = t('more')(Math.max(0, l.length - limit));

  $('#count').textContent = (q || filter !== 'all') ? t('countOf')(l.length, all.length) : t('count')(all.length);
  $('#stamp').textContent = data && data.publishedAt
    ? '· ' + t('stamp')(new Date(data.publishedAt).toLocaleString(LOCALE[lang], { dateStyle: 'medium', timeStyle: 'short' }))
    : '';

  const empty = $('#empty');
  const msg = { loading: t('loading'), nodata: t('noData'), error: t('loadErr'), locked: t('locked') }[loadState];
  empty.hidden = l.length > 0;
  empty.textContent = msg && !all.length ? msg : t('empty');

  updateCounts(all);
  $('#banner').hidden = navigator.onLine !== false;
  $('#banner').textContent = t('offline');
}

function applyLang() {
  document.documentElement.lang = lang;
  document.title = t('title');
  document.querySelectorAll('[data-i18n]').forEach(n => { n.textContent = t(n.dataset.i18n); });
  document.querySelectorAll('[data-i18n-label]').forEach(n => {
    n.setAttribute('aria-label', t(n.dataset.i18nLabel)); n.title = t(n.dataset.i18nLabel);
  });
  $('#langBtn').textContent = t('langBtn');
  $('#pwLang').textContent = t('langBtn');
  $('#langBtn').setAttribute('aria-label', lang === 'de' ? 'Switch to English' : 'Auf Deutsch umschalten');
  $('#q').placeholder = mode === 'nr' ? t('phNr') : t('phAll');
  render();
}

/* ---------- Detailansicht ---------- */
function openDetail(e) {
  $('#dTitle').textContent = [e.nr, e.name].filter(Boolean).join(' – ');
  const s = $('#dStatus');
  s.className = `statusline ${status(e)}`;
  s.textContent = statusText(e);
  const dl = $('#dList');
  dl.replaceChildren();
  const rows = [
    ['nr', e.nr], ['name', e.name], ['recipient', e.recipient],
    ['handover', e.date ? fmtDate(e.date) : '', 'date'], ['dueBy', e.due ? fmtDate(e.due) : '', 'due'],
    ['returnedOn', e.returned ? fmtDate(e.returned) : '', 'returned'], ['apps', null], ['note', e.note],
  ];
  for (const [key, val, field] of rows) {
    if (!has(field || key)) continue;
    if (key === 'apps') {
      const dd = el('dd');
      const chips = AppIcons.chips(e, CAT);
      dd.append(chips.childElementCount ? chips : document.createTextNode('—'));
      dl.append(el('dt', null, t(key)), dd);
      continue;
    }
    dl.append(el('dt', null, t(key)), el('dd', null, val || '—'));
  }
  $('#detailDlg').showModal();
}

/* ---------- Daten laden & entschlüsseln ---------- */
const KEY_STORE = 'geraete.view.key';
let memKey = null;          // { salt, key }
let pending = null;         // verschlüsselte Daten, die auf das Passwort warten

function normalize(d) {
  d.entries = d.entries.filter(e => e && e.id).map(e => ({
    id: String(e.id), updatedAt: +e.updatedAt || 0,
    date: String(e.date || ''), recipient: String(e.recipient || ''), nr: String(e.nr || ''),
    name: String(e.name || ''), apps: String(e.apps || ''), due: String(e.due || ''),
    returned: String(e.returned || ''), note: String(e.note || ''),
    appIds: Array.isArray(e.appIds) ? e.appIds.map(String) : [],
  }));
  CAT = new Map(AppIcons.normalizeCatalog(d.apps).map(a => [a.id, a]));
  return d;
}
function savedKey() {
  try { return JSON.parse(localStorage.getItem(KEY_STORE) || 'null'); } catch { return null; }
}
function forgetKey() {
  memKey = null;
  try { localStorage.removeItem(KEY_STORE); } catch {}
}

// Versucht, mit einem gemerkten Schlüssel zu entschlüsseln. null = Passwort nötig.
async function tryKnownKey(payload) {
  const salt = payload.kdf.salt;
  let key = memKey && memKey.salt === salt ? memKey.key : null;
  let hadSaved = false;
  if (!key) {
    const s = savedKey();
    if (s && s.salt === salt) { hadSaved = true; try { key = await PubCrypto.importKey(s.key); } catch { key = null; } }
    else if (s) hadSaved = 'changed';
  }
  if (key) {
    try { const d = await PubCrypto.decrypt(payload, key); memKey = { salt, key }; return { data: d }; }
    catch { forgetKey(); return { data: null, changed: true }; }
  }
  return { data: null, changed: hadSaved === 'changed' || (memKey && memKey.salt !== salt) };
}

function askPassword(note) {
  const dlg = $('#pwDlg');
  $('#pwError').hidden = !note;
  $('#pwError').textContent = note || '';
  $('#pwInput').value = '';
  if (!dlg.open) dlg.showModal();
  $('#pwInput').focus();
}

async function load() {
  $('#refreshBtn').disabled = true;
  try {
    const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) { if (!data) loadState = 'nodata'; return; }
    if (!res.ok) throw new Error(res.status);
    let d = await res.json();
    const encrypted = PubCrypto.isEncrypted(d);
    $('#lockBtn').hidden = !encrypted;
    if (encrypted) {
      if (!window.crypto || !crypto.subtle) { loadState = 'error'; $('#empty').textContent = t('noCrypto'); return; }
      const r = await tryKnownKey(d);
      if (!r.data) {
        pending = d;
        data = null; loadState = 'locked';
        askPassword(r.changed ? t('pwChanged') : '');
        return;
      }
      d = r.data;
    }
    if (!d || !Array.isArray(d.entries)) throw new Error('format');
    data = normalize(d);
    loadState = 'ok';
  } catch {
    if (!data && loadState !== 'locked') loadState = 'error';
  } finally {
    $('#refreshBtn').disabled = false;
    render();
  }
}

$('#pwForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const pw = $('#pwInput').value;
  if (!pw || !pending) return;
  const btn = $('#pwSubmit');
  btn.disabled = true; btn.textContent = t('pwChecking');
  try {
    const key = await PubCrypto.deriveKey(pw, pending.kdf.salt, pending.kdf.iterations);
    let d;
    try { d = await PubCrypto.decrypt(pending, key); }
    catch { $('#pwError').hidden = false; $('#pwError').textContent = t('pwWrong'); $('#pwInput').select(); return; }
    memKey = { salt: pending.kdf.salt, key };
    if ($('#pwRemember').checked) {
      try { localStorage.setItem(KEY_STORE, JSON.stringify({ salt: pending.kdf.salt, key: await PubCrypto.exportKey(key) })); } catch {}
    }
    pending = null;
    data = normalize(d);
    loadState = 'ok';
    $('#pwDlg').close();
    render();
  } finally {
    btn.disabled = false; btn.textContent = t('pwUnlock');
  }
});
// Dialog lässt sich nicht wegdrücken, solange gesperrt (Esc wird ignoriert).
$('#pwDlg').addEventListener('cancel', ev => ev.preventDefault());
$('#lockBtn').addEventListener('click', () => {
  forgetKey(); data = null; loadState = 'locked'; render(); load();
});

/* ---------- Ereignisse ---------- */
$('#list').addEventListener('click', ev => {
  const li = ev.target.closest('.card');
  const e = li && data && data.entries.find(x => x.id === li.dataset.id);
  if (e) openDetail(e);
});
$('#dClose').addEventListener('click', () => $('#detailDlg').close());
$('#detailDlg').addEventListener('click', ev => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });

let searchTimer;
$('#q').addEventListener('input', ev => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { query = ev.target.value; limit = PAGE; render(); }, 60);
});
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
  mode = b.dataset.mode;
  document.querySelectorAll('.seg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  $('#q').placeholder = mode === 'nr' ? t('phNr') : t('phAll');
  limit = PAGE; render(); $('#q').focus();
}));
document.querySelectorAll('.chips button').forEach(b => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  document.querySelectorAll('.chips button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  limit = PAGE; render();
}));
$('#sort').addEventListener('change', ev => { sortBy = ev.target.value; render(); });
$('#more').addEventListener('click', () => { limit += PAGE; render(); });
$('#refreshBtn').addEventListener('click', load);
function toggleLang() {
  lang = lang === 'de' ? 'en' : 'de';
  try { localStorage.setItem('geraete.view.lang', lang); } catch {}
  applyLang();
  if (!$('#pwError').hidden && pending) $('#pwError').hidden = true;   // alte Meldung war in der anderen Sprache
}
$('#langBtn').addEventListener('click', toggleLang);
$('#pwLang').addEventListener('click', toggleLang);
window.addEventListener('online', load);
window.addEventListener('offline', render);

// Beim Zurückkehren und alle 5 Minuten neu laden; Status um Mitternacht neu berechnen.
let lastDay = today();
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
setInterval(() => { if (!document.hidden) load(); }, 5 * 60 * 1000);
setInterval(() => { if (today() !== lastDay) { lastDay = today(); render(); } }, 60000);

applyLang();
load();
const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
if ('serviceWorker' in navigator && secure) navigator.serviceWorker.register('sw.js').catch(() => {});
