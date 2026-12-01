// Chai pe Charcha: one-screen app over a Google Sheet (see apps-script.js)
'use strict';

const DEFAULT_API = ''; // the group's Apps Script /exec URL; invite links carry it too
const POLL_MS = 20000;

const store = {
  get(k, d = '') { try { const v = localStorage.getItem('cpc.' + k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('cpc.' + k, v); } catch (e) { /* private mode */ } },
};

let API = store.get('api', DEFAULT_API);
let KEY = store.get('key');
let ME = store.get('me');
let DATA = null;
let VIEW = null;
let busy = false;
let geoWatch = null;
let autoSentFor = '';
const EDITS = {}; // past-day changes not saved yet: {date: {name: '' | 'came' | 'bought'}}

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => (n || '?').slice(0, 1).toUpperCase();
const hue = (n) => [...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 20);
const av = (n, cls = '') => `<span class="avatar ${cls}" style="${cls ? '' : `background:hsl(${hue(n)} 45% 42%)`}">${esc(initials(n))}</span>`;

function pretty(hhmm) {
  if (!/^\d{1,2}:\d{2}$/.test(hhmm || '')) return hhmm || '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function clock(iso, tz) {
  try { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: tz }); } catch (e) { return ''; }
}
function nowIn(tz) {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()); } catch (e) { return ''; }
}
function dayLabel(ymd) {
  const d = new Date(ymd + 'T12:00:00');
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------- backend ----------

async function getData() {
  const u = `${API}?action=getData&key=${encodeURIComponent(KEY)}&t=${Date.now()}`;
  const r = await fetch(u);
  return r.json();
}
async function post(body) {
  const r = await fetch(API, { method: 'POST', body: JSON.stringify({ ...body, key: KEY }) });
  const j = await r.json();
  if (!j.success) throw new Error(j.error || 'Failed');
  return j;
}

// ---------- the day's state, worked out from the sheet ----------

function compute(d, date = d.today) {
  const s = d.settings || {};
  const tz = s['Time Zone'] || 'America/Chicago';
  const def = s['Default Time'] || '18:00';
  const names = d.members.map((m) => m.Name);
  const regular = new Set(d.members.filter((m) => !/^no$/i.test(m.Regular)).map((m) => m.Name));
  const evs = d.events.filter((e) => e.Date === date && names.includes(e.Name)).sort((a, b) => a.At.localeCompare(b.At));

  // Each person's status: the latest of coming / can't / here (a check-in isn't undone by "coming")
  const status = {};
  const votes = {};
  const proposedBy = {};
  for (const e of evs) {
    if (e.Type === 'undo') delete status[e.Name];
    else if (['coming', 'cant', 'here'].includes(e.Type)) {
      if (!(status[e.Name] === 'here' && e.Type === 'coming')) status[e.Name] = e.Type;
    } else if (e.Type === 'propose' || e.Type === 'accept') {
      votes[e.Name] = { t: e.Value, at: e.At };
      if (e.Type === 'propose' && !proposedBy[e.Value]) proposedBy[e.Value] = e.Name;
    }
  }
  // Agreed time: the slot with the most people behind it (ties: the most recent); default when nobody voted
  const tally = {};
  for (const [n, v] of Object.entries(votes)) {
    if (status[n] === 'cant') continue;
    (tally[v.t] = tally[v.t] || { names: [], last: '' }).names.push(n);
    if (v.at > tally[v.t].last) tally[v.t].last = v.at;
  }
  let agreed = def;
  const ranked = Object.entries(tally).sort((a, b) => b[1].names.length - a[1].names.length || b[1].last.localeCompare(a[1].last));
  if (ranked.length) agreed = ranked[0][0];
  const slots = [...new Set([def, ...Object.keys(proposedBy), ...Object.keys(tally)])].sort();

  // Rotation: start from the member order; whoever pays moves to the back
  const replay = (until) => {
    const q = [...names];
    for (const day of [...d.days].sort((a, b) => a.Date.localeCompare(b.Date))) {
      if (until && day.Date >= until) break;
      if (day.Status !== 'met' || !q.includes(day.Buyer)) continue;
      q.splice(q.indexOf(day.Buyer), 1);
      q.push(day.Buyer);
    }
    return q;
  };
  const queue = replay();
  const queueBefore = replay(date); // the line as it stood that morning, so the day's turn stays right after someone pays
  const todayRow = d.days.find((x) => x.Date === date);
  const present = names.filter((n) => status[n] === 'here' || status[n] === 'coming');
  const turnFrom = (q) => q.find((n) => present.includes(n))
    || q.find((n) => regular.has(n) && status[n] !== 'cant') || q[0];
  const turnOf = todayRow && todayRow.Status === 'met' && todayRow['Turn Of'] ? todayRow['Turn Of'] : turnFrom(queueBefore);
  const nextUp = queue.find((n) => regular.has(n)) || queue[0];

  return { date, s, tz, def, names, regular, evs, status, votes, tally, proposedBy, agreed, slots, queue, queueBefore, todayRow, present, turnOf, nextUp };
}

// The latest earlier day (within 3 days) where people came but nobody recorded who paid
function pendingDay(d) {
  const limit = new Date(d.today + 'T12:00:00');
  limit.setDate(limit.getDate() - 3);
  const lim = limit.toISOString().slice(0, 10);
  const dates = [...new Set(d.events.filter((e) => e.Date < d.today && e.Date >= lim && (e.Type === 'here' || e.Type === 'coming')).map((e) => e.Date))].sort().reverse();
  if (!dates.length) return '';
  const row = d.days.find((x) => x.Date === dates[0]);
  return !row || row.Status === 'done' ? dates[0] : '';
}

// ---------- update past days ----------

function pastDates(d) {
  const out = [];
  for (let i = 1; i <= 10; i++) {
    const t = new Date(d.today + 'T12:00:00Z');
    t.setUTCDate(t.getUTCDate() - i);
    out.push(t.toISOString().slice(0, 10));
  }
  return out;
}

// What the sheet says about a day: a saved Days row wins, otherwise that day's check-ins
function savedState(d, date) {
  const row = d.days.find((x) => x.Date === date);
  const st = {};
  if (row && (row.Present || row.Buyer || row.Status === 'skipped')) {
    (row.Present || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((n) => { st[n] = 'came'; });
    if (row.Buyer) st[row.Buyer] = 'bought';
  } else {
    compute(d, date).present.forEach((n) => { st[n] = 'came'; });
    if (row && row.Buyer) st[row.Buyer] = 'bought';
  }
  return st;
}

function renderPast() {
  if ($('past').hidden) return;
  const d = DATA;
  const names = d.members.map((m) => m.Name);
  $('pastDays').innerHTML = pastDates(d).map((date) => {
    const saved = savedState(d, date);
    const cur = { ...saved, ...(EDITS[date] || {}) };
    const changed = names.some((n) => (cur[n] || '') !== (saved[n] || ''));
    const row = d.days.find((x) => x.Date === date);
    const came = names.filter((n) => cur[n]);
    const buyer = names.find((n) => cur[n] === 'bought');
    const summary = buyer ? `${buyer} bought · ${came.length} came`
      : came.length ? `${came.length} came · no buyer yet` : row && row.Status === 'skipped' ? 'Skipped' : 'Nobody marked';
    return `<div class="pday"><div class="pday-head"><b>${dayLabel(date)}</b><span>${esc(summary)}${changed ? ' · not saved' : ''}</span></div>
      <div class="pchips">${names.map((n) => `<button class="pchip ${cur[n] || ''}" data-pd="${date}" data-pn="${esc(n)}">${esc(n)}</button>`).join('')}</div>
      ${changed ? `<button class="btn small psave" data-psave="${date}">Save ${dayLabel(date)}</button>` : ''}</div>`;
  }).join('');
}

// ---------- render ----------

function render() {
  const d = DATA, v = VIEW = compute(DATA);
  const { s, tz } = v;
  $('dateLine').textContent = new Date(d.today + 'T12:00:00').toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  $('meBtn').textContent = initials(ME);
  $('meBtn').style.background = `hsl(${hue(ME)} 45% 42%)`;
  $('meBtn').style.color = '#fff';
  $('placeName').textContent = s['Place Name'] || 'the restaurant';
  const rolled = d.calendarToday && d.today > d.calendarToday;
  $('placeName').parentElement.firstChild.textContent = rolled ? 'Tomorrow at ' : 'Today at ';

  // Hero
  $('meetTime').textContent = pretty(v.agreed);
  const votesFor = (v.tally[v.agreed] || { names: [] }).names;
  $('meetNote').textContent = v.agreed === v.def && !votesFor.length ? 'Usual time' : `Agreed by ${votesFor.join(', ') || 'default'}`;
  const met = v.todayRow && v.todayRow.Status === 'met';
  const skipped = v.todayRow && v.todayRow.Status === 'skipped';
  const heroName = met ? v.todayRow.Buyer : v.turnOf;
  $('turnAv').outerHTML = `<div class="avatar big-av" id="turnAv" style="background:hsl(${hue(heroName)} 45% 42%)">${esc(initials(heroName))}</div>`;
  $('turnName').textContent = heroName + (heroName === ME ? ' (you)' : '');
  document.querySelector('.turn .label').textContent = met ? 'Paid today' : 'Chai is on';

  const banner = $('banner');
  const anyReply = v.evs.some((e) => e.Type !== 'undo' && e.Type !== 'cant');
  const now = nowIn(tz);
  let b = null;
  if (rolled && !v.evs.length) b = ['', `Today's chai is closed. This is tomorrow's plan, so you can already say if you're coming.`];
  else if (skipped) b = ['warn', 'Skipped: nobody responded by ' + pretty(s['Skip After'] || '19:00') + '. Tap "I\'m coming" to bring today back.'];
  else if (met) b = ['ok', `${v.todayRow.Buyer} bought chai${v.todayRow['Turn Of'] && v.todayRow['Turn Of'] !== v.todayRow.Buyer ? ` (${v.todayRow['Turn Of']}'s turn)` : ''}. Next turn: ${v.nextUp}.`];
  else if (!anyReply && now >= (s['Skip After'] || '19:00')) b = ['warn', 'No one has responded yet, so today will be marked skipped.'];
  else if (!v.present.length) b = ['', `Nobody has confirmed yet. If ${v.turnOf} comes, it's their turn.`];
  else if (!v.present.includes(v.turnOf)) b = ['', `${v.turnOf} is up, if they come.`];
  banner.hidden = !b;
  if (b) { banner.className = 'banner ' + b[0]; banner.textContent = b[1]; }

  // My buttons
  document.querySelectorAll('.act').forEach((btn) => btn.classList.toggle('on', v.status[ME] === btn.dataset.type));

  // People
  $('people').innerHTML = v.names.map((n) => {
    const st = v.status[n];
    const lastHere = [...v.evs].reverse().find((e) => e.Name === n && e.Type === st);
    const pill = { here: 'Here', coming: 'Coming', cant: "Can't come" }[st] || 'No reply';
    const when = lastHere ? clock(lastHere.At, tz) + (lastHere.Source && lastHere.Source !== 'tap' ? ' · auto' : '') : (v.regular.has(n) ? '' : 'Sometimes joins');
    return `<li>${av(n, st ? '' : 'dim')}<span class="nm">${esc(n)}${n === ME ? ' (you)' : ''}<small>${esc(when)}</small></span>${n === v.turnOf && !met ? '<span class="pill">☕ turn</span>' : ''}<span class="pill ${st || ''}">${pill}</span></li>`;
  }).join('');

  // Time slots
  const mine = v.votes[ME] && v.votes[ME].t;
  $('slots').innerHTML = v.slots.map((t) => {
    const who = (v.tally[t] || { names: [] }).names;
    const by = v.proposedBy[t] ? `Proposed by ${v.proposedBy[t]}` : 'Usual time';
    const btn = mine === t ? '<button class="btn small mine" disabled>Your pick</button>'
      : `<button class="btn small ghost" data-accept="${t}">${who.length ? 'Me too' : 'Pick'}</button>`;
    return `<li class="${t === v.agreed ? 'win' : ''}"><span class="t">${pretty(t)}</span><span class="who">${esc(by)}${who.length ? ' · ' + esc(who.join(', ')) : ''}</span>${btn}</li>`;
  }).join('');
  if (!$('proposeTime').value) $('proposeTime').value = v.agreed;

  // Buyers: people present first, the person whose turn it is highlighted
  const order = [...v.present, ...v.queueBefore.filter((n) => !v.present.includes(n))];
  $('buyers').innerHTML = order.map((n) => `<button class="buyer ${n === v.turnOf ? 'turn' : ''}" data-buy="${esc(n)}">${av(n)}${esc(n)}</button>`).join('');
  $('buyers').hidden = !!met;
  $('buyHint').hidden = !!met;
  $('bought').hidden = !met;
  if (met) $('bought').innerHTML = `<span>☕ ${esc(v.todayRow.Buyer)} paid${v.todayRow.Amount ? ' $' + esc(v.todayRow.Amount) : ''}</span><button class="link" id="changeBuy">Change</button>`;
  $('queue').innerHTML = v.queue.map((n) => `<li>${esc(n)}${v.regular.has(n) ? '' : ' <small>(sometimes)</small>'}</li>`).join('');

  // Feed
  const say = (e) => ({
    coming: 'is coming', cant: "can't make it", here: 'checked in' + (e.Source && e.Source !== 'tap' ? ' automatically' : ''),
    propose: 'proposed ' + pretty(e.Value), accept: 'is fine with ' + pretty(e.Value), undo: 'cleared their status',
  }[e.Type] || e.Type);
  const feed = [...v.evs].reverse();
  $('feed').innerHTML = feed.length
    ? feed.map((e) => `<li><time>${clock(e.At, tz)}</time><span><b>${esc(e.Name)}</b> ${esc(say(e))}</span></li>`).join('')
    : '<li class="empty">Nothing yet today.</li>';

  const hist = [...d.days].filter((x) => x.Date < d.today).sort((a, b) => b.Date.localeCompare(a.Date)).slice(0, 20);
  $('history').innerHTML = hist.length ? hist.map((x) => x.Status !== 'met'
    ? `<li><time>${dayLabel(x.Date)}</time><span class="skip">${{ skipped: 'Skipped', nochai: `Met (${(x.Present || '').split(',').filter(Boolean).length}), no chai recorded`, done: 'Closed, buyer not recorded' }[x.Status] || esc(x.Status)}</span></li>`
    : `<li><time>${dayLabel(x.Date)}</time><span><b>${esc(x.Buyer)}</b> bought${x['Turn Of'] && x['Turn Of'] !== x.Buyer ? ` <span class="hint">(${esc(x['Turn Of'])}'s turn)</span>` : ''}${x['Meet Time'] ? ` · ${pretty(x['Meet Time'])}` : ''}</span></li>`).join('')
    : '<li class="empty">No past days yet.</li>';

  // A recent past day with people but no buyer recorded
  const pend = pendingDay(d);
  $('pending').hidden = !pend;
  if (pend) {
    const pv = compute(d, pend);
    $('pendingTitle').textContent = `Who bought chai on ${dayLabel(pend)}?`;
    const po = [...pv.present, ...pv.queueBefore.filter((n) => !pv.present.includes(n))];
    $('pendingBuyers').innerHTML = po.map((n) => `<button class="buyer ${n === pv.turnOf ? 'turn' : ''}" data-buy="${esc(n)}" data-date="${pend}">${av(n)}${esc(n)}</button>`).join('');
  }

  renderPast();

  // Close the day
  $('doneBtn').hidden = !!rolled;
  $('doneHint').textContent = rolled
    ? `Today is closed. Showing ${dayLabel(d.today)}; it starts fresh at ${pretty(v.def)}.`
    : `Closes today for everyone and moves the app to tomorrow. It also moves on by itself at ${pretty(s['Day Ends'] || '19:30')}.`;

  // Settings
  const topic = s['Push Topic'] || '';
  $('ntfyTopic').textContent = topic || '(run setup() in Apps Script)';
  $('ntfyLink').href = topic ? 'https://ntfy.sh/' + encodeURIComponent(topic) : '#';
  $('checkinUrl').value = `${API}?action=checkin&name=${encodeURIComponent(ME)}${KEY ? '&key=' + encodeURIComponent(KEY) : ''}`;
  const base = location.href.split(/[?#]/)[0];
  $('shareUrl').value = `${base}?api=${encodeURIComponent(API)}${KEY ? '&key=' + encodeURIComponent(KEY) : ''}`;
  $('apiInput').value = API;
  $('placeLine').textContent = `${s['Place Name'] || 'Restaurant'} at ${Number(s.Lat).toFixed(5)}, ${Number(s.Lng).toFixed(5)} · within ${s['Radius Meters'] || 150} m counts as here.`;
  $('notifBtn').textContent = 'Notification' in window && Notification.permission === 'granted' ? 'Browser notifications are on' : 'Also notify me in this browser';
  $('syncLine').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// ---------- notifications for updates from others (while the app is open) ----------

function announce(prev, next) {
  if (!prev) return;
  const seen = new Set(prev.events.map((e) => e.At + e.Name));
  const fresh = next.events.filter((e) => !seen.has(e.At + e.Name) && e.Name !== ME && e.Type !== 'undo');
  const newBuy = next.days.find((x) => x.Date === next.today && x.Status === 'met'
    && !prev.days.some((p) => p.Date === x.Date && p.Buyer === x.Buyer && p.Status === 'met'));
  const msgs = fresh.map((e) => `${e.Name} ${{ coming: 'is coming', cant: "can't make it", here: 'is here ☕', propose: 'proposes ' + pretty(e.Value), accept: 'is fine with ' + pretty(e.Value) }[e.Type]}`);
  if (newBuy) msgs.push(`${newBuy.Buyer} bought chai today`);
  if (!msgs.length) return;
  toast(msgs[msgs.length - 1]);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted' && navigator.serviceWorker) {
    navigator.serviceWorker.ready.then((reg) => reg.showNotification('Chai pe Charcha', { body: msgs.join('\n'), tag: 'cpc', icon: 'icon-192.png' }));
  }
}

// ---------- actions ----------

async function act(body, okMsg) {
  if (busy) return;
  busy = true;
  try {
    await post(body);
    if (okMsg) toast(okMsg);
    await refresh();
  } catch (e) {
    toast('Could not save: ' + e.message);
  } finally { busy = false; }
}

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.classList.contains('act')) {
    const type = t.dataset.type;
    if (VIEW && VIEW.status[ME] === type) return act({ action: 'event', name: ME, type: 'undo' }, 'Cleared');
    return act({ action: 'event', name: ME, type, source: 'tap' }, { coming: "Great, see you there", here: 'Checked in ☕', cant: 'Noted, see you next time' }[type]);
  }
  if (t.dataset.accept) return act({ action: 'event', name: ME, type: 'accept', value: t.dataset.accept }, 'You picked ' + pretty(t.dataset.accept));
  if (t.dataset.buy) {
    const n = t.dataset.buy;
    const v = t.dataset.date ? compute(DATA, t.dataset.date) : VIEW;
    const when = t.dataset.date ? 'on ' + dayLabel(t.dataset.date) : 'today';
    const amt = prompt(`${n} bought chai ${when}${n !== v.turnOf ? ` (it was ${v.turnOf}'s turn)` : ''}.\nAmount in $ (optional):`, '');
    if (amt === null) return;
    const q = v.queueBefore.filter((x) => x !== n).concat(n);
    const next = q.find((x) => v.regular.has(x)) || q[0];
    return act({ action: 'buy', date: v.date, buyer: n, turnOf: v.turnOf, meetTime: v.agreed, present: v.present, amount: amt.replace(/[^\d.]/g, ''), by: ME, next }, `Saved. Next turn: ${next}`);
  }
  if (t.id === 'pastBtn') {
    $('past').hidden = !$('past').hidden;
    t.textContent = $('past').hidden ? '📅 Update past days' : 'Close past days';
    renderPast();
    return;
  }
  if (t.dataset.pd) {
    const date = t.dataset.pd, n = t.dataset.pn;
    const cur = { ...savedState(DATA, date), ...(EDITS[date] || {}) };
    const next = { '': 'came', came: 'bought', bought: '' }[cur[n] || ''];
    const e = EDITS[date] = EDITS[date] || {};
    if (next === 'bought') Object.keys(cur).forEach((k) => { if (cur[k] === 'bought' && k !== n) e[k] = 'came'; });
    e[n] = next;
    renderPast();
    return;
  }
  if (t.dataset.psave) {
    const date = t.dataset.psave;
    const cur = { ...savedState(DATA, date), ...(EDITS[date] || {}) };
    const names = DATA.members.map((m) => m.Name);
    const came = names.filter((n) => cur[n]);
    const buyer = names.find((n) => cur[n] === 'bought') || '';
    const turnOf = compute(DATA, date).queueBefore.find((n) => came.includes(n)) || '';
    delete EDITS[date];
    return act({ action: 'saveDay', date, came, buyer, turnOf, by: ME }, `Saved ${dayLabel(date)}`);
  }
  if (t.id === 'doneBtn') {
    const v = VIEW;
    const bought = v.todayRow && v.todayRow.Status === 'met';
    const q = !bought && v.present.length
      ? 'Nobody has recorded who bought chai today. Close the day anyway? (You can still record it tomorrow.)'
      : 'Close today for everyone and move to tomorrow?';
    if (!confirm(q)) return;
    return act({ action: 'done', date: v.date, by: ME }, 'Done for today. See you tomorrow ☕');
  }
  if (t.id === 'changeBuy') { $('bought').hidden = true; $('buyers').hidden = false; $('buyHint').hidden = false; return; }
  if (t.dataset.copy) {
    const inp = $(t.dataset.copy);
    inp.select();
    (navigator.clipboard ? navigator.clipboard.writeText(inp.value) : Promise.reject()).then(() => toast('Copied'), () => { document.execCommand('copy'); toast('Copied'); });
    return;
  }
  if (t.id === 'meBtn') return pickName();
  if (t.id === 'notifBtn') {
    if (!('Notification' in window)) return toast('This browser has no notifications. Use the ntfy app.');
    Notification.requestPermission().then(() => render());
    return;
  }
  if (t.id === 'setPlaceBtn') {
    if (!navigator.geolocation) return toast('Location is not available');
    navigator.geolocation.getCurrentPosition((p) => {
      if (!confirm(`Set the restaurant to where you're standing now?\n(accuracy about ${Math.round(p.coords.accuracy)} m)`)) return;
      act({ action: 'setPlace', lat: p.coords.latitude, lng: p.coords.longitude }, 'Restaurant location saved');
    }, (e) => toast('Location error: ' + e.message), { enableHighAccuracy: true, timeout: 15000 });
    return;
  }
  if (t.id === 'apiSave') { saveApi($('apiInput').value); return; }
});

$('proposeForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const t = $('proposeTime').value;
  if (!/^\d{2}:\d{2}$/.test(t)) return;
  act({ action: 'event', name: ME, type: 'propose', value: t }, 'Proposed ' + pretty(t) + '. Everyone gets notified.');
});

// ---------- auto check-in near the restaurant ----------

function distance(a, b, c, d) {
  const R = 6371000, r = Math.PI / 180;
  const x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function startGeo() {
  if (!navigator.geolocation) { $('geoText').textContent = 'Location is not available on this browser'; return; }
  if (geoWatch !== null) return;
  geoWatch = navigator.geolocation.watchPosition((p) => {
    if (!DATA || !VIEW) return;
    const s = DATA.settings;
    const m = distance(p.coords.latitude, p.coords.longitude, Number(s.Lat), Number(s.Lng));
    const radius = Number(s['Radius Meters'] || 150);
    const far = m < 1000 ? `${Math.round(m)} m` : `${(m / 1609.34).toFixed(1)} mi`;
    $('geoText').textContent = `Auto check-in is on · ${far} from ${s['Place Name'] || 'the restaurant'}`;
    const now = nowIn(VIEW.tz);
    const inWindow = now >= (s['Auto From'] || '15:00') && now <= (s['Auto Until'] || '22:00');
    if (m <= radius + Math.min(p.coords.accuracy || 0, 100) && inWindow && VIEW.status[ME] !== 'here' && autoSentFor !== DATA.today) {
      autoSentFor = DATA.today;
      act({ action: 'event', name: ME, type: 'here', source: 'auto' }, 'You are near the restaurant, so you are checked in ☕');
    }
  }, (e) => { $('geoText').textContent = 'Location blocked: ' + e.message; }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 30000 });
}
function stopGeo() {
  if (geoWatch !== null) navigator.geolocation.clearWatch(geoWatch);
  geoWatch = null;
  $('geoText').textContent = 'Auto check-in when I\'m near the restaurant';
}
$('autoToggle').addEventListener('change', (e) => {
  store.set('auto', e.target.checked ? '1' : '');
  if (e.target.checked) startGeo(); else stopGeo();
});

// ---------- setup flow ----------

function showSetup(part, err = '') {
  $('setup').hidden = false;
  ['setupApi', 'setupKey', 'setupName'].forEach((id) => { $(id).hidden = id !== part; });
  $('setupErr').textContent = err;
}

function saveApi(u) {
  u = (u || '').trim();
  if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(u)) { toast('That does not look like an Apps Script /exec URL'); return false; }
  API = u;
  store.set('api', u);
  boot();
  return true;
}
$('setupApiBtn').addEventListener('click', () => { if (!saveApi($('setupApiInput').value)) $('setupErr').textContent = 'Paste the /exec URL from Apps Script › Deploy.'; });
$('setupKeyBtn').addEventListener('click', () => { KEY = $('setupKeyInput').value.trim(); store.set('key', KEY); boot(); });

function pickName() {
  if (!DATA) return;
  $('namePick').innerHTML = DATA.members.map((m) => `<button data-me="${esc(m.Name)}">${esc(m.Name)}</button>`).join('');
  showSetup('setupName', DATA.members.length ? '' : 'No members yet: add names in the sheet\'s Members tab, then reload.');
}
$('namePick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-me]');
  if (!b) return;
  ME = b.dataset.me;
  store.set('me', ME);
  $('setup').hidden = true;
  render();
});

async function refresh() {
  const prev = DATA;
  const d = await getData();
  if (!d.success) throw new Error(d.error || 'Failed');
  DATA = d;
  announce(prev, d);
  if (ME && d.members.some((m) => m.Name === ME)) render();
}

async function boot() {
  const q = new URLSearchParams(location.search);
  if (q.get('api')) { API = q.get('api'); store.set('api', API); }
  if (q.get('key')) { KEY = q.get('key'); store.set('key', KEY); }
  if (q.get('api') || q.get('key')) history.replaceState(null, '', location.pathname);
  if (!API) return showSetup('setupApi');
  try {
    await refresh();
  } catch (e) {
    if (/locked/.test(e.message)) return showSetup('setupKey', KEY ? 'Wrong passphrase.' : '');
    return showSetup('setupApi', 'Could not reach the backend: ' + e.message);
  }
  $('app').hidden = false;
  if (!ME || !DATA.members.some((m) => m.Name === ME)) return pickName();
  $('setup').hidden = true;
  if (store.get('auto')) { $('autoToggle').checked = true; startGeo(); }
}

setInterval(() => { if (!document.hidden && DATA) refresh().catch(() => {}); }, POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && DATA) refresh().catch(() => {}); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
boot();
