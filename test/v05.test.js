const test = require('node:test');
const assert = require('node:assert');
const ca = require('../src/core/crashassist');
const adv = require('../src/core/advisor');

const DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.parse('2026-12-01T12:00:00Z');

const whea = (last, extra = {}) => ({
  rule: 'win.whea', key: 'whea', severity: 'high', title: 'Hardware error (WHEA)', explanation: 'x',
  advice: ['Turn off overclocks'], fixes: [], count: 1, first: iso(T0), last, ...extra,
});

test('crash assistant: opens a case only for crash-type problems', () => {
  const r = ca.updateIncidents({}, [whea(iso(T0)), { rule: 'lx.net', key: 'net', severity: 'medium', title: 'n', advice: [], fixes: [] }, { ...whea(iso(T0)), key: 'n2', noise: true }], { now: T0 });
  assert.deepStrictEqual(Object.keys(r.incidents), ['whea']);
  assert.deepStrictEqual(r.events, [{ type: 'new', key: 'whea' }]);
  const inc = r.incidents.whea;
  assert.strictEqual(inc.status, 'new');
  assert.strictEqual(inc.category, 'hw');
  // hardware crash plan: stress tests, advice, ask Claude last
  const ids = inc.steps.map((s) => s.id);
  assert.ok(ids.includes('test:cpu') && ids.includes('test:expo'));
  assert.strictEqual(ids[ids.length - 1], 'ai');
});

test('crash assistant: rollback comes first when a change came just before', () => {
  const suspects = [{ crash: 'Hardware error (WHEA)', changes: [{ title: 'AMD driver 25.11.1' }], rollback: { id: '42' } }];
  const r = ca.updateIncidents({}, [whea(iso(T0))], { now: T0, suspects });
  assert.strictEqual(r.incidents.whea.steps[0].kind, 'rollback');
  assert.strictEqual(r.incidents.whea.steps[0].rollbackId, '42');
  assert.match(r.incidents.whea.steps[0].detail, /AMD driver/);
});

test('crash assistant: a fix that did not help is marked and the plan moves on', () => {
  let { incidents } = ca.updateIncidents({}, [whea(iso(T0))], { now: T0 });
  const first = ca.nextStep(incidents.whea);
  incidents.whea = ca.markTried(incidents.whea, first.id, { now: T0 + 3600e3 });
  assert.strictEqual(incidents.whea.status, 'watching');
  const r = ca.updateIncidents(incidents, [whea(iso(T0 + DAY))], { now: T0 + DAY });
  assert.strictEqual(r.events[0].type, 'recurred');
  assert.strictEqual(r.events[0].step, first.id);
  const inc = r.incidents.whea;
  assert.strictEqual(inc.status, 'new');
  assert.strictEqual(inc.tried[0].result, 'didnt-help');
  assert.notStrictEqual(ca.nextStep(inc).id, first.id);
});

test('crash assistant: solved after 7 quiet days, and reopens if it comes back', () => {
  let { incidents } = ca.updateIncidents({}, [whea(iso(T0))], { now: T0 });
  incidents.whea = ca.markTried(incidents.whea, 'test:cpu', { now: T0 + 3600e3 });
  let r = ca.updateIncidents(incidents, [whea(iso(T0))], { now: T0 + 6 * DAY });
  assert.strictEqual(r.incidents.whea.status, 'watching');
  r = ca.updateIncidents(r.incidents, [], { now: T0 + 8 * DAY });
  assert.strictEqual(r.incidents.whea.status, 'resolved');
  assert.strictEqual(r.incidents.whea.how, 'fix');
  assert.strictEqual(r.incidents.whea.tried[0].result, 'helped');
  assert.deepStrictEqual(r.events, [{ type: 'resolved', key: 'whea' }]);
  r = ca.updateIncidents(r.incidents, [whea(iso(T0 + 9 * DAY))], { now: T0 + 9 * DAY });
  assert.strictEqual(r.incidents.whea.status, 'new');
  assert.strictEqual(r.events[0].type, 'reopened');
});

test('crash assistant: a case that just stops happening fades out after 14 days', () => {
  const { incidents } = ca.updateIncidents({}, [whea(iso(T0))], { now: T0 });
  const r = ca.updateIncidents(incidents, [], { now: T0 + 15 * DAY });
  assert.strictEqual(r.incidents.whea.how, 'quiet');
});

