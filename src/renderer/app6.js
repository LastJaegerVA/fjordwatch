// v0.7: Memory test tab.
// Uses h(), t(), call(), goto(), confirmBox(), info(), fmtTime(), onTab() from the other scripts.

const MT_PRESETS = () => [
  { id: 'quick', icon: '⚡', title: t('Quick check'), when: t('One pass of every test except bit fade. A good first check right after changing memory settings.'), passes: 1, fade: 0, pct: 90 },
  { id: 'standard', icon: '🧪', title: t('Standard'), when: t('Three passes of every test, with a 2-minute bit fade. Recommended after turning on EXPO/XMP or installing new memory.'), passes: 3, fade: 2, pct: 90 },
  { id: 'extensive', icon: '🔬', title: t('Extensive'), when: t('Everything, harder and longer than MemTest86: all 14 tests (including the 5 that MemTest86 does not have), 6 passes, a 10-minute bit fade, as much memory as Windows allows and up to 16 CPU threads.'), passes: 6, fade: 10, pct: 100, allThreads: true },
  { id: 'overnight', icon: '🌙', title: t('Overnight'), when: t('Runs until you stop it, with a 10-minute bit fade each pass. Leave it 6–8 hours to catch rare errors that only show up now and then.'), passes: 0, fade: 10, pct: 90 },
  { id: 'custom', icon: '⚙️', title: t('Custom'), when: t('Pick the tests, passes and how much memory to test yourself.'), passes: 2, fade: 2, pct: 90 },
];

let mtInfo = null, mtChosen = null, mtTimer = null;
const gbs = (b) => (b / 2 ** 30).toFixed(1);
const dur = (s) => { s = Math.max(0, Math.round(s)); const h2 = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h2 ? `${h2} ${t('h')} ${m} min` : m ? `${m} min` : `${s} s`; };
const testName = (id) => ((mtInfo && mtInfo.tests.find((x) => x.id === id)) || {}).name || id;

function mtSpeed() {
  // Bytes per second for all threads together: measured last time, else a careful guess.
  if (mtInfo.speed) return mtInfo.speed;
  return Math.min(40, 1.2 * (Number($('#mt-threads').value) || mtInfo.threads)) * 2 ** 30;
}

function mtSelected() {
  const tests = [...document.querySelectorAll('#mt-tests input:checked')].map((x) => x.value);
  return { tests, passes: Number($('#mt-passes').value) || 0, pct: Number($('#mt-pct').value) || 90, threads: Number($('#mt-threads').value) || mtInfo.threads, bitFadeSec: (Number($('#mt-fade').value) || 0) * 60 };
}

function mtEstimate() {
  if (!mtInfo || !mtChosen) return;
  const o = mtSelected();
  const bytes = mtInfo.testableGB * 2 ** 30 * (o.pct / 100);
  const sweeps = mtInfo.tests.filter((x) => o.tests.includes(x.id) && (x.id !== 'bitfade' || o.bitFadeSec)).reduce((n, x) => n + x.sweeps, 0);
  const perPass = (sweeps * bytes) / mtSpeed() + (o.tests.includes('bitfade') ? 2 * o.bitFadeSec : 0);
  const coverage = Math.round((bytes / (mtInfo.totalGB * 2 ** 30)) * 100);
  $('#mt-estimate').replaceChildren(
    h('b', {}, t('Tests {a} GB of {b} GB ({c} %)', { a: gbs(bytes), b: mtInfo.totalGB.toFixed(0), c: coverage })), ' · ',
    o.passes === 1 ? t('about {d}', { d: dur(perPass) }) : o.passes ? t('about {d} ({p} pass(es) of {e} each)', { d: dur(perPass * o.passes), p: o.passes, e: dur(perPass) }) : t('about {e} per pass, until you stop it', { e: dur(perPass) }),
    mtInfo.speed ? null : h('span', { class: 'muted' }, ' ' + t('(rough estimate until the first test has measured your speed)')));
  $('#mt-start').disabled = !o.tests.length || bytes < 2 ** 28;
}

function mtChoose(p) {
  mtChosen = p;
  $('#mt-config').classList.remove('hidden');
  $('#mt-result').replaceChildren();
  $('#mt-preset-info').replaceChildren(h('h3', {}, `${p.icon} ${p.title}`), h('p', { class: 'muted' }, p.when));
  $('#mt-passes').value = p.passes; $('#mt-fade').value = p.fade; $('#mt-pct').value = p.pct;
  $('#mt-threads').value = p.allThreads ? mtInfo.maxThreads : mtInfo.threads;
  for (const x of document.querySelectorAll('#mt-tests input')) x.checked = x.value !== 'bitfade' || p.fade > 0;
  if (p.id === 'custom') $('#mt-config details').open = true;
  mtEstimate();
}

