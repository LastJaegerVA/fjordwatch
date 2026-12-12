// v0.5 window logic: crash assistant and performance advisor.
// Uses h(), t(), call(), goto(), confirmBox(), info() from app.js and
// SCENARIOS()/loadStressTab()/chooseScenario() from app4.js.

// ---------- crash assistant ----------
const STATUS = () => ({ new: t('Needs attention'), watching: t('Watching'), seen: t('Seen'), resolved: t('Solved') });
const RESULT = () => ({ helped: t('Fixed it'), 'didnt-help': t('Did not help'), pending: t('Trying now') });

const stepLabel = (s) => s.title || fixNames[s.fixId] || s.fixId || s.id;

async function ensureFixNames() {
  if (Object.keys(fixNames).length) return;
  try { for (const f of await call(window.fw.listFixes)) fixNames[f.id] = f.label; } catch {}
}

function crashBadge(list) {
  const n = list.filter((x) => x.status === 'new').length;
  $('#crash-badge').textContent = n; $('#crash-badge').classList.toggle('hidden', !n);
}

async function crashAct(fn, label, ...args) {
  try { renderCrashes(await call(fn, label, ...args)); } catch (e) { await info(t('Something went wrong'), e.message); }
}
const tried = (inc, s, note) => crashAct(window.fw.crashesTried, t('Saving…'), inc.key, s.id, note);
const skip = (inc, s) => crashAct(window.fw.crashesSkip, t('Saving…'), inc.key, s.id);

async function doStep(inc, s) {
  if (s.kind === 'fix') {
    const label = stepLabel(s);
    if (!(await confirmBox(label + '?', t('Fjordwatch will run this now. You may be asked for your password or administrator permission. Progress is shown under Activity.')))) return;
    try {
      const r = await call(window.fw.runFix, label + '…', s.fixId, s.arg || undefined);
      if (r && r.aborted) return info(label, t('Stopped before changing anything because no restore point could be made.'));
      if (r && r.code !== 0) return info(label, t('Finished with code {n}. Details are under Activity.', { n: r.code }));
      await tried(inc, s);
      if (r && r.note && r.next) { if (await confirmBox(label, r.note, { okText: fixNames[r.next] || t('Next step') })) runFix(r.next); return; }
      if (r && r.note) await info(label, r.note);
      await info(label, t('Done. Fjordwatch now watches for {n} days. If the crash comes back, it moves on to the next step.', { n: inc.quietGoal }));
    } catch (e) { info(t('Could not run ') + label, e.message); }
  } else if (s.kind === 'rollback') {
    const ok = await confirmBox(t('Roll back to #{id}?', { id: s.rollbackId }), s.detail + '\n\n' + t('Changes made after that point are undone. You can undo the rollback from Restore points.'), { danger: true, okText: t('Roll back') });
    if (!ok) return;
    try {
      const r = await call(window.fw.rollback, t('Rolling back…'), s.rollbackId);
      if (r && r.aborted) return info(t('Nothing was changed'), t('A restore point could not be made first, so Fjordwatch stopped.'));
      await tried(inc, s);
      if (r && r.code === 0 && !r.opened) await info(t('Rollback finished'), t('Restart the computer now to finish.'));
    } catch (e) { info(t('Rollback failed'), e.message); }
  } else if (s.kind === 'test' && s.scenario === 'expo') {
    goto('memtest');
  } else if (s.kind === 'test') {
    goto('stress');
    await loadStressTab();
    const sc = SCENARIOS().find((x) => x.id === s.scenario);
    if (sc) chooseScenario(sc);
  } else if (s.kind === 'goto') {
    goto(s.tab);
  } else if (s.kind === 'ai') {
    goto('problems');
    $('#ai-question').value = t('Why does this keep happening: {x}?', { x: inc.title });
    $('#ai-card').scrollIntoView();
  }
}

