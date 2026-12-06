// Glue for the v0.4 features: backups, security, performance, storage,
// network, hardware, remote status, plugins. Uses `io` from main for
// storage, and returns demo data when FJORDWATCH_DEMO is set.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { L, getLang } = require('./i18n');
const backup = require('./backup');
const statesnap = require('./statesnap');
const security = require('./security');
const perf = require('./perf');
const storage = require('./storage');
const network = require('./network');
const hardware = require('./hardware');
const games = require('./games');
const plugins = require('./plugins');
const knowledge = require('./knowledge');
const rules = require('./rules');
const guide = require('../data/boot-guide');

const DEMO = !!process.env.FJORDWATCH_DEMO;
const IS_WIN = process.platform === 'win32';
let io = null;
function init(x) { io = x; }

const dataPath = (...p) => path.join(io.dataDir(), ...p);
const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();

// ---------- backups ----------

function backupSets() { return io.getSettings().backupSets || []; }

async function runBackupSet(id, log, onProgress) {
  const set = backupSets().find((s) => s.id === id);
  if (!set) throw new Error('Unknown backup');
  if (!set.dest || !fs.existsSync(set.dest)) throw new Error(L(`The destination ${set.dest || ''} is not available. Is the drive connected?`, `Målet ${set.dest || ''} er ikke tilgjengelig. Er disken koblet til?`));
  const setDir = path.join(set.dest, 'Fjordwatch Backups', backup.safeName(set.name));
  log(L(`Backup “${set.name}” started…`, `Sikkerhetskopi «${set.name}» startet…`));
  const r = await backup.runBackup({ setDir, sources: set.sources.map((p) => ({ label: path.basename(p) || p, path: p })), keep: set.keep || 10, onProgress });
  const mb = (b) => Math.round(b / 1048576);
  log(L(`✔ Backup “${set.name}”: ${r.files} files, ${mb(r.bytesCopied)} MB copied, ${r.linked} unchanged${r.errors.length ? `, ${r.errors.length} error(s)` : ''}.`, `✔ Sikkerhetskopi «${set.name}»: ${r.files} filer, ${mb(r.bytesCopied)} MB kopiert, ${r.linked} uendret${r.errors.length ? `, ${r.errors.length} feil` : ''}.`));
  if (r.linkFallback) log(L('ℹ The backup drive does not support hard links (FAT/exFAT), so every snapshot is a full copy. Format it as NTFS, ext4 or Btrfs to save space.', 'ℹ Backupdisken støtter ikke harde lenker (FAT/exFAT), så hvert øyeblikksbilde er en full kopi. Formater den som NTFS, ext4 eller Btrfs for å spare plass.'));
  io.recordAction({ type: 'backup', title: L(`Backup: ${set.name}`, `Sikkerhetskopi: ${set.name}`), ok: !r.errors.length });
  io.updateBackupSet(id, { lastRun: new Date().toISOString(), lastResult: { files: r.files, bytesCopied: r.bytesCopied, errors: r.errors.length } });
  return r;
}

async function listBackupSnapshots(id) {
  if (DEMO) return [{ id: '20261203-020000', time: hoursAgo(14), complete: true, manifest: { files: 18234, bytesTotal: 41e9, bytesCopied: 312e6 } }, { id: '20261202-020000', time: hoursAgo(38), complete: true, manifest: { files: 18190, bytesTotal: 40.8e9, bytesCopied: 1.2e9 } }];
  const set = backupSets().find((s) => s.id === id);
  if (!set) return [];
  return (await backup.listSnapshots(path.join(set.dest, 'Fjordwatch Backups', backup.safeName(set.name)))).map((s) => ({ id: s.id, dir: s.dir, time: s.time, complete: s.complete, manifest: s.manifest ? { files: s.manifest.files, bytesTotal: s.manifest.bytesTotal, bytesCopied: s.manifest.bytesCopied, errors: (s.manifest.errors || []).length } : null }));
}

