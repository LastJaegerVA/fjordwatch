// replaceChildren() turns null into the text "null"; skip empty values everywhere.
{ const rc = Element.prototype.replaceChildren; Element.prototype.replaceChildren = function (...n) { return rc.apply(this, n.filter((x) => x != null && x !== false && x !== '')); }; }
// Fjordwatch window logic. All text from logs is inserted with textContent,
// never as HTML.
const $ = (s) => document.querySelector(s);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const fixNames = {};
let settings = {};
let busyCount = 0;
let news = null;

function setBusy(on, label) {
  busyCount += on ? 1 : -1;
  $('#busy').classList.toggle('hidden', busyCount <= 0);
  if (label) $('#busy span').textContent = label;
}

async function call(fn, label, ...args) {
  setBusy(true, label || t('Working…'));
  try {
    const r = await fn(...args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  } finally { setBusy(false); }
}

function confirmBox(title, body, { input, okText, danger } = {}) {
  return new Promise((resolve) => {
    $('#modal-title').textContent = title;
    $('#modal-body').textContent = body;
    const inp = $('#modal-input');
    inp.classList.toggle('hidden', !input);
    inp.value = '';
    inp.placeholder = input || '';
    $('#modal-ok').textContent = okText || t('Continue');
    $('#modal-ok').classList.toggle('danger-btn', !!danger);
    $('#modal').classList.remove('hidden');
    const done = (v) => { $('#modal').classList.add('hidden'); $('#modal-ok').onclick = $('#modal-cancel').onclick = null; resolve(v); };
    $('#modal-ok').onclick = () => done(input ? inp.value.trim() || false : true);
    $('#modal-cancel').onclick = () => done(false);
  });
}
const info = (title, body) => confirmBox(title, body, { okText: 'OK' });

function errorBox(where, e) {
  where.replaceChildren(h('div', { class: 'alert high' }, t('Something went wrong: ') + e.message));
}

const fmtTime = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString(locale()); };
const fmtDay = (day) => new Date(day + 'T12:00:00').toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });

// ---------- tabs ----------
function goto(tab) {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + tab));
  if (tab === 'activity') loadLog();
  if (tab === 'report') loadReport();
  if (tab === 'timeline' && !$('#tl-list').childElementCount) loadTimeline();
}
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => goto(b.dataset.tab)));
window.fw.onGoto(goto);

// ---------- overview ----------
async function loadHealth() {
  try {
    const hs = await call(window.fw.health, t('Calculating health…'));
    $('#health-score').textContent = hs.score;
    $('#health-label').textContent = hs.label;
    $('#health').className = 'health card ' + (hs.score >= 75 ? 'good' : hs.score >= 50 ? 'warn' : 'bad-bg');
    $('#health-reasons').replaceChildren(...(hs.reasons.length ? hs.reasons : [t('No problems found.')]).map((r) => h('li', {}, r)));
  } catch (e) { $('#health-label').textContent = e.message; }
}

async function loadOverview() {
  loadHealth();
  try {
    const o = await call(window.fw.overview, t('Reading system info…'));
    $('#ov-warnings').replaceChildren(...o.warnings.map((w) => h('div', { class: 'alert medium' }, w)));
    $('#ov-rows').replaceChildren(...o.rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))));
    $('#ov-gpus').replaceChildren(...(o.gpus.length ? [] : [h('p', { class: 'muted' }, t('No graphics card detected.'))]), ...o.gpus.map((g) => h('div', { class: 'item' }, h('strong', {}, g.name), h('div', { class: 'muted' }, t('Driver: ') + g.driver), g.note ? h('div', { class: 'small muted' }, g.note) : null)));
    $('#ov-disks').replaceChildren(...o.disks.map((d) => h('div', { class: 'item' }, h('strong', {}, d.name), h('div', { class: 'muted' }, d.detail), h('div', { class: d.ok === null ? 'muted small' : d.ok ? 'ok' : 'bad' }, d.health))));
    $('#ov-sensors-card').classList.toggle('hidden', !o.sensors.length);
    $('#ov-sensors').replaceChildren(...o.sensors.map((s) => h('div', { class: 'sensor' }, h('span', {}, s.name), h('b', { class: s.crit && s.value >= s.crit - 10 ? 'bad' : '' }, `${s.value} ${s.unit}`))));
  } catch (e) { errorBox($('#ov-warnings'), e); }
}
$('#ov-refresh').onclick = loadOverview;

async function loadFirmware() {
  try {
    const f = await call(window.fw.firmware, t('Checking firmware…'));
    $('#fw-note').textContent = f.note || '';
    $('#fw-list').replaceChildren(...(f.items.length ? f.items : [{ name: t('Nothing found'), device: '', current: '' }]).map((x) => h('div', { class: 'item row' },
      h('div', { class: 'grow' }, h('strong', {}, x.name), ' ', h('span', { class: 'muted' }, x.device), h('div', { class: 'small' }, t('Installed: ') + (x.current || '?'), x.latest ? h('span', { class: 'ok' }, '  →  ' + t('available: ') + x.latest) : null), x.note ? h('div', { class: 'small muted' }, x.note) : null),
      x.outdated ? h('span', { class: 'pill warn-pill' }, t('check')) : null,
      x.url ? h('button', { class: 'ghost', onclick: () => window.fw.openUrl(x.url) }, t('Find updates')) : null)));
  } catch (e) { errorBox($('#fw-list'), e); }
}
$('#fw-load').onclick = loadFirmware;