async function loadMemTab() {
  try { mtInfo = await call(window.fw.memInfo); } catch (e) { errorBox($('#mt-presets'), e); return; }
  $('#mt-sys').textContent = t('{a} GB RAM · {b} GB free{c} · {n} threads', {
    a: mtInfo.totalGB.toFixed(0), b: mtInfo.freeGB.toFixed(1), n: mtInfo.cpus,
    c: mtInfo.commitGB != null && mtInfo.commitGB < mtInfo.freeGB ? ' · ' + t('{g} GB commit left', { g: mtInfo.commitGB.toFixed(1) }) : '',
  });
  if (mtInfo.ram && mtInfo.ram.running) $('#mt-sys').textContent += ` · ${mtInfo.ram.running} MT/s` + (mtInfo.ram.rated && mtInfo.ram.running >= mtInfo.ram.rated * 0.97 && mtInfo.ram.rated > 4800 ? ' (EXPO/XMP)' : '');
  $('#mt-threads').value = $('#mt-threads').value || mtInfo.threads;
  if (settings.platform !== 'windows') $('#mt-config p.muted').textContent = t('Close games and browsers first: Fjordwatch can only test the memory the system is not using. The PC will not go to sleep during the test.');
  $('#mt-threads').max = mtInfo.maxThreads;
  $('#mt-presets').replaceChildren(...MT_PRESETS().map((p) => h('button', { class: 'scen', onclick: () => mtChoose(p) }, h('span', { class: 'scen-icon' }, p.icon), h('strong', {}, p.title), h('span', { class: 'small muted' }, p.when))));
  $('#mt-tests').replaceChildren(...mtInfo.tests.map((x) => h('label', { class: 'mt-test' }, h('input', { type: 'checkbox', value: x.id, checked: true, onchange: mtEstimate }), h('span', {}, h('b', {}, x.name), x.extra ? h('span', { class: 'pill mt-extra' }, t('Not in MemTest86')) : null, h('span', { class: 'muted' }, ' — ' + x.what)))));
  for (const id of ['#mt-passes', '#mt-pct', '#mt-threads', '#mt-fade']) $(id).oninput = mtEstimate;
  if (mtInfo.commitGB != null && mtInfo.commitGB < mtInfo.freeGB * 0.6) {
    $('#mt-presets').after(h('div', { class: 'alert medium small mt-commit' }, t('Windows will only hand out {g} GB more memory (the page file is small or turned off), so the test can cover less than your free RAM. A bigger page file lets it test more.', { g: mtInfo.commitGB.toFixed(1) })));
  }
  const st = await call(window.fw.memStatus).catch(() => null);
  if (st && st.running) mtShowRunning();
  else if (st && st.last) mtShowResult(st.last);
  mtLoadHistory();
}

$('#mt-start').onclick = async () => {
  const o = { ...mtSelected(), preset: mtChosen ? mtChosen.id : 'custom' };
  if (!o.tests.length) return;
  if (!(await confirmBox(t('Start the memory test?'), t('The PC gets slow while it runs, because the memory is in full use. Close games and other heavy programs first. You can stop at any time.'), { okText: t('Start') }))) return;
  try { await call(window.fw.memStart, t('Starting…'), o); mtShowRunning(); } catch (e) { info(t('Could not start'), e.message); }
};

function laneStrip(lanes) {
  const max = Math.max(1, ...lanes);
  const wrap = h('div', { class: 'lanes' });
  lanes.forEach((n, i) => { const c = h('i', { title: `${t('Data bit')} ${i}: ${n}` }); if (n) { c.classList.add('hit'); c.style.opacity = String(0.35 + 0.65 * (n / max)); } wrap.append(c); });
  return h('div', {}, h('div', { class: 'small muted' }, t('Data bits 0–63 (red = errors on that bit)')), wrap);
}

function mtStats(s, bytes) {
  const stat = (big, label, bad) => h('div', {}, h('b', { class: bad ? 'bad' : '' }, big), h('span', {}, label));
  return h('div', { class: 'stats' },
    stat(`${gbs(bytes)} GB`, s.allocating ? t('Reserving memory…') : t('RAM under test')),
    stat(String(s.errors), t('Errors'), s.errors),
    stat(s.passes ? `${s.passesDone ?? s.passes} / ${s.passes}` : String(s.passesDone ?? 0), t('Passes done')),
    stat(`${(s.gbPerSec || 0).toFixed(1)} GB/s`, t('Speed')),
    stat(dur(s.elapsed || 0), t('Time')));
}

