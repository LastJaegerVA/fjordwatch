// Picks the backend for the running OS, wraps every system change in the
// safety rule (restore point first, stop if that fails), records what was
// done, and runs the stress-test monitor.
const { analyze, classifyEach } = require('./rules');
const insights = require('./insights');
const knowledge = require('./knowledge');
const games = require('./games');
const wear = require('./wear');
const ai = require('./ai');
const { L } = require('./i18n');

const backend = process.platform === 'win32' ? require('./windows') : require('./linux');
const platformName = process.platform === 'win32' ? 'windows' : 'linux';
const DEMO = !!process.env.FJORDWATCH_DEMO;

let io = {
  recordAction: () => {}, readActions: () => [],
  fetchText: async () => { throw new Error('offline'); },
  fetchJson: async () => { throw new Error('offline'); },
  readSessions: () => [], readTemps: () => [], readWear: () => ({}), writeWear: () => {}, getApiKey: () => '', fetchImpl: null,
};

async function withSnapshot(label, settings, log, opts, action) {
  if (opts && opts.snapshot === false) return action();
  const rp = await backend.createRestorePoint(label, log);
  if (rp.ok) io.recordAction({ type: 'restore', title: L(`Restore point: ${label}`, `Gjenopprettingspunkt: ${label}`), ok: true, id: rp.id || null });
  if (!rp.ok) {
    if (rp.missingTool && settings.allowWithoutSnapshot) {
      log(L('⚠ Continuing without a snapshot because you allowed it in Settings.', '⚠ Fortsetter uten øyeblikksbilde fordi du har tillatt det i Innstillinger.'));
    } else {
      log(L('✖ Stopped: no restore point, so nothing was changed.', '✖ Stoppet: ingen gjenopprettingspunkt, så ingenting ble endret.'));
      return { aborted: true, reason: rp.missingTool ? 'no-snapshot-tool' : 'snapshot-failed' };
    }
  }
  return action();
}

async function events(days) {
  return DEMO ? demo.events() : backend.getEvents(days);
}

async function history(days) {
  return DEMO ? demo.history() : backend.getUpdateHistory(days).catch(() => []);
}

// ---------- stress test ----------

const stress = { running: false, start: null, samples: [], max: {}, timer: null, errors: [] };

async function sampleOnce() {
  const r = DEMO ? demo.sensors() : await backend.sampleSensors(io.fetchJson);
  const now = Date.now();
  for (const s of r.sensors) {
    const m = stress.max[s.name];
    if (!m || s.value > m.value) stress.max[s.name] = { ...s };
  }
  stress.samples.push({ t: now, values: Object.fromEntries(r.sensors.map((s) => [s.name, s.value])) });
  if (stress.samples.length > 1800) stress.samples.shift();
  stress.last = r;
}

async function stressErrors() {
  if (!stress.start) return [];
  const since = new Date(stress.start).toISOString();
  const ev = (await events(1)).filter((e) => e.time >= since);
  return analyze(ev, platformName).filter((p) => !p.noise && p.rule !== 'other');
}

// Disk errors logged before a later clean disk scan are shown as fixed.
function markResolved(problems) {
  const t = io && io.getDiskCleanAt ? io.getDiskCleanAt() : 0;
  if (!t) return problems;
  return problems.map((p) => (/^(win|lx)\.disk$/.test(p.rule) && Date.parse(p.last) <= t ? { ...p, resolved: new Date(t).toISOString() } : p));
}