async function loadStartup() {
  try {
    const s = await call(window.fw.listStartup, t('Reading startup programs…'));
    $('#startup-note').textContent = s.note || '';
    if (!s.items.length) { $('#startup-list').replaceChildren(h('p', { class: 'muted' }, t('No startup programs found.'))); return; }
    $('#startup-list').replaceChildren(...s.items.map((it) => {
      const sw = h('input', { type: 'checkbox', class: 'switch', checked: it.enabled });
      sw.addEventListener('change', async () => {
        try { await call(window.fw.setStartup, t('Saving…'), it.id, sw.checked); } catch (e) { sw.checked = !sw.checked; await info(t('Could not change it'), e.message); }
      });
      return h('label', { class: 'item row' }, sw, h('div', { class: 'grow' }, h('strong', {}, it.name), it.admin ? h('span', { class: 'pill' }, t('all users')) : null, h('div', { class: 'small muted ellipsis' }, it.detail)));
    }));
  } catch (e) { errorBox($('#startup-list'), e); }
}
$('#startup-load').onclick = loadStartup;

// ---------- updates ----------
function renderUpdates(u) {
  const box = $('#upd-groups');
  let total = 0;
  box.replaceChildren(...u.groups.map((g) => {
    total += g.readOnly ? 0 : g.items.length;
    const all = h('input', { type: 'checkbox', checked: !g.readOnly && g.items.length > 0, disabled: g.readOnly || g.allOrNothing || !g.items.length });
    const rows = g.items.map((it) => {
      const cb = h('input', { type: 'checkbox', 'data-key': it.key, checked: !g.readOnly, disabled: g.readOnly || g.allOrNothing, class: 'upd' });
      const block = settings.platform === 'windows' && it.kind === 'driver'
        ? h('button', { class: 'ghost small-btn', onclick: (ev) => { ev.preventDefault(); blockUpdate(it); } }, t('Block'))
        : null;
      return h('label', { class: 'item row' }, cb, h('span', { class: 'grow' }, h('strong', {}, it.title), h('span', { class: 'muted small' }, ' ' + it.detail)), h('span', { class: 'pill' }, t(it.kind)), block);
    });
    all.addEventListener('change', () => rows.forEach((r) => { r.querySelector('input').checked = all.checked; }));
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, all, h('h2', { class: 'grow' }, `${g.title} (${g.items.length})`)),
      g.note ? h('p', { class: 'muted small' }, g.note) : null,
      g.items.length ? rows : h('p', { class: 'ok' }, t('Up to date')));
  }));
  $('#upd-badge').textContent = total;
  $('#upd-badge').classList.toggle('hidden', !total);
  $('#upd-install').disabled = !total;
}

async function loadNews() {
  try {
    news = await call(window.fw.news, t('Reading Arch news…'));
    if (!news) { $('#news').replaceChildren(); return; }
    const fresh = news.items.filter((i) => i.fresh);
    $('#news').replaceChildren(h('div', { class: 'card ' + (fresh.length ? 'news-warn' : '') },
      h('h2', {}, fresh.length ? t('⚠ Read before updating: new Arch Linux news') : t('Arch Linux news')),
      h('p', { class: 'muted small' }, fresh.length ? t('These were posted after your last full update. News items sometimes say an update needs manual steps.') : t('Nothing new since your last full update.')),
      ...news.items.slice(0, fresh.length ? fresh.length : 3).map((i) => h('div', { class: 'item row' },
        h('span', { class: 'grow' }, i.fresh ? h('strong', {}, i.title) : i.title, h('div', { class: 'small muted' }, i.time ? fmtTime(i.time) : '')),
        h('button', { class: 'ghost', onclick: () => window.fw.openUrl(i.url) }, t('Read'))))));
  } catch { $('#news').replaceChildren(); }
}

async function loadAmd() {
  try {
    const a = await call(window.fw.amd, t('Checking AMD driver…'));
    if (!a) { $('#amd').replaceChildren(); return; }
    $('#amd').replaceChildren(h('div', { class: 'card ' + (a.outdated ? 'news-warn' : '') },
      h('h2', {}, t('AMD graphics driver (Adrenalin)')),
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('strong', {}, a.gpu), h('div', {}, t('Installed: ') + a.installed + (a.latest ? '  ·  ' + t('Newest: ') + a.latest : '')),
          h('div', { class: 'small ' + (a.outdated ? 'bad' : a.latest ? 'ok' : 'muted') }, a.outdated ? t('A newer driver is available. Install it with AMD Software or from amd.com.') : a.latest ? t('You have the newest driver.') : a.note)),
        h('button', { class: a.outdated ? 'primary' : 'ghost', onclick: () => window.fw.openUrl(a.url) }, t('Open AMD drivers page')))));
  } catch { $('#amd').replaceChildren(); }
}

$('#upd-check').onclick = async () => {
  loadNews(); loadAmd();
  try { renderUpdates(await call(window.fw.listUpdates, t('Checking for updates…'))); } catch (e) { errorBox($('#upd-groups'), e); }
};

$('#upd-install').onclick = async () => {
  const keys = [...document.querySelectorAll('input.upd:checked')].map((c) => c.dataset.key);
  if (!keys.length) return;
  const freshNews = news && news.items.filter((i) => i.fresh);
  if (freshNews && freshNews.length && keys.some((k) => k.startsWith('pacman:'))) {
    const go = await confirmBox(t('Have you read the Arch news?'), t('There is new Arch Linux news since your last update:') + '\n\n' + freshNews.map((i) => '• ' + i.title).join('\n') + '\n\n' + t('If any of these mention manual steps, do them first. Continue anyway?'), { danger: true });
    if (!go) return;
  }
  const ok = await confirmBox(t('Install updates?'), t('Fjordwatch will make a restore point, then install {n} update(s). You may be asked for administrator permission or your password. Some updates need a restart.', { n: keys.length }));
  if (!ok) return;
  try {
    const r = await call(window.fw.installUpdates, t('Installing updates…'), keys);
    if (r.aborted) await info(t('Nothing was installed'), t('A restore point could not be made, so Fjordwatch stopped. See Activity for details.'));
    showFailedUpdates((r.results || []).filter((x) => !x.ok));
    $('#upd-check').click();
  } catch (e) { errorBox($('#upd-groups'), e); }
};

