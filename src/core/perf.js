// Performance: boot time history, background resource sampling (hogs and
// memory leaks), quick benchmarks and frame-time logs (MangoHud/PresentMon).
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { run, psJson } = require('./run');
const { L } = require('./i18n');

const IS_WIN = process.platform === 'win32';

// ---------- boot time ----------

function parseSystemdAnalyze(text) {
  // "Startup finished in 7.1s (firmware) + 3.2s (loader) + 1.5s (kernel) + 2.3s (initrd) + 8.9s (userspace) = 23.0s"
  const sec = (s) => { let t = 0; for (const m of s.matchAll(/([\d.]+)(min|ms|s)\b/g)) t += Number(m[1]) * (m[2] === 'min' ? 60 : m[2] === 'ms' ? 0.001 : 1); return t; };
  const part = (name) => { const m = text.match(new RegExp(`([\\d.]+(?:min|ms|s)(?: [\\d.]+(?:ms|s))?) \\(${name}\\)`)); return m ? Math.round(sec(m[1]) * 10) / 10 : null; };
  const total = text.match(/= ([\d.]+(?:min|ms|s)(?: [\d.]+(?:ms|s))?)/);
  return { firmware: part('firmware'), loader: part('loader'), kernel: part('kernel'), initrd: part('initrd'), userspace: part('userspace'), total: total ? Math.round(sec(total[1]) * 10) / 10 : null };
}

function parseBlame(text, n = 10) {
  return text.split('\n').map((l) => l.trim().match(/^([\d.]+(?:min|ms|s)(?: [\d.]+(?:ms|s))?)\s+(\S+)$/)).filter(Boolean).slice(0, n)
    .map((m) => { let t = 0; for (const x of m[1].matchAll(/([\d.]+)(min|ms|s)/g)) t += Number(x[1]) * (x[2] === 'min' ? 60 : x[2] === 'ms' ? 0.001 : 1); return { name: m[2], seconds: Math.round(t * 10) / 10 }; });
}

async function currentBoot() {
  if (IS_WIN) {
    const rows = await psJson(`Get-WinEvent -FilterHashtable @{ LogName='Microsoft-Windows-Diagnostics-Performance/Operational'; Id=100 } -MaxEvents 15 -ErrorAction SilentlyContinue | ForEach-Object { $x = [xml]$_.ToXml(); $d = @{}; $x.Event.EventData.Data | ForEach-Object { $d[$_.Name] = $_.'#text' }; [pscustomobject]@{ time = $_.TimeCreated.ToUniversalTime().ToString('o'); boot = [int]$d['BootTime']; main = [int]$d['MainPathBootTime']; post = [int]$d['BootPostBootTime'] } } | ConvertTo-Json`).catch(() => []);
    return {
      history: rows.map((r) => ({ time: r.time, total: Math.round(r.boot / 100) / 10, kernel: Math.round(r.main / 100) / 10, userspace: Math.round(r.post / 100) / 10 })).reverse(),
      slow: [],
      note: rows.length ? '' : L('Windows only logs boot times when the Diagnostics-Performance log is readable (run Fjordwatch as administrator once, or check Event Viewer).', 'Windows logger oppstartstid bare når Diagnostics-Performance-loggen kan leses (kjør Fjordwatch som administrator én gang, eller sjekk Logglisten).'),
    };
  }
  const a = await run('systemd-analyze', []);
  const b = await run('systemd-analyze', ['blame', '--no-pager']);
  const boot = (await run('cat', ['/proc/sys/kernel/random/boot_id'])).stdout.trim();
  return { current: a.code === 0 ? { ...parseSystemdAnalyze(a.stdout), bootId: boot } : null, slow: parseBlame(b.stdout), note: a.code === 0 ? '' : L('systemd-analyze is not available.', 'systemd-analyze er ikke tilgjengelig.') };
}

// ---------- resource sampling ----------

const CLK = 100; // Linux USER_HZ
let prevCpu = new Map();
let prevTotal = 0;

function readProcLinux(root = '/proc') {
  const out = [];
  let pids = [];
  try { pids = fs.readdirSync(root).filter((x) => /^\d+$/.test(x)); } catch { return out; }
  for (const pid of pids) {
    try {
      const stat = fs.readFileSync(path.join(root, pid, 'stat'), 'utf8');
      const close = stat.lastIndexOf(')');
      const name = stat.slice(stat.indexOf('(') + 1, close);
      const f = stat.slice(close + 2).split(' ');
      const ticks = Number(f[11]) + Number(f[12]);
      const rss = Number(f[21]) * 4096;
      out.push({ pid: Number(pid), name, ticks, rss });
    } catch {}
  }
  return out;
}

