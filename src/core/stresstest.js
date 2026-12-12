// Built-in stress tests. CPU and RAM tests run in worker threads; every
// result is checked against a known-correct answer, so an unstable CPU or
// memory shows up as an error, not just as heat. The GPU test runs in a
// browser window controlled from main.js (see gpuStress there).
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { Worker } = require('worker_threads');

// ---------- worker code ----------

// CPU: a fixed mix of integer hashing and floating-point maths. The main
// thread computes the expected answers once; each worker repeats the same
// work and compares. A mismatch means the CPU produced a wrong result.
const CPU_WORKER = `
const { parentPort, workerData } = require('worker_threads');
const crypto = require('crypto');
const { seed, expectHash, expectFloat } = workerData;
const buf = Buffer.alloc(65536);
for (let i = 0; i < buf.length; i++) buf[i] = (i * 2654435761 + seed) & 255;
function work() {
  let h = buf;
  for (let i = 0; i < 24; i++) h = crypto.createHash('sha256').update(h).update(buf).digest();
  let x = 0;
  for (let i = 1; i < 60000; i++) x += Math.sqrt(i) * Math.sin(i * 0.001) / (1 + Math.cos(i * 0.0007) ** 2);
  return [h.toString('hex'), x];
}
let ops = 0, errors = 0, stop = false, last = Date.now();
parentPort.on('message', (m) => { if (m === 'stop') stop = true; });
function loop() {
  const end = Date.now() + 200;
  while (Date.now() < end) {
    const [hh, ff] = work();
    ops++;
    if (hh !== expectHash || ff !== expectFloat) errors++;
  }
  if (Date.now() - last >= 1000) { parentPort.postMessage({ ops, errors }); ops = 0; last = Date.now(); }
  if (stop) { parentPort.postMessage({ ops, errors, done: true }); return; }
  setImmediate(loop);
}
loop();
`;

// RAM: fill large buffers with address-dependent patterns, read them back
// and count words that changed. Alternates patterns each pass.
const RAM_WORKER = `
const { parentPort, workerData } = require('worker_threads');
const { bytes } = workerData;
// Reserve the memory in chunks. When Windows refuses a chunk (commit limit
// reached, for example with a small or disabled page file), try smaller
// chunks, then give the last one back so the system keeps some headroom.
// Whatever could be reserved is tested; the error is reported, never hidden.
const SIZES = [256, 64, 16].map((m) => m * 1024 * 1024);
const chunks = [];
let allocated = 0, allocError = null, si = 0, lastNote = Date.now();
while (allocated < bytes && si < SIZES.length) {
  const want = Math.min(SIZES[si], bytes - allocated);
  try {
    chunks.push(new Uint32Array(new ArrayBuffer(want)));
    allocated += want;
  } catch (e) {
    allocError = (e && e.message) || String(e);
    si++;
    continue;
  }
  if (Date.now() - lastNote >= 500) { parentPort.postMessage({ allocating: true, allocated }); lastNote = Date.now(); }
}
if (allocError && chunks.length > 1) allocated -= chunks.pop().byteLength;
let stop = false, errors = 0, verified = 0, pass = 0, last = Date.now();
parentPort.on('message', (m) => { if (m === 'stop') stop = true; });
const PATTERNS = [
  (i) => (i * 2654435761) >>> 0,
  (i) => (~(i * 2654435761)) >>> 0,
  () => 0x55555555, () => 0xaaaaaaaa,
  (i) => ((i << 7) ^ (i >>> 3) ^ 0x9e3779b9) >>> 0,
];
let ci = 0, phase = 0;
function step() {
  if (stop || !chunks.length) { parentPort.postMessage({ verified, errors, pass, done: true }); return; }
  const a = chunks[ci];
  const p = PATTERNS[pass % PATTERNS.length];
  const base = ci * 1e7;
  if (phase === 0) { for (let i = 0; i < a.length; i++) a[i] = p(i + base); phase = 1; }
  else {
    let bad = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== p(i + base)) bad++;
    errors += bad; verified += a.byteLength; phase = 0;
    ci++; if (ci >= chunks.length) { ci = 0; pass++; }
  }
  if (Date.now() - last >= 1000) { parentPort.postMessage({ verified, errors, pass }); verified = 0; last = Date.now(); }
  setImmediate(step);
}
parentPort.postMessage({ ready: true, allocated, allocError });
step();
`;

function cpuReference(seed) {
  const buf = Buffer.alloc(65536);
  for (let i = 0; i < buf.length; i++) buf[i] = (i * 2654435761 + seed) & 255;
  let h = buf;
  for (let i = 0; i < 24; i++) h = crypto.createHash('sha256').update(h).update(buf).digest();
  let x = 0;
  for (let i = 1; i < 60000; i++) x += Math.sqrt(i) * Math.sin(i * 0.001) / (1 + Math.cos(i * 0.0007) ** 2);
  return { expectHash: h.toString('hex'), expectFloat: x };
}

// Memory that can be used without pushing the system into swap.
function availableMemory() {
  try {
    const m = fs.readFileSync('/proc/meminfo', 'utf8').match(/MemAvailable:\s+(\d+)/);
    if (m) return Number(m[1]) * 1024;
  } catch {}
  return os.freemem();
}