function stepButtons(inc, s) {
  const b = [];
  if (s.kind === 'fix') b.push(h('button', { class: 'primary', onclick: () => doStep(inc, s) }, t('Run fix')));
  if (s.kind === 'rollback') b.push(h('button', { class: 'primary', onclick: () => doStep(inc, s) }, t('Roll back')));
  if (s.kind === 'test') {
    b.push(h('button', { class: 'primary', onclick: () => doStep(inc, s) }, t('Open stress test')));
    b.push(h('button', { class: 'ghost', onclick: () => skip(inc, s) }, t('Test passed')));
    b.push(h('button', { class: 'ghost', onclick: async () => {
      await tried(inc, s, 'test failed');
      info(t('The test found errors'), s.scenario === 'expo'
        ? t('The memory is unstable. Turn off EXPO/XMP in the BIOS (or lower the speed one step) and test again. If it still fails at default settings, a memory module may be faulty.')
        : s.scenario === 'gpu' ? t('The graphics card is unstable. Remove any overclock or undervolt, reinstall the driver cleanly and test again. If it still fails, check temperatures and the power cables.')
          : t('The processor is unstable. Turn off PBO/Curve Optimizer or undervolts in the BIOS and test again. If it still fails at default settings, update the BIOS and check cooling.'));
    } }, t('Found errors')));
  }
  if (s.kind === 'goto') { b.push(h('button', { class: 'primary', onclick: () => doStep(inc, s) }, t('Open'))); b.push(h('button', { class: 'ghost', onclick: () => tried(inc, s) }, t('I have done this'))); }
  if (s.kind === 'advice') {
    if (s.link) b.push(h('button', { class: 'ghost', onclick: () => window.fw.openUrl(s.link) }, t('Read more')));
    b.push(h('button', { class: 'primary', onclick: () => tried(inc, s) }, t('I have done this')));
  }
  if (s.kind === 'ai') b.push(h('button', { class: 'primary', onclick: () => doStep(inc, s) }, t('Ask Claude')));
  if (s.kind !== 'test' && s.kind !== 'ai') b.push(h('button', { class: 'ghost', onclick: () => skip(inc, s) }, t('Skip')));
  return h('div', { class: 'actions' }, b);
}

function renderCase(inc) {
  const byStep = Object.fromEntries((inc.tried || []).map((x) => [x.step, x]));
  const skipped = new Set(inc.skipped || []);
  const solved = inc.status === 'resolved';
  const pending = (inc.tried || []).filter((x) => x.result === 'pending').slice(-1)[0];
  return h('div', { class: 'card case sev-' + inc.severity + (solved ? ' solved' : '') },
    h('div', { class: 'row' },
      h('span', { class: 'pill case-' + inc.status }, STATUS()[inc.status] || inc.status),
      h('strong', { class: 'grow' }, inc.title),
      h('span', { class: 'muted small' }, t('{n}× · last {d}', { n: inc.count, d: fmtTime(inc.last) }))),
    h('p', { class: 'small' }, inc.explanation),
    inc.status === 'watching' && pending ? h('div', { class: 'alert medium small' }, t('Trying “{s}”. No crash for {d} of {n} days.', { s: stepLabel(inc.steps.find((x) => x.id === pending.step) || { id: pending.step }), d: Math.min(inc.daysQuiet, inc.quietGoal), n: inc.quietGoal }),
      (() => { const b = h('div', { class: 'tbar' }, h('i')); b.firstChild.style.width = Math.round(Math.min(1, inc.daysQuiet / inc.quietGoal) * 100) + '%'; return b; })()) : null,
    solved ? h('div', { class: 'alert ok-bg small' }, inc.how === 'fix' ? t('Solved: no crash for {n} days after the fix.', { n: inc.quietGoal }) : inc.how === 'manual' ? t('You marked this as solved.') : t('It has not happened for two weeks, so it seems to have gone away.')) : null,
    h('ol', { class: 'plan' }, inc.steps.map((s) => {
      const r = byStep[s.id];
      const state = r ? r.result : skipped.has(s.id) ? 'skipped' : s.id === inc.next && !solved ? 'next' : 'later';
      return h('li', { class: 'step step-' + state },
        h('div', { class: 'row' }, h('span', { class: 'grow' }, stepLabel(s)),
          r ? h('span', { class: 'pill' }, RESULT()[r.result] + (r.note === 'test failed' ? ' · ' + t('errors found') : '')) : skipped.has(s.id) ? h('span', { class: 'pill' }, t('Skipped')) : null),
        state === 'next' && s.detail ? h('div', { class: 'small muted' }, s.detail) : null,
        state === 'next' && inc.status !== 'watching' ? stepButtons(inc, s) : null);
    })),
    h('div', { class: 'actions' },
      inc.status === 'watching' && inc.next ? h('button', { class: 'ghost', onclick: () => {
        const s = inc.steps.find((x) => x.id === inc.next);
        renderCaseInto(inc, s);
      } }, t('It crashed again — next step')) : null,
      !solved ? h('button', { class: 'ghost', onclick: () => crashAct(window.fw.crashesClose, t('Saving…'), inc.key) }, t('Mark as solved')) : null,
      h('button', { class: 'ghost', onclick: async () => { if (await confirmBox(t('Forget this case?'), t('It is removed from the list. If the crash happens again, a new case is opened.'))) crashAct(window.fw.crashesForget, t('Saving…'), inc.key); } }, t('Forget'))));
}

