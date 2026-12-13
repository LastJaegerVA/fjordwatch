// Fjordwatch — main process: window, tray, background watch, self-update
// and IPC. Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, shell, dialog, net, safeStorage, screen, powerSaveBlocker } = require('electron');
const fs = require('fs');
const path = require('path');
const i18n = require('./core/i18n');
const { L } = i18n;
const core = require('./core/platform');
const extras = require('./core/extras');
const remote = require('./core/remote');
const push = require('./core/push');
const os = require('os');
const { StressRunner, overLimit } = require('./core/stresstest');
const crashassist = require('./core/crashassist');
const advisor = require('./core/advisor');
const checkup = require('./core/checkup');
const memtest = require('./core/memtest');
const hardwareMod = require('./core/hardware');
const { ps } = require('./core/run');

const REPO = { owner: 'LastJaegerVA', repo: 'fjordwatch' };
const DEFAULTS = {
  language: '',              // '' = follow system, or a code from core/i18n LANGS
  watchMinutes: 30,
  updateCheckHours: 6,
  notify: true,
  autoUpdateApps: false,     // winget apps (Windows) / Flatpak (Linux); never drivers or system
  allowWithoutSnapshot: false,
  weeklyReport: true,
  checkSelfUpdate: true,
  gameMode: true,            // pause checks and notifications while a game runs
  logTemps: true,            // keep a 7-day temperature log for pattern detection
  aiModel: '',               // '' = default model
  theme: 'fjord',            // fjord | light | midnight | contrast
  resourceMonitor: true,     // sample CPU/RAM use every 2 minutes (hogs, leaks)
  netMonitor: true,          // check the connection every 30 seconds
  psuWatts: 0,
  planDown: 0, planUp: 0,    // internet plan in Mbit/s
  speedTestDaily: false,
  ntfyUrl: '', discordWebhook: '', pushLevel: 'important', // important | all
  remoteEnabled: false, remotePort: 47800, remoteToken: '',
  saveBackupBeforeUpdates: true, saveBackupDest: '',
  frameLogFolder: '',
  backupSets: [], remotePcs: [], pluginsDisabled: [],
  startMinimized: false,
  openAtLogin: false,
};

let win = null;
let tray = null;
let quitting = false;
let busy = false;
let selfUpdate = { state: 'idle' };
const ICON = path.join(__dirname, '..', 'build', 'icon.png');

const dataDir = () => app.getPath('userData');
const file = (n) => path.join(dataDir(), n);

function readJson(name, fallback) {
  try { return { ...fallback, ...JSON.parse(fs.readFileSync(file(name), 'utf8')) }; } catch { return { ...fallback }; }
}
function writeJson(name, v) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(file(name), JSON.stringify(v, null, 2));
}

let settings = { ...DEFAULTS };
let state = { lastSeen: {}, lastUpdateCheck: 0, lastWatch: 0, lastReport: 0, setupShown: false, lastWearCheck: 0, lastWearReminder: 0 };
let gameActive = null;
let deferred = false;

function effectiveLang() {
  if (i18n.available().some((x) => x.code === settings.language)) return settings.language;
  return i18n.fromLocale(app.getLocale());
}

function log(line) {
  const text = `[${new Date().toLocaleString()}] ${line}`;
  try { fs.mkdirSync(dataDir(), { recursive: true }); fs.appendFileSync(file('activity.log'), text + '\n'); } catch {}
  if (win && !win.isDestroyed()) win.webContents.send('log', text);
}