// Returns [{name, pid, cpu (% of one core), rssMB}] for the top processes.
async function sample() {
  const now = Date.now();
  let procs;
  if (IS_WIN) {
    const rows = await psJson('Get-Process | ForEach-Object { [pscustomobject]@{ n = $_.ProcessName; p = $_.Id; c = [double]$_.CPU; m = [int64]$_.WorkingSet64 } } | ConvertTo-Json -Compress', { timeout: 30000 }).catch(() => []);
    procs = rows.map((r) => ({ pid: r.p, name: r.n, ticks: (r.c || 0) * CLK, rss: r.m || 0 }));
  } else {
    procs = readProcLinux();
  }
  const dt = prevTotal ? (now - prevTotal) / 1000 : 0;
  const res = procs.map((p) => {
    const prev = prevCpu.get(p.pid);
    const cpu = dt && prev != null && p.ticks >= prev ? ((p.ticks - prev) / CLK / dt) * 100 : 0;
    return { name: p.name, pid: p.pid, cpu: Math.round(cpu * 10) / 10, rssMB: Math.round(p.rss / 1048576) };
  });
  prevCpu = new Map(procs.map((p) => [p.pid, p.ticks]));
  prevTotal = now;
  const top = [...res].sort((a, b) => b.cpu - a.cpu).slice(0, 12);
  const mem = [...res].sort((a, b) => b.rssMB - a.rssMB).slice(0, 12);
  const keep = new Map([...top, ...mem].map((p) => [p.pid, p]));
  return { t: now, procs: [...keep.values()], ready: dt > 0 };
}

// samples: [{t, procs:[{name,pid,cpu,rssMB}]}] over the last day.
function hogs(samples) {
  const by = new Map();
  for (const s of samples) {
    const seen = new Map();
    for (const p of s.procs) { const x = seen.get(p.name) || { cpu: 0, rss: 0 }; x.cpu += p.cpu; x.rss += p.rssMB; seen.set(p.name, x); }
    for (const [name, x] of seen) {
      const a = by.get(name) || { name, cpuSum: 0, n: 0, maxRss: 0, maxCpu: 0 };
      a.cpuSum += x.cpu; a.n++; a.maxRss = Math.max(a.maxRss, x.rss); a.maxCpu = Math.max(a.maxCpu, x.cpu);
      by.set(name, a);
    }
  }
  const total = samples.length || 1;
  return [...by.values()].map((a) => ({ name: a.name, avgCpu: Math.round((a.cpuSum / total) * 10) / 10, maxCpu: Math.round(a.maxCpu), maxRssMB: a.maxRss, presence: Math.round((a.n / total) * 100) }))
    .sort((a, b) => b.avgCpu - a.avgCpu || b.maxRssMB - a.maxRssMB);
}

// A leak: one process (same pid) whose memory grows steadily for 3+ hours.
function leaks(samples, { minHours = 3, minGrowthMB = 500 } = {}) {
  const series = new Map();
  for (const s of samples) for (const p of s.procs) {
    const k = p.pid + ':' + p.name;
    if (!series.has(k)) series.set(k, []);
    series.get(k).push({ t: s.t, mb: p.rssMB });
  }
  const out = [];
  for (const [k, pts] of series) {
    if (pts.length < 6) continue;
    const hours = (pts[pts.length - 1].t - pts[0].t) / 3600e3;
    if (hours < minHours) continue;
    const growth = pts[pts.length - 1].mb - pts[0].mb;
    if (growth < minGrowthMB || pts[pts.length - 1].mb < pts[0].mb * 1.5) continue;
    // Mostly rising: at least 70 % of steps go up or stay flat.
    let up = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i].mb >= pts[i - 1].mb - 20) up++;
    if (up / (pts.length - 1) < 0.7) continue;
    const [pid, ...n] = k.split(':');
    out.push({ name: n.join(':'), pid: Number(pid), fromMB: pts[0].mb, toMB: pts[pts.length - 1].mb, hours: Math.round(hours * 10) / 10, perHourMB: Math.round(growth / hours) });
  }
  return out.sort((a, b) => b.perHourMB - a.perHourMB);
}

// ---------- benchmarks ----------

function cpuWork(ms) {
  const end = Date.now() + ms;
  let n = 0;
  while (Date.now() < end) { crypto.pbkdf2Sync('fjordwatch', 'salt', 2000, 32, 'sha256'); n++; }
  return n;
}

async function benchCpu() {
  const { Worker } = require('worker_threads');
  const single = cpuWork(3000) / 3;
  const threads = os.cpus().length;
  const code = `const c=require('crypto');const{parentPort}=require('worker_threads');const e=Date.now()+3000;let n=0;while(Date.now()<e){c.pbkdf2Sync('fjordwatch','salt',2000,32,'sha256');n++}parentPort.postMessage(n)`;
  const counts = await Promise.all(Array.from({ length: threads }, () => new Promise((res, rej) => {
    const w = new Worker(code, { eval: true });
    w.once('message', res); w.once('error', rej);
  })));
  return { single: Math.round(single), multi: Math.round(counts.reduce((a, b) => a + b, 0) / 3), threads };
}