// The user says it crashed again before the logs show it: show the next step's buttons now.
function renderCaseInto(inc, s) {
  info(stepLabel(s), (s.detail ? s.detail + '\n\n' : '') + t('Fjordwatch also notices this by itself the next time it reads the logs.')).then(() => doStep(inc, s));
}

let lastCases = [];
function renderCrashes(list) {
  lastCases = list;
  crashBadge(list);
  const showSolved = $('#cr-solved').checked;
  const shown = list.filter((x) => showSolved || x.status !== 'resolved');
  const solved = list.length - shown.length;
  $('#cr-list').replaceChildren(
    ...(shown.length ? shown.map(renderCase) : [h('div', { class: 'alert ok-bg' }, t('No open crash cases. Fjordwatch is watching the logs and opens one here if something crashes.'))]),
    solved && !showSolved ? h('p', { class: 'muted small' }, t('{n} solved case(s) hidden.', { n: solved })) : null);
}

async function loadCrashes(scan) {
  await ensureFixNames();
  try { renderCrashes(await call(scan ? window.fw.crashesScan : window.fw.crashesList, t('Reading logs…'))); } catch (e) { errorBox($('#cr-list'), e); }
}
$('#cr-scan').onclick = () => loadCrashes(true);
$('#cr-solved').onchange = () => renderCrashes(lastCases);
onTab('crashes', () => loadCrashes(!lastCases.length));
window.fw.onCrashesChanged(() => { if ($('#tab-crashes').classList.contains('active')) loadCrashes(false); else window.fw.crashesList().then((r) => r.ok && crashBadge(r.data)); });
window.fw.crashesList().then((r) => r.ok && crashBadge(r.data));

// ---------- performance advisor ----------
const IMPACT_TXT = () => ({ high: t('Big effect'), medium: t('Some effect'), low: t('Small effect') });
const RISK_TXT = () => ({ none: t('No risk'), low: t('Low risk'), medium: t('Trade-off') });

function optBadge(findings) {
  const n = findings.filter((f) => !f.dismissed && f.impact !== 'low').length;
  $('#opt-badge').textContent = n; $('#opt-badge').classList.toggle('hidden', !n);
}

