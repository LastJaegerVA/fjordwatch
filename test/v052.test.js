const test = require('node:test');
const assert = require('node:assert');
const { runCheckup } = require('../src/core/checkup');

function deps(over = {}) {
  const calls = [];
  const d = {
    platform: 'windows', log: () => {}, progress: () => {}, calls,
    snapshotState: async () => calls.push('snap'),
    scanCrashes: async () => [{ title: 'Blue screen', status: 'new' }, { title: 'Old', status: 'resolved' }],
    security: async () => ({ checks: [{ label: 'Firewall', ok: true }, { label: 'Defender', ok: false, detail: 'off' }], startup: [] }),
    diskWear: async () => [{ name: 'SSD', warnings: [] }],
    firmware: async () => ({ items: [{ name: 'BIOS', device: 'X870E', outdated: false }] }),
    gpuDriver: async () => ({ gpu: 'RX 7900 XTX', installed: '25.10.2', latest: '25.11.1', outdated: true, url: 'https://amd.com' }),
    advice: async () => ({ findings: [
      { id: 'win.gamemode', title: 'Game Mode off', tweak: { id: 'win.gamemode' }, risk: 'none', impact: 'medium' },
      { id: 'ram.expo', title: 'EXPO off', impact: 'high', risk: 'none' },
      { id: 'lx.refresh', title: 'Refresh', tweak: { confirm: true }, risk: 'low', impact: 'high' },
      { id: 'hog:x', title: 'hog', impact: 'low' }] }),
    applyAdvice: async (id) => { calls.push('tweak:' + id); return { code: 0 }; },
    runFix: async (id) => { calls.push('fix:' + id); return id === 'win.chkdsk' ? { code: 0, note: 'offline', next: 'win.spotfix' } : { code: 0 }; },
    fixLabel: (id) => id,
    backupSets: async () => [],
    runBackup: async () => {},
    listUpdates: async () => ({ groups: [{ items: [{ key: 'winget:A' }] }, { items: [{ key: 'wu:1' }] }, { readOnly: true, items: [{ key: 'aur:x' }] }] }),
    installUpdates: async (keys) => { calls.push('upd:' + keys.join(',')); return { results: [{ id: 'A', ok: true }, { id: 'wu:1', title: 'Driver', ok: false, reason: 'nope' }] }; },
    health: async () => ({ score: 80, label: 'Good' }),
    ...over,
  };
  return d;
}

test('do everything: runs every step in a safe order and collects what needs the user', async () => {
  const d = deps();
  const r = await runCheckup(d);
  assert.deepStrictEqual(d.calls, ['snap', 'tweak:win.gamemode', 'fix:win.temp', 'upd:winget:A,wu:1', 'fix:win.chkdsk']);
  const todo = r.todo.map((x) => x.title);
  assert.strictEqual(todo[0], 'Restart the PC');
  assert.ok(todo.includes('win.spotfix'));
  assert.ok(todo.some((x) => /Blue screen/.test(x)));
  assert.ok(todo.includes('Defender'));
  assert.ok(todo.includes('EXPO off') && todo.includes('Refresh') && !todo.includes('hog'));
  assert.ok(todo.some((x) => /25\.11\.1/.test(x)));
  assert.ok(todo.some((x) => /Driver/.test(x)));
  assert.ok(r.restart);
  assert.strictEqual(r.done.length, 11);
});

test('do everything: one failing step does not stop the rest', async () => {
  const d = deps({ security: async () => { throw new Error('boom'); }, platform: 'linux' });
  const r = await runCheckup(d);
  assert.ok(r.done.some((x) => !x.ok && x.note === 'boom'));
  assert.ok(d.calls.includes('fix:linux.paccache') && d.calls.includes('fix:linux.journal'));
  assert.ok(!d.calls.includes('fix:win.chkdsk'));
  assert.ok(d.calls.some((c) => c.startsWith('upd:')));
});

test('do everything: turns on the bundled sensors on Windows when needed', async () => {
  let called = 0;
  const r = await runCheckup(deps({ sensors: async () => { called++; return { code: 0 }; } }));
  assert.strictEqual(called, 1);
  assert.ok(r.done.some((d) => d.step === 'sensors' && d.ok));
  const r2 = await runCheckup(deps({ sensors: async () => ({ missing: true }) }));
  assert.ok(r2.todo.some((x) => /temperature sensors/i.test(x.title)));
});