async function benchDisk(dir, sizeMB = 1024) {
  const file = path.join(dir, `fjordwatch-bench-${process.pid}.tmp`);
  const chunk = crypto.randomBytes(8 * 1048576);
  const fh = await fsp.open(file, 'w');
  const t0 = process.hrtime.bigint();
  try {
    for (let i = 0; i < sizeMB / 8; i++) await fh.write(chunk);
    await fh.sync();
  } finally { await fh.close(); }
  const secs = Number(process.hrtime.bigint() - t0) / 1e9;
  await fsp.rm(file, { force: true });
  return { writeMBs: Math.round(sizeMB / secs) };
}

// Compare the newest result with the median of the previous five.
function benchTrend(history, key) {
  const vals = history.map((h) => h[key]).filter((v) => typeof v === 'number');
  if (vals.length < 3) return null;
  const last = vals[vals.length - 1];
  const prev = vals.slice(-6, -1).sort((a, b) => a - b);
  const med = prev[Math.floor(prev.length / 2)];
  const change = Math.round(((last - med) / med) * 100);
  return { last, median: med, change, drop: change <= -10 };
}

// ---------- frame-time logs ----------

function mangohudFolder(home = os.homedir()) {
  try {
    const c = fs.readFileSync(path.join(home, '.config', 'MangoHud', 'MangoHud.conf'), 'utf8');
    const m = c.match(/^\s*output_folder\s*=\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^~/, home);
  } catch {}
  return home;
}

// Parses MangoHud and PresentMon CSV logs into frame times (ms).
function parseFrameCsv(text) {
  const lines = text.split(/\r?\n/);
  let hi = -1, col = -1, appCol = -1, app = '';
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    const h = lines[i].split(',').map((x) => x.trim().toLowerCase());
    const c = h.findIndex((x) => x === 'frametime' || x === 'msbetweenpresents' || x === 'msbetweendisplaychange');
    if (c >= 0) { hi = i; col = c; appCol = h.findIndex((x) => x === 'application'); break; }
  }
  if (hi < 0) return null;
  const ft = [];
  for (let i = hi + 1; i < lines.length; i++) {
    const p = lines[i].split(',');
    const v = parseFloat(p[col]);
    if (v > 0 && v < 5000) ft.push(v);
    if (!app && appCol >= 0 && p[appCol]) app = p[appCol].trim();
  }
  return { frametimes: ft, app };
}

function frameStats(ft) {
  if (ft.length < 30) return null;
  const sorted = [...ft].sort((a, b) => a - b);
  const avgFt = ft.reduce((a, b) => a + b, 0) / ft.length;
  const p99 = sorted[Math.floor(sorted.length * 0.99)];
  const p999 = sorted[Math.floor(sorted.length * 0.999)];
  const median = sorted[Math.floor(sorted.length / 2)];
  const stutters = ft.filter((x) => x > median * 2.5 && x > 25).length;
  return {
    frames: ft.length, seconds: Math.round(ft.reduce((a, b) => a + b, 0) / 1000),
    avgFps: Math.round(1000 / avgFt), low1: Math.round(1000 / p99), low01: Math.round(1000 / p999),
    stutters, stutterPerMin: Math.round((stutters / (ft.reduce((a, b) => a + b, 0) / 60000)) * 10) / 10,
  };
}

async function frameLogs(folders, limit = 15) {
  const files = [];
  for (const dir of folders.filter(Boolean)) {
    let names = [];
    try { names = await fsp.readdir(dir); } catch { continue; }
    for (const n of names.filter((x) => /\.csv$/i.test(x) && !/_summary\.csv$/i.test(x))) {
      try { const st = await fsp.stat(path.join(dir, n)); files.push({ file: path.join(dir, n), name: n, mtime: st.mtimeMs, size: st.size }); } catch {}
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const f of files.slice(0, limit * 2)) {
    if (f.size > 200 * 1048576) continue;
    const parsed = parseFrameCsv(await fsp.readFile(f.file, 'utf8'));
    if (!parsed) continue;
    const st = frameStats(parsed.frametimes);
    if (!st) continue;
    const game = parsed.app || f.name.replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/\.csv$/i, '');
    out.push({ file: f.file, game, time: new Date(f.mtime).toISOString(), ...st });
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = {
  parseSystemdAnalyze, parseBlame, currentBoot, sample, readProcLinux, hogs, leaks,
  benchCpu, benchDisk, benchTrend, parseFrameCsv, frameStats, frameLogs, mangohudFolder,
};
