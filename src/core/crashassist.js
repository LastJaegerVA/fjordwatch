// Crash assistant: turns crash-type problems into tracked cases ("incidents")
// with a ranked fix plan, remembers which fixes were tried, notices when a
// crash comes back after a fix, and closes cases that stay quiet.
// Also contains the live log watcher that triggers a scan soon after a crash.
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const { spawn } = require('child_process');
const { L } = require('./i18n');

const DAY = 864e5;
const QUIET_DAYS = 7;          // no recurrence for this long after a fix → solved
const FADE_DAYS = 14;          // no recurrence at all for this long → went away by itself
const CRASH_RULES = new Set(['win.bsod', 'win.kp41', 'win.whea', 'win.tdr', 'win.unexpected', 'win.appcrash', 'win.hang', 'lx.coredump', 'lx.gpuhang', 'lx.mce', 'lx.oom']);

const isCrash = (p) => p && !p.noise && !p.resolved && CRASH_RULES.has(p.rule) && (p.severity === 'high' || p.severity === 'medium');
const ms = (iso) => (iso ? Date.parse(iso) : 0);

// Which part of the PC a crash most likely points at.
function category(p) {
  const k = `${p.rule} ${p.key}`;
  if (/whea|kp41|mce|unexpected/i.test(k)) return 'hw';
  if (/MEMORY_MANAGEMENT|PAGE_FAULT/i.test(k)) return 'ram';
  if (/tdr|gpuhang|VIDEO_TDR/i.test(k)) return 'gpu';
  if (/oom/i.test(k)) return 'memory';
  if (/appcrash|coredump|hang/i.test(k)) return 'app';
  return 'driver';
}

// Build the ordered fix plan. Cheapest and most likely first; tests that
// take an hour come after one-click fixes; asking Claude is the last resort.
function buildPlan(p, { suspects = [], platform = 'windows' } = {}) {
  const steps = [];
  const cat = category(p);
  const s = suspects.find((x) => x.crash === p.title && x.rollback);
  if (s) {
    steps.push({
      id: 'rollback', kind: 'rollback', rollbackId: s.rollback.id,
      title: L('Undo the changes made just before it started', 'Angre endringene som ble gjort rett før det startet'),
      detail: L('This crash first appeared after: ', 'Dette krasjet dukket først opp etter: ') + s.changes.map((c) => c.title).slice(0, 3).join(', '),
    });
  }
  for (const k of p.known || []) steps.push({ id: 'known:' + k.id, kind: 'advice', title: k.title, detail: k.text, link: k.link || null });
  for (const f of p.fixes || []) {
    if (f.id === 'updates') steps.push({ id: 'fix:updates', kind: 'goto', tab: 'updates', title: L('Install pending driver and system updates', 'Installer ventende driver- og systemoppdateringer') });
    else if (f.id === 'dumps') { if (platform === 'windows') steps.push({ id: 'fix:dumps', kind: 'goto', tab: 'problems', title: L('Read the crash dump to see which driver caused it', 'Les krasjdumpen for å se hvilken driver som var årsaken') }); }
    else steps.push({ id: 'fix:' + f.id + (f.arg ? ':' + f.arg : ''), kind: 'fix', fixId: f.id, arg: f.arg || null, title: f.label || null });
  }
  if (cat === 'app' && p.rule === 'lx.coredump') steps.push({ id: 'fix:reinstall', kind: 'advice', title: L('Update or reinstall the program that crashed', 'Oppdater eller installer programmet som krasjet på nytt'), detail: L('If it keeps crashing after a system update, check the program’s issue tracker or the CachyOS forum.', 'Hvis det fortsetter å krasje etter en systemoppdatering, sjekk programmets feilsporer eller CachyOS-forumet.') });
  if (cat === 'memory') steps.push({ id: 'goto:perf', kind: 'goto', tab: 'optimise', title: L('See what is using the memory', 'Se hva som bruker minnet'), detail: L('The performance advisor lists programs that use a lot of memory or keep growing.', 'Ytelsesrådgiveren viser programmer som bruker mye minne eller vokser hele tiden.') });
  const tests = { hw: ['cpu', 'expo'], ram: ['expo'], gpu: ['gpu'], driver: [] }[cat] || [];
  for (const sc of tests) steps.push({ id: 'test:' + sc, kind: 'test', scenario: sc, title: sc === 'expo' ? L('Test the memory (stress test)', 'Test minnet (stresstest)') : sc === 'gpu' ? L('Test the graphics card (stress test)', 'Test skjermkortet (stresstest)') : L('Test CPU stability (stress test)', 'Test stabiliteten til prosessoren (stresstest)') });
  for (const [i, a] of (p.advice || []).entries()) steps.push({ id: 'advice:' + i, kind: 'advice', title: a });
  steps.push({ id: 'ai', kind: 'ai', title: L('Ask Claude for a diagnosis', 'Spør Claude om en diagnose') });
  // De-duplicate by id (rules can list the same fix twice).
  return steps.filter((x, i) => steps.findIndex((y) => y.id === x.id) === i);
}

function nextStep(inc) {
  const done = new Set((inc.tried || []).map((t) => t.step));
  return (inc.steps || []).find((s) => !done.has(s.id) && !(inc.skipped || []).includes(s.id)) || null;
}