async function applyAdvice(f) {
  if (!(await confirmBox(f.title, t('Fjordwatch will change this setting now. You can undo it at any time under “Changes made here”.'), { okText: t('Fix it') }))) return;
  try {
    const r = await call(window.fw.adviceApply, t('Changing…'), f.id);
    if (r.code !== 0) { await info(t('It did not change'), t('Details are under Activity.')); return renderAdvice(r.advice); }
    renderAdvice(r.advice);
    if (f.tweak && f.tweak.confirm) {
      // Screen changes: undo automatically unless the user confirms within 15 seconds.
      const timer = setTimeout(() => $('#modal-cancel').click(), 15000);
      const keep = await confirmBox(t('Keep this setting?'), t('If the screen looks wrong, wait 15 seconds and it changes back by itself.'), { okText: t('Keep') });
      clearTimeout(timer);
      if (!keep) renderAdvice((await call(window.fw.adviceUndo, t('Changing back…'), f.id)).advice);
    } else if (f.id === 'lx.gamemode') {
      info(t('GameMode installed'), t('Add “gamemoderun %command%” to a game’s launch options in Steam (right-click the game → Properties).'));
    }
  } catch (e) { info(t('Something went wrong'), e.message); }
}

function renderFinding(f) {
  const act = f.action;
  return h('div', { class: 'card finding imp-' + f.impact + (f.dismissed ? ' dim' : '') },
    h('div', { class: 'row' },
      h('span', { class: 'pill imp-pill-' + f.impact }, IMPACT_TXT()[f.impact]),
      f.risk && f.risk !== 'none' ? h('span', { class: 'pill' }, RISK_TXT()[f.risk]) : null,
      h('strong', { class: 'grow' }, f.title),
      f.evidence ? h('span', { class: 'muted small mono' }, f.evidence) : null),
    h('p', { class: 'small' }, f.detail),
    f.steps ? h('ol', { class: 'small' }, f.steps.map((s) => h('li', {}, s))) : null,
    h('div', { class: 'actions' },
      f.tweak ? h('button', { class: 'primary', onclick: () => applyAdvice(f) }, t('Fix it')) : null,
      act && act.type === 'goto' ? h('button', { class: f.tweak ? 'ghost' : 'primary', onclick: () => goto(act.tab) }, act.label) : null,
      act && act.type === 'url' ? h('button', { class: 'primary', onclick: () => window.fw.openUrl(act.url) }, act.label) : null,
      h('button', { class: 'ghost', onclick: async () => renderAdvice(await call(window.fw.adviceDismiss, null, f.id, !f.dismissed)) }, f.dismissed ? t('Show again') : t('Hide'))));
}

let lastAdviceView = null;
function renderAdvice(a) {
  if (!a) return;
  lastAdviceView = a;
  optBadge(a.findings);
  const showHidden = $('#op-hidden').checked;
  const shown = a.findings.filter((f) => showHidden || !f.dismissed);
  const hidden = a.findings.length - shown.length;
  $('#op-list').replaceChildren(
    h('p', { class: 'muted small' }, t('Last checked {d}.', { d: fmtTime(a.time) })),
    ...(shown.length ? shown.map(renderFinding) : [h('div', { class: 'alert ok-bg' }, t('Nothing to improve right now. Your PC is set up well. 👍'))]),
    hidden && !showHidden ? h('p', { class: 'muted small' }, t('{n} hidden suggestion(s).', { n: hidden })) : null);
  $('#op-applied').replaceChildren(...(a.applied.length ? [h('div', { class: 'card' }, h('h2', {}, t('Changes made here')),
    ...a.applied.map((x) => h('div', { class: 'item row' }, h('span', { class: 'grow' }, x.title), h('span', { class: 'muted small' }, fmtTime(x.at)),
      h('button', { class: 'ghost', onclick: async () => { try { renderAdvice((await call(window.fw.adviceUndo, t('Changing back…'), x.id)).advice); } catch (e) { info(t('Could not undo'), e.message); } } }, t('Undo')))))] : []));
}

async function loadAdvice(fresh) {
  try { renderAdvice(await call(window.fw.adviceList, t('Checking your settings…'), !!fresh)); } catch (e) { errorBox($('#op-list'), e); }
}
$('#op-scan').onclick = () => loadAdvice(true);
$('#op-hidden').onchange = () => renderAdvice(lastAdviceView);
onTab('optimise', () => loadAdvice(false));
window.fw.onAdviceChanged((n) => { $('#opt-badge').textContent = n; $('#opt-badge').classList.toggle('hidden', !n); if ($('#tab-optimise').classList.contains('active')) loadAdvice(false); });