// ---------- problems ----------
async function scanProblems() {
  const list = $('#prob-list');
  try {
    const { problems } = await call(window.fw.scanProblems, t('Reading logs…'), Number($('#prob-days').value));
    const showNoise = $('#prob-noise').checked;
    const shown = problems.filter((p) => showNoise || !(p.noise || p.rule === 'other')).sort((a, b) => !!a.resolved - !!b.resolved);
    const hidden = problems.length - shown.length;
    const serious = problems.filter((p) => !p.resolved && (p.severity === 'high' || p.severity === 'medium')).length;
    $('#prob-badge').textContent = serious;
    $('#prob-badge').classList.toggle('hidden', !serious);
    if (!shown.length) { list.replaceChildren(h('div', { class: 'alert ok-bg' }, t('No problems found in this period. 🎉'))); return; }
    list.replaceChildren(
      ...shown.map((p) => h('details', { class: 'card problem sev-' + (p.resolved ? 'fixed' : p.severity) },
        h('summary', {},
          p.resolved ? h('span', { class: 'pill case-resolved' }, t('Fixed')) : h('span', { class: 'sev' }, t(p.severity)),
          h('strong', { class: 'grow' }, p.title),
          h('span', { class: 'muted small' }, `${p.count}× · ${t('last')} ${fmtTime(p.last)}`)),
        p.resolved ? h('div', { class: 'alert ok-bg small' }, t('A disk scan on {d} found no errors, so these older messages are fixed. They drop off this list after a week.', { d: fmtTime(p.resolved) })) : null,
        h('p', {}, p.explanation),
        p.advice.length ? h('ul', {}, p.advice.map((a) => h('li', {}, a))) : null,
        ...(p.known || []).map((k) => h('div', { class: 'known' }, h('strong', {}, '📘 ' + k.title), h('div', { class: 'small' }, k.text), k.link ? h('a', { href: '#', class: 'small', onclick: (ev) => { ev.preventDefault(); window.fw.openUrl(k.link); } }, t('Read more')) : null)),
        p.fixes.length ? h('div', { class: 'actions' }, p.fixes.map((f) =>
          f.id === 'updates' ? h('button', { class: 'ghost', onclick: () => goto('updates') }, t('Go to Updates'))
          : f.id === 'dumps' ? (settings.platform === 'windows' ? h('button', { class: 'ghost', onclick: () => { $('#dumps-card').scrollIntoView(); loadDumps(); } }, t('Read crash dumps')) : null)
          : h('button', { class: 'primary', onclick: () => runFix(f.id, f.arg) }, f.label || fixNames[f.id] || f.id))) : null,
        p.sample ? h('pre', { class: 'sample' }, p.sample) : null)),
      hidden ? h('p', { class: 'muted small' }, t('{n} harmless or unrecognised message group(s) hidden.', { n: hidden })) : null);
  } catch (e) { errorBox(list, e); }
}
$('#prob-scan').onclick = () => { scanProblems(); loadPatterns(); };
$('#prob-noise').onchange = scanProblems;

async function loadDumps() {
  try {
    const d = await call(window.fw.dumps, t('Reading crash dumps…'));
    if (!d) return;
    $('#dumps-note').textContent = d.note || t('Newest crash dumps:');
    $('#dumps-list').replaceChildren(
      ...(d.dumps.length ? d.dumps.map((x) => h('div', { class: 'item' },
        h('div', { class: 'row' }, h('strong', { class: 'grow' }, `${x.bugcheckName || t('Blue screen')} (${x.bugcheck})`), h('span', { class: 'muted small' }, fmtTime(x.time))),
        x.driver ? h('div', {}, t('Caused by: '), h('b', { class: 'bad' }, x.driver), x.process ? h('span', { class: 'muted' }, `  ·  ${t('while running')} ${x.process}`) : null) : h('div', { class: 'muted small' }, t('Driver unknown (install WinDbg to find it).')),
        x.bucket ? h('div', { class: 'small muted' }, x.bucket) : null))
        : [h('p', { class: 'muted' }, t('No crash dumps found. Windows only saves them after a blue screen.'))]),
      !d.hasDebugger ? h('button', { class: 'ghost', onclick: () => runFix('win.windbg') }, t('Install WinDbg')) : null);
  } catch (e) { errorBox($('#dumps-list'), e); }
}
$('#dumps-load').onclick = loadDumps;

async function exportReport() {
  try {
    const r = await call(window.fw.exportReport, t('Writing report…'));
    if (r.saved) await info(t('Report saved'), r.path + '\n\n' + t('You can paste it into a forum post or Reddit when asking for help. It contains your hardware and error details, but no personal files.'));
  } catch (e) { await info(t('Could not save the report'), e.message); }
}
$('#prob-export').onclick = exportReport;
$('#rep-export').onclick = exportReport;

// ---------- timeline ----------
const TL_ICON = { crash: '⚠', driver: '◆', update: '↑', fix: '🔧', restore: '⛨', rollback: '↺', stress: '🌡' };