module.exports = {
  platform: platformName,
  demo: DEMO,
  init(x) { io = { ...io, ...x }; },

  getOverview: () => (DEMO ? demo.overview() : backend.getOverview()),
  listUpdates: () => (DEMO ? demo.updates() : backend.listUpdates()),

  async installUpdates(keys, settings, log, onProgress = () => {}) {
    if (!keys.length) return { results: [] };
    onProgress({ phase: 'snapshot', label: L('Making a restore point…', 'Lager gjenopprettingspunkt…') });
    const res = await withSnapshot(L(`before ${keys.length} update(s)`, `før ${keys.length} oppdatering(er)`), settings, log, {}, () => backend.installUpdates(keys, log, onProgress));
    if (res.aborted) return res;
    for (const r of res) io.recordAction({ type: 'update', title: r.title || r.id, ok: r.ok });
    return { results: res };
  },

  async autoUpdateApps(settings, log) {
    const res = await withSnapshot(L('automatic app updates', 'automatiske appoppdateringer'), settings, log, {}, () => backend.installAllApps(log));
    if (res.aborted) return res;
    for (const r of res) io.recordAction({ type: 'update', title: r.title || r.id, ok: r.ok });
    return { results: res };
  },

  async scanProblems(days) {
    const ev = await events(days);
    return { problems: markResolved(knowledge.annotate(analyze(ev, platformName), platformName)), total: ev.length };
  },
  loadKnownIssues: (extra) => knowledge.loadDb(extra),

  // ----- patterns -----
  async patterns(days) {
    const d = Number(days) || 14;
    const [ev, wb] = await Promise.all([events(d), DEMO ? demo.wakeBoots() : backend.getWakeBoots(d).catch(() => ({ wakes: [], boots: [] }))]);
    const lib = DEMO ? demo.library() : games.steamLibrary();
    const gameCrashTimes = new Set(games.collectGameCrashes(ev, lib.games, io.readSessions()).flatMap((g) => g.crashes.map((c) => c.time)));
    const crashes = classifyEach(ev, platformName).map((c) => ({ ...c, inGame: gameCrashTimes.has(c.time) }));
    return knowledge.detectPatterns({ crashes, wakes: wb.wakes, boots: wb.boots, sessions: io.readSessions(), temps: io.readTemps() });
  },

  // ----- games -----
  async gamesOverview(days) {
    const ev = await events(Number(days) || 30);
    const lib = DEMO ? demo.library() : games.steamLibrary();
    return {
      library: { count: lib.games.length, libraries: lib.libraries },
      crashes: games.collectGameCrashes(ev, lib.games, io.readSessions()),
      protonLogs: DEMO ? demo.protonLogs() : games.protonLogs(undefined, lib.games),
      sessions: io.readSessions().slice(-20).reverse(),
    };
  },
  listShaderCaches: () => (DEMO ? demo.shaderCaches() : games.listShaderCaches()),
  clearShaderCaches(ids, log) {
    if (DEMO) return { freed: 0, done: [] };
    const r = games.clearShaderCaches(ids);
    for (const d of r.done) log(L(`✔ Cleared ${d.label} (${Math.round(d.freed / 1048576)} MB)`, `✔ Tømte ${d.label} (${Math.round(d.freed / 1048576)} MB)`) + (d.leftover ? L(' — some files were in use', ' — noen filer var i bruk') : ''));
    io.recordAction({ type: 'fix', title: L(`Cleared shader caches (${Math.round(r.freed / 1048576)} MB)`, `Tømte shader-cache (${Math.round(r.freed / 1048576)} MB)`), ok: true });
    return r;
  },
  async runningGame() {
    if (DEMO) return null;
    if (platformName === 'linux') return backend.runningGame();
    const lib = games.steamLibrary();
    return games.runningGameFromPaths(await backend.processPaths(), lib.games);
  },

  // ----- ask Claude -----
  async askClaude(question, appVersion) {
    const report = await module.exports.exportReport(appVersion, null);
    return ai.askClaude({ apiKey: io.getApiKey(), model: io.getModel && io.getModel(), report, question, fetchImpl: io.fetchImpl });
  },
  async previewAiReport(appVersion) {
    const report = await module.exports.exportReport(appVersion, null);
    return report.slice(0, ai.MAX_REPORT);
  },

  // ----- disk wear -----
  async checkDiskWear() {
    const disks = DEMO ? demo.diskWear() : await backend.readDiskWear();
    const hist = wear.addReading(io.readWear(), disks);
    io.writeWear(hist);
    return module.exports.diskWearStatus(disks);
  },
  diskWearStatus(latest) {
    const hist = io.readWear();
    const ids = latest ? latest.map((d) => d.id) : Object.keys(hist);
    return ids.map((id) => {
      const d = (latest || []).find((x) => x.id === id) || { id, name: id, ...(hist[id] || []).slice(-1)[0] };
      return { ...d, history: (hist[id] || []).map((r) => ({ t: r.t, wearPct: r.wearPct })), ...wear.assess(d, hist[id]) };
    });
  },

  // ----- driver blocklist -----
  lhmStatus: () => (DEMO || !backend.lhmStatus ? Promise.resolve({ running: DEMO, needsSetup: false, bundled: false }) : backend.lhmStatus()),
  async lhmSetup(log) { const r = await backend.lhmSetup(log); io.recordAction({ type: 'fix', title: L('Set up temperature sensors', 'Satte opp temperatursensorer'), ok: r.code === 0 }); return { code: r.code }; },
  setAppSkipped: (id, skip, log) => (DEMO ? { code: 0 } : backend.setAppSkipped(id, skip, log)),
  listSkippedApps: () => (DEMO ? [] : backend.listSkippedApps()),
  async setUpdateHidden(id, hidden, log) {
    const r = await backend.setUpdateHidden(id, hidden, log);
    io.recordAction({ type: 'fix', title: (hidden ? L('Blocked update: ', 'Blokkerte oppdatering: ') : L('Unblocked update: ', 'Opphevet blokkering: ')) + r.title, ok: true });
    return r;
  },
  listHiddenUpdates: () => backend.listHiddenUpdates(),

  // ----- setup & companions -----
  setupChecks: () => backend.setupChecks(),
  async setupInstall(id, log) {
    const r = await backend.setupInstall(id, log);
    log(r.code === 0 ? L('✔ Done', '✔ Ferdig') : L(`✖ Failed (code ${r.code}): `, `✖ Feilet (kode ${r.code}): `) + String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' '));
    if (r.code === 0) io.recordAction({ type: 'fix', title: L('Setup: ', 'Oppsett: ') + id, ok: true });
    return { code: r.code };
  },
  findCompanions: (names) => (DEMO ? [{ name: 'Nightdock', exec: 'true' }] : backend.findCompanions(names)),
  launchCompanion: (app) => backend.launchCompanion(app),

  listFixes() {
    return Object.entries(backend.FIXES()).map(([id, f]) => ({
      id, label: f.label, description: f.description, snapshot: f.snapshot, needsArg: !!f.needsArg,
    }));
  },

  async runFix(id, arg, settings, log) {
    const fix = backend.FIXES()[id];
    if (!fix) throw new Error('Unknown fix ' + id);
    log(`▶ ${fix.label}${arg ? ' (' + arg + ')' : ''}`);
    const r = await withSnapshot(fix.label, settings, log, { snapshot: fix.snapshot }, () => fix.run(arg, log));
    if (r.aborted) return r;
    const out = (r.stdout || '').trim();
    if (out) log(out.split('\n').filter((l) => l.trim()).slice(-15).join('\n'));
    if (r.code === 1223) log(L('✖ Administrator permission was not granted.', '✖ Administratortillatelse ble ikke gitt.'));
    const ex = r.code !== 1223 && fix.explain ? fix.explain(r.code, out) : null;
    if (ex && ex.clean && /chkdsk|smart/.test(id) && io.setDiskCleanAt) io.setDiskCleanAt(Date.now());
    if (r.code === 1223) {} // logged above
    else if (ex) log((ex.ok ? '✔ ' : '⚠ ') + fix.label + ': ' + ex.note);
    else log(r.code === 0 ? L(`✔ ${fix.label} finished`, `✔ ${fix.label} fullført`) : L(`⚠ ${fix.label} finished with code ${r.code}`, `⚠ ${fix.label} fullført med kode ${r.code}`) + (r.stderr ? ': ' + r.stderr.trim().slice(0, 300) : ''));
    io.recordAction({ type: 'fix', title: fix.label + (arg ? ` (${arg})` : ''), ok: ex ? ex.ok : r.code === 0 });
    return ex ? { code: ex.ok ? 0 : r.code, rawCode: r.code, note: ex.note, next: ex.next || null, restart: !!ex.restart } : { code: r.code };
  },

  async createRestorePoint(label, log) {
    const r = await backend.createRestorePoint(label, log);
    if (r.ok) io.recordAction({ type: 'restore', title: L('Manual restore point', 'Manuelt gjenopprettingspunkt'), ok: true, id: r.id || null });
    return r;
  },

  // ----- restore points / rollback -----
  async listRestorePoints() {
    const points = DEMO ? demo.restorePoints() : await backend.listRestorePoints();
    return { points, note: backend.rollbackNote() };
  },
  async rollback(id, settings, log) {
    io.recordAction({ type: 'rollback', title: L(`Rolled back to #${id}`, `Rullet tilbake til #${id}`), ok: true });
    // Make a fresh point first so the rollback itself can be undone (Linux).
    if (platformName === 'linux') {
      return withSnapshot(L(`before rollback to #${id}`, `før tilbakerulling til #${id}`), settings, log, {}, () => backend.rollback(id, log));
    }
    return backend.rollback(id, log);
  },

  // ----- timeline -----
  async timeline(days) {
    const d = Number(days) || 14;
    const [ev, hist] = await Promise.all([events(d), history(d)]);
    const since = new Date(Date.now() - d * 864e5).toISOString();
    const all = DEMO ? [...io.readActions(), { time: demo.t(30.3), type: 'restore', id: '214', title: 'Restore point: before 41 update(s)', ok: true }] : io.readActions();
    const actions = all.filter((a) => a.time >= since);
    const tl = insights.buildTimeline({ crashes: classifyEach(ev, platformName), changes: hist, actions });
    tl.suspects = insights.attachRollbacks(tl.suspects, all);
    return tl;
  },

  // ----- health score -----
  async health() {
    const [overview, ev, updates] = await Promise.all([
      DEMO ? demo.overview() : backend.getOverview(),
      events(7),
      DEMO ? demo.updates() : backend.listUpdates().catch(() => null),
    ]);
    return insights.healthScore({ overview, problems: markResolved(analyze(ev, platformName)).filter((p) => !p.noise && !p.resolved), updates });
  },

  // ----- startup -----
  async listStartup() {
    return { items: DEMO ? demo.startup() : await backend.listStartup(), note: backend.startupNote() };
  },
  async setStartup(id, enabled, log) {
    if (!DEMO) await backend.setStartup(id, enabled);
    const name = String(id).split('|').pop().replace(/\.(desktop|lnk)$/i, '');
    log(enabled ? L(`✔ ${name} will start with the computer`, `✔ ${name} starter med datamaskinen`) : L(`✔ ${name} will no longer start with the computer`, `✔ ${name} starter ikke lenger med datamaskinen`));
    io.recordAction({ type: 'fix', title: (enabled ? L('Enabled startup: ', 'Slo på oppstart: ') : L('Disabled startup: ', 'Slo av oppstart: ')) + name, ok: true });
    return true;
  },

  // ----- firmware, drivers, news -----
  getFirmware: () => (DEMO ? demo.firmware() : backend.getFirmware()),
  getAmdDriver: () => (DEMO ? demo.amd() : backend.getAmdDriverStatus(io.fetchText)),
  getNews: () => (DEMO ? demo.news() : backend.getNews(io.fetchText).catch(() => null)),

  // ----- crash dumps -----
  readMinidumps: (log) => (DEMO ? demo.dumps() : backend.readMinidumps(log)),

  // ----- weekly report / export -----
  async weeklyReport(since) {
    const [ev, hist] = await Promise.all([events(7), history(7)]);
    return insights.weeklyReport({ problems: analyze(ev, platformName), history: hist, actions: io.readActions(), since });
  },
  async exportReport(appVersion, dumps) {
    const [overview, ev, hist] = await Promise.all([DEMO ? demo.overview() : backend.getOverview(), events(7), history(30)]);
    return insights.problemReport({ appVersion, overview, problems: analyze(ev, platformName), history: hist, dumps });
  },

  sampleSensorsOnce: () => (DEMO ? demo.sensors() : backend.sampleSensors(io.fetchJson)),

  // ----- stress test -----
  async startStress() {
    if (stress.running) return module.exports.stressStatus();
    Object.assign(stress, { running: true, start: Date.now(), samples: [], max: {}, errors: [] });
    await sampleOnce();
    stress.timer = setInterval(() => { sampleOnce().catch(() => {}); }, 2000);
    stress.errTimer = setInterval(async () => { try { stress.errors = await stressErrors(); } catch {} }, 15000);
    return module.exports.stressStatus();
  },
  async stopStress() {
    clearInterval(stress.timer); clearInterval(stress.errTimer);
    if (!stress.running) return module.exports.stressStatus();
    stress.running = false;
    try { stress.errors = await stressErrors(); } catch {}
    const st = module.exports.stressStatus();
    const mins = Math.round((Date.now() - stress.start) / 60000);
    io.recordAction({ type: 'stress', title: L(`Stress test (${mins} min): ${stress.errors.length ? stress.errors.length + ' problem type(s)' : 'no errors'}`, `Stresstest (${mins} min): ${stress.errors.length ? stress.errors.length + ' problemtype(r)' : 'ingen feil'}`), ok: !stress.errors.length });
    return st;
  },
  stressStatus() {
    const r = stress.last || { sensors: [] };
    return {
      running: stress.running,
      start: stress.start,
      seconds: stress.start ? Math.round(((stress.running ? Date.now() : (stress.samples.at(-1) || {}).t || Date.now()) - stress.start) / 1000) : 0,
      current: r.sensors,
      max: Object.values(stress.max),
      history: stress.samples.slice(-150),
      errors: stress.errors,
      source: r.source,
      note: r.note,
    };
  },
};