// ---------- app updates that fail ----------
function showFailedUpdates(failed) {
  const box = $('#upd-failed');
  if (!failed.length) { box.replaceChildren(); return; }
  box.replaceChildren(h('div', { class: 'card sev-medium' },
    h('h2', {}, t('{n} app(s) could not update', { n: failed.length })),
    ...failed.map((f) => h('div', { class: 'item' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, f.title || f.id), h('span', { class: 'muted small mono' }, f.hex || String(f.code)),
        f.canSkip && settings.platform === 'windows' ? h('button', { class: 'ghost small-btn', onclick: async (ev) => {
          try { await call(window.fw.skipApp, t('Saving…'), f.id, true); ev.target.replaceWith(h('span', { class: 'ok small' }, t('Skipped'))); loadSkippedApps(); } catch (e) { info(t('Something went wrong'), e.message); }
        } }, t('Skip this app')) : null),
      h('div', { class: 'small muted' }, f.reason || t('See Activity for details.')),
      f.autoSkipped ? h('div', { class: 'small ok' }, t('Skipped from now on, so it will not fail again.') + (f.manual ? ' ' + f.manual : '')) : null)),
    h('p', { class: 'muted small' }, t('Skipped apps are left out of app updates (a winget pin). You can include them again below.'))));
}

async function loadSkippedApps() {
  if (settings.platform !== 'windows') return;
  let list = [];
  try { list = await call(window.fw.skippedApps); } catch { return; }
  const old = $('#upd-skipped'); if (old) old.remove();
  if (!list.length) return;
  $('#upd-failed').after(h('div', { id: 'upd-skipped', class: 'card' },
    h('h2', {}, t('Skipped apps ({n})', { n: list.length })),
    ...list.map((a) => h('div', { class: 'item row' }, h('span', { class: 'grow' }, a.name, h('span', { class: 'muted small' }, ' ' + a.id)),
      h('button', { class: 'ghost small-btn', onclick: async () => { try { await call(window.fw.skipApp, t('Saving…'), a.id, false); loadSkippedApps(); } catch (e) { info(t('Something went wrong'), e.message); } } }, t('Include again'))))));
}
$('#upd-check').addEventListener('click', () => loadSkippedApps());
onTab('updates', () => loadSkippedApps());

// ---------- "Do everything" ----------
let checkupRunning = false;
const STEP_ICON = (ok) => (ok ? '✔' : '⚠');

function renderCheckupResult(r) {
  const box = $('#checkup');
  if (!r || !r.done) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const good = r.done.filter((d) => d.ok).length;
  box.replaceChildren(
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, t('Everything checked')), h('span', { class: 'muted small' }, fmtTime(r.time))),
    h('p', { class: 'small' }, t('{a} of {b} steps OK.', { a: good, b: r.done.length }) + ' ' + (r.todo.length ? t('{n} thing(s) need you:', { n: r.todo.length }) : t('Nothing needs you right now. 🎉'))),
    r.todo.length ? h('div', { class: 'todo' }, r.todo.map((x) => h('div', { class: 'item' },
      h('div', { class: 'row' }, h('strong', { class: 'grow' }, x.title),
        x.fix ? h('button', { class: 'primary small-btn', onclick: () => runFix(x.fix) }, t('Do it')) : null,
        x.tab ? h('button', { class: 'ghost small-btn', onclick: () => goto(x.tab) }, t('Open')) : null,
        x.url ? h('button', { class: 'ghost small-btn', onclick: () => window.fw.openUrl(x.url) }, t('Download page')) : null),
      x.detail ? h('div', { class: 'small muted' }, x.detail) : null))) : null,
    h('details', { class: 'small' }, h('summary', {}, t('What was done')),
      h('ul', { class: 'steps-done' }, r.done.map((d) => h('li', { class: d.ok ? 'ok' : 'warnc' }, `${STEP_ICON(d.ok)} ${d.title}`, d.note ? h('div', { class: 'muted' }, d.note) : null)))));
}