async function loadTimeline() {
  try {
    const tl = await call(window.fw.timeline, t('Building timeline…'), Number($('#tl-days').value));
    $('#tl-suspects').replaceChildren(...tl.suspects.map((s) => h('div', { class: 'card suspect sev-' + s.severity },
      h('h2', {}, t('“{x}” started after these changes', { x: s.crash })),
      h('p', { class: 'muted small' }, t('First seen') + ' ' + fmtTime(s.firstTime)),
      h('ul', {}, s.changes.map((c) => h('li', {}, h('span', { class: 'muted' }, fmtTime(c.time) + ' — '), c.title))),
      h('p', { class: 'small muted' }, t('This does not prove the change caused it, but it is the first place to look. You can roll back under Restore points.')),
      s.rollback ? h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => rollback({ id: s.rollback.id, time: s.rollback.time, description: s.rollback.title }) }, t('Undo these changes (restore point #{id})', { id: s.rollback.id }))) : null)));
    if (!tl.days.length) { $('#tl-list').replaceChildren(h('p', { class: 'muted' }, t('Nothing happened in this period.'))); return; }
    $('#tl-list').replaceChildren(...tl.days.map((d) => h('div', { class: 'tl-day' },
      h('h3', {}, fmtDay(d.day)),
      ...d.items.map((e) => h('div', { class: `tl-item tl-${e.type} ${e.severity ? 'sev-' + e.severity : ''}` },
        h('span', { class: 'tl-icon' }, TL_ICON[e.type] || '•'),
        h('span', { class: 'tl-time muted small' }, new Date(e.time).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })),
        h('span', { class: 'grow' }, e.title, e.count > 1 ? h('span', { class: 'muted' }, ` ×${e.count}`) : null, e.ok === false ? h('span', { class: 'bad' }, ' (' + t('failed') + ')') : null))))));
  } catch (e) { errorBox($('#tl-list'), e); }
}
$('#tl-load').onclick = loadTimeline;
$('#tl-days').onchange = loadTimeline;

// ---------- restore points ----------
async function loadRestorePoints() {
  try {
    const r = await call(window.fw.listRestorePoints, t('Reading restore points…'));
    $('#rp-note').textContent = r.note;
    if (!r.points.length) { $('#rp-list').replaceChildren(h('p', { class: 'muted' }, t('No restore points yet.'))); return; }
    $('#rp-list').replaceChildren(h('div', { class: 'card' }, ...r.points.map((p) => h('div', { class: 'item row' },
      h('div', { class: 'grow' }, h('strong', {}, `#${p.id}  ${p.description || ''}`), p.mine ? h('span', { class: 'pill' }, 'Fjordwatch') : null, h('div', { class: 'muted small' }, fmtTime(p.time))),
      h('button', { class: 'ghost', onclick: () => rollback(p) }, p.canRollback === false ? t('Open Timeshift') : t('Roll back to this'))))));
  } catch (e) { errorBox($('#rp-list'), e); }
}
$('#rp-load').onclick = loadRestorePoints;

async function rollback(p) {
  const ok = await confirmBox(t('Roll back to #{id}?', { id: p.id }), (p.description || '') + ' — ' + fmtTime(p.time) + '\n\n' + $('#rp-note').textContent, { danger: true, okText: t('Roll back') });
  if (!ok) return;
  try {
    const r = await call(window.fw.rollback, t('Rolling back…'), p.id);
    if (r && r.aborted) await info(t('Nothing was changed'), t('A restore point could not be made first, so Fjordwatch stopped.'));
    else if (r && r.code === 0 && !r.opened) await info(t('Rollback finished'), t('Restart the computer now to finish.'));
  } catch (e) { await info(t('Rollback failed'), e.message); }
}

// ---------- stress test ----------
let stressTimer = null;
const COLORS = ['#4fb3d9', '#e9a84a', '#e5636b', '#5cc48c', '#b48ce8', '#e8d36b', '#7fa7c9', '#f08cc0'];

function drawChart(hist, units = {}) {
  const c = $('#stress-chart');
  const ctx = c.getContext('2d');
  const W = c.width = c.clientWidth * devicePixelRatio, H = c.height = 220 * devicePixelRatio;
  ctx.clearRect(0, 0, W, H);
  // Only temperatures go on the chart (power and load have other units).
  const names = [...new Set(hist.flatMap((s) => Object.keys(s.values)))].filter((n) => (units[n] ? units[n] === '°C' : !/power|load|effekt|belastning/i.test(n)));
  if (hist.length < 2 || !names.length) return;
  const vals = hist.flatMap((s) => names.map((n) => s.values[n]).filter((v) => v != null));
  const lo = Math.floor(Math.min(...vals) / 10) * 10, hi = Math.ceil(Math.max(...vals, lo + 10) / 10) * 10;
  const t0 = hist[0].t, t1 = hist.at(-1).t;
  const x = (tt) => 40 * devicePixelRatio + ((tt - t0) / Math.max(1, t1 - t0)) * (W - 50 * devicePixelRatio);
  const y = (v) => H - 20 * devicePixelRatio - ((v - lo) / (hi - lo)) * (H - 30 * devicePixelRatio);
  ctx.strokeStyle = '#243a50'; ctx.fillStyle = '#8ba3b8'; ctx.font = `${11 * devicePixelRatio}px sans-serif`; ctx.lineWidth = 1;
  for (let v = lo; v <= hi; v += 10) { ctx.beginPath(); ctx.moveTo(x(t0), y(v)); ctx.lineTo(W, y(v)); ctx.stroke(); ctx.fillText(v + '°', 4, y(v) + 4); }
  names.forEach((n, i) => {
    ctx.strokeStyle = COLORS[i % COLORS.length]; ctx.lineWidth = 2 * devicePixelRatio; ctx.beginPath();
    let first = true;
    for (const s of hist) { const v = s.values[n]; if (v == null) continue; if (first) { ctx.moveTo(x(s.t), y(v)); first = false; } else ctx.lineTo(x(s.t), y(v)); }
    ctx.stroke();
  });
  $('#stress-legend').replaceChildren(...names.map((n, i) => { const dot = h('i'); dot.style.background = COLORS[i % COLORS.length]; return h('span', {}, dot, n); }));
}

