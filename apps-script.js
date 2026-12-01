// Google Apps Script backend for Chai pe Charcha
// New Google Sheet > Extensions > Apps Script > paste this file > save.
// Run setup() once from the editor (it creates the tabs, a push topic and the 7 PM check), then
// Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone. Paste the /exec URL into the app.
//
// Script properties (Project Settings > Script properties), optional:
//   ACCESS_KEY  a passphrase. When set, the app asks for it once per phone, so a stranger with the link
//               can't read or change anything.
//
// Tabs (created on first load; you can edit any of them by hand):
//   Members   who's in the group. Order = the starting tea rotation. Regular = "yes" for the everyday crowd.
//   Settings  place, check-in radius, default time, skip time, time zone, push topic.
//   Events    everything people do: coming, can't, here, propose a time, accept a time.
//   Days      one row per day: who bought tea (Status "met"), "done" (closed with no buyer recorded) or "skipped".
//             Closed = "yes" once someone taps "We're done for today"; the app then shows the next day.

const TABS = {
  Members: ['Name', 'Order', 'Regular', 'Active'],
  Settings: ['Key', 'Value', 'About'],
  Events: ['At', 'Date', 'Name', 'Type', 'Value', 'Source', 'Note'],
  Days: ['Date', 'Status', 'Meet Time', 'Buyer', 'Turn Of', 'Amount', 'Present', 'Recorded By', 'Recorded At', 'Closed'],
};

// Members are typed into the Members tab (Name, Order, Regular yes/no, Active yes/no); none are kept in code.
const SEED_MEMBERS = [];

const SEED_SETTINGS = [
  ['Place Name', 'Desi Bites', 'Where you meet'],
  ['Lat', '38.88707', 'Restaurant latitude (the app can set this from your phone)'],
  ['Lng', '-94.68498', 'Restaurant longitude'],
  ['Radius Meters', '150', 'How close counts as "here" for auto check-in'],
  ['Default Time', '18:00', 'Meeting time when nobody proposes another'],
  ['Skip After', '19:00', 'If nobody responded by this time, the day is marked skipped'],
  ['Day Ends', '19:30', 'After this time the app moves on to the next day'],
  ['Auto From', '15:00', 'Auto check-in only counts after this time...'],
  ['Auto Until', '22:00', '...and before this time'],
  ['Time Zone', 'America/Chicago', 'Used for "today" and the skip time'],
  ['Push Topic', '', 'ntfy.sh topic for push notifications (setup() fills it)'],
];

const TYPES = ['coming', 'cant', 'here', 'propose', 'accept', 'undo'];

// ---------- web app ----------

function doGet(e) {
  const p = e.parameter || {};
  // A plain GET check-in, for phone automations (iPhone Shortcuts "Arrive", Android Tasker/MacroDroid)
  if (p.action === 'checkin') {
    return respond(p, () => withLock(() => addEvent({ name: p.name, type: 'here', source: 'automation' })));
  }
  return respond(p, (q) => {
    switch (q.action) {
      case 'getData': return getData(q);
      case 'ping': return { success: true };
      default: return { success: false, error: 'Unknown action' };
    }
  });
}