async function restoreSnapshot(id, snapId, destRoot) {
  const set = backupSets().find((s) => s.id === id);
  if (!set || !/^\d{8}-\d{6}$/.test(snapId)) throw new Error('Unknown snapshot');
  return backup.restoreTo(path.join(set.dest, 'Fjordwatch Backups', backup.safeName(set.name), snapId), null, destRoot);
}

// ---------- game saves ----------

let saveCache = null;
async function findSaves(force) {
  if (DEMO) return [{ appid: '1245620', name: 'ELDEN RING', paths: ['…/compatdata/1245620/pfx/drive_c/users/steamuser/AppData/Roaming/EldenRing'], bytes: 31e6 }, { appid: '1091500', name: 'Cyberpunk 2077', paths: ['…/compatdata/1091500/pfx/drive_c/users/steamuser/Saved Games/CD Projekt Red'], bytes: 412e6 }];
  if (saveCache && !force && Date.now() - saveCache.t < 30 * 60e3) return saveCache.list;
  const lib = games.steamLibrary();
  const list = await backup.findSaves(lib.games, { steamRoots: lib.libraries });
  saveCache = { t: Date.now(), list };
  return list;
}

async function backupSaves(log, reason) {
  const dest = io.getSettings().saveBackupDest || dataPath('game-saves');
  const list = await findSaves();
  if (!list.length) return { games: 0 };
  const sources = [];
  for (const g of list) {
    if (g.bytes > 5 * 1073741824) { log(L(`Skipped ${g.name}: saves are over 5 GB.`, `Hoppet over ${g.name}: lagringene er over 5 GB.`)); continue; }
    g.paths.forEach((p, i) => sources.push({ label: backup.safeName(g.name) + (g.paths.length > 1 ? ` (${i + 1})` : ''), path: p }));
  }
  const r = await backup.runBackup({ setDir: path.join(dest, 'Fjordwatch Game Saves'), sources, keep: 20, maxFileBytes: 2 * 1073741824 });
  log(L(`✔ Game saves backed up (${list.length} games${reason ? ', ' + reason : ''}).`, `✔ Spillagringer sikkerhetskopiert (${list.length} spill${reason ? ', ' + reason : ''}).`));
  io.recordAction({ type: 'backup', title: L(`Game saves (${list.length} games)`, `Spillagringer (${list.length} spill)`), ok: !r.errors.length });
  return { games: list.length, files: r.files, dir: r.dir };
}

async function listSaveSnapshots() {
  if (DEMO) return [{ id: '20261203-153000', time: hoursAgo(1), complete: true }];
  const dest = io.getSettings().saveBackupDest || dataPath('game-saves');
  return (await backup.listSnapshots(path.join(dest, 'Fjordwatch Game Saves'))).map((s) => ({ id: s.id, dir: s.dir, time: s.time, complete: s.complete }));
}

// ---------- config snapshots ----------

const stateDir = () => dataPath('state-snapshots');
async function stateSnapshot(reason) { return DEMO ? { id: 'demo', files: 9 } : statesnap.saveSnapshot(stateDir(), reason); }
async function stateList() {
  if (DEMO) return [{ id: '20261203-090000', time: hoursAgo(7), reason: 'daily' }, { id: '20261202-090000', time: hoursAgo(31), reason: 'before updates' }, { id: '20261201-090000', time: hoursAgo(55), reason: 'daily' }];
  return statesnap.listSnapshots(stateDir());
}
async function stateCompare(from, to) {
  if (DEMO) return [
    { file: 'packages-all.txt', label: L('All packages', 'Alle pakker'), changed: [{ name: 'mesa', from: '1:25.2.6-1', to: '1:25.3.0-1' }, { name: 'linux-cachyos', from: '6.17.8-1', to: '6.17.9-1' }], added: ['lact 0.8.1-1'], removed: [] },
    { file: 'etc_etc_mkinitcpio.conf.txt', label: '/etc/mkinitcpio.conf', changed: [], added: ['MODULES=(amdgpu)'], removed: ['MODULES=()'] },
  ];
  if (!/^\d{8}-\d{6}$/.test(from) || !/^\d{8}-\d{6}$/.test(to)) throw new Error('Unknown snapshot');
  return statesnap.compare(stateDir(), from, to);
}

