const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const stress = require('../src/core/stresstest');
const hardware = require('../src/core/hardware');
const { pacmanProgress } = require('../src/core/linux');
const i18n = require('../src/core/i18n');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fw41-'));
const write = (p, d) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('sensor names: disk models, dedicated vs integrated GPU, RAM sticks, duplicates', () => {
  i18n.setLang('en');
  const base = tmp();
  const mkdev = (n, name, files) => { write(path.join(base, `hwmon${n}`, 'name'), name); for (const [f, v] of Object.entries(files)) write(path.join(base, `hwmon${n}`, f), v); };
  mkdev(0, 'nvme', { 'device/model': 'Samsung SSD 990 PRO 2TB', temp1_input: '39000', temp1_label: 'Composite' });
  mkdev(1, 'nvme', { 'device/model': 'Samsung SSD 990 PRO 2TB', temp1_input: '41000', temp1_label: 'Composite' });
  mkdev(2, 'amdgpu', { 'device/mem_info_vram_total': String(24 * 1073741824), temp1_input: '46000', temp1_label: 'junction', power1_average: '72000000', 'device/gpu_busy_percent': '16' });
  mkdev(3, 'amdgpu', { 'device/mem_info_vram_total': String(512 * 1048576), temp1_input: '39000', temp1_label: 'edge', power1_average: '0', 'device/gpu_busy_percent': '0' });
  mkdev(4, 'k10temp', { temp1_input: '61000', temp1_label: 'Tctl' });
  mkdev(5, 'spd5118', { temp1_input: '35000' });
  mkdev(6, 'spd5118', { temp1_input: '36000' });
  mkdev(10, 'asusec', { fan1_input: '882', fan1_label: 'CPU_Opt' });
  const h = hardware.readHwmonLinux(base);
  const names = h.temps.map((t) => t.name);
  assert.ok(names.includes('Samsung SSD 990 PRO 2TB Composite'));
  assert.ok(names.includes('Samsung SSD 990 PRO 2TB (2) Composite'), 'identical drives stay apart');
  assert.ok(names.includes('Graphics card junction'));
  assert.ok(names.includes('Integrated graphics edge'));
  assert.ok(names.includes('CPU Tctl'));
  assert.ok(names.includes('RAM 1') && names.includes('RAM 2'));
  assert.equal(h.power.length, 1, 'idle integrated GPU power is hidden');
  assert.equal(h.power[0].name, 'Graphics card power');
  assert.equal(h.load.length, 1, 'idle integrated GPU load is hidden');
  assert.equal(h.fans[0].name, 'Motherboard CPU_Opt');
  i18n.setLang('nb');
  assert.ok(hardware.readHwmonLinux(base).temps.some((t) => t.name === 'Skjermkort junction'));
  i18n.setLang('en');
});

test('pacman output becomes progress', () => {
  assert.deepEqual(pacmanProgress(':: Synchronizing package databases...'), { phase: 'sync' });
  assert.deepEqual(pacmanProgress('(123/760) upgrading mesa'), { phase: 'install', n: 123, total: 760, item: 'upgrading mesa' });
  assert.deepEqual(pacmanProgress('(  3/760) checking keys in keyring'), { phase: 'verify', n: 3, total: 760, item: 'checking keys in keyring' });
  assert.equal(pacmanProgress('( 4/18) Updating linux initcpios...').phase, 'hooks');
  assert.equal(pacmanProgress('error: failed to commit transaction').phase, 'message');
  assert.equal(pacmanProgress('just some text'), null);
});

test('CPU stress worker counts calculation errors', async () => {
  const ref = stress.cpuReference(1);
  const run = (data) => new Promise((resolve) => {
    const w = new Worker(stress.CPU_WORKER, { eval: true, workerData: data });
    let last = null;
    w.on('message', (m) => { last = m; if (m.done) { w.terminate(); resolve(last); } });
    setTimeout(() => w.postMessage('stop'), 1300);
  });
  const good = await run({ seed: 1, ...ref });
  assert.equal(good.errors, 0, 'correct answers give no errors');
  const bad = await run({ seed: 1, expectHash: 'deadbeef', expectFloat: ref.expectFloat });
  assert.ok(bad.errors > 0, 'a wrong answer is detected');
});

test('RAM stress worker verifies memory and never claims too much', async () => {
  const w = new Worker(stress.RAM_WORKER, { eval: true, workerData: { bytes: 64 * 1048576 } });
  const msgs = [];
  w.on('message', (m) => msgs.push(m));
  await sleep(2500);
  w.postMessage('stop');
  await sleep(500);
  await w.terminate();
  assert.ok(msgs.some((m) => m.ready && m.allocated === 64 * 1048576));
  const total = msgs.filter((m) => m.verified != null).reduce((n, m) => Math.max(n, m.errors), 0);
  assert.equal(total, 0);
  assert.ok(msgs.some((m) => m.pass >= 1 || m.verified > 0), 'made progress');
  assert.ok(stress.ramBudget(85) <= stress.availableMemory() - 3 * 1073741824 || stress.ramBudget(85) === 0, 'leaves 3 GB free');
});

test('runner starts, reports and stops cleanly', async () => {
  const r = new stress.StressRunner();
  await r.start({ cpu: { threads: 2 }, ram: { pct: 5 } });
  await sleep(2300);
  const s = r.status();
  assert.equal(s.running, true);
  assert.ok(s.cpu.opsPerSec > 0);
  assert.equal(s.cpu.errors, 0);
  const st = await r.stop();
  assert.equal(st.running, false);
});

test('safety limits', () => {
  assert.deepEqual(stress.overLimit([{ name: 'CPU Tctl', value: 98, unit: '°C', kind: 'cpu' }]), { name: 'CPU Tctl', value: 98, limit: 98 });
  assert.equal(stress.overLimit([{ name: 'CPU Tctl', value: 95, unit: '°C', kind: 'cpu' }]), null);
  assert.equal(stress.overLimit([{ name: 'Graphics card mem', value: 110, unit: '°C', kind: 'gpu' }]), null, '110 is allowed');
  assert.ok(stress.overLimit([{ name: 'Graphics card mem', value: 111, unit: '°C', kind: 'gpu' }]));
  assert.ok(stress.overLimit([{ name: 'AMD Radeon RX 7900 XTX GPU Hot Spot', value: 112, unit: '°C' }]), 'Windows names without kind');
  assert.equal(stress.overLimit([{ name: 'Graphics card power', value: 400, unit: 'W', kind: 'gpu' }]), null);
  assert.ok(stress.overLimit([{ name: 'CPU Tctl', value: 90, unit: '°C', kind: 'cpu' }], { cpuMax: 85 }));
});