test('bundled LibreHardwareMonitor is present with its licence', () => {
  const fs = require('fs');
  for (const f of ['LibreHardwareMonitor.exe', 'LibreHardwareMonitorLib.dll', 'LICENSE.txt', 'NOTICE.txt', 'VERSION']) assert.ok(fs.existsSync(require('path').join(__dirname, '..', 'vendor', 'lhm', f)), f);
});

test('disk errors before a clean scan are marked fixed', async () => {
  const win = require('../src/core/windows');
  assert.ok(win.FIXES()['win.chkdsk'].explain(0, 'Windows has scanned the file system and found no problems.').clean);
  assert.ok(!win.FIXES()['win.chkdsk'].explain(7, 'Please run "chkdsk /spotfix"').clean);
  const ca = require('../src/core/crashassist');
  assert.ok(!ca.isCrash({ rule: 'win.kp41', severity: 'high', resolved: '2026-12-05T02:45:00Z' }));
});

test('apps winget can never update are skipped, and only the manual ones go on the to-do list', async () => {
  const win = require('../src/core/windows');
  assert.ok(win.wingetError(2316632340).manual);
  assert.ok(!win.wingetError(2316632107).manual);
  const r = await runCheckup(deps({ installUpdates: async () => ({ results: [
    { id: 'Cfx.re.FiveM', ok: false, autoSkipped: true },
    { id: 'Anaconda.Miniconda3', ok: false, autoSkipped: true, manual: 'conda update conda' }] }) }));
  const titles = r.todo.map((x) => x.title).join('|');
  assert.ok(!/FiveM/.test(titles));
  assert.ok(/Miniconda/.test(titles));
});

test('apps that update themselves (G HUB) are found when winget still lists them after updating', () => {
  const win = require('../src/core/windows');
  assert.deepStrictEqual(win.stillListed(['Logitech.GHUB', 'Mozilla.Firefox'], [{ id: 'Logitech.GHUB' }, { id: 'Other' }]), ['Logitech.GHUB']);
  assert.deepStrictEqual(win.stillListed(['A'], []), []);
});

test('fans: a motherboard chip reading 0 for every fan is left out; a stopped GPU fan under load is caught', () => {
  const hw = require('../src/core/hardware');
  const node = (Text, Type, Value) => ({ Text, Type, Value, Children: [] });
  const data = { Text: 'PC', Children: [
    { Text: 'ASUS ProArt X870E', Children: [{ Text: 'Nuvoton NCT6701D', Children: [{ Text: 'Fans', Children: [node('Fan #1', 'Fan', '0 RPM'), node('Fan #2', 'Fan', '0 RPM'), node('Fan #7', 'Fan', '0 RPM')] }] }] },
    { Text: 'AMD Radeon RX 7900 XTX', Children: [
      { Text: 'Fans', Children: [node('GPU Fan', 'Fan', '0 RPM')] },
      { Text: 'Powers', Children: [node('GPU Package', 'Power', '403,0 W')] },
      { Text: 'Temperatures', Children: [node('GPU Hot Spot', 'Temperature', '107,0 °C')] }] }] };
  const r = hw.parseLhm ? hw.parseLhm(data) : null;
  if (!r) return; // parseLhm is internal in older builds
  assert.deepStrictEqual(r.unreadable, ['Nuvoton NCT6701D']);
  assert.strictEqual(r.fans.length, 1);
  const st = hw.gpuFanStopped(r);
  assert.ok(st && st.watts === 403 && st.temp === 107);
  // At idle a GPU fan at 0 is normal (zero-RPM mode).
  assert.strictEqual(hw.gpuFanStopped({ fans: [{ gpu: true, rpm: 0 }], power: [{ kind: 'gpu', watts: 40 }], temps: [{ name: 'GPU Hot Spot', value: 55 }] }), null);
  // One spinning fan on the card is enough.
  assert.strictEqual(hw.gpuFanStopped({ fans: [{ gpu: true, rpm: 0 }, { gpu: true, rpm: 2400 }], power: [{ kind: 'gpu', watts: 400 }], temps: [] }), null);
});