// ---------- boot guide ----------

function bootGuide(platform = IS_WIN ? 'windows' : 'linux') { return guide[platform][getLang()] || guide[platform].en; }

function bootGuideHtml(platform) {
  const nb = getLang() === 'nb';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
  const sections = ['windows', 'linux'].filter((p) => !platform || p === platform).map((p) =>
    `<h2>${p === 'windows' ? 'Windows' : 'Linux (CachyOS / Arch)'}</h2>` + (guide[p][getLang()] || guide[p].en).map((s) => `<h3>${esc(s.title)}</h3><ol>${s.steps.map((x) => `<li>${fmt(x)}</li>`).join('')}</ol>`).join('')).join('');
  return `<!DOCTYPE html><html lang="${nb ? 'nb' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${nb ? 'Når PC-en ikke starter' : 'When the PC will not start'} — Fjordwatch</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:0 auto;padding:16px;background:#fff;color:#111}h1{font-size:22px}h2{margin-top:28px;border-bottom:2px solid #2f8fb8}h3{margin-bottom:4px}code{background:#eef3f7;padding:1px 5px;border-radius:4px;font-size:14px;word-break:break-all}li{margin:6px 0}</style></head>
<body><h1>${nb ? 'Når PC-en ikke starter' : 'When the PC will not start'}</h1><p>${nb ? 'Lagret fra Fjordwatch. Hold denne på telefonen.' : 'Saved from Fjordwatch. Keep this on your phone.'}</p>${sections}</body></html>`;
}

// ---------- security ----------

async function securityOverview() {
  if (DEMO) return {
    checks: [
      { id: 'fw', label: L('Firewall', 'Brannmur'), ok: true, detail: L('Active: ufw', 'Aktiv: ufw') },
      { id: 'sb', label: 'Secure Boot', ok: null, detail: L('Off (normal for most Linux setups).', 'Av (vanlig for de fleste Linux-oppsett).') },
      { id: 'enc', label: L('Disk encryption (LUKS)', 'Diskkryptering (LUKS)'), ok: null, detail: L('Not encrypted. Optional on a desktop; recommended on laptops.', 'Ikke kryptert. Valgfritt på stasjonær PC; anbefalt på bærbar.') },
      { id: 'ssh', label: L('SSH server', 'SSH-server'), ok: true, detail: L('Not running.', 'Kjører ikke.') },
    ],
    ports: [{ proto: 'tcp', addr: '0.0.0.0', port: 1716, process: 'kdeconnectd', exposure: 'all' }, { proto: 'tcp', addr: '127.0.0.1', port: 631, process: 'cupsd', exposure: 'local' }],
    startup: [{ name: 'Discord', detail: '/usr/bin/discord --start-minimized', reasons: [], notes: [], suspicious: false }, { name: 'updater', detail: '/home/demo/.cache/x/updater --silent', reasons: [L('runs from a temporary or hidden folder', 'kjører fra en midlertidig eller skjult mappe')], notes: [], suspicious: true }],
  };
  const [checks, ports, items] = await Promise.all([security.checks(), security.listeningPorts().catch(() => []), io.listStartup().catch(() => ({ items: [] }))]);
  const startup = await security.startupFindings(items.items || []).catch(() => []);
  return { checks, ports, startup };
}

// ---------- performance ----------