window.fw.onProgress((p) => {
  if (p.task !== 'checkup') return;
  const box = $('#checkup');
  if (p.phase === 'done') return;
  box.classList.remove('hidden');
  const bar = h('div', { class: 'tbar' }, h('i'));
  const frac = ((p.n - 1) + (p.sub && p.sub.pct != null ? p.sub.pct / 100 : 0.5)) / (p.total || 1);
  bar.firstChild.style.width = Math.round(Math.min(1, frac) * 100) + '%';
  box.replaceChildren(
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, t('Doing everything…')), h('span', { class: 'muted small' }, t('Step {n} of {m}', { n: p.n, m: p.total }))),
    h('p', {}, p.label),
    p.sub && (p.sub.label || p.sub.item) ? h('p', { class: 'muted small' }, [p.sub.label, p.sub.item].filter(Boolean).join(' — ')) : null,
    bar,
    h('p', { class: 'muted small' }, t('You may be asked for administrator permission or your password a few times. You can keep using the PC meanwhile.')));
});

$('#do-all').onclick = async () => {
  if (checkupRunning) return;
  const ok = await confirmBox(t('Do everything?'), t('Fjordwatch will now, in order:\n• save a record of your settings\n• read the logs for crashes and errors\n• check security, disk health, BIOS and drivers\n• apply safe performance fixes (all can be undone)\n• clean temporary files\n• run your backups\n• make a restore point and install all app, driver and system updates\n• scan the system drive\n\nIt can take from a few minutes to an hour. Anything that needs your decision is listed at the end.'), { okText: t('Start') });
  if (!ok) return;
  checkupRunning = true; $('#do-all').disabled = true;
  try {
    const r = await call(window.fw.doEverything, t('Doing everything…'));
    renderCheckupResult(r);
    loadHealth && loadHealth();
    window.fw.crashesList().then((x) => x.ok && crashBadge(x.data));
  } catch (e) { info(t('Something went wrong'), e.message); }
  finally { checkupRunning = false; $('#do-all').disabled = false; }
};
window.fw.lastCheckup().then((r) => { if (r.ok && r.data && r.data.done && Date.now() - Date.parse(r.data.time) < 7 * 864e5) renderCheckupResult(r.data); });

// ---------- temperature sensors (Windows: bundled LibreHardwareMonitor) ----------
async function sensorBanner() {
  if (settings.platform !== 'windows') return;
  document.querySelectorAll('.lhm-banner').forEach((x) => x.remove());
  let st; try { st = await call(window.fw.lhmStatus); } catch { return; }
  if (!st.needsSetup) return;
  const make = () => h('div', { class: 'alert medium lhm-banner' },
    h('div', { class: 'row' },
      h('span', { class: 'grow' }, st.running ? t('A newer version of the temperature sensor helper is included. Update it to keep readings working.') : t('Temperatures, fan speeds and power are off. Fjordwatch includes the sensor helper (LibreHardwareMonitor); turning it on takes one administrator prompt and lasts through updates.')),
      h('button', { class: 'primary', onclick: async () => {
        try {
          const r = await call(window.fw.lhmSetup, t('Turning on sensors…'));
          await info(t('Temperature sensors'), r.code === 0 ? t('On. Readings show up within a few seconds, and it starts with Windows from now on.') : t('It did not finish. See Activity for details.'));
        } catch (e) { info(t('Something went wrong'), e.message); }
        sensorBanner(); if (typeof loadHardware === 'function' && $('#tab-hardware').classList.contains('active')) loadHardware();
      } }, st.running ? t('Update') : t('Turn on'))));
  $('#tab-hardware header').after(make());
  $('#tab-stress header').after(make());
  const ov = $('#ov-sensors'); if (ov) ov.before(make());
}
onTab('hardware', sensorBanner);
onTab('stress', sensorBanner);
onTab('overview', sensorBanner);
setTimeout(sensorBanner, 1500);