function mtShowRunning() {
  $('#mt-setup').classList.add('hidden');
  $('#mt-result').replaceChildren();
  $('#mt-run').classList.remove('hidden');
  $('#mem-dot').classList.remove('hidden');
  clearInterval(mtTimer);
  const tick = async () => {
    let s; try { s = await call(window.fw.memStatus); } catch { return; }
    if (!s.running) { clearInterval(mtTimer); $('#mem-dot').classList.add('hidden'); $('#mt-run').classList.add('hidden'); $('#mt-setup').classList.remove('hidden'); if (s.last) mtShowResult(s.last); return; }
    const bar = h('div', { class: 'tbar' }, h('i')); bar.firstChild.style.width = Math.round((s.progress || 0) * 100) + '%';
    const cur = s.tests.indexOf(s.test);
    $('#mt-run').replaceChildren(
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, s.allocating ? t('Reserving memory…') : t('Testing memory…')),
        h('button', { class: 'ghost', onclick: async () => { await call(window.fw.memStop, t('Stopping…')); } }, t('Stop'))),
      h('p', {}, s.allocating ? t('{a} of {b} GB reserved', { a: gbs(s.allocated), b: gbs(s.planned) })
        : t('Pass {p}{of} · {test}', { p: (s.pass || 0) + 1, of: s.passes ? ' / ' + s.passes : '', test: testName(s.test) }) + (s.eta != null ? ' · ' + t('about {d} left', { d: dur(s.eta) }) : '')),
      bar,
      mtStats(s, s.allocated),
      s.allocError && !s.allocating ? h('p', { class: 'small muted' }, t('Windows only let the test reserve {a} of {b} GB, so that much is tested.', { a: gbs(s.allocated), b: gbs(s.planned) })) : null,
      h('ol', { class: 'mt-steps small' }, s.tests.map((id, i) => {
        const n = s.byTest[id] || 0;
        const state = n ? 'bad' : i < cur || (s.passesDone > 0 && i !== cur) ? 'ok' : i === cur ? 'now' : '';
        return h('li', { class: 'mt-' + state }, (n ? '✖ ' : state === 'ok' ? '✔ ' : state === 'now' ? '▶ ' : '· ') + testName(id) + (n ? ` — ${n} ${t('errors')}` : ''));
      })),
      s.errors ? laneStrip(s.lanes) : null,
      s.errs && s.errs.length ? mtErrTable(s.errs) : null);
  };
  tick();
  mtTimer = setInterval(tick, 1000);
}

function mtErrTable(errs) {
  const hex = (x) => '0x' + (x >>> 0).toString(16).padStart(8, '0');
  return h('details', { class: 'small', open: true }, h('summary', {}, t('Latest errors')),
    h('table', { class: 'mt-errs' }, h('tr', {}, ...[t('Test'), t('Where'), t('Expected'), t('Read'), t('Bits')].map((x) => h('th', {}, x))),
      ...errs.slice(-10).reverse().map((e) => {
        const x = (e.exp ^ e.got) >>> 0; const bits = [];
        for (let b = 0; b < 32; b++) if (x & (1 << b)) bits.push((e.word & 1) * 32 + b);
        return h('tr', {}, h('td', {}, testName(e.test)), h('td', { class: 'mono' }, `T${e.thread} · ${e.chunk * 64 + Math.floor((e.word * 4) / 1048576)} MB`), h('td', { class: 'mono' }, hex(e.exp)), h('td', { class: 'mono' }, hex(e.got)), h('td', {}, bits.join(', ')));
      })));
}

function mtShowResult(r) {
  if (!r || !r.diag) return;
  const d = r.diag;
  const cls = d.verdict === 'passed' ? 'ok-bg' : d.verdict === 'errors' || d.verdict === 'failed' ? 'bad-bg' : 'medium';
  $('#mt-result').replaceChildren(h('div', { class: 'card' },
    h('div', { class: 'alert ' + cls }, h('strong', {}, (d.verdict === 'passed' ? '✔ ' : d.verdict === 'errors' ? '✖ ' : '') + d.title), h('div', { class: 'small' }, d.text)),
    mtStats({ ...r, passesDone: r.passes, passes: 0 }, r.bytes),
    r.reason === 'stopped' ? h('p', { class: 'small muted' }, t('You stopped the test after {d}.', { d: dur(r.elapsed) })) : null,
    d.advice && d.advice.length ? h('ul', { class: 'small' }, d.advice.map((a) => h('li', {}, a))) : null,
    r.errors ? laneStrip(r.lanes) : null,
    r.errs && r.errs.length ? mtErrTable(r.errs) : null,
    h('div', { class: 'actions' }, h('button', { class: 'ghost', onclick: () => { $('#mt-result').replaceChildren(); window.scrollTo(0, 0); } }, t('Test again')))));
}

async function mtLoadHistory() {
  let list = []; try { list = await call(window.fw.memHistory); } catch {}
  if (!list.length) { $('#mt-history').replaceChildren(); return; }
  $('#mt-history').replaceChildren(h('div', { class: 'card' }, h('h2', {}, t('Earlier memory tests')),
    ...list.slice(0, 10).map((r) => h('div', { class: 'item row' },
      h('span', { class: r.errors ? 'bad' : r.passes ? 'ok' : 'muted' }, r.errors ? '✖' : r.passes ? '✔' : '–'),
      h('span', { class: 'grow' }, (r.diag && r.diag.title) || ''),
      h('span', { class: 'muted small' }, `${gbs(r.bytes)} GB · ${r.passes} ${t('pass(es)')} · ${dur(r.elapsed)}${r.ram && r.ram.running ? ` · ${r.ram.running} MT/s` : ''}`),
      h('span', { class: 'muted small' }, fmtTime(r.time))))));
}

window.fw.onMemDone((r) => { $('#mem-dot').classList.add('hidden'); if ($('#tab-memtest').classList.contains('active')) { mtShowResult(r); mtLoadHistory(); } });
onTab('memtest', loadMemTab);