// Writes come as POST with a JSON text body (text/plain, so the browser sends no CORS preflight)
function doPost(e) {
  let body = {};
  try { body = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (err) { /* handled below */ }
  return respond(body, (p) => {
    switch (p.action) {
      case 'event': return withLock(() => addEvent(p));
      case 'buy': return withLock(() => recordBuy(p));
      case 'setPlace': return withLock(() => setPlace(p));
      case 'done': return withLock(() => closeToday(p));
      case 'saveDay': return withLock(() => saveDay(p));
      case 'mark': return withLock(() => markPerson(p));
      default: return { success: false, error: 'Unknown action' };
    }
  });
}

function respond(p, fn) {
  let out;
  try {
    const key = PropertiesService.getScriptProperties().getProperty('ACCESS_KEY');
    if (key && String(p.key || '') !== key) out = { success: false, error: 'locked' };
    else out = fn(p);
  } catch (err) {
    out = { success: false, error: String(err && err.message || err) };
  }
  const json = JSON.stringify(out);
  if (p.callback && /^[\w.]+$/.test(p.callback)) {
    return ContentService.createTextOutput(p.callback + '(' + json + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---------- sheet helpers ----------

const MIGRATED = {};
function sheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    const h = TABS[name];
    sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), h.length).setNumberFormat('@'); // keep dates and times as text
    if (name === 'Members' && SEED_MEMBERS.length) sh.getRange(2, 1, SEED_MEMBERS.length, 4).setValues(SEED_MEMBERS);
    if (name === 'Settings') sh.getRange(2, 1, SEED_SETTINGS.length, 3).setValues(SEED_SETTINGS);
  } else if (!MIGRATED[name]) {
    // Older sheets: add any header this version introduced
    const h = TABS[name];
    const have = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String);
    if (have.length < h.length || h.some((k, i) => have[i] !== k)) {
      sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold');
      sh.getRange(1, 1, sh.getMaxRows(), h.length).setNumberFormat('@');
    }
    MIGRATED[name] = true;
    if (name === 'Settings') {
      const keys = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map((x) => String(x[0]).trim()) : [];
      SEED_SETTINGS.filter((x) => keys.indexOf(x[0]) < 0).forEach((x) => {
        const n = sh.getLastRow() + 1;
        sh.getRange(n, 1, 1, 3).setNumberFormat('@').setValues([x]);
      });
    }
  }
  return sh;
}

function rows(name) {
  const sh = sheet(name);
  const h = TABS[name];
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = settings()['Time Zone'] || 'America/Chicago';
  return sh.getRange(2, 1, last - 1, h.length).getValues().map((r) => {
    const o = {};
    h.forEach((k, i) => { o[k] = text(r[i], k, tz); });
    return o;
  });
}

// Sheets turns typed dates and times into Date objects; bring them back to plain text
function text(v, col, tz) {
  if (v instanceof Date) {
    if (/Time$/.test(col)) return Utilities.formatDate(v, tz, 'HH:mm');
    if (col === 'Date') return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
    return v.toISOString();
  }
  return v === null || v === undefined ? '' : String(v).trim();
}

function append(name, obj) {
  const sh = sheet(name);
  const h = TABS[name];
  const row = h.map((k) => (obj[k] === undefined ? '' : String(obj[k])));
  const r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, h.length).setNumberFormat('@').setValues([row]);
}

let SETTINGS_CACHE = null;
function settings() {
  if (SETTINGS_CACHE) return SETTINGS_CACHE;
  const sh = sheet('Settings');
  const o = {};
  const last = sh.getLastRow();
  const vals = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
  const tzRow = vals.find((r) => String(r[0]).trim() === 'Time Zone');
  const tz = (tzRow && String(tzRow[1]).trim()) || 'America/Chicago';
  vals.forEach((r) => {
    if (!r[0]) return;
    o[String(r[0]).trim()] = r[1] instanceof Date ? Utilities.formatDate(r[1], tz, 'HH:mm') : String(r[1]).trim();
  });
  SETTINGS_CACHE = o;
  return o;
}

function setSetting(key, value) {
  const sh = sheet('Settings');
  const last = sh.getLastRow();
  const keys = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map((r) => String(r[0]).trim()) : [];
  const i = keys.indexOf(key);
  if (i >= 0) sh.getRange(i + 2, 2).setNumberFormat('@').setValue(String(value));
  else sh.getRange(sh.getLastRow() + 1, 1, 1, 3).setNumberFormat('@').setValues([[key, String(value), '']]);
  SETTINGS_CACHE = null;
}

// The calendar date where the group is
function calToday() {
  const tz = settings()['Time Zone'] || 'America/Chicago';
  return Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
}