function renderStress(s) {
  $('#stress-btn').textContent = s.running ? t('Stop and show results') : t('Start monitoring');
  $('#stress-btn').classList.toggle('danger-btn', s.running);
  $('#stress-dot').classList.toggle('hidden', !s.running);
  const mm = Math.floor(s.seconds / 60), ss = String(s.seconds % 60).padStart(2, '0');
  $('#stress-time').textContent = s.start ? `${s.running ? '● ' : ''}${mm}:${ss}` : '';
  $('#stress-note').replaceChildren(s.note ? h('div', { class: 'alert medium' }, s.note) : '');
  const row = (x) => h('div', { class: 'sensor' }, h('span', {}, x.name), h('b', {}, `${x.value} ${x.unit}`));
  $('#stress-now').replaceChildren(...(s.current.length ? s.current.map(row) : [h('p', { class: 'muted' }, '–')]));
  $('#stress-max').replaceChildren(...(s.max.length ? s.max.map(row) : [h('p', { class: 'muted' }, '–')]));
  drawChart(s.history, Object.fromEntries([...s.current, ...s.max].map((x) => [x.name, x.unit])));
  $('#stress-errors').replaceChildren(...(s.errors.length
    ? s.errors.map((p) => h('div', { class: 'alert ' + (p.severity === 'high' ? 'high' : 'medium') }, h('strong', {}, p.title + ` (${p.count}×)`), h('div', { class: 'small' }, p.explanation)))
    : [h('p', { class: s.start && !s.running ? 'ok' : 'muted' }, s.start && !s.running ? t('No hardware or driver errors during the test. 👍') : t('None so far.'))]));
}

$('#stress-btn').onclick = async () => {
  const st = await call(window.fw.stressStatus);
  if (st.running) {
    clearInterval(stressTimer);
    renderStress(await call(window.fw.stressStop, t('Collecting results…')));
  } else {
    renderStress(await call(window.fw.stressStart, t('Starting…')));
    stressTimer = setInterval(async () => { try { renderStress(await call(window.fw.stressStatus)); } catch {} }, 2000);
  }
};

// ---------- fixes ----------
async function loadFixes() {
  const fixes = await call(window.fw.listFixes);
  for (const f of fixes) fixNames[f.id] = f.label;
  $('#fix-list').replaceChildren(...fixes.map((f) => h('div', { class: 'card' },
    h('h2', {}, f.label, f.snapshot ? h('span', { class: 'pill' }, t('restore point')) : null),
    h('p', { class: 'muted' }, f.description),
    h('button', { class: 'primary', onclick: () => runFix(f.id) }, f.needsArg ? t('Choose…') : t('Run')))));
}

async function runFix(id, arg) {
  const label = fixNames[id] || id;
  if (!arg && id === 'linux.restartunit') {
    arg = await confirmBox(label, t('Name of the service to restart:'), { input: 'bluetooth.service' });
    if (!arg) return;
  } else if (!(await confirmBox(label + '?', t('Fjordwatch will run this now. You may be asked for your password or administrator permission. Progress is shown under Activity.')))) return;
  try {
    const r = await call(window.fw.runFix, label + '…', id, arg);
    if (r.note && r.next) {
      if (await confirmBox(label, r.note, { okText: fixNames[r.next] || t('Next step') })) return runFix(r.next);
      return;
    }
    await info(label, r.aborted ? t('Stopped before changing anything because no restore point could be made.') : r.note ? r.note : r.code === 0 ? t('Finished. Details are under Activity.') : t('Finished with code {n}. Details are under Activity.', { n: r.code }));
  } catch (e) { await info(t('Could not run ') + label, e.message); }
}

// ---------- weekly report ----------
async function loadReport() {
  try {
    const r = await call(window.fw.weeklyReport, t('Building report…'));
    const list = (title, items, empty) => h('div', { class: 'card' }, h('h2', {}, `${title} (${items.length})`),
      items.length ? h('ul', {}, items.map((x) => h('li', {}, x))) : h('p', { class: 'muted' }, empty));
    $('#rep-body').replaceChildren(
      h('div', { class: 'card' }, h('h2', {}, `${fmtTime(r.since)} – ${fmtTime(r.until)}`), h('p', { class: 'big' }, r.summary)),
      h('div', { class: 'grid' },
        list(t('Updates installed'), r.installed, t('No updates were installed.')),
        list(t('Crashes and errors'), r.crashes.map((c) => `${c.title} ×${c.count}`), t('No crashes. 🎉')),
        list(t('Repairs run'), r.fixes, t('No repairs were needed.'))));
  } catch (e) { errorBox($('#rep-body'), e); }
}
$('#rep-load').onclick = loadReport;

// ---------- activity ----------
async function loadLog() {
  const text = await call(window.fw.readLog);
  $('#log').textContent = text || t('Nothing yet.');
  $('#log').scrollTop = $('#log').scrollHeight;
}
window.fw.onLog((line) => { $('#log').textContent += line + '\n'; $('#log').scrollTop = $('#log').scrollHeight; });
window.fw.onProblemsChanged(() => scanProblems());
window.fw.onUpdatesChanged((u) => renderUpdates(u));

$('#btn-rp').onclick = async () => {
  if (!(await confirmBox(t('Create restore point?'), t('Saves the current state of the system so you can roll back later.')))) return;
  try {
    const r = await call(window.fw.restorePoint, t('Creating restore point…'));
    await info(t('Restore point'), r.ok ? t('Created with {m}.', { m: r.method }) : t('Could not create one. See Activity for details.'));
  } catch (e) { await info(t('Restore point'), e.message); }
};