// Merge a fresh scan into the stored incidents.
// Returns { incidents, events } where events say what changed, for notifications.
function updateIncidents(incidents, problems, { now = Date.now(), suspects = [], platform } = {}) {
  const out = { ...incidents };
  const events = [];
  for (const p of problems) {
    if (!isCrash(p)) continue;
    const old = out[p.key];
    if (!old) {
      out[p.key] = {
        key: p.key, rule: p.rule, title: p.title, severity: p.severity, category: category(p), explanation: p.explanation,
        first: p.first, last: p.last, count: p.count, status: 'new', opened: new Date(now).toISOString(),
        steps: buildPlan(p, { suspects, platform }), tried: [], skipped: [],
      };
      events.push({ type: 'new', key: p.key });
      continue;
    }
    const inc = { ...old, title: p.title, explanation: p.explanation, severity: p.severity };
    // Keep the plan fresh (new known issues, new rollback suspects), but keep ids stable.
    inc.steps = buildPlan(p, { suspects, platform });
    if (ms(p.last) > ms(old.last)) {
      inc.count = (old.count || 0) + 1;
      inc.last = p.last;
      const pending = (inc.tried || []).filter((t) => t.result === 'pending' && ms(t.at) < ms(p.last));
      if (pending.length) {
        inc.tried = inc.tried.map((t) => (pending.includes(t) ? { ...t, result: 'didnt-help' } : t));
        inc.status = 'new';
        events.push({ type: 'recurred', key: p.key, step: pending[pending.length - 1].step });
      } else if (old.status === 'resolved') {
        inc.status = 'new'; inc.reopened = (old.reopened || 0) + 1;
        events.push({ type: 'reopened', key: p.key });
      } else {
        events.push({ type: 'again', key: p.key });
      }
    }
    out[p.key] = inc;
  }
  // Close cases that stayed quiet.
  for (const [key, inc] of Object.entries(out)) {
    if (inc.status === 'resolved') continue;
    const lastTry = Math.max(0, ...(inc.tried || []).map((t) => ms(t.at)));
    const quietSince = Math.max(ms(inc.last), lastTry);
    if (inc.status === 'watching' && now - quietSince >= QUIET_DAYS * DAY) {
      out[key] = { ...inc, status: 'resolved', resolved: new Date(now).toISOString(), how: 'fix', tried: (inc.tried || []).map((t) => (t.result === 'pending' ? { ...t, result: 'helped' } : t)) };
      events.push({ type: 'resolved', key });
    } else if (now - ms(inc.last) >= FADE_DAYS * DAY) {
      out[key] = { ...inc, status: 'resolved', resolved: new Date(now).toISOString(), how: 'quiet' };
      events.push({ type: 'resolved', key });
    }
  }
  // Drop solved cases after 90 days so the file stays small.
  for (const [key, inc] of Object.entries(out)) if (inc.status === 'resolved' && now - ms(inc.resolved) > 90 * DAY) delete out[key];
  return { incidents: out, events };
}

// The user tried a step (or Fjordwatch ran it). Start watching for recurrence.
function markTried(inc, stepId, { now = Date.now(), note } = {}) {
  const tried = (inc.tried || []).filter((t) => t.step !== stepId);
  tried.push({ step: stepId, at: new Date(now).toISOString(), result: 'pending', note: note || undefined });
  return { ...inc, tried, status: 'watching' };
}

function skipStep(inc, stepId) { return { ...inc, skipped: [...new Set([...(inc.skipped || []), stepId])] }; }

function listIncidents(incidents, now = Date.now()) {
  const order = { new: 0, watching: 1, seen: 2, resolved: 3 };
  return Object.values(incidents).map((inc) => {
    const n = nextStep(inc);
    const lastTry = (inc.tried || []).filter((t) => t.result === 'pending').slice(-1)[0];
    return { ...inc, next: n ? n.id : null, daysQuiet: Math.floor((now - Math.max(ms(inc.last), lastTry ? ms(lastTry.at) : 0)) / DAY), quietGoal: QUIET_DAYS };
  }).sort((a, b) => order[a.status] - order[b.status] || (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1) || ms(b.last) - ms(a.last));
}

// ---------- live watcher ----------
// Linux: follows the journal (errors and worse) and calls onHit for new lines.
// Windows: asks the event log once a minute whether a new error was written.
// onHit is debounced by the caller-supplied minimum gap.
function startWatcher({ platform, onHit, psRun, minGapMs = 45e3 }) {
  let last = 0, timer = null, proc = null, poll = null, stopped = false;
  const hit = () => {
    if (timer || stopped) return;
    const wait = Math.max(15e3, minGapMs - (Date.now() - last));
    timer = setTimeout(() => { timer = null; last = Date.now(); onHit(); }, wait);
  };
  if (platform === 'linux') {
    const start = () => {
      if (stopped) return;
      try {
        proc = spawn('journalctl', ['-f', '-n', '0', '-q', '-o', 'cat', '-p', '3'], { stdio: ['ignore', 'pipe', 'ignore'] });
        proc.stdout.on('data', () => hit());
        proc.on('error', () => {});
        proc.on('exit', () => { proc = null; if (!stopped) setTimeout(start, 60e3); });
      } catch {}
    };
    start();
  } else if (platform === 'windows' && psRun) {
    let since = new Date();
    poll = setInterval(async () => {
      const from = since; since = new Date();
      try {
        const n = Number(String(await psRun(`(Get-WinEvent -FilterHashtable @{ LogName='System','Application'; Level=1,2; StartTime=[datetime]'${from.toISOString()}' } -MaxEvents 5 -ErrorAction SilentlyContinue | Measure-Object).Count`)).trim());
        if (n > 0) hit();
      } catch {}
    }, 60e3);
  }
  return { stop() { stopped = true; if (timer) clearTimeout(timer); if (poll) clearInterval(poll); if (proc) try { proc.kill(); } catch {} } };
}

module.exports = { isCrash, category, buildPlan, nextStep, updateIncidents, markTried, skipStep, listIncidents, startWatcher, QUIET_DAYS, CRASH_RULES };