async function bootInfo() {
  if (DEMO) return { current: { firmware: 9.8, loader: 2.1, kernel: 1.4, initrd: 1.9, userspace: 6.2, total: 21.4 }, slow: [{ name: 'NetworkManager-wait-online.service', seconds: 5.1 }, { name: 'systemd-udev-settle.service', seconds: 1.2 }], history: Array.from({ length: 10 }, (_, i) => ({ time: hoursAgo(24 * (10 - i)), total: 19 + (i % 3) + (i === 8 ? 9 : 0) })) };
  const b = await perf.currentBoot();
  const hist = io.readJsonl('boots.jsonl', 200);
  return { ...b, history: b.history || hist };
}

async function recordBoot() {
  if (DEMO || IS_WIN) return;
  const b = await perf.currentBoot();
  if (!b.current || !b.current.total) return;
  const hist = io.readJsonl('boots.jsonl', 500);
  if (hist.some((h) => h.bootId === b.current.bootId)) return;
  io.appendJsonl('boots.jsonl', { time: new Date(Date.now() - os.uptime() * 1000).toISOString(), ...b.current });
}

function resourceReport() {
  if (DEMO) return {
    hogs: [{ name: 'steamwebhelper', avgCpu: 6.2, maxCpu: 48, maxRssMB: 1420, presence: 100 }, { name: 'baloo_file_extractor', avgCpu: 4.8, maxCpu: 98, maxRssMB: 380, presence: 34 }, { name: 'firefox', avgCpu: 3.1, maxCpu: 61, maxRssMB: 2890, presence: 92 }],
    leaks: [{ name: 'plasmashell', pid: 1834, fromMB: 410, toMB: 1650, hours: 9.5, perHourMB: 131 }],
    samples: 288,
  };
  const s = io.readJsonl('perf.jsonl', 2000).filter((x) => Date.now() - x.t < 24 * 3600e3);
  return { hogs: perf.hogs(s).slice(0, 15), leaks: perf.leaks(s), samples: s.length };
}

async function runBenchmark(kind, log, gpuBench) {
  const hist = io.readJsonl('bench.jsonl', 200);
  let r;
  if (kind === 'cpu') { log(L('Running CPU benchmark (about 6 seconds)…', 'Kjører CPU-test (omtrent 6 sekunder)…')); r = await perf.benchCpu(); }
  else if (kind === 'disk') { log(L('Running disk benchmark (writes 1 GB)…', 'Kjører disktest (skriver 1 GB)…')); r = await perf.benchDisk(io.dataDir()); }
  else if (kind === 'gpu') { log(L('Running GPU benchmark (about 8 seconds)…', 'Kjører GPU-test (omtrent 8 sekunder)…')); r = await gpuBench(); }
  else throw new Error('Unknown benchmark');
  const entry = { time: new Date().toISOString(), kind, ...r };
  io.appendJsonl('bench.jsonl', entry);
  return benchmarks([...hist, entry]);
}

function benchmarks(hist) {
  if (DEMO) hist = [
    ...[2310, 2295, 2320, 2302, 2051].map((v, i) => ({ time: hoursAgo(24 * (5 - i)), kind: 'cpu', single: v, multi: v * 14.2 })),
    ...[6810, 6790, 6830].map((v, i) => ({ time: hoursAgo(24 * (3 - i)), kind: 'disk', writeMBs: v })),
    ...[912, 905].map((v, i) => ({ time: hoursAgo(24 * (2 - i)), kind: 'gpu', score: v })),
  ];
  hist = hist || io.readJsonl('bench.jsonl', 200);
  const of = (k) => hist.filter((h) => h.kind === k);
  return {
    cpu: { history: of('cpu'), single: perf.benchTrend(of('cpu'), 'single'), multi: perf.benchTrend(of('cpu'), 'multi') },
    disk: { history: of('disk'), write: perf.benchTrend(of('disk'), 'writeMBs') },
    gpu: { history: of('gpu'), score: perf.benchTrend(of('gpu'), 'score') },
  };
}