test('crash assistant: skipping and listing', () => {
  const { incidents } = ca.updateIncidents({}, [whea(iso(T0)), { rule: 'win.appcrash', key: 'app:x', severity: 'medium', title: 'App crash', advice: [], fixes: [{ id: 'updates' }], count: 2, first: iso(T0), last: iso(T0) }], { now: T0, platform: 'windows' });
  const s = ca.nextStep(incidents.whea);
  incidents.whea = ca.skipStep(incidents.whea, s.id);
  assert.notStrictEqual(ca.nextStep(incidents.whea).id, s.id);
  const list = ca.listIncidents(incidents, T0 + DAY);
  assert.strictEqual(list[0].key, 'whea'); // high severity first
  assert.strictEqual(list[1].steps[0].kind, 'goto');
  assert.strictEqual(list[0].daysQuiet, 1);
});

test('advisor: RAM rating from part numbers', () => {
  assert.strictEqual(adv.ratedFromPart('F5-6000J3038F16G'), 6000);
  assert.strictEqual(adv.ratedFromPart('CMK32GX5M2B6000C36'), 6000);
  assert.strictEqual(adv.ratedFromPart('KF560C36-16'), 6000);
  assert.strictEqual(adv.ratedFromPart('KF556C40BBK2-32'), 5600);
  assert.strictEqual(adv.ratedFromPart('KF432C16BB/8'), 3200);
  assert.strictEqual(adv.ratedFromPart('BL16G36C16U4B.M16FE1'), 3600);
  assert.strictEqual(adv.ratedFromPart('M425R1GB4BB0-CQKOD'), 0);
  assert.strictEqual(adv.ratedFromPart(''), 0);
});

test('advisor: EXPO off is found, EXPO on is not, MHz reporting is understood', () => {
  const off = adv.ramSpeed([{ speed: 4800, configured: 4800, part: 'F5-6000J3038F16G' }]);
  assert.ok(off.slow); assert.strictEqual(off.rated, 6000);
  assert.ok(!adv.ramSpeed([{ speed: 4800, configured: 6000, part: 'F5-6000J3038F16G' }]).slow);
  assert.ok(!adv.ramSpeed([{ speed: 3200, configured: 1600, part: 'CMK16GX4M2B3200C16' }]).slow);
  assert.ok(!adv.ramSpeed([{ speed: 4800, configured: 4800, part: 'M425R1GB4BB0' }]).slow);
  const f = adv.evaluate({ ram: [{ speed: 4800, configured: 4800, part: 'F5-6000J3038F16G' }] });
  assert.strictEqual(f[0].id, 'ram.expo');
  assert.strictEqual(f[0].impact, 'high');
});

test('advisor: Windows facts give reversible tweaks', () => {
  const facts = adv.parseWinFacts({
    powerPlan: 'Power Scheme GUID: a1841308-3541-4fab-bc81-f71556f20b4a  (Power saver)', gameMode: 0, bgRecord: 1, hags: 1, hvci: true, battery: false,
    gpus: [{ name: 'AMD Radeon RX 7900 XTX' }], displays: ['\\\\.\\DISPLAY1|LG ULTRAGEAR|2560x1440|60|165'], sysFree: 300e9, sysSize: 1000e9,
  });
  assert.strictEqual(facts.displays[0].max, 165);
  const f = adv.evaluate(facts);
  const ids = f.map((x) => x.id);
  for (const id of ['win.powerplan', 'win.gamemode', 'win.bgrecord', 'win.hags', 'win.vbs']) assert.ok(ids.includes(id), id);
  const disp = f.find((x) => x.id.startsWith('display.refresh'));
  assert.strictEqual(disp.kind, 'open'); // Windows: open settings (it reverts by itself if the screen goes black)
  const pp = f.find((x) => x.id === 'win.powerplan');
  assert.strictEqual(pp.tweak.prev, adv.PLANS.saver);
  assert.strictEqual(pp.tweak.value, adv.PLANS.balanced);
  assert.strictEqual(f.find((x) => x.id === 'win.vbs').tweak, undefined); // never offered as one click
  // laptops on power saver are left alone
  assert.ok(!adv.evaluate({ ...facts, battery: true }).some((x) => x.id === 'win.powerplan'));
  // defaults produce nothing
  assert.deepStrictEqual(adv.evaluate(adv.parseWinFacts({ powerPlan: adv.PLANS.balanced, gameMode: null, bgRecord: null, hags: 2, hvci: false, sysFree: 500e9, sysSize: 1000e9 })), []);
});