// ---------- self-update ----------
function renderSelfUpdate(s) {
  const box = $('#selfupdate');
  const st = $('#su-status');
  st.textContent = s.state === 'current' ? t('You have the newest version.') : s.state === 'error' ? t('Could not check: ') + s.error : s.version ? t('Version {v} is available.', { v: s.version }) : '';
  if (s.state === 'available') {
    box.replaceChildren(h('span', {}, t('Version {v} is available.', { v: s.version })), h('button', { class: 'primary', onclick: async () => renderSelfUpdate(await call(window.fw.selfUpdateDownload, t('Downloading…'))) }, t('Download')));
  } else if (s.state === 'downloading') {
    box.replaceChildren(h('span', {}, t('Downloading update… {p} %', { p: s.percent || 0 })));
  } else if (s.state === 'ready') {
    box.replaceChildren(h('span', {}, t('Update ready.')), h('button', { class: 'primary', onclick: () => window.fw.selfUpdateInstall() }, t('Restart and update')));
  } else if (s.state === 'available-manual') {
    box.replaceChildren(h('span', {}, t('Version {v} is available.', { v: s.version })), h('button', { class: 'primary', onclick: () => window.fw.openUrl(s.url) }, t('Download')));
  } else { box.replaceChildren(); }
  box.classList.toggle('hidden', !box.childElementCount);
}
window.fw.onSelfUpdate(renderSelfUpdate);
$('#su-check').onclick = async () => { try { renderSelfUpdate(await call(window.fw.selfUpdateCheck, t('Checking…'))); } catch (e) { $('#su-status').textContent = e.message; } };

// ---------- settings ----------
async function loadSettings() {
  settings = await call(window.fw.getSettings);
  let dict = null;
  if (settings.lang !== 'en' && settings.lang !== 'nb') { try { dict = await call(window.fw.i18nDict, null, settings.lang); } catch {} }
  setLang(settings.lang, dict);
  // Hide languages whose translation is not in this build.
  if (Array.isArray(settings.langs)) for (const o of [...document.querySelectorAll('#settings select[name=language] option')]) if (o.value && !settings.langs.some((x) => x.code === o.value)) o.remove();
  translatePage();
  const f = $('#settings');
  for (const el of f.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') el.checked = !!settings[el.name]; else el.value = settings[el.name];
  }
  const win = settings.platform === 'windows';
  $('#platform').textContent = (win ? 'Windows' : 'Linux') + (settings.demo ? ' · demo' : '');
  $('#auto-scope').textContent = win ? t('(winget apps, with a restore point first)') : t('(Flatpak apps, with a snapshot first)');
  $('#allow-nosnap').classList.toggle('hidden', win);
  $('#dumps-card').classList.toggle('hidden', !win);
  $('#about-version').textContent = 'Fjordwatch ' + settings.version;
  if (settings.selfUpdate) renderSelfUpdate(settings.selfUpdate);
  $('#hidden-card').classList.toggle('hidden', !win);
  renderGameMode(settings.gameActive);
  loadCompanions();
  window.fw.aiHasKey().then((r) => { if (r.ok) $('#ai-key-status').textContent = r.data ? t('A key is saved.') : t('No key saved.'); });
  if (!settings.setupShown && !settings.demo) openSetup();
}
$('#settings').onsubmit = async (e) => {
  e.preventDefault();
  const s = {};
  for (const el of e.target.elements) {
    if (!el.name) continue;
    s[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
  }
  const before = lang();
  const r = await call(window.fw.setSettings, t('Saving…'), s);
  if (r.lang !== before) { location.reload(); return; }
  $('#settings-saved').classList.remove('hidden');
  setTimeout(() => $('#settings-saved').classList.add('hidden'), 1500);
};

// ---------- start ----------
(async () => {
  await loadSettings();
  await loadFixes();
  loadOverview();
})();


// =====================================================================
// v0.3: games, patterns, known issues, Ask Claude, disk wear, blocklist,
// setup checklist, companion apps
// =====================================================================

const fmtBytes = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB');

// ---------- patterns ----------
async function loadPatterns() {
  try {
    const list = await call(window.fw.patterns, t('Looking for patterns…'), 14);
    $('#patterns').replaceChildren(...list.map((p) => h('div', { class: 'card pattern' }, h('h2', {}, '🔎 ' + p.title), h('p', { class: 'small' }, p.text))));
  } catch { $('#patterns').replaceChildren(); }
}

// ---------- Ask Claude ----------
$('#ai-preview').onclick = async () => {
  const box = $('#ai-preview-box');
  if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
  try { box.textContent = await call(window.fw.aiPreview, t('Building report…')); box.classList.remove('hidden'); } catch (e) { box.textContent = e.message; box.classList.remove('hidden'); }
};
$('#ai-ask').onclick = async () => {
  const has = await call(window.fw.aiHasKey);
  if (!has) { await info(t('No API key'), t('Add your Anthropic API key under Settings → Ask Claude first.')); goto('settings'); return; }
  if (!(await confirmBox(t('Send the problem report to Claude?'), t('Your hardware details, recent errors and updates are sent to Anthropic\'s API. No personal files are included. Press “See what is sent” to read it first.')))) return;
  const out = $('#ai-answer');
  out.replaceChildren(h('p', { class: 'muted' }, t('Claude is thinking…')));
  try {
    const r = await call(window.fw.aiAsk, t('Asking Claude…'), $('#ai-question').value);
    out.replaceChildren(h('div', { class: 'ai-answer' }, ...renderMarkdown(r.answer)), h('p', { class: 'muted small' }, `${r.model || ''}${r.tokens ? ' · ' + r.tokens + ' tokens' : ''} · ` + t('AI answers can be wrong. Check before changing BIOS settings.')));
  } catch (e) { out.replaceChildren(h('div', { class: 'alert high' }, e.message)); }
};

// Minimal, safe markdown: headings, bullets, bold. Builds DOM nodes, never HTML.
function renderMarkdown(text) {
  const nodes = [];
  let list = null;
  const inline = (line) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
    return parts.map((p) => (p.startsWith('**') ? h('strong', {}, p.slice(2, -2)) : p.startsWith('`') ? h('code', {}, p.slice(1, -1)) : p));
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const li = line.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
    if (li) { if (!list) { list = h('ul'); nodes.push(list); } list.append(h('li', {}, ...inline(li[1]))); continue; }
    list = null;
    const hd = line.match(/^#{1,4}\s+(.*)$/);
    if (hd) nodes.push(h('h3', {}, ...inline(hd[1])));
    else if (line.trim()) nodes.push(h('p', {}, ...inline(line)));
  }
  return nodes;
}

$('#ai-key-save').onclick = async () => {
  const k = $('#ai-key').value.trim();
  if (!k) return;
  const r = await call(window.fw.aiSetKey, t('Saving…'), k);
  $('#ai-key').value = '';
  $('#ai-key-status').textContent = r.encrypted ? t('Key saved (encrypted).') : t('Key saved. This system has no keychain, so it is stored readable only by your user account.');
};
$('#ai-key-clear').onclick = async () => { await call(window.fw.aiSetKey, '', ''); $('#ai-key-status').textContent = t('No key saved.'); };

// ---------- disk wear ----------
function renderWear(list) {
  if (!list.length) { $('#wear-list').replaceChildren(h('p', { class: 'muted' }, t('No readings yet. Press “Check disks now”.'))); return; }
  $('#wear-list').replaceChildren(...list.map((d) => {
    const pr = d.projection;
    const bar = h('div', { class: 'bar' }, h('i'));
    if (d.wearPct != null) { bar.firstChild.style.width = Math.min(100, d.wearPct) + '%'; bar.firstChild.className = d.wearPct >= 80 ? 'hot' : d.wearPct >= 50 ? 'warm' : ''; }
    return h('div', { class: 'item' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, d.name), h('span', { class: d.ok === false ? 'bad' : 'ok' }, d.health || '')),
      d.wearPct != null ? h('div', { class: 'row small' }, h('span', { class: 'wear-label' }, t('Wear: {p} %', { p: d.wearPct })), bar) : h('div', { class: 'small muted' }, t('This drive does not report wear.')),
      h('div', { class: 'small muted' }, [
        d.writtenTB != null ? t('{tb} TB written', { tb: d.writtenTB }) : null,
        d.powerOnHours != null ? t('{h} hours on', { h: d.powerOnHours }) : null,
        d.tempC != null ? `${d.tempC} °C` : null,
        d.mediaErrors != null ? t('{n} media errors', { n: d.mediaErrors }) : null,
      ].filter(Boolean).join(' · ')),
      pr ? h('div', { class: 'small' }, pr.tooEarly ? t('Trend: needs readings at least a week apart (have {d} days).', { d: pr.days })
        : pr.yearsLeft == null ? t('Trend: wear is not increasing measurably.')
          : t('Trend: about {r} % per year — rated limit in roughly {y} years.', { r: pr.perYear, y: pr.yearsLeft })) : null,
      ...d.warnings.map((w) => h('div', { class: 'alert high small' }, w)));
  }));
}
$('#wear-check').onclick = async () => { try { renderWear(await call(window.fw.wearCheck, t('Reading disk health…'))); } catch (e) { errorBox($('#wear-list'), e); } };
async function loadWearStatus() { try { renderWear(await call(window.fw.wearStatus)); } catch {} }