async function frameTimes() {
  if (DEMO) return { folders: ['~/mangologs'], logs: [{ game: 'ELDEN RING', time: hoursAgo(3), seconds: 3120, frames: 186000, avgFps: 60, low1: 52, low01: 31, stutters: 41, stutterPerMin: 0.8 }, { game: 'Cyberpunk2077', time: hoursAgo(28), seconds: 2400, frames: 290000, avgFps: 121, low1: 74, low01: 38, stutters: 310, stutterPerMin: 7.8 }] };
  const s = io.getSettings();
  const folders = [s.frameLogFolder, IS_WIN ? null : perf.mangohudFolder()].filter(Boolean);
  return { folders, logs: await perf.frameLogs(folders) };
}

// ---------- storage ----------

async function spaceScan(root, onProgress, signal) {
  if (DEMO) {
    const n = (name, gb, children = []) => ({ name, path: '/home/demo/' + name, size: gb * 1e9, children });
    return { tree: n('demo', 812, [n('.local', 520, [n('share', 515, [n('Steam', 498)])]), n('Videos', 140), n('Downloads', 61), n('.cache', 38, [n('mesa_shader_cache', 2)]), n('Documents', 23), n('Pictures', 18), n('other', 12)]), bigFiles: [{ path: '/home/demo/Videos/recording-2026-11-20.mkv', size: 34e9 }, { path: '/home/demo/Downloads/cachyos-desktop.iso', size: 2.9e9 }], scanned: 412000 };
  }
  return storage.analyze(root || os.homedir(), { onProgress, signal });
}

async function findDuplicates(root, minMB, onProgress, signal) {
  if (DEMO) return [{ size: 2.9e9, wasted: 2.9e9, files: [{ path: '/home/demo/Downloads/cachyos-desktop.iso', mtime: hoursAgo(300) }, { path: '/home/demo/ISO/cachyos-desktop.iso', mtime: hoursAgo(100) }] }];
  return storage.duplicates(root || os.homedir(), { minBytes: Math.max(1, Number(minMB) || 50) * 1048576, onProgress, signal });
}

// ---------- network ----------

function networkReport(hours = 24) {
  let s;
  if (DEMO) {
    s = [];
    const now = Date.now();
    for (let i = 0; i < 2880; i++) {
      const t = now - (2880 - i) * 30000;
      const down = (i > 1500 && i < 1506) || (i > 2600 && i < 2602);
      s.push({ t, ms: down ? null : 6 + Math.round(Math.random() * 3) + (i % 400 === 0 ? 80 : 0), lost: down ? 2 : 0, of: 2 });
    }
  } else {
    s = io.readJsonl('net.jsonl', 30000);
  }
  const since = Date.now() - hours * 3600e3;
  const recent = s.filter((x) => x.t >= since);
  const step = Math.max(1, Math.floor(recent.length / 300));
  return { ...network.summarize(recent), chart: recent.filter((x, i) => i % step === 0 || x.ms == null).map((x) => ({ t: x.t, ms: x.ms })), speed: speedHistory() };
}

function speedHistory() {
  if (DEMO) return [{ time: hoursAgo(72), downMbps: 488, upMbps: 471, latencyMs: 4 }, { time: hoursAgo(2), downMbps: 291, upMbps: 468, latencyMs: 5 }];
  return io.readJsonl('speed.jsonl', 100);
}

async function speedTest(onProgress) {
  const r = await network.speedTest(io.fetchImpl, { onProgress });
  io.appendJsonl('speed.jsonl', r);
  return r;
}

function speedPlan() { const s = io.getSettings(); return { down: s.planDown || 0, up: s.planUp || 0 }; }

// ---------- hardware ----------