function addDays(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The day the app is planning: tomorrow once today is closed ("We're done") or after Day Ends (7:30 PM)
function today() {
  const cal = calToday();
  if (nowHHMM() >= (settings()['Day Ends'] || '19:30')) return addDays(cal, 1);
  const row = rows('Days').find((d) => d.Date === cal);
  return row && /^yes$/i.test(row.Closed) ? addDays(cal, 1) : cal;
}

function nowHHMM() {
  const tz = settings()['Time Zone'] || 'America/Chicago';
  return Utilities.formatDate(new Date(), tz, 'HH:mm');
}

function memberNames() {
  return rows('Members').filter((m) => m.Name && !/^no$/i.test(m.Active)).map((m) => m.Name);
}

// ---------- reads ----------

function getData(p) {
  const s = settings();
  const since = Utilities.formatDate(new Date(Date.now() - 45 * 864e5), s['Time Zone'] || 'America/Chicago', 'yyyy-MM-dd');
  return {
    success: true,
    today: today(),
    calendarToday: calToday(),
    now: nowHHMM(),
    settings: s,
    members: rows('Members').filter((m) => m.Name && !/^no$/i.test(m.Active))
      .sort((a, b) => Number(a.Order || 99) - Number(b.Order || 99)),
    days: rows('Days'),
    events: rows('Events').filter((e) => e.Date >= since),
  };
}

// ---------- writes ----------

function addEvent(p) {
  const name = String(p.name || '').trim();
  const type = String(p.type || '');
  if (memberNames().indexOf(name) < 0) return { success: false, error: 'Unknown member: ' + name };
  if (TYPES.indexOf(type) < 0) return { success: false, error: 'Unknown event type' };
  const s = settings();
  const date = today();
  const value = String(p.value || '');
  if ((type === 'propose' || type === 'accept') && !/^\d{2}:\d{2}$/.test(value)) return { success: false, error: 'Time must be HH:MM' };
  const closed = rows('Days').some((d) => d.Date === date && d.Status === 'skipped');
  const evs = rows('Events').filter((e) => e.Date === date);

  if (type === 'here') {
    // Ignore repeat check-ins, and automatic ones outside the meeting window
    if (evs.some((e) => e.Name === name && e.Type === 'here')) return { success: true, duplicate: true };
    if (p.source && p.source !== 'tap') {
      const t = nowHHMM();
      if (t < (s['Auto From'] || '15:00') || t > (s['Auto Until'] || '22:00')) return { success: true, ignored: 'outside check-in hours' };
    }
  }
  append('Events', { At: new Date().toISOString(), Date: date, Name: name, Type: type, Value: value, Source: p.source || 'tap', Note: p.note || (p.by && p.by !== name ? 'by ' + p.by : '') });
  if (closed && type !== 'undo') reopenDay(date);

  const msg = {
    coming: `${name} is coming today`,
    cant: `${name} can't make it today`,
    here: `☕ ${name} is at ${s['Place Name'] || 'the place'}${p.source && p.source !== 'tap' ? ' (auto)' : ''}`,
    propose: `${name} proposes ${pretty(value)} today. Accept it or suggest another time`,
    accept: `${name} is fine with ${pretty(value)}`,
    undo: '',
  }[type];
  const byNote = p.by && p.by !== name && msg ? ` (marked by ${p.by})` : '';
  if (msg && !p.quiet) push(msg + byNote, type === 'propose' ? 'Time change' : 'Chai pe Charcha', type === 'propose' ? 'high' : 'default');
  return { success: true };
}

// One tap on the main screen: set a person's state for today (none / coming / bought / cant). Anyone can mark anyone.
function markPerson(p) {
  const name = String(p.name || '').trim();
  const state = String(p.state || '');
  if (memberNames().indexOf(name) < 0) return { success: false, error: 'Unknown member: ' + name };
  if (['none', 'coming', 'bought', 'cant'].indexOf(state) < 0) return { success: false, error: 'Unknown state' };
  const date = today();
  let cur = '';
  rows('Events').filter((e) => e.Date === date && e.Name === name).sort((a, b) => a.At.localeCompare(b.At)).forEach((e) => {
    if (e.Type === 'undo') cur = '';
    else if (['coming', 'cant', 'here'].indexOf(e.Type) >= 0 && !(cur === 'here' && e.Type === 'coming')) cur = e.Type;
  });
  const all = rows('Days');
  const i = all.findIndex((d) => d.Date === date);
  if (state !== 'bought' && i >= 0 && all[i].Status === 'met' && all[i].Buyer === name) {
    const sh = sheet('Days');
    if (/^yes$/i.test(all[i].Closed)) {
      const row = Object.assign({}, all[i], { Status: 'done', Buyer: '', 'Turn Of': '', Amount: '' });
      sh.getRange(i + 2, 1, 1, TABS.Days.length).setNumberFormat('@').setValues([TABS.Days.map((k) => String(row[k] || ''))]);
    } else sh.deleteRow(i + 2);
  }
  const by = p.by || '';
  if (state === 'none') return cur ? addEvent({ name, type: 'undo', by }) : { success: true };
  if (state === 'cant') return cur === 'cant' ? { success: true } : addEvent({ name, type: 'cant', by });
  if (cur !== 'coming' && cur !== 'here') addEvent({ name, type: 'coming', by, quiet: state === 'bought' });
  if (state === 'coming') return { success: true };
  const present = (p.present || []).map(String);
  if (present.indexOf(name) < 0) present.push(name);
  return recordBuy({ buyer: name, date, turnOf: p.turnOf || '', meetTime: p.meetTime || '', present, by, next: p.next || '' });
}

function recordBuy(p) {
  const buyer = String(p.buyer || '').trim();
  const names = memberNames();
  if (names.indexOf(buyer) < 0) return { success: false, error: 'Unknown member: ' + buyer };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? p.date : today();
  const sh = sheet('Days');
  const all = rows('Days');
  const i = all.findIndex((d) => d.Date === date);
  const row = {
    Date: date, Status: 'met', 'Meet Time': p.meetTime || '', Buyer: buyer, 'Turn Of': p.turnOf || '',
    Amount: p.amount || '', Present: (p.present || []).join(', '), 'Recorded By': p.by || '', 'Recorded At': new Date().toISOString(),
    Closed: i >= 0 ? all[i].Closed : '',
  };
  if (i >= 0) { // correcting the day: replace its row
    sh.getRange(i + 2, 1, 1, TABS.Days.length).setNumberFormat('@').setValues([TABS.Days.map((k) => String(row[k]))]);
  } else append('Days', row);
  const turnNote = p.turnOf && p.turnOf !== buyer ? ` (it was ${p.turnOf}'s turn)` : '';
  const when = date === calToday() ? 'today' : 'on ' + Utilities.formatDate(new Date(date + 'T12:00:00Z'), 'UTC', 'EEE, MMM d');
  push(`${buyer} bought chai ${when}${turnNote}.${p.next ? ' Next turn: ' + p.next : ''}`, 'Chai bought');
  return { success: true };
}

// "We're done for today": close the day so every phone moves on to tomorrow
function closeToday(p) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) ? p.date : calToday();
  if (date > calToday()) return { success: false, error: 'That day has not started yet' };
  const sh = sheet('Days');
  const all = rows('Days');
  const i = all.findIndex((d) => d.Date === date);
  if (i >= 0) sh.getRange(i + 2, TABS.Days.indexOf('Closed') + 1).setNumberFormat('@').setValue('yes');
  else append('Days', { Date: date, Status: 'done', 'Recorded By': p.by || '', 'Recorded At': new Date().toISOString(), Closed: 'yes' });
  const s = settings();
  push(`${p.by || 'Someone'} closed today's chai. See you tomorrow at ${pretty(s['Default Time'] || '18:00')} ☕`, 'Done for today', 'low');
  return { success: true, today: today() };
}