// pct: share of available memory to test. Always leaves at least 3 GB free.
function ramBudget(pct) {
  const avail = availableMemory();
  const want = Math.floor(avail * Math.max(0.05, Math.min(0.85, pct / 100)));
  return Math.max(0, Math.min(want, avail - 3 * 1073741824));
}

// ---------- runner ----------

class StressRunner {
  constructor() { this.reset(); }

  reset() {
    this.workers = [];
    this.state = { running: false, cpu: null, ram: null };
  }

  // opts: { cpu: {threads}, ram: {pct} }
  async start(opts) {
    await this.stop();
    this.state = { running: true, started: Date.now(), cpu: null, ram: null };
    if (opts.cpu) {
      const threads = Math.max(1, Math.min(os.cpus().length, Number(opts.cpu.threads) || os.cpus().length));
      const seed = 12345;
      const ref = cpuReference(seed);
      this.state.cpu = { threads, opsPerSec: 0, errors: 0, perThread: new Array(threads).fill(0) };
      for (let i = 0; i < threads; i++) {
        const w = new Worker(CPU_WORKER, { eval: true, workerData: { seed, ...ref } });
        w.on('message', (m) => { this.state.cpu.perThread[i] = m.ops; this.state.cpu.errors += m.errors; this.state.cpu.opsPerSec = this.state.cpu.perThread.reduce((a, b) => a + b, 0); });
        w.on('error', (e) => { this.state.cpu.workerError = e.message; });
        this.workers.push(w);
      }
    }
    if (opts.ram) {
      const total = ramBudget(Number(opts.ram.pct) || 50);
      const n = Math.max(1, Math.min(8, Math.floor(os.cpus().length / 4)));
      const per = Math.floor(total / n / 4) * 4;
      this.state.ram = { bytes: per * n, allocated: 0, workers: n, gbPerSec: 0, verified: 0, errors: 0, passes: 0, rates: new Array(n).fill(0), passList: new Array(n).fill(0), allocList: new Array(n).fill(0), readyCount: 0 };
      if (per < 64 * 1048576) {
        this.state.ram.tooLittle = true;
      } else {
        for (let i = 0; i < n; i++) {
          const w = new Worker(RAM_WORKER, { eval: true, workerData: { bytes: per } });
          w.on('message', (m) => {
            const r = this.state.ram;
            if (m.allocated != null) { r.allocList[i] = m.allocated; r.allocated = r.allocList.reduce((a, b) => a + b, 0); }
            if (m.ready) {
              r.readyCount++;
              if (m.allocError) r.allocError = m.allocError;
              // Every worker is ready and none could reserve anything: the RAM part cannot run.
              if (r.readyCount >= r.workers && r.allocated === 0) r.failed = r.allocError || 'no memory could be reserved';
            }
            if (m.verified != null) { r.rates[i] = m.verified; r.verified += m.verified; r.errors += m.errors - (r['e' + i] || 0); r['e' + i] = m.errors; r.passList[i] = m.pass; r.passes = Math.min(...r.passList); r.gbPerSec = r.rates.reduce((a, b) => a + b, 0) / 1073741824; }
          });
          w.on('error', (e) => { this.state.ram.workerError = e.message; this.state.ram.failed = this.state.ram.failed || e.message; });
          this.workers.push(w);
        }
      }
    }
    return this.status();
  }

  async stop() {
    const ws = this.workers;
    this.workers = [];
    for (const w of ws) { try { w.postMessage('stop'); } catch {} }
    await new Promise((r) => setTimeout(r, ws.length ? 300 : 0));
    await Promise.all(ws.map((w) => w.terminate().catch(() => {})));
    if (this.state) this.state.running = false;
    return this.status();
  }

  status() {
    const s = this.state;
    const clean = (o, drop) => (o ? Object.fromEntries(Object.entries(o).filter(([k]) => !drop.includes(k) && !/^e\d+$/.test(k))) : null);
    return { running: s.running, started: s.started, cpu: clean(s.cpu, ['perThread']), ram: clean(s.ram, ['rates', 'passList', 'allocList', 'readyCount']) };
  }
}

// ---------- safety limits ----------

// Returns a reason string if any sensor is over its limit.
function overLimit(sensors, { cpuMax = 98, gpuMax = 110 } = {}) {
  for (const s of sensors || []) {
    if (s.unit !== '°C') continue;
    const isCpu = s.kind ? s.kind === 'cpu' : /cpu|tctl|tdie|ccd|package|core/i.test(s.name);
    const isGpu = s.kind ? s.kind === 'gpu' : /gpu|radeon|geforce|junction|hot ?spot/i.test(s.name);
    if (isCpu && s.value >= cpuMax) return { name: s.name, value: s.value, limit: cpuMax };
    if (isGpu && s.value > gpuMax) return { name: s.name, value: s.value, limit: gpuMax };
  }
  return null;
}

module.exports = { StressRunner, cpuReference, ramBudget, availableMemory, overLimit, CPU_WORKER, RAM_WORKER };
