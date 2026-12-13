// Pages of the read-only remote view (phone or another PC). Plain HTML with no
// scripts: every page is rendered here from data the app hands over, and
// links carry the token. Nothing on these pages can change anything.
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SECTIONS = [
  ['', 'Overview', 'Oversikt'],
  ['tests', 'Tests', 'Tester'],
  ['problems', 'Problems', 'Problemer'],
  ['crashes', 'Crashes', 'Krasj'],
  ['advice', 'Advice', 'Råd'],
  ['hardware', 'Hardware', 'Maskinvare'],
  ['updates', 'Updates', 'Oppdateringer'],
  ['log', 'Activity', 'Logg'],
  ['settings', 'Settings', 'Innstillinger'],
];

const SEV = { high: '#e5636b', medium: '#e9a84a', low: '#7fa7c9', info: '#8ba3b8' };

function dur(sec, nb) {
  if (sec == null || !isFinite(sec)) return '–';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h ? `${h} ${nb ? 't' : 'h'} ${m} min` : m ? `${m} min` : `${sec} s`;
}
const bar = (f) => `<div class="bar"><i style="width:${Math.round(Math.max(0, Math.min(1, f || 0)) * 100)}%"></i></div>`;
const when = (iso, nb) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString(nb ? 'nb-NO' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
const sevTag = (s) => `<b style="color:${SEV[s] || SEV.info}">●</b>`;
const list = (items) => (items && items.length ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');

function shell({ title, host, version, time, section, token, refresh, body, nb }) {
  const t = (en, no) => (nb ? no : en);
  const q = `?token=${encodeURIComponent(token)}`;
  const nav = SECTIONS.map(([id, en, no]) => `<a href="/${id}${q}"${id === section ? ' class="on"' : ''}>${nb ? no : en}</a>`).join('');
  return `<!DOCTYPE html><html lang="${nb ? 'nb' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="Fjordwatch"><meta name="theme-color" content="#0d1620"><title>${esc(title)} — Fjordwatch</title>
<style>
*{box-sizing:border-box}body{font:15px/1.5 system-ui,-apple-system,sans-serif;background:#0d1620;color:#e4edf5;margin:0;padding:max(14px,env(safe-area-inset-top)) 14px 30px}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:0 0 6px}.m{color:#8ba3b8;font-size:13px}
nav{display:flex;gap:6px;overflow-x:auto;margin:12px -14px;padding:0 14px 4px;scrollbar-width:none}nav::-webkit-scrollbar{display:none}
nav a{flex:none;padding:6px 12px;border-radius:16px;background:#132130;border:1px solid #243a50;color:#cfe0ee;text-decoration:none;font-size:14px}nav a.on{background:#4fb3d9;color:#06131c;border-color:#4fb3d9;font-weight:600}
.card{background:#132130;border:1px solid #243a50;border-radius:12px;padding:12px 14px;margin:10px 0}.score{font-size:40px;font-weight:700;line-height:1.1}
ul{padding-left:18px;margin:6px 0}.ok{color:#5cc48c}.bad{color:#e5636b}.warn{color:#e9a84a}.live{color:#4fb3d9}a{color:#4fb3d9}
.bar{height:10px;background:#243a50;border-radius:5px;overflow:hidden;margin:8px 0}.bar i{display:block;height:100%;background:#4fb3d9}
table{width:100%;border-collapse:collapse;font-size:14px}td{padding:4px 0;border-bottom:1px solid #1d3042;vertical-align:top}td:last-child{text-align:right;padding-left:10px}
details summary{cursor:pointer;list-style:none}details summary::-webkit-details-marker{display:none}
pre{white-space:pre-wrap;word-break:break-word;font:12px/1.45 ui-monospace,Consolas,monospace;margin:0;color:#cfe0ee}
.pill{display:inline-block;font-size:12px;padding:1px 8px;border-radius:10px;background:#243a50;color:#cfe0ee;margin-left:4px}
</style></head><body>
<h1>${esc(host)}</h1><div class="m">Fjordwatch ${esc(version)} · ${t('updated', 'oppdatert')} ${esc(new Date(time).toLocaleTimeString(nb ? 'nb-NO' : 'en-GB'))}${refresh ? ` · ${t('refreshes by itself', 'oppdateres av seg selv')}` : ''}</div>
<nav>${nav}</nav>
${body}
<p class="m">${t('Read-only. Nothing can be changed from here.', 'Bare lesing. Ingenting kan endres herfra.')}</p></body></html>`;
}

// ---------- the sections ----------

function testCards(tests, nb, full) {
  const t = (en, no) => (nb ? no : en);
  let html = '';
  const s = tests.stress;
  if (s) {
    const errs = s.errors.cpu + s.errors.ram + s.errors.gpu;
    if (s.running) {
      html += `<div class="card"><b class="live">● ${t('Stress test running', 'Stresstest kjører')}</b><div class="m">${esc(s.scenario || '')} · ${t('stage', 'trinn')} ${s.stage}/${s.stages} · ${esc(s.parts.join(' + '))}</div>${bar(s.total ? s.elapsed / s.total : 0)}<div>${t('Time left', 'Tid igjen')}: <b>${dur(s.total - s.elapsed, nb)}</b></div><div>${t('Errors', 'Feil')}: <b class="${errs ? 'bad' : 'ok'}">${errs}</b> <span class="m">(CPU ${s.errors.cpu} · RAM ${s.errors.ram} · GPU ${s.errors.gpu})</span></div></div>`;
    } else if (s.result) {
      const r = s.result;
      const head = r.passed ? `<b class="ok">✔ ${t('Stress test passed', 'Stresstest bestått')}</b>` : r.reason === 'stopped' ? `<b>${t('Stress test stopped', 'Stresstest stoppet')}</b>` : `<b class="bad">✖ ${t('Stress test found problems', 'Stresstesten fant problemer')}</b>`;
      html += `<div class="card">${head}<div class="m">${esc(s.scenario || '')} · ${r.minutes} min · ${t('errors', 'feil')} ${errs} · ${t('system errors', 'systemfeil')} ${r.system}</div></div>`;
    }
  }
  const m = tests.mem;
  if (m) {
    if (m.running) {
      const byTest = full && m.byTest && Object.keys(m.byTest).length ? `<div class="m">${t('Errors found by', 'Feil funnet av')}: ${esc(Object.entries(m.byTest).map(([k, n]) => `${k} ${n}`).join(', '))}</div>` : '';
      html += `<div class="card"><b class="live">● ${t('Memory test running', 'Minnetest kjører')}</b><div class="m">${m.allocating ? t('Reserving memory…', 'Reserverer minne…') : esc(m.test)} · ${m.gb.toFixed(1)} GB · ${t('pass', 'runde')} ${m.pass || 1}${m.passes ? '/' + m.passes : ''}</div>${bar(m.progress)}<div>${m.passes ? `${t('Time left', 'Tid igjen')}: <b>${dur(m.eta, nb)}</b> · ` : ''}${(m.gbPerSec || 0).toFixed(1)} GB/s · ${t('running for', 'har kjørt i')} ${dur(m.elapsed, nb)}</div><div>${t('Errors', 'Feil')}: <b class="${m.errors ? 'bad' : 'ok'}">${m.errors}</b></div>${byTest}</div>`;
    } else {
      const head = m.failed || m.errors ? `<b class="bad">✖ ${esc(m.title)}</b>` : `<b class="ok">✔ ${esc(m.title)}</b>`;
      html += `<div class="card">${head}<div class="m">${t('Memory test', 'Minnetest')} · ${m.gb.toFixed(1)} GB · ${m.passes} ${t('pass(es)', 'runde(r)')} · ${esc(when(m.time, nb))}</div></div>`;
    }
  }
  return html;
}

function overview(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const probs = (d.problems || []).map((p) => `<li>${sevTag(p.severity)} ${esc(p.title)} <span class="m">${p.count}×</span></li>`).join('') || `<li class="ok">${t('No problems', 'Ingen problemer')}</li>`;
  const temps = (d.temps || []).map((x) => `<tr><td>${esc(x.name)}</td><td><b>${esc(x.value)} ${esc(x.unit)}</b></td></tr>`).join('');
  return `${testCards(d.tests || {}, nb, false)}
<div class="card"><div class="score">${d.health ? d.health.score : '–'}</div><div>${d.health ? esc(d.health.label) : ''}</div>${d.game ? `<div class="m">🎮 ${esc(d.game)}</div>` : ''}</div>
<div class="card"><h2>${t('Problems (last 2 days)', 'Problemer (siste 2 dager)')}</h2><ul>${probs}</ul></div>
${temps ? `<div class="card"><h2>${t('Temperatures', 'Temperaturer')}</h2><table>${temps}</table></div>` : ''}
<div class="card"><b>${t('Updates waiting', 'Ventende oppdateringer')}:</b> ${d.updates == null ? '–' : d.updates}</div>`;
}

function tests(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const now = testCards(d.live || {}, nb, true) || `<div class="card m">${t('No test is running.', 'Ingen test kjører nå.')}</div>`;
  const mem = (d.memHistory || []).map((r) => `<tr><td>${r.errors || r.reason === 'crash' ? '<b class="bad">✖</b>' : '<b class="ok">✔</b>'} ${esc(r.diag ? r.diag.title : '')}<div class="m">${esc(r.preset || '')} · ${((r.bytes || 0) / 2 ** 30).toFixed(1)} GB · ${r.passes || 0} ${t('pass(es)', 'runde(r)')}</div></td><td class="m">${esc(when(r.time, nb))}</td></tr>`).join('');
  const stress = (d.stressHistory || []).map((a) => `<tr><td>${a.ok ? '<b class="ok">✔</b>' : '<b class="bad">✖</b>'} ${esc(a.title)}</td><td class="m">${esc(when(a.time, nb))}</td></tr>`).join('');
  return `${now}
<div class="card"><h2>${t('Memory tests', 'Minnetester')}</h2>${mem ? `<table>${mem}</table>` : `<div class="m">${t('None yet.', 'Ingen ennå.')}</div>`}</div>
<div class="card"><h2>${t('Stress tests', 'Stresstester')}</h2>${stress ? `<table>${stress}</table>` : `<div class="m">${t('None yet.', 'Ingen ennå.')}</div>`}</div>`;
}

function problems(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const ps = d.problems || [];
  if (!ps.length) return `<div class="card ok">${t('No problems found in the last 7 days.', 'Ingen problemer funnet de siste 7 dagene.')}</div>`;
  return `<div class="m">${t('Last 7 days, newest first. Tap one for details.', 'Siste 7 dager, nyeste først. Trykk for detaljer.')}</div>` + ps.map((p) => `<div class="card"><details><summary>${sevTag(p.severity)} <b>${esc(p.title)}</b> <span class="pill">${p.count}×</span><div class="m">${t('last', 'sist')} ${esc(when(p.last, nb))}</div></summary>
${p.explanation ? `<p>${esc(p.explanation)}</p>` : ''}${p.advice && p.advice.length ? `<b>${t('What to do', 'Hva du kan gjøre')}</b>${list(p.advice)}` : ''}${(p.known || []).map((k) => `<p><b>${esc(k.title)}</b><br>${esc(k.text || '')}</p>`).join('')}${p.sample ? `<div class="m">${t('Example from the log', 'Eksempel fra loggen')}:</div><pre>${esc(String(p.sample).slice(0, 600))}</pre>` : ''}</details></div>`).join('');
}

function crashes(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const st = { new: t('New', 'Ny'), watching: t('Watching', 'Følges med'), seen: t('Seen', 'Sett'), resolved: t('Solved', 'Løst') };
  const cs = d.crashes || [];
  if (!cs.length) return `<div class="card ok">${t('No crash cases.', 'Ingen krasjsaker.')}</div>`;
  return cs.map((c) => `<div class="card"><details><summary>${sevTag(c.severity)} <b>${esc(c.title)}</b> <span class="pill">${esc(st[c.status] || c.status)}</span><div class="m">${c.count}× · ${t('last', 'sist')} ${esc(when(c.last, nb))}${c.status !== 'resolved' && c.daysQuiet ? ` · ${t('quiet for', 'stille i')} ${c.daysQuiet}/${c.quietGoal} ${t('days', 'dager')}` : ''}</div></summary>
${c.explanation ? `<p>${esc(c.explanation)}</p>` : ''}${(c.tried || []).length ? `<b>${t('Tried', 'Prøvd')}</b><ul>${c.tried.map((x) => `<li>${esc(x.title || x.step || '')} <span class="m">${esc(when(x.at, nb))}${x.result ? ' · ' + esc(x.result) : ''}</span></li>`).join('')}</ul>` : ''}${c.nextTitle ? `<p><b>${t('Next step', 'Neste steg')}:</b> ${esc(c.nextTitle)}</p>` : ''}</details></div>`).join('');
}

function advice(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const fs = (d.findings || []).filter((f) => !f.dismissed);
  const imp = { high: t('big gain', 'stor gevinst'), medium: t('some gain', 'noe gevinst'), low: t('small gain', 'liten gevinst') };
  const body = fs.length ? fs.map((f) => `<div class="card"><details><summary><b>${esc(f.title)}</b>${f.impact ? ` <span class="pill">${esc(imp[f.impact] || f.impact)}</span>` : ''}${f.evidence ? `<div class="m">${esc(f.evidence)}</div>` : ''}</summary>${f.detail ? `<p>${esc(f.detail)}</p>` : ''}${list(f.steps)}</details></div>`).join('') : `<div class="card ok">${t('Nothing to improve right now.', 'Ingenting å forbedre akkurat nå.')}</div>`;
  const applied = (d.applied || []).length ? `<div class="card"><h2>${t('Already changed by Fjordwatch', 'Allerede endret av Fjordwatch')}</h2>${list(d.applied.map((a) => a.title || a.id))}</div>` : '';
  return body + applied;
}

function hardware(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const o = d.overview || {};
  const rows = (o.rows || []).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
  const gpus = (o.gpus || []).map((g) => `<tr><td>${esc(g.name)}</td><td class="m">${esc(g.driver || '')}</td></tr>`).join('');
  const s = d.sensors || {};
  const temps = (s.temps || []).map((x) => `<tr><td>${esc(x.name)}</td><td><b class="${x.value >= 90 ? 'bad' : x.value >= 80 ? 'warn' : ''}">${esc(x.value)} °C</b></td></tr>`).join('');
  const fans = (s.fans || []).map((f) => `<tr><td>${esc(f.name)}</td><td><b>${esc(f.rpm)}</b> RPM</td></tr>`).join('');
  const power = (s.power || []).map((p) => `<tr><td>${esc(p.name)}</td><td><b>${esc(p.watts)}</b> W</td></tr>`).join('');
  const disks = (o.disks || []).map((x) => `<tr><td>${esc(x.name)}<div class="m">${esc(x.detail || '')}</div></td><td><b class="${x.ok ? 'ok' : 'bad'}">${esc(x.health || '')}</b></td></tr>`).join('');
  const wear = (d.wear || []).map((w) => `<tr><td>${esc(w.name || w.model || w.id || '')}</td><td>${w.used != null ? esc(w.used) + ' %' : ''} ${w.written != null ? `<span class="m">${esc(w.written)}</span>` : ''}</td></tr>`).join('');
  const warns = (o.warnings || []).length ? `<div class="card"><h2 class="warn">${t('Warnings', 'Advarsler')}</h2>${list(o.warnings.map((w) => (typeof w === 'string' ? w : w.text || w.title || '')))}</div>` : '';
  const card = (h, rowsHtml) => (rowsHtml ? `<div class="card"><h2>${h}</h2><table>${rowsHtml}</table></div>` : '');
  return warns + card(t('System', 'System'), rows) + card(t('Graphics', 'Skjermkort'), gpus) + card(t('Temperatures', 'Temperaturer'), temps) + card(t('Fans and pumps', 'Vifter og pumper'), fans) + card(t('Power', 'Effekt'), power) + card(t('Disks', 'Disker'), disks) + card(t('Disk wear', 'Diskslitasje'), wear)
    + (s.source === null && !temps ? `<div class="card m">${t('Temperature sensors are not set up on this PC.', 'Temperatursensorene er ikke satt opp på denne PC-en.')}</div>` : '');
}

function updates(d, nb) {
  const t = (en, no) => (nb ? no : en);
  if (!d.updates) return `<div class="card m">${t('Fjordwatch has not checked for updates since it started. It checks by itself regularly.', 'Fjordwatch har ikke sett etter oppdateringer siden den startet. Den sjekker av seg selv jevnlig.')}</div>`;
  const gs = (d.updates.groups || []).filter((g) => g.items.length);
  const head = `<div class="m">${t('Checked', 'Sjekket')} ${esc(when(d.checked, nb))}</div>`;
  if (!gs.length) return head + `<div class="card ok">${t('Everything is up to date.', 'Alt er oppdatert.')}</div>`;
  return head + gs.map((g) => `<div class="card"><h2>${esc(g.title)} <span class="pill">${g.items.length}</span></h2><table>${g.items.map((i) => `<tr><td>${esc(i.title)}</td><td class="m">${esc(i.detail || '')}</td></tr>`).join('')}</table></div>`).join('');
}

function log(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const lines = String(d.log || '').split('\n').filter(Boolean).slice(-250).reverse();
  return `<div class="m">${t('Newest first.', 'Nyeste først.')}</div><div class="card"><pre>${esc(lines.join('\n')) || t('Empty.', 'Tom.')}</pre></div>`;
}

const SECRET = /token|key|webhook|ntfy|password|secret|pin/i;
function settings(d, nb) {
  const t = (en, no) => (nb ? no : en);
  const rows = Object.entries(d.settings || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => {
    let val;
    if (SECRET.test(k)) val = v ? `<span class="m">${t('set (hidden)', 'satt (skjult)')}</span>` : `<span class="m">–</span>`;
    else if (typeof v === 'boolean') val = v ? `<b class="ok">${t('on', 'på')}</b>` : `<span class="m">${t('off', 'av')}</span>`;
    else if (v && typeof v === 'object') val = `<span class="m">${esc(JSON.stringify(v).slice(0, 200))}</span>`;
    else val = esc(v === '' || v == null ? '–' : v);
    return `<tr><td>${esc(k)}</td><td>${val}</td></tr>`;
  }).join('');
  return `<div class="card"><table>${rows}</table></div><div class="m">${t('Passwords, keys and addresses for notifications are hidden.', 'Passord, nøkler og varslingsadresser er skjult.')}</div>`;
}

const RENDER = { '': overview, tests, problems, crashes, advice, hardware, updates, log, settings };
const sectionIds = () => Object.keys(RENDER);

function render(section, data, ctx) {
  const nb = ctx.lang === 'nb';
  const meta = SECTIONS.find((x) => x[0] === section) || SECTIONS[0];
  const fn = RENDER[section] || overview;
  const live = !!(ctx.live);
  const refresh = section === '' || section === 'tests' ? (live ? 5 : 30) : section === 'hardware' ? 10 : 0;
  return shell({ title: nb ? meta[2] : meta[1], host: ctx.host, version: ctx.version, time: Date.now(), section, token: ctx.token, refresh, body: fn(data || {}, nb), nb });
}

module.exports = { render, sectionIds, SECTIONS, esc, dur };