// Structured record of what Fjordwatch changed (timeline + weekly report).
function recordAction(a) {
  const entry = { time: new Date().toISOString(), ...a };
  try { fs.mkdirSync(dataDir(), { recursive: true }); fs.appendFileSync(file('actions.jsonl'), JSON.stringify(entry) + '\n'); } catch {}
}
function readActions() {
  try {
    const lines = fs.readFileSync(file('actions.jsonl'), 'utf8').trim().split('\n');
    return lines.slice(-2000).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// ---------- small JSONL stores ----------

function appendJsonl(name, obj) {
  try { fs.mkdirSync(dataDir(), { recursive: true }); fs.appendFileSync(file(name), JSON.stringify(obj) + '\n'); } catch {}
}
function readJsonl(name, max = 5000) {
  try {
    return fs.readFileSync(file(name), 'utf8').trim().split('\n').slice(-max).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
function trimJsonl(name, keepFn) {
  const rows = readJsonl(name, 100000).filter(keepFn);
  try { fs.writeFileSync(file(name), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')); } catch {}
}

// ---------- API key (encrypted with the OS keychain when available) ----------

function getApiKey() {
  try {
    const buf = fs.readFileSync(file('ai-key.bin'));
    if (buf.slice(0, 4).toString() === 'PLN:') return buf.slice(4).toString();
    return safeStorage.decryptString(buf);
  } catch { return ''; }
}
function setApiKey(key) {
  const k = String(key || '').trim();
  if (!k) { try { fs.rmSync(file('ai-key.bin')); } catch {} return { saved: false, encrypted: false }; }
  fs.mkdirSync(dataDir(), { recursive: true });
  const enc = safeStorage.isEncryptionAvailable();
  fs.writeFileSync(file('ai-key.bin'), enc ? safeStorage.encryptString(k) : Buffer.concat([Buffer.from('PLN:'), Buffer.from(k)]), { mode: 0o600 });
  return { saved: true, encrypted: enc };
}

// ---------- game mode ----------

async function gameModeTick() {
  if (!settings.gameMode) { if (gameActive) endGame(); return; }
  let g = null;
  try { g = await core.runningGame(); } catch {}
  if (g && !gameActive) {
    gameActive = { ...g, start: new Date().toISOString() };
    log(L.t("Game mode on: {0}. Checks and notifications are paused.", "Spillmodus på: {0}. Sjekker og varsler er satt på pause.", [g.name]));
    if (tray) tray.setToolTip(L.t("Fjordwatch — game mode ({0})", "Fjordwatch — spillmodus ({0})", [g.name]));
    send('gamemode', gameActive);
  } else if (!g && gameActive) {
    endGame();
  }
}
function endGame() {
  appendJsonl('game-sessions.jsonl', { ...gameActive, end: new Date().toISOString() });
  log(L.t("Game mode off ({0}).", "Spillmodus av ({0}).", [gameActive.name]));
  gameActive = null;
  if (tray) tray.setToolTip('Fjordwatch');
  send('gamemode', null);
  if (deferred) { deferred = false; setTimeout(() => { watchProblems(false); }, 30 * 1000); }
}
const paused = () => { if (gameActive) { deferred = true; return true; } return false; };

// ---------- temperature log ----------

let tempFailUntil = 0;
async function tempTick() {
  if (!settings.logTemps || Date.now() < tempFailUntil) return;
  try {
    const r = await extras.readSensors();
    const temps = r.temps.map((x) => x.value);
    if (!temps.length && !r.fans.length) { tempFailUntil = Date.now() + 15 * 60e3; return; }
    const gpuW = r.power.filter((p) => p.kind === 'gpu').reduce((a, b) => Math.max(a, b.watts), 0) || undefined;
    const cpuW = r.power.filter((p) => p.kind === 'cpu').reduce((a, b) => Math.max(a, b.watts), 0) || undefined;
    appendJsonl('temps.jsonl', { t: Date.now(), max: temps.length ? Math.max(...temps) : undefined, gpuW, cpuW, fans: Object.fromEntries(r.fans.map((f) => [f.name, f.rpm])), game: gameActive ? gameActive.name : undefined });
    const hw = await extras.hardwareNow();
    if (hw.gpuFanStopped && Date.now() - (state.lastGpuFanWarn || 0) > 30 * 60e3) {
      // Always raised (own throttle), so other fan notes can never hide it.
      state.lastGpuFanWarn = Date.now(); writeJson('state.json', state);
      log(L.t("⚠ The graphics card fans read 0 RPM at {0} W / {1} °C.", "⚠ Skjermkortviftene viser 0 RPM ved {0} W / {1} °C.", [hw.gpuFanStopped.watts, hw.gpuFanStopped.temp]));
      notify(L('Graphics card fans are not spinning', 'Skjermkortviftene snurrer ikke'), L.t("The GPU is at {0} °C under load but its fans read 0 RPM. Check that nothing touches the fans (a cable or a GPU support bracket).", "GPU-en er {0} °C under last, men viftene viser 0 RPM. Sjekk at ingenting berører viftene (en kabel eller en GPU-støtte).", [hw.gpuFanStopped.temp]), true, 'hardware');
    }
    const fanWarn = hw.warnings.filter((w) => !/Fan speeds from|Viftehastigheter fra/.test(w));
    const key = fanWarn[0] || '';
    if (key && (key !== state.lastFanWarnText || Date.now() - (state.lastFanWarn || 0) > 6 * 3600e3)) { state.lastFanWarn = Date.now(); state.lastFanWarnText = key; writeJson('state.json', state); notify(L('Fan problem', 'Vifteproblem'), key, true, 'hardware'); }
  } catch { tempFailUntil = Date.now() + 15 * 60e3; }
}

// ---------- resource and network monitors ----------

async function perfTick() {
  if (!settings.resourceMonitor || gameActive) return;
  try {
    const s = await extras.sampleResources();
    if (s.ready) appendJsonl('perf.jsonl', { t: s.t, procs: s.procs.filter((p) => p.cpu >= 1 || p.rssMB >= 300) });
  } catch {}
}

let netDown = 0;
async function netTick() {
  if (!settings.netMonitor) return;
  try {
    const p = await extras.probeNetwork();
    appendJsonl('net.jsonl', p);
    if (p.lost === p.of) netDown++; else {
      if (netDown >= 4) notify(L('Internet connection is back', 'Internettforbindelsen er tilbake'), L.t("It was down for about {0} minute(s).", "Den var nede i omtrent {0} minutt(er).", [Math.round(netDown / 2)]));
      netDown = 0;
    }
  } catch {}
}

// Daily jobs: config snapshot, scheduled backups, speed test, log trimming.
async function dailyTick() {
  const now = Date.now();
  if (now - (state.lastStateSnap || 0) > 20 * 3600e3) {
    try { await extras.stateSnapshot('daily'); state.lastStateSnap = now; writeJson('state.json', state); } catch (e) { log('Config snapshot failed: ' + e.message); }
  }
  for (const set of settings.backupSets || []) {
    const every = set.schedule === 'daily' ? 864e5 : set.schedule === 'weekly' ? 7 * 864e5 : 0;
    if (!every || busy || gameActive) continue;
    if (now - (set.lastRun ? Date.parse(set.lastRun) : 0) < every - 3600e3) continue;
    try { await extras.runBackupSet(set.id, log); } catch (e) { log(L.t("Backup “{0}” failed: ", "Sikkerhetskopi «{0}» feilet: ", [set.name]) + e.message); notify(L('Backup failed', 'Sikkerhetskopi feilet'), `${set.name}: ${e.message}`, true); }
  }
  if (settings.speedTestDaily && now - (state.lastSpeed || 0) > 23 * 3600e3 && !gameActive) {
    try { await extras.speedTest(); state.lastSpeed = now; writeJson('state.json', state); } catch {}
  }
  trimJsonl('perf.jsonl', (r) => now - r.t < 26 * 3600e3);
  trimJsonl('net.jsonl', (r) => now - r.t < 8 * 864e5);
}

// ---------- remote status page ----------

let lastUpdateCount = null, lastUpdates = null;
async function remoteStatus() {
  const [health, probs, sensors] = await Promise.all([
    core.health().catch(() => null),
    core.scanProblems(2).then((r) => r.problems.filter((p) => !p.noise && p.severity !== 'info').slice(0, 10).map((p) => ({ title: p.title, severity: p.severity, count: p.count, last: p.last }))).catch(() => []),
    extras.readSensors().catch(() => ({ temps: [] })),
  ]);
  return { host: os.hostname(), version: app.getVersion(), time: new Date().toISOString(), health, problems: probs, temps: sensors.temps.slice(0, 8), updates: lastUpdateCount, game: gameActive ? gameActive.name : null, tests: remoteTests() };
}

// The other pages of the remote view. Slow ones are cached for a short while.
const remoteCache = new Map();
async function cached(key, ms, fn) {
  const c = remoteCache.get(key);
  if (c && Date.now() - c.t < ms) return c.v;
  const v = await fn();
  remoteCache.set(key, { t: Date.now(), v });
  return v;
}
const stepTitle = (inc, id) => { const st = (inc.steps || []).find((x) => x.id === id); return st ? st.title || (st.fixId ? st.fixId : id) : id; };
async function remoteSection(name) {
  switch (name) {
    case 'tests': return {
      live: remoteTests(true),
      memHistory: readJsonl('memtest.jsonl', 200).slice(-15).reverse(),
      stressHistory: readActions().filter((a) => a.type === 'stress').slice(-15).reverse(),
    };
    case 'problems': return cached('problems', 60e3, async () => ({ problems: (await core.scanProblems(7)).problems.filter((p) => !p.noise).sort((a, b) => Date.parse(b.last) - Date.parse(a.last)).slice(0, 40).map((p) => ({ title: p.title, severity: p.severity, count: p.count, last: p.last, explanation: p.explanation, advice: p.advice, known: (p.known || []).map((k) => ({ title: k.title, text: k.text })), sample: p.sample })) }));
    case 'crashes': return { crashes: crashassist.listIncidents(incidents).map((c) => ({ title: c.title, severity: c.severity, status: c.status, count: c.count, last: c.last, explanation: c.explanation, daysQuiet: c.daysQuiet, quietGoal: c.quietGoal, nextTitle: c.next ? stepTitle(c, c.next) : null, tried: (c.tried || []).map((x) => ({ title: stepTitle(c, x.step), at: x.at, result: x.result })) })) };
    case 'advice': return cached('advice', 60e3, async () => { const a = lastAdvice || await adviceCheck(); return { findings: a.findings.map((f) => ({ title: f.title, detail: f.detail, steps: f.steps, impact: f.impact, evidence: f.evidence, dismissed: f.dismissed })), applied: (a.applied || []).map((x) => ({ id: x.id, title: x.title })) }; });
    case 'hardware': return cached('hardware', 8e3, async () => {
      const [overview, sensors, wear] = await Promise.all([cached('overview', 120e3, () => core.getOverview()).catch(() => ({})), extras.readSensors().catch(() => ({})), cached('wear', 300e3, () => core.diskWearStatus()).catch(() => [])]);
      return { overview, sensors, wear };
    });
    case 'updates': return { updates: lastUpdates ? lastUpdates.list : null, checked: lastUpdates ? lastUpdates.time : null };
    case 'log': { try { return { log: fs.readFileSync(file('activity.log'), 'utf8').split('\n').slice(-250).join('\n') }; } catch { return { log: '' }; } }
    case 'settings': return { settings };
    default: return {};
  }
}

// Stress test and memory test, short enough for a phone screen.
function remoteTests(full) {
  const out = {};
  if (test) {
    const ts = testStatus();
    const cur = ts.current || {};
    const r = ts.result;
    out.stress = {
      running: !!ts.running, scenario: ts.scenario, stage: ts.stage + 1, stages: ts.stages.length,
      parts: ['cpu', 'ram', 'gpu'].filter((k) => cur[k]).map((k) => k.toUpperCase()),
      elapsed: ts.elapsed, total: ts.total,
      errors: { cpu: (test.totals || {}).cpuErrors || 0, ram: (test.totals || {}).ramErrors || 0, gpu: (test.totals || {}).gpuErrors || 0 },
      result: r ? { passed: r.passed, reason: r.reason, minutes: r.minutes, system: (r.systemErrors || []).length } : null,
    };
  }
  const m = memRunner.status();
  if (m.running) {
    const names = memtest.TEST_INFO();
    out.mem = { running: true, progress: m.progress, eta: m.eta, elapsed: m.elapsed, errors: m.errors, gb: m.allocated / 2 ** 30, gbPerSec: m.gbPerSec, pass: m.pass, passes: m.passes, test: m.test ? (names[m.test] || {}).name || m.test : '', allocating: m.allocating };
    if (full) out.mem.byTest = Object.fromEntries(Object.entries(m.byTest || {}).map(([k, n]) => [(names[k] || {}).name || k, n]));
  } else if (memLast) {
    out.mem = { running: false, title: memLast.diag ? memLast.diag.title : '', errors: memLast.errors, gb: memLast.bytes / 2 ** 30, passes: memLast.passes, time: memLast.time, failed: memLast.reason === 'crash' };
  }
  return out;
}

async function applyRemote() {
  remote.stop();
  if (!settings.remoteEnabled) return { running: false };
  if (!settings.remoteToken) { settings.remoteToken = remote.newToken(); writeJson('settings.json', settings); }
  try {
    const r = await remote.start({ port: settings.remotePort || 47800, token: settings.remoteToken, getStatus: remoteStatus, getSection: remoteSection, getGuideHtml: () => extras.bootGuideHtml(), lang: () => i18n.getLang() });
    log(L.t("Remote status page is on (port {0}).", "Fjernstatussiden er på (port {0}).", [r.port]));
    return { running: true, ...r };
  } catch (e) {
    log('Remote page failed: ' + e.message);
    return { running: false, error: e.code === 'EADDRINUSE' ? L('That port is already in use.', 'Den porten er allerede i bruk.') : e.message };
  }
}

// ---------- GPU benchmark (WebGL in a hidden window) ----------

async function gpuBench() {
  const w = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { offscreen: false, backgroundThrottling: false, sandbox: true, contextIsolation: true } });
  try {
    await w.loadURL('data:text/html,<canvas id="c" width="1920" height="1080"></canvas>');
    const score = await w.webContents.executeJavaScript(`(async () => {
      const gl = document.getElementById('c').getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
      if (!gl) return { error: 'no-webgl' };
      const vs = '#version 300 es\\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
      const fs = '#version 300 es\\nprecision highp float;uniform float t;out vec4 o;void main(){vec2 u=gl_FragCoord.xy/vec2(1920.,1080.);float a=0.;for(int i=0;i<96;i++){a+=sin(u.x*float(i)*3.1+t)*cos(u.y*float(i)*2.7-t*.7);}o=vec4(vec3(a*.01+.5),1.);}';
      const sh = (ty, src) => { const s = gl.createShader(ty); gl.shaderSource(s, src); gl.compileShader(s); return s; };
      const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return { error: 'shader', log: String(gl.getProgramInfoLog(pr)) + ' ' + gl.getShaderInfoLog(pr) }; gl.useProgram(pr);
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const tl = gl.getUniformLocation(pr, 't');
      const renderer = (() => { const e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : ''; })();
      const px = new Uint8Array(4); gl.viewport(0, 0, 1920, 1080); let frames = 0; const end = performance.now() + 6000; const t0 = performance.now();
      while (performance.now() < end) { for (let k = 0; k < 4; k++) { gl.uniform1f(tl, frames * 0.01); gl.drawArrays(gl.TRIANGLES, 0, 3); frames++; } gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return { score: Math.round(frames / ((performance.now() - t0) / 1000)), renderer };
    })()`);
    if (score.error === 'shader') throw new Error('GPU test shader failed: ' + score.log);
    if (score.error) throw new Error(L('WebGL 2 is not available, so the GPU test cannot run.', 'WebGL 2 er ikke tilgjengelig, så GPU-testen kan ikke kjøres.'));
    return score;
  } finally { w.destroy(); }
}

// ---------- built-in stress test: GPU part ----------
// A heavy WebGL 2 scene in its own window. Every 2 seconds it renders one
// fixed frame and compares a block of pixels with the first such frame; a
// difference means the GPU computed something wrong.

let gpuWin = null;

const GPU_STRESS_JS = `(() => {
  const st = window.__fw = { fps: 0, frames: 0, errors: 0, verifies: 0, renderer: '', error: null };
  const c = document.getElementById('c');
  const gl = c.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  if (!gl) { st.error = 'no-webgl'; return; }
  const vs = '#version 300 es\\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const fs = '#version 300 es\\nprecision highp float;uniform float t;uniform vec2 r;out vec4 o;' +
    'float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}' +
    'void main(){vec2 u=gl_FragCoord.xy/r;vec3 col=vec3(0.);float a=0.;' +
    'for(int i=0;i<160;i++){float f=float(i);a+=sin(u.x*f*3.1+t)*cos(u.y*f*2.7-t*.7)*h(u+f*.01);col+=vec3(sin(a+f*.1),cos(a*.7),sin(a*.3+t))*.004;}' +
    'o=vec4(col+vec3(a*.002+.5),1.);}';
  const sh = (ty, src) => { const s = gl.createShader(ty); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { st.error = 'shader: ' + gl.getProgramInfoLog(pr); return; }
  gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tl = gl.getUniformLocation(pr, 't'); gl.uniform2f(gl.getUniformLocation(pr, 'r'), c.width, c.height);
  gl.viewport(0, 0, c.width, c.height);
  const e = gl.getExtension('WEBGL_debug_renderer_info'); st.renderer = e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : '';
  const px = new Uint8Array(4), block = new Uint8Array(64 * 64 * 4);
  let ref = null, batch = 2, lastVerify = 0, lastFps = performance.now(), fpsFrames = 0;
  const verify = () => {
    gl.uniform1f(tl, 1.2345); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels((c.width >> 1) - 32, (c.height >> 1) - 32, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, block);
    let hsh = 0; for (let i = 0; i < block.length; i++) hsh = (hsh * 31 + block[i]) >>> 0;
    if (ref === null) ref = hsh; else if (hsh !== ref) st.errors++;
    st.verifies++;
  };
  const ch = new MessageChannel();
  ch.port1.onmessage = () => {
    if (st.stop) return;
    const t0 = performance.now();
    for (let k = 0; k < batch; k++) { gl.uniform1f(tl, (st.frames + k) * 0.016); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const dt = performance.now() - t0;
    st.frames += batch; fpsFrames += batch;
    batch = Math.max(1, Math.min(64, Math.round(batch * (dt < 20 ? 1.25 : dt > 50 ? 0.7 : 1))));
    const now = performance.now();
    if (now - lastVerify > 2000) { verify(); lastVerify = now; }
    if (now - lastFps > 1000) { st.fps = Math.round(fpsFrames / ((now - lastFps) / 1000)); fpsFrames = 0; lastFps = now; }
    ch.port2.postMessage(0);
  };
  ch.port2.postMessage(0);
})()`;

async function gpuStressStart({ show = true, resolution = '1080p' } = {}) {
  gpuStressStop();
  const d = screen.getPrimaryDisplay();
  const native = { w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) };
  const res = { window: { w: 1280, h: 720 }, '1080p': { w: 1920, h: 1080 }, '1440p': { w: 2560, h: 1440 }, '4k': { w: 3840, h: 2160 }, native }[resolution] || { w: 1920, h: 1080 };
  gpuWin = new BrowserWindow({
    show: !!show, width: 960, height: 560, title: L('Fjordwatch GPU stress test — close this window to stop the GPU part', 'Fjordwatch GPU-stresstest — lukk vinduet for å stoppe GPU-delen'),
    icon: ICON, backgroundColor: '#000', autoHideMenuBar: true,
    webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  gpuWin.on('closed', () => { gpuWin = null; });
  // Encode the page: a raw "#" in a data: URL would cut it off (it starts a fragment).
  const page = `<!DOCTYPE html><style>html,body{margin:0;height:100%;background:#000;overflow:hidden}canvas{width:100%;height:100%;display:block}</style><canvas id="c" width="${res.w}" height="${res.h}"></canvas>`;
  await gpuWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
  await gpuWin.webContents.executeJavaScript(GPU_STRESS_JS);
  return { width: res.w, height: res.h };
}

async function gpuStressStatus() {
  if (!gpuWin || gpuWin.isDestroyed()) return null;
  try { return await gpuWin.webContents.executeJavaScript('window.__fw ? JSON.parse(JSON.stringify(window.__fw)) : null'); } catch { return null; }
}

function gpuStressStop() {
  if (gpuWin && !gpuWin.isDestroyed()) gpuWin.destroy();
  gpuWin = null;
}

// ---------- built-in stress test: orchestration ----------

const stressRunner = new StressRunner();

// ---------- memory test ----------
const memRunner = new memtest.MemTestPool();
let memBlocker = null, memLast = null;

async function memNow() {
  return (core.platform === 'windows' ? await memtest.windowsMemory(ps) : null) || memtest.linuxMemory();
}

async function memInfo() {
  const mem = await memNow();
  if (!lastAdvice && !core.demo) adviceCheck().catch(() => {});
  return {
    totalGB: mem.total / 2 ** 30, freeGB: mem.free / 2 ** 30, commitGB: Number.isFinite(mem.commit) ? mem.commit / 2 ** 30 : null,
    testableGB: memtest.budget(mem, 100) / 2 ** 30, threads: memtest.defaultThreads(), cpus: os.cpus().length, maxThreads: Math.min(os.cpus().length, memtest.MAX_THREADS),
    speed: state.memtestSpeedV === 2 ? state.memtestSpeed : null, ram: lastAdvice ? lastAdvice.ram : null,
    tests: memtest.TESTS.map((t) => ({ ...t, ...memtest.TEST_INFO()[t.id] })), last: memLast,
  };
}

async function memStart(opts) {
  if (test && test.running) throw new Error(L('A stress test is running. Stop it first.', 'En stresstest kjører. Stopp den først.'));
  const mem = await memNow();
  const o = { tests: Array.isArray(opts.tests) ? opts.tests.map(String) : memtest.TEST_IDS, passes: Math.max(0, Math.min(1000, Number(opts.passes) || 0)), pct: Math.max(10, Math.min(100, Number(opts.pct) || 90)), threads: Number(opts.threads) || 0, bitFadeSec: Math.max(0, Math.min(5400, Number(opts.bitFadeSec) || 0)), preset: String(opts.preset || 'custom').slice(0, 20) };
  if (core.demo) o.bytes = 256 * 2 ** 20;
  memRunner.onFinish = (r) => memFinish(r, o).catch((e) => log('Memory test: ' + e.message));
  memRunner.onRetry = (x) => log(L.t('Memory test: a thread ran out of working memory ({0}). Starting again with {1} instead of {2} threads.', 'Minnetest: en tråd gikk tom for arbeidsminne ({0}). Starter på nytt med {1} i stedet for {2} tråder.', [x.message, x.to, x.from]));
  const st = await memRunner.start(o, mem);
  try { memBlocker = powerSaveBlocker.start('prevent-app-suspension'); } catch {}
  log(L.t("Memory test started ({0}): {1} GB on {2} threads, {3} pass(es).", "Minnetest startet ({0}): {1} GB på {2} tråder, {3} runde(r).", [o.preset, (st.planned / 2 ** 30).toFixed(1), st.threads, o.passes || '∞']));
  memLast = null;
  return st;
}

async function memFinish(r, o) {
  if (memBlocker != null) { try { powerSaveBlocker.stop(memBlocker); } catch {} memBlocker = null; }
  const diag = memtest.diagnose({ errors: r.errors, lanes: r.lanes, byTest: r.byTest, bytesTested: r.allocated, passes: r.passesDone, totalBytes: r.memTotal, ram: lastAdvice ? lastAdvice.ram : null });
  if (r.crash) {
    diag.verdict = 'failed'; diag.title = L('The memory test stopped with an error', 'Minnetesten stoppet med en feil'); diag.text = r.crash;
    // A thread that stops by itself says nothing about the memory, so leave out the memory verdict.
    diag.advice = [
      L('This is a problem in the test program, not a sign of faulty memory.', 'Dette er et problem i testprogrammet, ikke et tegn på feil i minnet.'),
      L('Try again with fewer threads or a lower share of memory (choose Custom).', 'Prøv igjen med færre tråder eller en lavere andel av minnet (velg Egendefinert).'),
    ];
  }
  memLast = { time: new Date().toISOString(), preset: o.preset, reason: r.reason, elapsed: r.elapsed, bytes: r.allocated, memTotal: r.memTotal, threads: r.threads, passes: r.passesDone, errors: r.errors, byTest: r.byTest, lanes: r.lanes, errs: r.errs.slice(0, 30), gbPerSec: r.gbPerSec, allocError: r.allocError, ram: lastAdvice ? lastAdvice.ram : null, diag, retries: r.retries || 0, retryNote: r.retryNote || null, heapAtCrash: r.heapAtCrash || null };
  appendJsonl('memtest.jsonl', memLast);
  if (r.elapsed > 60 && r.gbPerSec > 0) { state.memtestSpeed = r.gbPerSec * 2 ** 30; state.memtestSpeedV = 2; writeJson('state.json', state); }
  log((r.errors || r.crash ? '✖ ' : '✔ ') + L.t("Memory test: {0}. {1} GB, {2} pass(es), {3} min.", "Minnetest: {0}. {1} GB, {2} runde(r), {3} min.", [diag.title, (r.allocated / 2 ** 30).toFixed(1), r.passesDone, Math.round(r.elapsed / 60)]));
  recordAction({ type: 'test', title: L('Memory test: ', 'Minnetest: ') + diag.title, ok: !r.errors && r.passesDone > 0 });
  if (r.reason !== 'stopped' || r.errors) notify(diag.title, diag.text.slice(0, 140), !!r.errors, 'memtest');
  send('memtest-done', memLast);
}
let test = null;

// cfg: { scenario, stages: [{ cpu, ram, gpu, minutes }], threads, ramPct, gpu: { show, resolution }, limits: { cpuMax, gpuMax } }
async function testStart(cfg) {
  if (test && test.running) throw new Error(L('A stress test is already running.', 'En stresstest kjører allerede.'));
  if (memRunner.status().running) throw new Error(L('The memory test is running. Stop it first.', 'Minnetesten kjører. Stopp den først.'));
  const stages = (cfg.stages || []).filter((st) => st && (st.cpu || st.ram || st.gpu)).map((st) => ({ cpu: !!st.cpu, ram: !!st.ram, gpu: !!st.gpu, minutes: Math.max(1, Math.min(600, Number(st.minutes) || 10)) })).slice(0, 4);
  if (!stages.length) throw new Error(L('Choose at least one part to test.', 'Velg minst én del å teste.'));
  test = {
    running: true, scenario: String(cfg.scenario || 'custom').slice(0, 40), stages, stage: 0, started: Date.now(), stageStarted: Date.now(),
    threads: Number(cfg.threads) || os.cpus().length, ramPct: Math.max(5, Math.min(85, Number(cfg.ramPct) || 50)),
    gpu: { show: cfg.gpu ? cfg.gpu.show !== false : true, resolution: (cfg.gpu && cfg.gpu.resolution) || '1080p' },
    limits: { cpuMax: Math.max(70, Math.min(105, Number(cfg.limits && cfg.limits.cpuMax) || 98)), gpuMax: Math.max(70, Math.min(115, Number(cfg.limits && cfg.limits.gpuMax) || 110)) },
    totals: { cpuErrors: 0, ramErrors: 0, gpuErrors: 0, ramVerified: 0, gpuFrames: 0 }, result: null, gpuInfo: null,
  };
  await core.startStress();
  log(L.t("Stress test started ({0}, {1} stage(s), {2} min).", "Stresstest startet ({0}, {1} trinn, {2} min).", [test.scenario, stages.length, stages.reduce((n, x) => n + x.minutes, 0)]));
  await startStage();
  test.timer = setInterval(() => testTick().catch((e) => log('Stress test: ' + e.message)), 2000);
  return testStatus();
}

async function startStage() {
  const st = test.stages[test.stage];
  test.stageStarted = Date.now();
  // With the GPU part running too, leave two threads free so the GPU test
  // (and the app window) still get CPU time.
  const cores = os.cpus().length;
  const threads = st.gpu ? Math.max(1, Math.min(test.threads, cores - 2)) : test.threads;
  await stressRunner.start({ cpu: st.cpu ? { threads } : null, ram: st.ram ? { pct: st.cpu || st.gpu ? Math.min(test.ramPct, 40) : test.ramPct } : null });
  if (st.gpu) {
    try { test.gpuInfo = await gpuStressStart(test.gpu); } catch (e) { test.gpuInfo = { error: e.message }; }
  } else gpuStressStop();
}

// Errors restart at 0 in each stage; earlier stages are kept in test.carry.
function collectStage(s, g) {
  const c = test.carry || { cpu: 0, ram: 0, gpu: 0 };
  test.totals.cpuErrors = c.cpu + (s.cpu ? s.cpu.errors : 0);
  test.totals.ramErrors = c.ram + (s.ram ? s.ram.errors : 0);
  test.totals.gpuErrors = c.gpu + (g ? g.errors : 0);
  if (g) test.totals.gpuFrames = g.frames;
}

async function testTick() {
  if (!test || !test.running) return;
  const s = stressRunner.status();
  const g = await gpuStressStatus();
  collectStage(s, g);
  const mon = core.stressStatus();
  const hot = overLimit(mon.current, test.limits);
  if (hot) return testFinish('heat', hot);
  if (test.stages[test.stage].gpu && Date.now() - (test.fanCheckAt || 0) > 10e3) {
    test.fanCheckAt = Date.now();
    try {
      const st = hardwareMod.gpuFanStopped(await extras.readSensors());
      test.fanZero = st && Date.now() - test.stageStarted > 30e3 ? (test.fanZero || 0) + 1 : 0;
      if (test.fanZero >= 3) return testFinish('fan', st);
    } catch {}
  }
  if (g && g.error && !(test.gpuInfo && test.gpuInfo.error)) {
    // GPU part failed: keep testing the CPU/RAM, report the result as incomplete.
    test.gpuInfo = { error: g.error === 'no-webgl' ? L('WebGL 2 is not available — the graphics driver or hardware acceleration is not working for apps.', 'WebGL 2 er ikke tilgjengelig — grafikkdriveren eller maskinvareakselerasjon virker ikke for apper.') : g.error };
    log(L('Stress test: the GPU part could not run: ', 'Stresstest: GPU-delen kunne ikke kjøres: ') + test.gpuInfo.error);
    gpuStressStop();
  }
  const st = test.stages[test.stage];
  if (st.ram && s.ram) {
    // Say so in the log when memory could only be partly reserved, and stop
    // with an "incomplete" result when none could be reserved at all.
    if (s.ram.allocError && !test.ramNoted) {
      test.ramNoted = true;
      log(L.t("Stress test: the RAM part could only reserve {0} of {1} GB ({2}).", "Stresstest: RAM-delen fikk bare reservert {0} av {1} GB ({2}).", [(s.ram.allocated / 1073741824).toFixed(1), (s.ram.bytes / 1073741824).toFixed(1), s.ram.allocError]));
    }
    if (s.ram.failed) return testFinish('done');
  }
  if (st.gpu && !gpuWin && test.gpuInfo && !test.gpuInfo.error) return testFinish('closed');
  if (Date.now() - test.stageStarted >= st.minutes * 60000) {
    if (test.stage + 1 < test.stages.length) {
      // Carry errors over between stages.
      test.carry = { cpu: test.totals.cpuErrors, ram: test.totals.ramErrors, gpu: test.totals.gpuErrors };
      test.stage++;
      log(L.t("Stress test: stage {0} of {1}.", "Stresstest: trinn {0} av {1}.", [test.stage + 1, test.stages.length]));
      await startStage();
    } else return testFinish('done');
  }
}

async function testFinish(reason, detail) {
  if (!test || !test.running) return testStatus();
  test.running = false;
  clearInterval(test.timer);
  const s = stressRunner.status();
  const g = await gpuStressStatus();
  collectStage(s, g);
  await stressRunner.stop();
  gpuStressStop();
  const mon = await core.stopStress();
  recordStressPeaks(mon);
  const t = test.totals;
  const calcErrors = t.cpuErrors + t.ramErrors + t.gpuErrors;
  const sysErrors = (mon.errors || []).filter((p) => p.severity === 'high' || p.severity === 'medium');
  // A part that was selected but could not run makes the result incomplete, never "passed".
  const gpuFailed = test.stages.some((x) => x.gpu) && (!test.gpuInfo || test.gpuInfo.error || !(t.gpuFrames > 0));
  const ramFailed = test.stages.some((x) => x.ram) && s.ram && (s.ram.tooLittle ? 'too-little' : s.ram.failed || s.ram.workerError || null);
  // A RAM part that could not reserve any memory is reported as incomplete, even if the test was stopped.
  if (reason === 'stopped' && s.ram && s.ram.failed) reason = 'done';
  if (reason === 'done' && (gpuFailed || ramFailed)) { reason = 'incomplete'; detail = { gpu: gpuFailed ? (test.gpuInfo && test.gpuInfo.error) || 'no frames' : null, ram: ramFailed }; }
  const passed = reason === 'done' && !calcErrors && !sysErrors.length;
  test.result = {
    reason, detail: detail || null, passed, minutes: Math.round((Date.now() - test.started) / 60000),
    cpuErrors: t.cpuErrors, ramErrors: t.ramErrors, gpuErrors: t.gpuErrors, systemErrors: sysErrors.map((p) => ({ title: p.title, count: p.count, severity: p.severity })),
    max: mon.max,
  };
  const title = passed ? L('Stress test passed', 'Stresstest bestått') : reason === 'stopped' ? L('Stress test stopped', 'Stresstest stoppet') : L('Stress test found problems', 'Stresstesten fant problemer');
  log(`${title}: CPU ${t.cpuErrors}, RAM ${t.ramErrors}, GPU ${t.gpuErrors} ${L('calculation errors', 'regnefeil')}, ${sysErrors.length} ${L('system errors', 'systemfeil')}${reason === 'heat' ? ` — ${detail.name} ${detail.value} °C` : reason === 'fan' ? L.t(" — the graphics card fans read 0 RPM at {0} W / {1} °C", " — skjermkortviftene viste 0 RPM ved {0} W / {1} °C", [detail.watts, detail.temp]) : ''}`);
  recordAction({ type: 'stress', title: `${title} (${test.scenario}, ${test.result.minutes} min)`, ok: passed });
  if (reason !== 'stopped') notify(title, passed ? L('No errors found.', 'Ingen feil funnet.') : reason === 'heat' ? L.t("Stopped: {0} reached {1} °C.", "Stoppet: {0} nådde {1} °C.", [detail.name, detail.value]) : reason === 'fan' ? L('Stopped: the graphics card fans are not spinning. Check that nothing touches them.', 'Stoppet: skjermkortviftene snurrer ikke. Sjekk at ingenting berører dem.') : L('Open Fjordwatch for details.', 'Åpne Fjordwatch for detaljer.'), !passed, 'stress');
  return testStatus();
}

// Save the highest power and temperature from a stress run to the hardware
// log, so "highest this week" includes short peaks the minute log misses.
function recordStressPeaks(mon) {
  try {
    const max = mon.max || [];
    const pick = (kind) => max.filter((x) => x.unit === 'W' && x.kind === kind).reduce((a, b) => Math.max(a, b.value), 0) || undefined;
    const temps = max.filter((x) => x.unit === '°C').map((x) => x.value);
    if (!temps.length && !pick('gpu')) return;
    appendJsonl('temps.jsonl', { t: Date.now(), max: temps.length ? Math.max(...temps) : undefined, gpuW: pick('gpu'), cpuW: pick('cpu'), stress: true });
  } catch {}
}

function testStatus() {
  if (!test) return { running: false };
  const st = test.stages[test.stage] || {};
  const total = test.stages.reduce((n, x) => n + x.minutes, 0) * 60;
  const doneBefore = test.stages.slice(0, test.stage).reduce((n, x) => n + x.minutes, 0) * 60;
  const elapsed = Math.round((test.running ? Date.now() - test.stageStarted : 0) / 1000) + doneBefore;
  return {
    running: test.running, scenario: test.scenario, stage: test.stage, stages: test.stages, current: st,
    elapsed: test.running ? elapsed : total, total, stageRemaining: test.running ? Math.max(0, Math.round(st.minutes * 60 - (Date.now() - test.stageStarted) / 1000)) : 0,
    runner: stressRunner.status(), gpuInfo: test.gpuInfo, limits: test.limits, totals: test.totals, result: test.result,
  };
}

// ---------- known issues from GitHub ----------

async function refreshKnownIssues() {
  try {
    const cached = JSON.parse(fs.readFileSync(file('known-issues.json'), 'utf8'));
    core.loadKnownIssues(cached);
  } catch {}
  try {
    const remote = await fetchJson(`https://raw.githubusercontent.com/${REPO.owner}/${REPO.repo}/main/src/data/known-issues.json`);
    if (remote && Array.isArray(remote.issues)) {
      writeJson('known-issues.json', remote);
      core.loadKnownIssues(remote);
    }
  } catch {}
}

async function fetchText(url) {
  const r = await net.fetch(url, { headers: { 'User-Agent': 'Fjordwatch/' + app.getVersion() } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
async function fetchJson(url) { return JSON.parse(await fetchText(url)); }

function notify(title, body, important = false, tab) {
  if (settings.notify && Notification.isSupported()) {
    const n = new Notification({ title, body, icon: ICON });
    n.on('click', () => showWindow(tab));
    n.show();
  }
  // The end of a stress or memory test always goes to the phone: you started it and are waiting for it.
  const testDone = tab === 'memtest' || tab === 'stress';
  if ((settings.ntfyUrl || settings.discordWebhook) && (important || testDone || settings.pushLevel === 'all')) {
    push.send((u, o) => net.fetch(u, o), settings, { title, body, priority: important ? 'high' : 'default', host: os.hostname() })
      .then((r) => { if (r.failed.length) log('Phone notification failed: ' + r.failed.join(', ')); }).catch(() => {});
  }
}

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function showWindow(tab) {
  if (!win || win.isDestroyed()) createWindow();
  win.show();
  win.focus();
  if (tab) send('goto', tab);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 900, minHeight: 620,
    title: 'Fjordwatch', icon: ICON, backgroundColor: '#0d1620',
    show: !settings.startMinimized,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => { if (!quitting && tray) { e.preventDefault(); win.hide(); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: L('Open Fjordwatch', 'Åpne Fjordwatch'), click: () => showWindow() },
    { label: L('Check for problems now', 'Se etter problemer nå'), click: () => watchProblems(true) },
    { label: L('Check for updates now', 'Se etter oppdateringer nå'), click: () => checkUpdates(true) },
    { label: L('Weekly report', 'Ukesrapport'), click: () => showWindow('report') },
    { type: 'separator' },
    { label: L('Quit', 'Avslutt'), click: () => { quitting = true; app.quit(); } },
  ]));
}

function createTray() {
  try { tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 18, height: 18 })); } catch { tray = null; return; }
  tray.setToolTip('Fjordwatch');
  buildTrayMenu();
  tray.on('click', () => showWindow());
}

// ---------- background jobs ----------

async function watchProblems(manual) {
  if (!manual && paused()) return;
  try {
    const { problems } = await core.scanProblems(2);
    const fresh = problems.filter((p) => !p.noise && !p.resolved && p.severity !== 'info' && (!state.lastSeen[p.key] || p.last > state.lastSeen[p.key]));
    for (const p of problems) state.lastSeen[p.key] = p.last;
    state.lastWatch = Date.now();
    writeJson('state.json', state);
    await updateCases(problems, false).catch((e) => log('Crash assistant: ' + e.message));
    if (fresh.length) {
      const top = fresh[0];
      notify(fresh.length === 1 ? top.title : L.t("{0} new problems found", "{0} nye problemer funnet", [fresh.length]), fresh.length === 1 ? top.explanation.slice(0, 120) : fresh.map((p) => p.title).slice(0, 3).join(', '), fresh.some((p) => p.severity === 'high'), fresh.some(crashassist.isCrash) ? 'crashes' : 'problems');
      log(L('Watch: new problem(s): ', 'Overvåking: nye problemer: ') + fresh.map((p) => p.title).join('; '));
      send('problems-changed');
      if (fresh.some((p) => p.severity === 'high')) {
        try {
          const tl = await core.timeline(4);
          const s = tl.suspects.find((x) => x.rollback);
          if (s) setTimeout(() => notify(L('Crashes started after an update', 'Krasj startet etter en oppdatering'), L.t("“{0}” began after recent changes. Open the Timeline to undo them.", "«{0}» startet etter nylige endringer. Åpne Tidslinjen for å angre dem.", [s.crash]), true), 4000);
        } catch {}
      }
    } else if (manual) {
      notify(L('No new problems', 'Ingen nye problemer'), L('Fjordwatch found nothing new in the logs.', 'Fjordwatch fant ikke noe nytt i loggene.'));
    }
  } catch (e) { log('Watch failed: ' + e.message); }
}

// ---------- crash assistant ----------

let incidents = {};
let crashWatcher = null;
const stepTitle = (s) => (s ? s.title || (s.fixId && (core.listFixes().find((f) => f.id === s.fixId) || {}).label) || s.id : '');

async function updateCases(problems, silent) {
  let suspects = [];
  if (problems.some(crashassist.isCrash)) { try { suspects = (await core.timeline(7)).suspects || []; } catch {} }
  const r = crashassist.updateIncidents(incidents, problems, { suspects, platform: core.platform });
  incidents = r.incidents;
  writeJson('incidents.json', incidents);
  if (r.events.length) send('crashes-changed');
  if (silent) return r.events;
  for (const ev of r.events) {
    const inc = incidents[ev.key];
    if (!inc) continue;
    if (ev.type === 'recurred') {
      const tried = inc.steps.find((s) => s.id === ev.step);
      const next = crashassist.nextStep(inc);
      log(L.t("Crash assistant: “{0}” came back after “{1}”.", "Krasjassistent: «{0}» kom tilbake etter «{1}».", [inc.title, stepTitle(tried)]));
      notify(L('The crash came back', 'Krasjet kom tilbake'), L.t("“{0}” happened again, so “{1}” did not fix it.", "«{0}» skjedde igjen, så «{1}» løste det ikke.", [inc.title, stepTitle(tried)]) + (next ? L.t(" Next step: {0}.", " Neste steg: {0}.", [stepTitle(next)]) : ''), true, 'crashes');
    } else if (ev.type === 'resolved' && inc.how === 'fix') {
      const helped = inc.tried.filter((t) => t.result === 'helped').slice(-1)[0];
      const s = helped && inc.steps.find((x) => x.id === helped.step);
      log(L.t("Crash assistant: “{0}” is solved.", "Krasjassistent: «{0}» er løst.", [inc.title]));
      notify(L('Crash solved', 'Krasj løst'), L.t("“{0}” has not happened for {1} days{2}.", "«{0}» har ikke skjedd på {1} dager{3}.", [inc.title, crashassist.QUIET_DAYS, s ? ` since “${stepTitle(s)}”` : '', s ? ` etter «${stepTitle(s)}»` : '']), false, 'crashes');
    } else if (ev.type === 'reopened') {
      notify(L('A solved crash is back', 'Et løst krasj er tilbake'), inc.title, true, 'crashes');
    }
  }
  return r.events;
}

// ---------- performance advisor ----------

let lastAdvice = null;
async function adviceCheck() {
  const facts = core.demo ? advisor.demoFacts() : await advisor.gather({
    resourceReport: () => extras.resourceReport(), benchmarks: () => extras.benchmarks(),
    listStartup: () => core.listStartup(), readTemps: () => readJsonl('temps.jsonl', 20000),
  });
  const dismissed = new Set(state.adviceDismissed || []);
  const applied = readJson('tweaks.json', {});
  const findings = advisor.evaluate(facts).map((f) => ({ ...f, dismissed: dismissed.has(f.id) })).filter((f) => !applied[f.id]);
  lastAdvice = { ram: advisor.ramSpeed(facts.ram), time: new Date().toISOString(), findings, applied: Object.entries(applied).map(([id, a]) => ({ id, ...a })), platform: facts.platform };
  return lastAdvice;
}

async function adviceTick() {
  if (gameActive || busy) return;
  try {
    const r = await adviceCheck();
    const seen = new Set(state.adviceSeen || []);
    const fresh = r.findings.filter((f) => !f.dismissed && !seen.has(f.id) && f.impact !== 'low');
    state.adviceSeen = [...new Set([...seen, ...r.findings.map((f) => f.id)])].slice(-200);
    writeJson('state.json', state);
    send('advice-changed', r.findings.filter((f) => !f.dismissed).length);
    if (fresh.length) notify(fresh.length === 1 ? fresh[0].title : L.t("{0} new ways to speed up your PC", "{0} nye måter å gjøre PC-en raskere på", [fresh.length]), fresh.length === 1 ? fresh[0].detail.slice(0, 140) : fresh.map((f) => f.title).slice(0, 3).join(' · '), false, 'optimise');
  } catch (e) { log('Performance advisor: ' + e.message); }
}

async function applyAdvice(id) {
  const f = lastAdvice && lastAdvice.findings.find((x) => x.id === id);
  if (!f || !f.tweak) throw new Error(L('Check again first.', 'Sjekk på nytt først.'));
  const r = core.demo ? { code: 0 } : await advisor.setTweak(f.tweak);
  if (r.code === 0) {
    const applied = readJson('tweaks.json', {});
    applied[id] = { tweak: f.tweak, title: f.title, at: new Date().toISOString() };
    writeJson('tweaks.json', applied);
    recordAction({ type: 'fix', title: L('Performance: ', 'Ytelse: ') + f.title, ok: true });
    log(L.t("✔ Changed: {0}", "✔ Endret: {0}", [f.title]));
    lastAdvice = { ...lastAdvice, findings: lastAdvice.findings.filter((x) => x.id !== id), applied: Object.entries(applied).map(([k, a]) => ({ id: k, ...a })) };
  } else log(L.t("⚠ Could not change “{0}”: ", "⚠ Kunne ikke endre «{0}»: ", [f.title]) + (r.stderr || r.code));
  return { code: r.code, advice: lastAdvice };
}

// ---------- "Do everything" ----------
async function doEverything() {
  const progress = (label, n, total, sub) => send('progress', { task: 'checkup', label, n, total, sub: sub ? { label: sub.label, item: sub.item, n: sub.n, total: sub.total, pct: sub.pct } : null });
  try {
    const r = await checkup.runCheckup({
      platform: core.platform, log, progress,
      snapshotState: () => extras.stateSnapshot('checkup'),
      scanCrashes: async () => { const { problems } = await core.scanProblems(7); await updateCases(problems, true); return crashassist.listIncidents(incidents); },
      security: () => extras.securityOverview(),
      diskWear: async () => { const d = await core.checkDiskWear(); state.lastWearCheck = Date.now(); writeJson('state.json', state); return d; },
      firmware: () => core.getFirmware(),
      gpuDriver: () => (core.platform === 'windows' ? core.getAmdDriver() : Promise.resolve(null)),
      advice: () => adviceCheck(),
      applyAdvice: (id) => applyAdvice(id),
      runFix: (id) => core.runFix(id, undefined, settings, log),
      fixLabel: (id) => (core.listFixes().find((f) => f.id === id) || {}).label || id,
      backupSets: () => (settings.backupSets || []).filter((s) => s.dest && fs.existsSync(s.dest)),
      runBackup: (id) => extras.runBackupSet(id, log),
      listUpdates: () => core.listUpdates(),
      installUpdates: async (keys, onProgress) => {
        if (settings.saveBackupBeforeUpdates) { try { await extras.backupSaves(log, L('before updates', 'før oppdateringer')); } catch (e) { log('Game save backup failed: ' + e.message); } }
        return core.installUpdates(keys, settings, log, onProgress);
      },
      health: () => core.health(),
      sensors: core.platform === 'windows' ? async () => { const st = await core.lhmStatus(); if (!st.needsSetup) return { already: true }; if (!st.bundled) return { missing: true }; return core.lhmSetup(log); } : null,
    });
    writeJson('checkup.json', r);
    state.lastCheckup = Date.now(); writeJson('state.json', state);
    send('problems-changed'); send('crashes-changed');
    return r;
  } finally { send('progress', { task: 'checkup', phase: 'done' }); }
}

async function checkUpdates(manual) {
  if (busy || (!manual && paused())) return;
  try {
    const u = await core.listUpdates();
    const count = u.groups.reduce((n, g) => n + g.items.length, 0);
    lastUpdateCount = count; lastUpdates = { list: u, time: new Date().toISOString() };
    state.lastUpdateCheck = Date.now();
    writeJson('state.json', state);
    if (settings.autoUpdateApps && u.groups.some((g) => g.kind === 'app' && g.items.length)) {
      busy = true;
      log(L('Auto-update: installing app updates…', 'Automatisk oppdatering: installerer appoppdateringer…'));
      const r = await core.autoUpdateApps(settings, log).finally(() => { busy = false; });
      if (r.aborted) notify(L('Automatic update skipped', 'Automatisk oppdatering hoppet over'), L('Could not create a restore point, so nothing was changed.', 'Klarte ikke å lage gjenopprettingspunkt, så ingenting ble endret.'));
      else notify(L('Apps updated', 'Apper oppdatert'), L('Fjordwatch installed available app updates.', 'Fjordwatch installerte tilgjengelige appoppdateringer.'));
    } else if (count) {
      notify(L.t("{0} update(s) available", "{0} oppdatering(er) tilgjengelig", [count]), u.groups.filter((g) => g.items.length).map((g) => `${g.items.length} ${g.kind}`).join(', '));
    } else if (manual) {
      notify(L('Everything is up to date', 'Alt er oppdatert'), L('No updates found.', 'Fant ingen oppdateringer.'));
    }
    send('updates-changed', u);
  } catch (e) { busy = false; log('Update check failed: ' + e.message); }
}

async function maybeWeeklyReport() {
  if (paused()) return;
  if (Date.now() - state.lastWearCheck > 30 * 864e5 && Date.now() - state.lastWearReminder > 30 * 864e5) {
    state.lastWearReminder = Date.now();
    writeJson('state.json', state);
    notify(L('Time for a disk health check', 'På tide med en diskhelsesjekk'), L('Open Overview → Disk wear to record this month’s reading.', 'Åpne Oversikt → Diskslitasje for å registrere denne månedens måling.'));
  }
  if (!settings.weeklyReport || Date.now() - state.lastReport < 7 * 864e5) return;
  if (!state.lastReport) { state.lastReport = Date.now(); writeJson('state.json', state); return; } // first run: start counting
  try {
    const r = await core.weeklyReport(new Date(state.lastReport).toISOString());
    state.lastReport = Date.now();
    writeJson('state.json', state);
    writeJson('last-report.json', r);
    notify(L('Your weekly Fjordwatch report', 'Ukesrapporten fra Fjordwatch'), r.summary);
  } catch (e) { log('Weekly report failed: ' + e.message); }
}

// ---------- self-update ----------

let autoUpdater = null;
function canAutoInstall() {
  return app.isPackaged && (process.platform === 'win32' || !!process.env.APPIMAGE);
}
function setSelfUpdate(s) { selfUpdate = s; send('selfupdate', s); }

async function checkSelfUpdate(manual) {
  if (!app.isPackaged && !manual) return selfUpdate;
  try {
    if (canAutoInstall()) {
      if (!autoUpdater) {
        autoUpdater = require('electron-updater').autoUpdater;
        autoUpdater.autoDownload = false;
        autoUpdater.on('update-available', (i) => { setSelfUpdate({ state: 'available', version: i.version }); notify(L('Fjordwatch update available', 'Oppdatering av Fjordwatch tilgjengelig'), L.t("Version {0} is ready to download.", "Versjon {0} er klar til nedlasting.", [i.version])); });
        autoUpdater.on('update-not-available', () => setSelfUpdate({ state: 'current', version: app.getVersion() }));
        autoUpdater.on('download-progress', (p) => setSelfUpdate({ ...selfUpdate, state: 'downloading', percent: Math.round(p.percent) }));
        autoUpdater.on('update-downloaded', (i) => setSelfUpdate({ state: 'ready', version: i.version }));
        autoUpdater.on('error', (e) => setSelfUpdate({ state: 'error', error: String(e.message || e).slice(0, 200) }));
      }
      await autoUpdater.checkForUpdates();
      return selfUpdate;
    }
    // Pacman package or running from source: check GitHub and point to the download.
    const rel = await fetchJson(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}/releases/latest`);
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const newer = latest && latest.localeCompare(app.getVersion(), undefined, { numeric: true }) > 0;
    setSelfUpdate(newer ? { state: 'available-manual', version: latest, url: rel.html_url } : { state: 'current', version: app.getVersion() });
    if (newer) notify(L('Fjordwatch update available', 'Oppdatering av Fjordwatch tilgjengelig'), L.t("Version {0} is out.", "Versjon {0} er ute.", [latest]));
  } catch (e) {
    setSelfUpdate({ state: 'error', error: String(e.message || e).slice(0, 200) });
  }
  return selfUpdate;
}

let timers = [];
function scheduleWatch() {
  timers.forEach(clearInterval);
  timers = [
    setInterval(() => watchProblems(false), Math.max(5, settings.watchMinutes) * 60 * 1000),
    setInterval(() => checkUpdates(false), Math.max(1, settings.updateCheckHours) * 3600 * 1000),
    setInterval(() => maybeWeeklyReport(), 3600 * 1000),
    setInterval(() => { if (settings.checkSelfUpdate) checkSelfUpdate(false); }, 24 * 3600 * 1000),
    setInterval(() => gameModeTick(), 60 * 1000),
    setInterval(() => tempTick(), 60 * 1000),
    setInterval(() => refreshKnownIssues(), 24 * 3600 * 1000),
    setInterval(() => perfTick(), 120 * 1000),
    setInterval(() => netTick(), 30 * 1000),
    setInterval(() => dailyTick(), 3600 * 1000),
    setInterval(() => adviceTick(), 6 * 3600 * 1000),
  ];
}

// ---------- IPC ----------

function guard(fn) {
  return async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; } catch (e) { log('Error: ' + e.message); return { ok: false, error: e.message }; }
  };
}
function exclusive(fn) {
  return async (...args) => {
    if (busy) throw new Error(L('Another task is still running. Wait for it to finish.', 'En annen oppgave kjører fortsatt. Vent til den er ferdig.'));
    busy = true;
    try { return await fn(...args); } finally { busy = false; }
  };
}

let lastDumps = null;

function registerIpc() {
  const h = (ch, fn) => ipcMain.handle(ch, guard(fn));
  h('overview', () => core.getOverview());
  h('health', () => core.health());
  h('updates:list', () => core.listUpdates());
  h('updates:install', exclusive(async (keys) => {
    const list = Array.isArray(keys) ? keys.map(String) : [];
    try { await extras.stateSnapshot('before updates'); } catch {}
    send('progress', { task: 'updates', phase: 'saves', label: L('Backing up game saves…', 'Sikkerhetskopierer spillagringer…') });
    if (settings.saveBackupBeforeUpdates) { try { await extras.backupSaves(log, L('before updates', 'før oppdateringer')); } catch (e) { log('Game save backup failed: ' + e.message); } }
    let lastSent = 0;
    let lastPhaseSent = null;
    const onProgress = (p) => { const now = Date.now(); if (now - lastSent < 250 && p.phase === lastPhaseSent) return; lastSent = now; lastPhaseSent = p.phase; send('progress', { task: 'updates', ...p }); };
    try { return await core.installUpdates(list, settings, log, onProgress); } finally { send('progress', { task: 'updates', phase: 'done' }); }
  }));
  h('news', () => core.getNews());
  h('amd', () => core.getAmdDriver());
  h('problems:scan', (days) => core.scanProblems(days));
  h('dumps', exclusive(async () => { lastDumps = await core.readMinidumps(log); return lastDumps; }));
  h('timeline', (days) => core.timeline(days));
  h('fixes:list', () => core.listFixes());
  h('crashes:list', () => crashassist.listIncidents(incidents));
  h('crashes:scan', async () => { const { problems } = await core.scanProblems(14); await updateCases(problems, true); return crashassist.listIncidents(incidents); });
  h('crashes:tried', (key, step, note) => {
    const inc = incidents[String(key)]; if (!inc) throw new Error('Unknown case');
    incidents[key] = crashassist.markTried(inc, String(step), { note: note ? String(note).slice(0, 200) : undefined });
    writeJson('incidents.json', incidents);
    const s = inc.steps.find((x) => x.id === step);
    log(L.t("Crash assistant: tried “{0}” for “{1}”. Watching for {2} days.", "Krasjassistent: prøvde «{0}» for «{1}». Følger med i {2} dager.", [stepTitle(s), inc.title, crashassist.QUIET_DAYS]));
    return crashassist.listIncidents(incidents);
  });
  h('crashes:skip', (key, step) => { const inc = incidents[String(key)]; if (!inc) throw new Error('Unknown case'); incidents[key] = crashassist.skipStep(inc, String(step)); writeJson('incidents.json', incidents); return crashassist.listIncidents(incidents); });
  h('crashes:close', (key) => { const inc = incidents[String(key)]; if (!inc) throw new Error('Unknown case'); incidents[key] = { ...inc, status: 'resolved', resolved: new Date().toISOString(), how: 'manual' }; writeJson('incidents.json', incidents); return crashassist.listIncidents(incidents); });
  h('crashes:forget', (key) => { delete incidents[String(key)]; writeJson('incidents.json', incidents); return crashassist.listIncidents(incidents); });
  h('advice:list', (fresh) => (!fresh && lastAdvice && Date.now() - Date.parse(lastAdvice.time) < 5 * 60e3 ? lastAdvice : adviceCheck()));
  h('advice:apply', exclusive((id) => applyAdvice(String(id))));
  h('checkup:run', exclusive(() => doEverything()));
  h('lhm:status', () => core.lhmStatus());
  h('lhm:setup', exclusive(() => core.lhmSetup(log)));
  h('checkup:last', () => readJson('checkup.json', {}));
  h('advice:undo', exclusive(async (id) => {
    const applied = readJson('tweaks.json', {});
    const a = applied[String(id)]; if (!a) throw new Error('Nothing to undo');
    const r = core.demo ? { code: 0 } : await advisor.setTweak(a.tweak, true);
    if (r.code === 0) { delete applied[id]; writeJson('tweaks.json', applied); recordAction({ type: 'fix', title: L('Undid: ', 'Angret: ') + a.title, ok: true }); log(L.t("↩ Undid: {0}", "↩ Angret: {0}", [a.title])); }
    lastAdvice = null;
    return { code: r.code, advice: await adviceCheck().catch(() => null) };
  }));
  h('advice:dismiss', (id, on) => {
    const d = new Set(state.adviceDismissed || []);
    if (on) d.add(String(id)); else d.delete(String(id));
    state.adviceDismissed = [...d]; writeJson('state.json', state);
    if (lastAdvice) lastAdvice = { ...lastAdvice, findings: lastAdvice.findings.map((f) => (f.id === id ? { ...f, dismissed: !!on } : f)) };
    return lastAdvice;
  });
  h('fixes:run', exclusive((id, arg) => core.runFix(String(id), arg ? String(arg) : undefined, settings, log)));
  h('restorepoint', exclusive(() => core.createRestorePoint(L('manual restore point', 'manuelt gjenopprettingspunkt'), log)));
  h('restore:list', () => core.listRestorePoints());
  h('restore:rollback', exclusive((id) => core.rollback(String(id), settings, log)));
  h('startup:list', () => core.listStartup());
  h('startup:set', (id, enabled) => core.setStartup(String(id), !!enabled, log));
  h('firmware', () => core.getFirmware());
  h('stress:start', () => core.startStress());
  h('stress:stop', async () => { const st = await core.stopStress(); recordStressPeaks(st); return st; });
  h('stress:status', () => core.stressStatus());
  h('stresstest:start', (cfg) => testStart(cfg || {}));
  h('memtest:info', () => memInfo());
  h('memtest:start', (opts) => memStart(opts || {}));
  h('memtest:stop', () => memRunner.stop());
  h('memtest:status', () => ({ ...memRunner.status(), last: memLast }));
  h('memtest:history', () => readJsonl('memtest.jsonl', 200).slice(-20).reverse());
  h('stresstest:stop', () => testFinish('stopped'));
  h('stresstest:status', async () => { const st = testStatus(); if (st.running) st.gpu = await gpuStressStatus(); return st; });
  h('stresstest:info', () => ({ threads: os.cpus().length, cpu: (os.cpus()[0] || {}).model || '', ramGB: Math.round(os.totalmem() / 1073741824), availGB: Math.round(require('./core/stresstest').availableMemory() / 1073741824) }));
  h('report:weekly', () => core.weeklyReport());
  h('report:export', async () => {
    const text = await core.exportReport(app.getVersion(), lastDumps && lastDumps.dumps);
    const stamp = new Date().toISOString().slice(0, 10);
    const r = await dialog.showSaveDialog(win, {
      title: L('Save problem report', 'Lagre problemrapport'),
      defaultPath: path.join(app.getPath('documents'), `fjordwatch-report-${stamp}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'Text', extensions: ['txt'] }],
    });
    if (r.canceled || !r.filePath) return { saved: false };
    fs.writeFileSync(r.filePath, text);
    log(L('Problem report saved to ', 'Problemrapport lagret i ') + r.filePath);
    shell.showItemInFolder(r.filePath);
    return { saved: true, path: r.filePath };
  });
  h('selfupdate:check', () => checkSelfUpdate(true));
  h('selfupdate:download', async () => { if (autoUpdater) await autoUpdater.downloadUpdate(); return selfUpdate; });
  h('selfupdate:install', () => { if (autoUpdater && selfUpdate.state === 'ready') { quitting = true; autoUpdater.quitAndInstall(); } });
  h('patterns', (days) => core.patterns(days));
  h('games', (days) => core.gamesOverview(days));
  h('shader:list', () => core.listShaderCaches());
  h('shader:clear', exclusive((ids) => core.clearShaderCaches(Array.isArray(ids) ? ids.map(String) : [], log)));
  h('gamemode:status', () => gameActive);
  h('ai:hasKey', () => !!getApiKey());
  h('ai:setKey', (k) => setApiKey(k));
  h('ai:preview', () => core.previewAiReport(app.getVersion()));
  h('ai:ask', async (q) => { const r = await core.askClaude(q ? String(q).slice(0, 1000) : '', app.getVersion()); log(L('Asked Claude about the problem report.', 'Spurte Claude om problemrapporten.')); return r; });
  h('wear:check', exclusive(async () => { const r = await core.checkDiskWear(); state.lastWearCheck = Date.now(); writeJson('state.json', state); return r; }));
  h('wear:status', () => core.diskWearStatus());
  h('updates:hide', exclusive((id, hidden) => core.setUpdateHidden(String(id), !!hidden, log)));
  h('updates:hidden', () => core.listHiddenUpdates());
  h('updates:skipApp', exclusive((id, skip) => core.setAppSkipped(String(id), !!skip, log)));
  h('updates:skippedApps', () => core.listSkippedApps());
  h('setup:checks', () => core.setupChecks());
  h('setup:install', exclusive((id) => core.setupInstall(String(id), log)));
  h('setup:shown', () => { state.setupShown = true; writeJson('state.json', state); });
  h('companions:list', () => core.findCompanions(['Nightdock', 'Runfjord', 'Fjordlock']));
  h('companions:launch', async (name) => { const list = await core.findCompanions(['Nightdock', 'Runfjord', 'Fjordlock']); const a = list.find((x) => x.name === name); if (a) core.launchCompanion(a); return !!a; });
  // ----- v0.4 -----
  const progress = (task) => (p) => send('progress', { task, ...p });
  const aborts = new Map();
  const abortable = (task, fn) => async (...a) => {
    const ac = new AbortController(); aborts.set(task, ac);
    try { return await fn(ac.signal, ...a); } finally { aborts.delete(task); }
  };
  h('task:cancel', (task) => { const a = aborts.get(String(task)); if (a) a.abort(); return !!a; });
  const allowed = new Set();
  const remember = (paths) => { for (const p of paths) allowed.add(p); };

  h('dialog:folder', async (title) => { const r = await dialog.showOpenDialog(win, { title: String(title || ''), properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
  h('open:path', (p) => { if (allowed.has(String(p))) return shell.openPath(String(p)); throw new Error('Not allowed'); });
  h('trash', async (p) => { const x = String(p); if (!allowed.has(x)) throw new Error('Not allowed'); await shell.trashItem(x); allowed.delete(x); log(L('Moved to trash: ', 'Flyttet til papirkurven: ') + x); return true; });

  // backups
  h('backup:sets', () => (core.demo ? [{ id: 'demo', name: 'Documents and saves', sources: ['/home/demo/Documents', '/home/demo/Pictures'], dest: '/run/media/demo/Backup', keep: 10, schedule: 'daily', lastRun: new Date(Date.now() - 14 * 3600e3).toISOString(), lastResult: { files: 18234, bytesCopied: 312e6, errors: 0 } }] : settings.backupSets || []));
  h('backup:saveSet', (set) => {
    const clean = {
      id: set && typeof set.id === 'string' && /^[\w-]{1,40}$/.test(set.id) ? set.id : 'b' + Date.now().toString(36),
      name: String((set && set.name) || 'Backup').slice(0, 60),
      sources: (Array.isArray(set && set.sources) ? set.sources : []).map(String).filter((p) => path.isAbsolute(p)).slice(0, 30),
      dest: String((set && set.dest) || ''), keep: Math.max(1, Math.min(100, Number(set && set.keep) || 10)),
      schedule: ['manual', 'daily', 'weekly'].includes(set && set.schedule) ? set.schedule : 'manual',
    };
    if (!clean.sources.length || !path.isAbsolute(clean.dest)) throw new Error(L('Choose at least one folder and a destination.', 'Velg minst én mappe og et mål.'));
    if (clean.sources.some((src) => clean.dest === src || clean.dest.startsWith(src + path.sep))) throw new Error(L('The destination cannot be inside a folder you are backing up.', 'Målet kan ikke ligge inne i en mappe du sikkerhetskopierer.'));
    const sets = (settings.backupSets || []).filter((x) => x.id !== clean.id);
    const old = (settings.backupSets || []).find((x) => x.id === clean.id) || {};
    settings.backupSets = [...sets, { ...old, ...clean }];
    writeJson('settings.json', settings);
    return settings.backupSets;
  });
  h('backup:deleteSet', (id) => { settings.backupSets = (settings.backupSets || []).filter((x) => x.id !== id); writeJson('settings.json', settings); return settings.backupSets; });
  h('backup:run', exclusive(abortable('backup', (signal, id) => extras.runBackupSet(String(id), log, progress('backup')))));
  h('backup:snapshots', async (id) => { const l = await extras.listBackupSnapshots(String(id)); remember(l.map((x) => x.dir).filter(Boolean)); return l; });
  h('backup:restore', async (id, snap) => {
    const r = await dialog.showOpenDialog(win, { title: L('Restore to which folder?', 'Gjenopprett til hvilken mappe?'), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return null;
    const dest = await extras.restoreSnapshot(String(id), String(snap), r.filePaths[0]);
    log(L('Restored to ', 'Gjenopprettet til ') + dest); remember([dest]); shell.openPath(dest); return dest;
  });
  h('saves:list', (force) => extras.findSaves(!!force));
  h('saves:backup', exclusive(() => extras.backupSaves(log)));
  h('saves:snapshots', async () => { const l = await extras.listSaveSnapshots(); remember(l.map((x) => x.dir).filter(Boolean)); return l; });
  h('state:list', () => extras.stateList());
  h('state:snapshot', () => extras.stateSnapshot('manual'));
  h('state:compare', (a, b) => extras.stateCompare(String(a), String(b)));
  h('guide:get', () => extras.bootGuide());
  h('guide:save', async () => {
    const r = await dialog.showSaveDialog(win, { title: L('Save boot repair guide', 'Lagre veiledning for oppstartsreparasjon'), defaultPath: path.join(app.getPath('documents'), 'fjordwatch-boot-repair.html'), filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, extras.bootGuideHtml());
    shell.showItemInFolder(r.filePath); return r.filePath;
  });

  // security
  h('security', () => extras.securityOverview());

  // performance
  h('perf:boot', () => extras.bootInfo());
  h('perf:resources', () => extras.resourceReport());
  h('perf:bench', exclusive((kind) => extras.runBenchmark(String(kind), log, gpuBench)));
  h('perf:benchHistory', () => extras.benchmarks());
  h('perf:frames', () => extras.frameTimes());

  // storage
  h('storage:space', abortable('space', async (signal, root) => {
    const r = await extras.spaceScan(root ? String(root) : null, progress('space'), signal);
    const walk = (n) => { if (n.path) allowed.add(n.path); (n.children || []).forEach(walk); };
    walk(r.tree); remember(r.bigFiles.map((f) => f.path));
    return r;
  }));
  h('storage:dupes', abortable('dupes', async (signal, root, minMB) => { const g = await extras.findDuplicates(root ? String(root) : null, minMB, progress('dupes'), signal); g.forEach((x) => remember(x.files.map((f) => f.path))); return g; }));
  h('storage:btrfs', () => extras.btrfsStatus());
  h('storage:scrub', exclusive(async () => { const r = await extras.startScrub(); log(r.code === 0 ? L('✔ Btrfs scrub started. It runs in the background.', '✔ Btrfs-scrub startet. Den kjører i bakgrunnen.') : 'btrfs scrub: ' + (r.stderr || '').trim()); return { code: r.code }; }));

  // network
  h('net:report', (hours) => ({ ...extras.networkReport(Number(hours) || 24), plan: extras.speedPlan() }));
  h('net:speed', exclusive(async () => { const r = await extras.speedTest((phase) => send('progress', { task: 'speed', phase })); log(`Speed test: ${r.downMbps}/${r.upMbps} Mbit/s, ${r.latencyMs} ms`); return { ...r, verdict: extras.speedVerdict(r, extras.speedPlan()) }; }));

  // hardware
  h('hw:now', () => extras.hardwareNow());
  h('hw:peripherals', () => extras.peripherals());
  h('hw:ram', () => extras.ramTestInfo());
  h('hw:ramInstall', exclusive(async () => { const r = await extras.installRamTest(); log(r.code === 0 ? L('✔ memtest86+-efi installed', '✔ memtest86+-efi installert') : 'memtest86+: ' + (r.stderr || '').trim()); return { code: r.code }; }));

  // phone notifications
  h('push:test', async () => {
    if (!settings.ntfyUrl && !settings.discordWebhook) throw new Error(L('Add an ntfy topic or Discord webhook first, and save.', 'Legg inn et ntfy-emne eller en Discord-webhook først, og lagre.'));
    if (settings.ntfyUrl && !push.validNtfy(settings.ntfyUrl)) throw new Error(L('The ntfy address must look like https://ntfy.sh/your-topic', 'ntfy-adressen må se ut som https://ntfy.sh/ditt-emne'));
    if (settings.discordWebhook && !push.validDiscord(settings.discordWebhook)) throw new Error(L('That is not a Discord webhook address.', 'Det er ikke en Discord-webhook-adresse.'));
    return push.send((u, o) => net.fetch(u, o), settings, { title: L('Fjordwatch test', 'Fjordwatch-test'), body: L('Phone notifications work.', 'Varsler på telefonen virker.'), host: os.hostname() });
  });

  // remote status page + other PCs
  h('remote:status', async () => {
    const addrs = remote.running() ? remote.lanAddresses() : [];
    const mk = (a) => `http://${a}:${settings.remotePort || 47800}/?token=${settings.remoteToken}`;
    const ts = addrs.filter(remote.isTailscale).map(mk);
    const urls = addrs.filter((a) => !remote.isTailscale(a)).map(mk);
    // The Tailscale address works both at home and away, so the QR code uses it when there is one.
    const best = ts[0] || urls[0];
    const qr = best ? await require('qrcode').toDataURL(best, { margin: 1, width: 220 }) : null;
    return { running: remote.running(), urls, tailscale: ts, qr, qrIsTailscale: !!ts[0] };
  });
  h('remote:newToken', async () => { settings.remoteToken = remote.newToken(); writeJson('settings.json', settings); await applyRemote(); return true; });
  h('pcs:list', async () => {
    const pcs = core.demo ? [{ id: 'p1', name: 'Gaming laptop', url: 'http://192.168.68.61:47800', token: 'x' }] : settings.remotePcs || [];
    return Promise.all(pcs.map(async (pc) => {
      if (core.demo) return { id: pc.id, name: pc.name, url: pc.url, ok: true, status: { host: 'laptop', version: '0.4.0', time: new Date().toISOString(), health: { score: 82, label: L('Good', 'God') }, problems: [{ title: 'Wi-Fi adapter problems', severity: 'medium', count: 3 }], temps: [{ name: 'CPU', value: 71, unit: '°C' }], updates: 4 } };
      try { return { id: pc.id, name: pc.name, url: pc.url, ok: true, status: await remote.fetchOther((u, o) => net.fetch(u, o), pc) }; } catch (e) { return { id: pc.id, name: pc.name, url: pc.url, ok: false, error: e.message }; }
    }));
  });
  h('pcs:add', (pc) => {
    const url = String((pc && pc.url) || '').trim();
    const m = url.match(/^(https?:\/\/[\w.-]+(?::\d+)?)(?:\/\?token=([\w-]+))?\/?$/);
    if (!m) throw new Error(L('Paste the address shown on the other PC (Settings → Remote status page).', 'Lim inn adressen som vises på den andre PC-en (Innstillinger → Fjernstatusside).'));
    const token = (pc.token || m[2] || '').trim();
    if (!token) throw new Error(L('The token is missing.', 'Tokenet mangler.'));
    settings.remotePcs = [...(settings.remotePcs || []), { id: 'pc' + Date.now().toString(36), name: String(pc.name || m[1]).slice(0, 40), url: m[1], token }];
    writeJson('settings.json', settings); return true;
  });
  h('pcs:remove', (id) => { settings.remotePcs = (settings.remotePcs || []).filter((x) => x.id !== id); writeJson('settings.json', settings); return true; });

  // plugins
  h('plugins:list', () => extras.reloadPlugins());
  h('plugins:toggle', (file, on) => {
    const d = new Set(settings.pluginsDisabled || []);
    if (on) d.delete(String(file)); else d.add(String(file));
    settings.pluginsDisabled = [...d]; writeJson('settings.json', settings); return extras.reloadPlugins();
  });
  h('plugins:import', async () => {
    const r = await dialog.showOpenDialog(win, { title: L('Import rule pack', 'Importer regelpakke'), filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    const res = extras.installPlugin(r.filePaths[0]);
    log(L('Rule pack installed: ', 'Regelpakke installert: ') + res.name); return res;
  });
  h('plugins:example', () => { const p = extras.writeExamplePlugin(); remember([path.dirname(p)]); return path.dirname(p); });
  h('plugins:folder', () => { fs.mkdirSync(extras.pluginDir(), { recursive: true }); return shell.openPath(extras.pluginDir()); });

  h('i18n:dict', (code) => (i18n.CODES.includes(code) && code !== 'en' && code !== 'nb' ? i18n.loadDict(code) : null));
  h('settings:get', () => ({ ...settings, platform: core.platform, lang: effectiveLang(), langs: i18n.available(), version: app.getVersion(), demo: core.demo, selfUpdate, setupShown: state.setupShown, gameActive }));
  h('settings:set', (s) => {
    const next = { ...settings };
    for (const k of Object.keys(DEFAULTS)) if (s && k in s && typeof s[k] === typeof DEFAULTS[k] && !Array.isArray(DEFAULTS[k]) && k !== 'remoteToken') next[k] = s[k];
    if (!['fjord', 'light', 'midnight', 'contrast'].includes(next.theme)) next.theme = 'fjord';
    if (next.ntfyUrl && !push.validNtfy(next.ntfyUrl)) throw new Error(L('The ntfy address must look like https://ntfy.sh/your-topic', 'ntfy-adressen må se ut som https://ntfy.sh/ditt-emne'));
    if (next.discordWebhook && !push.validDiscord(next.discordWebhook)) throw new Error(L('That is not a Discord webhook address.', 'Det er ikke en Discord-webhook-adresse.'));
    next.remotePort = Math.max(1024, Math.min(65535, Math.round(next.remotePort) || 47800));
    const remoteChanged = next.remoteEnabled !== settings.remoteEnabled || next.remotePort !== settings.remotePort;
    settings = next;
    writeJson('settings.json', settings);
    i18n.setLang(effectiveLang());
    buildTrayMenu();
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: ['--hidden'] });
    scheduleWatch();
    if (remoteChanged) applyRemote();
    return { ...settings, lang: effectiveLang() };
  });
  h('log:read', () => { try { return fs.readFileSync(file('activity.log'), 'utf8').split('\n').slice(-300).join('\n'); } catch { return ''; } });
  // https pages, plus Steam's own "verify game files" link.
  h('open:url', (url) => { if (/^https:\/\//.test(url) || /^steam:\/\/validate\/\d+$/.test(url) || /^(ms-settings:display-advanced(graphics)?|windowsdefender:\/\/coreisolation)$/.test(url)) shell.openExternal(url); });
}

// ---------- startup ----------

// Windows needs this to match the Start menu shortcut, or notifications are not shown.
if (process.platform === 'win32') app.setAppUserModelId('io.github.lastjaegerva.fjordwatch');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(() => {
    settings = readJson('settings.json', DEFAULTS);
    state = readJson('state.json', state);
    i18n.setLang(effectiveLang());
    core.init({
      recordAction, readActions, fetchText, fetchJson,
      readSessions: () => readJsonl('game-sessions.jsonl', 500),
      readTemps: () => readJsonl('temps.jsonl', 20000),
      readWear: () => { try { return JSON.parse(fs.readFileSync(file('disk-wear.json'), 'utf8')); } catch { return {}; } },
      writeWear: (h) => writeJson('disk-wear.json', h),
      getApiKey,
      getDiskCleanAt: () => state.diskCleanAt || 0,
      setDiskCleanAt: (t) => { state.diskCleanAt = t; writeJson('state.json', state); },
      getModel: () => settings.aiModel,
      fetchImpl: (url, opts) => net.fetch(url, opts),
    });
    trimJsonl('temps.jsonl', (r) => Date.now() - r.t < 7 * 864e5);
    refreshKnownIssues();
    extras.init({
      dataDir, getSettings: () => settings, recordAction, readJsonl, appendJsonl,
      updateBackupSet: (id, patch) => { settings.backupSets = (settings.backupSets || []).map((x) => (x.id === id ? { ...x, ...patch } : x)); writeJson('settings.json', settings); },
      fetchImpl: (u, o) => net.fetch(u, o), fetchJson, listStartup: () => core.listStartup(),
    });
    try { extras.reloadPlugins(); } catch (e) { log('Plugins: ' + e.message); }
    applyRemote();
    setTimeout(() => extras.recordBoot().catch(() => {}), 90 * 1000);
    setTimeout(() => dailyTick(), 3 * 60 * 1000);
    setTimeout(() => perfTick(), 15 * 1000);
    if (process.argv.includes('--hidden')) settings = { ...settings, startMinimized: true };
    registerIpc();
    createWindow();
    createTray();
    scheduleWatch();
    setTimeout(() => watchProblems(false), 20 * 1000);
    if (Date.now() - state.lastUpdateCheck > settings.updateCheckHours * 3600 * 1000) setTimeout(() => checkUpdates(false), 60 * 1000);
    setTimeout(() => maybeWeeklyReport(), 2 * 60 * 1000);
    if (settings.checkSelfUpdate) setTimeout(() => checkSelfUpdate(false), 30 * 1000);
    setTimeout(() => gameModeTick(), 5 * 1000);
    setTimeout(() => tempTick(), 10 * 1000);
    incidents = readJson('incidents.json', {});
    { const lastMem = readJsonl('memtest.jsonl', 50).slice(-1)[0]; if (lastMem) memLast = lastMem; }
    if (!core.demo) crashWatcher = crashassist.startWatcher({ platform: core.platform, onHit: () => watchProblems(false), psRun: async (s) => (await ps(s, { timeout: 30000 })).stdout });
    setTimeout(() => adviceTick(), 3 * 60 * 1000);
  });
  app.on('before-quit', () => { quitting = true; remote.stop(); memRunner.stop().catch(() => {}); if (crashWatcher) crashWatcher.stop(); gpuStressStop(); stressRunner.stop(); });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
}