async function hardwareNow() {
  let now;
  if (DEMO) now = { fans: [{ name: 'Motherboard CPU_FAN', rpm: 1180 }, { name: 'Motherboard AIO_PUMP', rpm: 2950, pump: true }, { name: 'Motherboard CHA_FAN1', rpm: 0 }, { name: 'Graphics card fan1', rpm: 0, gpu: true }], power: [{ name: 'Graphics card power', watts: 38, kind: 'gpu' }], temps: [{ name: 'Graphics card edge', value: 41, unit: '°C' }], source: 'hwmon' };
  else now = await hardware.readSensors(io.fetchJson);
  const hist = DEMO ? [{ fans: { 'Motherboard CHA_FAN1': 820 }, gpuW: 355, cpuW: 140 }] : io.readJsonl('temps.jsonl', 20000).filter((x) => Date.now() - x.t < 7 * 864e5);
  const psu = io.getSettings().psuWatts || 0;
  const warnings = hardware.fanWarnings(now, hist);
  for (const chip of now.unreadable || []) warnings.push(L(`Fan speeds from ${chip} (the motherboard) cannot be read right now: it reports 0 RPM for every fan. Usually a sensor reading problem, not stopped fans. Fan warnings for those fans are off until the readings work again.`, `Viftehastigheter fra ${chip} (hovedkortet) kan ikke leses nå: den viser 0 RPM for alle vifter. Som regel et sensorproblem, ikke stoppede vifter. Viftevarsler for disse er av til målingene virker igjen.`));
  return { ...now, warnings, power: hardware.powerSummary(now, hist, psu), psuWatts: psu, rawPower: now.power, gpuFanStopped: hardware.gpuFanStopped(now) };
}

async function peripherals() {
  if (DEMO) return { devices: [], usb: [{ name: 'BEACN Mic', port: '3-2', disconnects: 6, errors: 2, last: hoursAgo(5), samples: ['device descriptor read/64, error -71'] }], driverFailures: [] };
  return hardware.peripherals(7);
}

// ---------- plugins ----------

const pluginDir = () => dataPath('plugins');
function reloadPlugins() {
  const list = plugins.load(pluginDir(), io.getSettings().pluginsDisabled || []);
  const m = plugins.merged(list);
  knowledge.setPluginIssues(m.issues);
  rules.setExtraRules(m.rules);
  return list.map(({ data, ...rest }) => rest);
}
function installPlugin(file) { const r = plugins.install(file, pluginDir()); reloadPlugins(); return r; }
function writeExamplePlugin() {
  fs.mkdirSync(pluginDir(), { recursive: true });
  const p = path.join(pluginDir(), 'example-rule-pack.json');
  if (!fs.existsSync(p)) fs.writeFileSync(p, JSON.stringify(plugins.EXAMPLE, null, 2));
  reloadPlugins();
  return p;
}

module.exports = {
  init, runBackupSet, listBackupSnapshots, restoreSnapshot, findSaves, backupSaves, listSaveSnapshots,
  stateSnapshot, stateList, stateCompare, bootGuide, bootGuideHtml, securityOverview,
  bootInfo, recordBoot, resourceReport, runBenchmark, benchmarks, frameTimes,
  spaceScan, findDuplicates, networkReport, speedTest, speedPlan, speedVerdict: network.speedVerdict,
  hardwareNow, peripherals, ramTestInfo: hardware.ramTestInfo, installRamTest: hardware.installRamTest,
  reloadPlugins, installPlugin, writeExamplePlugin, pluginDir, btrfsStatus: () => (DEMO ? { btrfs: true, errorCount: 0, devices: { '/dev/nvme0n1p2': { write_io_errs: 0, read_io_errs: 0, corruption_errs: 0 } }, scrub: { status: 'finished', started: 'Sun Nov 30 03:00:00 2026', errors: 0 } } : storage.btrfsStatus('/')),
  startScrub: () => storage.startScrub('/'), probeNetwork: network.probe, sampleResources: perf.sample, readSensors: () => hardware.readSensors(io.fetchJson),
};