// ---------- driver blocklist ----------
async function blockUpdate(it) {
  if (!(await confirmBox(t('Block this update?'), it.title + '\n\n' + t('Windows Update will not install it until you unblock it under “Blocked updates”. Use this for a driver version that caused problems.'), { okText: t('Block') }))) return;
  try { await call(window.fw.hideUpdate, t('Blocking…'), it.id, true); $('#upd-check').click(); loadHidden(); } catch (e) { await info(t('Could not block it'), e.message); }
}
async function loadHidden() {
  try {
    const list = await call(window.fw.hiddenUpdates, t('Reading blocked updates…'));
    $('#hidden-list').replaceChildren(...(list.length ? list.map((u) => h('div', { class: 'item row' }, h('span', { class: 'grow' }, u.title), h('button', { class: 'ghost', onclick: async () => { try { await call(window.fw.hideUpdate, t('Unblocking…'), u.id, false); loadHidden(); } catch (e) { await info(t('Could not unblock it'), e.message); } } }, t('Unblock'))))
      : [h('p', { class: 'muted' }, t('Nothing is blocked.'))]));
  } catch (e) { errorBox($('#hidden-list'), e); }
}
$('#hidden-load').onclick = loadHidden;

// ---------- games ----------
async function loadGames() {
  try {
    const g = await call(window.fw.games, t('Reading game crashes…'), 30);
    $('#games-summary').textContent = g.library.count ? t('{n} Steam games found in {l} library folder(s).', { n: g.library.count, l: g.library.libraries.length }) : t('No Steam library found. Crashes from other launchers are still detected by their install folder.');
    $('#game-badge').textContent = g.crashes.length;
    $('#game-badge').classList.toggle('hidden', !g.crashes.length);
    $('#games-crashes').replaceChildren(...(g.crashes.length ? g.crashes.map((c) => h('details', { class: 'item' },
      h('summary', { class: 'row' }, h('strong', { class: 'grow' }, c.name), h('span', { class: 'muted small' }, t('{n} crash(es) · last {d}', { n: c.count, d: fmtTime(c.last) }))),
      h('ul', { class: 'small' }, c.crashes.slice(0, 8).map((x) => h('li', {}, h('span', { class: 'muted' }, fmtTime(x.time) + ' — '), x.detail))),
      h('div', { class: 'actions' },
        c.appid ? h('button', { class: 'ghost', onclick: () => window.fw.openUrl('steam://validate/' + c.appid) }, t('Verify game files in Steam')) : null,
        c.appid ? h('button', { class: 'ghost', onclick: () => clearCaches(['steam:' + c.appid]) }, t('Clear this game\'s shader cache')) : null,
        h('button', { class: 'ghost', onclick: () => goto('timeline') }, t('Show on timeline')))))
      : [h('p', { class: 'ok' }, t('No game crashes found. 🎮'))]));
    $('#proton-card').classList.toggle('hidden', settings.platform === 'windows');
    $('#proton-list').replaceChildren(...(g.protonLogs.length ? g.protonLogs.map((l) => h('div', { class: 'item' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, l.name), h('span', { class: 'muted small' }, `${fmtTime(l.modified)} · ${l.sizeKB} KB`)),
      h('div', { class: 'small ' + (l.unhandled ? 'bad' : l.errors ? '' : 'ok') }, l.unhandled ? t('The game crashed (unhandled exception).') : t('{n} error line(s).', { n: l.errors })),
      l.sample ? h('pre', { class: 'sample' }, l.sample) : null))
      : [h('p', { class: 'muted' }, t('No Proton logs found.'))]));
    $('#sessions-list').replaceChildren(...(g.sessions.length ? g.sessions.map((s) => h('div', { class: 'item row small' }, h('span', { class: 'grow' }, s.name), h('span', { class: 'muted' }, `${fmtTime(s.start)} – ${s.end ? new Date(s.end).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '…'}`)))
      : [h('p', { class: 'muted' }, t('No game sessions recorded yet.'))]));
  } catch (e) { errorBox($('#games-crashes'), e); }
}
$('#games-load').onclick = loadGames;