test('advisor: KDE refresh rate and Linux checks', () => {
  const ks = { outputs: [{ name: 'DP-1', enabled: true, connected: true, currentModeId: '3', modes: [
    { id: '1', refreshRate: 165.0, size: { width: 2560, height: 1440 } },
    { id: '3', refreshRate: 59.95, size: { width: 2560, height: 1440 } },
    { id: '4', refreshRate: 240, size: { width: 1920, height: 1080 } }] }, { name: 'HDMI-A-1', enabled: false, modes: [] }] };
  const d = adv.parseKscreen(JSON.stringify(ks));
  assert.deepStrictEqual(d, [{ id: 'DP-1', name: 'DP-1', res: '2560x1440', current: 60, max: 165, modeId: '1', currentModeId: '3' }]);
  const mem = adv.parseUdevMemory('MEMORY_DEVICE_0_SIZE=17179869184\nMEMORY_DEVICE_0_SPEED_MTS=4800\nMEMORY_DEVICE_0_CONFIGURED_SPEED_MTS=4800\nMEMORY_DEVICE_0_PART_NUMBER=F5-6000J3038F16G\nMEMORY_DEVICE_1_SIZE=0\n');
  assert.strictEqual(mem.length, 1);
  const f = adv.evaluate({ platform: 'linux', displays: d, ram: mem, powerProfile: 'power-saver', fstrim: 'disabled', ssd: true, rootDiscard: false, gamemode: false, steam: true, swapCount: 0, ramGB: 16, cpuDriver: 'amd-pstate-epp', governor: 'powersave' });
  const ids = f.map((x) => x.id);
  for (const id of ['ram.expo', 'display.refresh:DP-1', 'lx.powerprofile', 'lx.fstrim', 'lx.gamemode', 'lx.swap']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('lx.governor')); // powersave is normal with amd-pstate-epp
  assert.strictEqual(f.find((x) => x.id === 'display.refresh:DP-1').tweak.prevMode, '3');
  // btrfs with discard=async needs no timer
  assert.ok(!adv.evaluate({ platform: 'linux', ssd: true, fstrim: 'disabled', rootDiscard: true }).some((x) => x.id === 'lx.fstrim'));
  assert.ok(adv.evaluate({ cpuDriver: 'acpi-cpufreq', governor: 'powersave' }).some((x) => x.id === 'lx.governor'));
});

test('advisor: usage, heat, benchmarks and disk', () => {
  const f = adv.evaluate({
    leaks: [{ name: 'plasmashell', fromMB: 400, toMB: 1600, hours: 9, perHourMB: 130 }],
    hogs: [{ name: 'baloo', avgCpu: 6, maxCpu: 90, presence: 70 }, { name: 'short', avgCpu: 30, maxCpu: 90, presence: 10 }],
    maxTemp7d: 101, bench: { cpuMulti: { change: -12, drop: true } }, sysFree: 4e9, sysSize: 500e9,
    startup: Array.from({ length: 13 }, () => ({ enabled: true })),
  });
  const ids = f.map((x) => x.id);
  for (const id of ['leak:plasmashell', 'hog:baloo', 'heat', 'bench:cpuMulti', 'disk.full', 'startup.many']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('hog:short'));
  assert.strictEqual(f.find((x) => x.id === 'disk.full').impact, 'high');
  // sorted by impact
  const order = { high: 0, medium: 1, low: 2 };
  assert.ok(f.every((x, i) => !i || order[f[i - 1].impact] <= order[x.impact]));
});

test('advisor: demo facts produce a sensible list', () => {
  const f = adv.evaluate(adv.demoFacts());
  assert.ok(f.length >= 5);
  assert.ok(f.every((x) => x.title && x.detail && x.impact));
});

test('advisor: unknown or unsafe tweaks are refused', async () => {
  await assert.rejects(adv.setTweak({ id: 'nope' }));
  await assert.rejects(adv.setTweak({ id: 'lx.refresh', output: 'DP-1; rm -rf ~', mode: '1' }));
  await assert.rejects(adv.setTweak({ id: 'win.powerplan', value: 'x & calc' }));
  await assert.rejects(adv.setTweak({ id: 'lx.powerprofile', value: 'turbo' }));
});