// "Update past days": anyone can confirm who came on a day and who bought
function saveDay(p) {
  const date = String(p.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { success: false, error: 'Bad date' };
  if (date > calToday()) return { success: false, error: 'That day has not happened yet' };
  const names = memberNames();
  const came = (p.came || []).map(String).filter((n) => names.indexOf(n) >= 0);
  const buyer = names.indexOf(String(p.buyer || '')) >= 0 ? String(p.buyer) : '';
  if (buyer && came.indexOf(buyer) < 0) came.push(buyer);
  const sh = sheet('Days');
  const all = rows('Days');
  const i = all.findIndex((d) => d.Date === date);
  const old = i >= 0 ? all[i] : {};
  const row = {
    Date: date,
    Status: buyer ? 'met' : came.length ? 'nochai' : 'skipped',
    'Meet Time': old['Meet Time'] || '', Buyer: buyer, 'Turn Of': buyer ? (p.turnOf || '') : '',
    Amount: buyer && old.Buyer === buyer ? old.Amount || '' : '', Present: came.join(', '),
    'Recorded By': p.by || '', 'Recorded At': new Date().toISOString(), Closed: old.Closed || (date < calToday() ? 'yes' : ''),
  };
  const values = [TABS.Days.map((k) => String(row[k] === undefined ? '' : row[k]))];
  if (i >= 0) sh.getRange(i + 2, 1, 1, TABS.Days.length).setNumberFormat('@').setValues(values);
  else append('Days', row);
  return { success: true };
}

function setPlace(p) {
  const lat = Number(p.lat), lng = Number(p.lng);
  if (!isFinite(lat) || !isFinite(lng)) return { success: false, error: 'Bad location' };
  setSetting('Lat', lat.toFixed(6));
  setSetting('Lng', lng.toFixed(6));
  if (p.placeName) setSetting('Place Name', String(p.placeName).slice(0, 60));
  return { success: true };
}

function reopenDay(date) {
  const sh = sheet('Days');
  const all = rows('Days');
  for (let i = all.length - 1; i >= 0; i--) if (all[i].Date === date && all[i].Status === 'skipped') sh.deleteRow(i + 2);
}

// ---------- the 7 PM check (time trigger, every 30 minutes) ----------

function closeDay() {
  const s = settings();
  const date = calToday();
  if (nowHHMM() < (s['Skip After'] || '19:00')) return;
  if (rows('Days').some((d) => d.Date === date)) return;
  const evs = rows('Events').filter((e) => e.Date === date && e.Type !== 'undo' && e.Type !== 'cant');
  if (evs.length) return; // someone responded; the day stays open until a buy is recorded
  append('Days', { Date: date, Status: 'skipped', 'Recorded By': 'auto', 'Recorded At': new Date().toISOString() });
  push('Nobody checked in today, so today is marked as skipped. The tea turn stays the same.', 'Skipped day', 'low');
}

// ---------- push notifications (ntfy.sh) ----------

function push(message, title, priority) {
  const topic = settings()['Push Topic'];
  if (!topic) return;
  try {
    UrlFetchApp.fetch('https://ntfy.sh/' + encodeURIComponent(topic), {
      method: 'post',
      payload: message,
      headers: { Title: title || 'Chai pe Charcha', Priority: priority || 'default', Tags: 'tea' },
      muteHttpExceptions: true,
    });
  } catch (err) { /* a failed push never blocks the write */ }
}

function pretty(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// ---------- one-time setup: run from the editor ----------

function setup() {
  Object.keys(TABS).forEach(sheet);
  if (!settings()['Push Topic']) setSetting('Push Topic', 'chaipe-charcha-' + Utilities.getUuid().slice(0, 12));
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'closeDay').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('closeDay').timeBased().everyMinutes(30).create();
  // Ask for the UrlFetch permission now, so pushes work from the web app
  UrlFetchApp.fetch('https://ntfy.sh/' + settings()['Push Topic'], { method: 'post', payload: 'Chai pe Charcha is set up ☕', muteHttpExceptions: true });
  Logger.log('Push topic: ' + settings()['Push Topic']);
}