async function loadShaders() {
  try {
    const list = await call(window.fw.shaderList, t('Measuring shader caches…'));
    const total = list.reduce((n, x) => n + x.bytes, 0);
    $('#shader-list').replaceChildren(...(list.length ? [
      ...list.map((x) => h('label', { class: 'item row' }, h('input', { type: 'checkbox', class: 'shader', 'data-id': x.id, checked: x.note !== 'steam' }), h('span', { class: 'grow' }, x.label, h('div', { class: 'small muted ellipsis' }, x.dir)), h('b', {}, fmtBytes(x.bytes)))),
      h('p', { class: 'muted small' }, t('Total: {s}', { s: fmtBytes(total) })),
    ] : [h('p', { class: 'muted' }, t('No shader caches found.'))]));
    $('#shader-clear').disabled = !list.length;
  } catch (e) { errorBox($('#shader-list'), e); }
}
$('#shader-load').onclick = loadShaders;
$('#shader-clear').onclick = () => clearCaches([...document.querySelectorAll('input.shader:checked')].map((c) => c.dataset.id));

async function clearCaches(ids) {
  if (!ids.length) return;
  if (!(await confirmBox(t('Clear shader caches?'), t('Close Steam and any running games first. Games will rebuild their shaders on the next launch, which can make the first few minutes stutter.')))) return;
  try {
    const r = await call(window.fw.shaderClear, t('Clearing…'), ids);
    await info(t('Shader caches cleared'), t('Freed {s}.', { s: fmtBytes(r.freed) }));
    loadShaders();
  } catch (e) { await info(t('Could not clear caches'), e.message); }
}

// ---------- game mode indicator ----------
function renderGameMode(g) {
  $('#gamemode').classList.toggle('hidden', !g);
  $('#gamemode').textContent = g ? t('🎮 Game mode: {n}', { n: g.name }) : '';
}
window.fw.onGameMode(renderGameMode);

// ---------- companion apps ----------
async function loadCompanions() {
  try {
    const list = await call(window.fw.companions);
    $('#companions').replaceChildren(...list.map((a) => h('button', { class: 'ghost small-btn', onclick: () => window.fw.launchCompanion(a.name) }, t('Open {n}', { n: a.name }))));
  } catch {}
}

// ---------- setup checklist ----------
async function loadSetup() {
  try {
    const items = await call(window.fw.setupChecks, t('Checking…'));
    $('#setup-list').replaceChildren(...items.map((it) => h('div', { class: 'item row' },
      h('span', { class: 'setup-state ' + (it.ok === true ? 'ok' : it.ok === false ? (it.required ? 'bad' : 'warn') : 'muted') }, it.ok === true ? '✔' : it.ok === false ? (it.required ? '✖' : '○') : '?'),
      h('div', { class: 'grow' }, h('strong', {}, it.label), it.required ? h('span', { class: 'pill' }, t('recommended')) : null, h('div', { class: 'small muted' }, it.description)),
      it.ok !== true && it.installable ? h('button', { class: 'primary', onclick: async () => {
        try { const r = await call(window.fw.setupInstall, t('Installing…'), it.id); if (r.code !== 0) await info(it.label, t('It did not finish. See Activity for details.')); } catch (e) { await info(it.label, e.message); }
        loadSetup();
      } }, it.ok === null ? t('Turn on') : t('Install')) : null,
      it.url && it.ok !== true ? h('button', { class: 'ghost', onclick: () => window.fw.openUrl(it.url) }, t('Get it')) : null)));
  } catch (e) { errorBox($('#setup-list'), e); }
}
function openSetup() { $('#setup').classList.remove('hidden'); loadSetup(); }
$('#setup-open').onclick = openSetup;
$('#setup-recheck').onclick = loadSetup;
$('#setup-close').onclick = () => { $('#setup').classList.add('hidden'); window.fw.setupShown(); };

// load-on-visit for new tabs

loadWearStatus();