// ---------- demo data (FJORDWATCH_DEMO=1) for screenshots and UI work ----------

const demo = {
  t: (h) => new Date(Date.now() - h * 3600e3).toISOString(),
  events() {
    const t = demo.t;
    if (platformName === 'windows') {
      return [
        { time: t(5), source: 'Microsoft-Windows-WER-SystemErrorReporting', id: 1001, level: 2, props: ['0x00000116 (0x0, 0x0)'], message: 'The computer has rebooted from a bugcheck.' },
        { time: t(5.1), source: 'Microsoft-Windows-Kernel-Power', id: 41, level: 1, props: ['278'], message: 'The system has rebooted without cleanly shutting down first.' },
        { time: t(20), source: 'Application Error', id: 1000, level: 2, props: ['game.exe', '1.0', '0', 'amdxx64.dll'], message: 'Faulting application name: game.exe' },
        { time: t(40), source: 'Microsoft-Windows-DistributedCOM', id: 10016, level: 2, props: [], message: 'DCOM permission' },
      ];
    }
    return [
      { time: t(3), source: 'kernel', id: 0, level: 3, log: 'kernel', props: [], message: 'amdgpu 0000:03:00.0: amdgpu: ring gfx_0.0.0 timeout, signaled seq=1, emitted seq=3 Process information: process Cyberpunk2077.e pid 4242 thread Cyberpunk2077.e pid 4242' },
      { time: t(27), source: 'kernel', id: 0, level: 3, log: 'kernel', props: [], message: 'amdgpu 0000:03:00.0: amdgpu: GPU reset begin!' },
      { time: t(8), source: 'coredump', id: 11, level: 2, log: 'coredump', props: ['/usr/bin/steam'], exe: '/usr/bin/steam', message: 'steam crashed (signal 11, segmentation fault)' },
      { time: t(12), source: 'systemd', id: 0, level: 3, log: 'journal', unit: 'bluetooth.service', props: [], message: "bluetooth.service: Failed with result 'exit-code'." },
      { time: t(15), source: 'kernel', id: 0, level: 3, log: 'kernel', props: [], message: 'ACPI BIOS Error (bug): Could not resolve symbol [\\_SB.PCI0.GPP0], AE_NOT_FOUND' },
    ];
  },
  history() {
    const t = demo.t;
    return [
      { time: t(30), kind: 'driver', title: 'upgraded linux-cachyos (6.17.8-1 -> 6.17.9-1)', ok: true },
      { time: t(30.01), kind: 'driver', title: 'upgraded mesa (1:25.2.6-1 -> 1:25.3.0-1)', ok: true },
      { time: t(100), kind: 'update', title: 'upgraded systemd (258.1-1 -> 258.2-1)', ok: true },
    ];
  },
  overview() {
    return {
      platform: platformName,
      rows: [[L('System', 'System'), 'CachyOS · kernel 6.17.9-1-cachyos'], [L('Processor', 'Prosessor'), 'AMD Ryzen 9 9950X3D 16-Core Processor'], [L('Memory', 'Minne'), '64 GB'], [L('Uptime', 'Oppetid'), '5.2 h'], [L('Snapshots', 'Øyeblikksbilder'), 'snapper']],
      gpus: [{ name: 'AMD Radeon RX 7900 XTX', driver: 'amdgpu · mesa 1:25.3.0-1', note: '' }],
      disks: [{ name: 'Samsung SSD 990 PRO 2TB', detail: '/dev/nvme0n1, 1.8T, SSD', health: 'PASSED', ok: true }],
      sensors: [{ name: 'CPU Tctl', value: 48, unit: '°C' }, { name: 'Graphics card edge', value: 41, unit: '°C' }, { name: 'Graphics card junction', value: 47, unit: '°C' }],
      warnings: [], freePct: 0.4, diskProblem: false,
    };
  },
  updates() {
    return { groups: [{ kind: 'system', title: L('System packages (pacman) — includes kernel, Mesa and firmware', 'Systempakker (pacman) — inkludert kjerne, Mesa og fastvare'), allOrNothing: true, items: [
      { key: 'pacman:linux-cachyos', kind: 'system', title: 'linux-cachyos', detail: '6.17.9-1 → 6.17.10-1' },
      { key: 'pacman:mesa', kind: 'system', title: 'mesa', detail: '1:25.3.0-1 → 1:25.3.1-1' }] },
    { kind: 'app', title: L('Flatpak apps', 'Flatpak-apper'), items: [{ key: 'flatpak:com.discordapp.Discord', kind: 'app', title: 'com.discordapp.Discord', detail: '→ 0.0.112' }] }] };
  },
  restorePoints() {
    const t = demo.t;
    return [
      { id: '214', time: t(30.2), description: 'Fjordwatch: before 41 update(s)', mine: true, canRollback: true },
      { id: '213', time: t(100), description: 'pacman -Syu (pre)', mine: false, canRollback: true },
      { id: '210', time: t(200), description: 'timeline', mine: false, canRollback: true },
    ];
  },
  startup() {
    return [
      { id: 'discord.desktop', name: 'Discord', detail: '/usr/bin/discord --start-minimized', enabled: true },
      { id: 'steam.desktop', name: 'Steam', detail: 'steam -silent', enabled: true },
      { id: 'org.kde.kdeconnect.daemon.desktop', name: 'KDE Connect', detail: 'kdeconnectd', enabled: false },
    ];
  },
  firmware() {
    return { items: [
      { name: L('Motherboard BIOS', 'Hovedkort-BIOS'), device: 'ASUSTeK COMPUTER INC. ProArt X870E-CREATOR WIFI', current: '1803 (09/12/2025)', latest: null, outdated: false, note: '', url: 'https://www.google.com/search?q=ProArt+X870E+BIOS' },
      { name: L('Device firmware', 'Enhetsfastvare'), device: 'Samsung SSD 990 PRO 2TB', current: '4B2QJXD7', latest: '7B2QJXD7', outdated: true, note: L('Update with: fwupdmgr update', 'Oppdater med: fwupdmgr update') },
    ], note: L('Firmware is never flashed automatically.', 'Fastvare flashes aldri automatisk.') };
  },
  amd() {
    return platformName === 'windows' ? { gpu: 'AMD Radeon RX 7900 XTX', installed: '25.10.2', latest: '25.11.1', outdated: true, url: 'https://www.amd.com/en/support/download/drivers.html' } : null;
  },
  news() {
    const t = demo.t;
    return { source: 'Arch Linux', lastUpgrade: t(30), items: [
      { title: 'Example: manual intervention required for package X', url: 'https://archlinux.org/news/', time: t(10), fresh: true },
      { title: 'Example: older news item', url: 'https://archlinux.org/news/', time: t(400), fresh: false },
    ] };
  },
  dumps() {
    return { hasDebugger: true, note: '', dumps: [
      { file: '120226-8281-01.dmp', time: demo.t(5), bugcheck: '0x00000116', bugcheckName: 'VIDEO_TDR_FAILURE', driver: 'amdkmdag.sys', process: 'game.exe', params: [] },
    ] };
  },
  wakeBoots() { return { wakes: [demo.t(3.05), demo.t(27.1)], boots: [demo.t(60)] }; },
  library() {
    return { libraries: ['/home/demo/.local/share/Steam'], games: [
      { appid: '1091500', name: 'Cyberpunk 2077', dir: '/home/demo/.local/share/Steam/steamapps/common/Cyberpunk 2077' },
      { appid: '1245620', name: 'ELDEN RING', dir: '/home/demo/.local/share/Steam/steamapps/common/ELDEN RING' },
    ] };
  },
  protonLogs() { return [{ appid: '1091500', name: 'Cyberpunk 2077', file: '/home/demo/steam-1091500.log', modified: demo.t(3), sizeKB: 812, errors: 14, unhandled: false, sample: '0124:err:vulkan:wine_vk_init Failed to load libvulkan' }]; },
  shaderCaches() {
    return [
      { id: 'mesa', label: 'Mesa shader cache', dir: '~/.cache/mesa_shader_cache', bytes: 1.9e9 },
      { id: 'steam:1091500', label: 'Steam: Cyberpunk 2077', dir: '…/shadercache/1091500', bytes: 2.4e9, note: 'steam' },
      { id: 'steam:1245620', label: 'Steam: ELDEN RING', dir: '…/shadercache/1245620', bytes: 6.1e8, note: 'steam' },
    ];
  },
  diskWear() { return [{ id: 'S6XNNS0W123456', name: 'Samsung SSD 990 PRO 2TB', type: 'NVMe', health: 'PASSED', ok: true, wearPct: 3, tempC: 41, powerOnHours: 2210, mediaErrors: 0, writtenTB: 38.4, sizeGB: 2000 }]; },
  sensors() {
    const j = () => Math.round(Math.random() * 6);
    return { source: 'demo', sensors: [
      { name: 'CPU Tctl', value: 78 + j(), unit: '°C', kind: 'cpu' }, { name: 'Graphics card edge', value: 66 + j(), unit: '°C' },
      { name: 'Graphics card junction', value: 84 + j(), unit: '°C' }, { name: 'Graphics card power', value: 330 + j() * 4, unit: 'W', kind: 'gpu' }, { name: 'Graphics card load', value: 97 + (j() % 3), unit: '%' },
    ] };
  },
};
