// Game awareness: Steam libraries, which game a crash belongs to, Proton
// logs, shader caches and "is a game running right now" for game mode.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { L } = require('./i18n');

const IS_WIN = process.platform === 'win32';

// ---------- Steam library parsing ----------

// libraryfolders.vdf: "path"  "D:\\SteamLibrary"
function parseLibraryFolders(text) {
  return [...text.matchAll(/"path"\s+"([^"]+)"/g)].map((m) => m[1].replace(/\\\\/g, '\\'));
}

// appmanifest_<id>.acf: "appid" "123", "name" "Game", "installdir" "Game"
function parseAppManifest(text) {
  const get = (k) => (text.match(new RegExp(`"${k}"\\s+"([^"]*)"`)) || [])[1] || '';
  const appid = get('appid');
  return appid ? { appid, name: get('name'), installdir: get('installdir') } : null;
}

function steamRoots(home = os.homedir()) {
  if (IS_WIN) {
    const pf = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    return [path.join(pf, 'Steam')];
  }
  return [
    path.join(home, '.local', 'share', 'Steam'),
    path.join(home, '.steam', 'steam'),
    path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
  ];
}

function readSafe(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }

// Returns { libraries: [path], games: [{appid, name, dir}] }
function steamLibrary(roots = steamRoots()) {
  const libs = new Set();
  for (const r of roots) {
    const vdf = readSafe(path.join(r, 'steamapps', 'libraryfolders.vdf'));
    if (vdf || fs.existsSync(path.join(r, 'steamapps'))) libs.add(fs.existsSync(r) ? fs.realpathSync(r) : r);
    for (const p of parseLibraryFolders(vdf)) libs.add(p);
  }
  const games = [];
  const seen = new Set();
  for (const lib of libs) {
    let files = [];
    try { files = fs.readdirSync(path.join(lib, 'steamapps')).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch {}
    for (const f of files) {
      const m = parseAppManifest(readSafe(path.join(lib, 'steamapps', f)));
      if (!m || seen.has(m.appid)) continue;
      // Skip Proton, runtimes and redistributables.
      if (/^(Proton|Steam Linux Runtime|Steamworks Common|SteamVR)/i.test(m.name)) continue;
      seen.add(m.appid);
      games.push({ appid: m.appid, name: m.name, dir: path.join(lib, 'steamapps', 'common', m.installdir), lib });
    }
  }
  return { libraries: [...libs], games };
}

// Other launchers' default folders (game files live under these).
const OTHER_GAME_DIRS = /[\\/](Epic Games|Ubisoft Game Launcher[\\/]games|GOG Galaxy[\\/]Games|GOG Games|Riot Games|EA Games|Battle\.net|Heroic|Games[\\/]Heroic|Lutris|Games)[\\/]/i;

// Which game (if any) does this executable path belong to?
function gameForPath(p, games) {
  if (!p) return null;
  const norm = p.replace(/\\/g, '/').toLowerCase();
  for (const g of games) {
    const d = g.dir.replace(/\\/g, '/').toLowerCase();
    if (norm.startsWith(d + '/') || norm === d) return g;
  }
  if (/steamapps\/common\/proton|steam-runtime|steamlinuxruntime/i.test(norm)) return { appid: null, name: L('A Proton game', 'Et Proton-spill'), proton: true };
  const m = p.replace(/\\/g, '/').match(/steamapps\/common\/([^/]+)/i);
  if (m) return { appid: null, name: m[1] };
  if (OTHER_GAME_DIRS.test(p)) {
    const parts = p.split(/[\\/]/);
    const i = parts.findIndex((x) => /^(Epic Games|games|Games|GOG Games|Riot Games|EA Games|Heroic|Lutris)$/i.test(x));
    return { appid: null, name: parts[i + 1] || path.basename(p) };
  }
  return null;
}

// amdgpu prints the process that owned the GPU job when it hangs or faults.
function processFromGpuMessage(msg) {
  const m = msg.match(/[Pp]rocess(?: information:)?\s+(?:process\s+)?(\S+?)\s+pid\s+(\d+)/);
  return m ? { name: m[1], pid: Number(m[2]) } : null;
}

// ---------- game crashes ----------

// events: raw platform events (see windows/linux getEvents). sessions: game
// sessions recorded by game mode, used to catch system crashes mid-game.
function collectGameCrashes(events, games, sessions = []) {
  const byGame = new Map();
  const add = (game, e, kind, detail) => {
    const key = game.appid || game.name;
    if (!byGame.has(key)) byGame.set(key, { appid: game.appid, name: game.name, crashes: [], proton: !!game.proton });
    byGame.get(key).crashes.push({ time: e.time, kind, detail });
  };
  for (const e of events) {
    const p = e.props || [];
    if (e.source === 'Application Error' && Number(e.id) === 1000) {
      const g = gameForPath(p[10], games) || gameForPath(p[0], games.filter((x) => p[0] && x.dir.toLowerCase().includes(p[0].replace(/\.exe$/i, '').toLowerCase())));
      if (g) add(g, e, 'crash', p[3] ? L.t("crashed in {0}", "krasjet i {0}", [p[3]]) : L('crashed', 'krasjet'));
    } else if (e.source === 'Application Hang' && Number(e.id) === 1002) {
      const g = gameForPath(p[8] || p[0], games);
      if (g) add(g, e, 'hang', L('stopped responding', 'sluttet å svare'));
    } else if (e.log === 'coredump') {
      const g = gameForPath(e.exe || p[0], games);
      if (g) add(g, e, 'crash', e.message);
    } else if (/amdgpu/.test(e.message || '')) {
      const proc = processFromGpuMessage(e.message);
      if (proc && !/^(Xwayland|kwin|gnome-shell|plasmashell|firefox|chrome|steamwebhelper)/i.test(proc.name)) {
        const g = games.find((x) => x.name.toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(proc.name.toLowerCase().replace(/\.e(xe)?$/, '').replace(/[^a-z0-9]/g, '').slice(0, 8)));
        add(g || { appid: null, name: proc.name }, e, 'gpu', L('GPU hang or fault while running', 'GPU-heng eller -feil mens spillet kjørte'));
      }
    }
  }
  // System-level crashes (blue screen, sudden restart, GPU reset) inside a recorded game session.
  for (const e of events) {
    const sys = (e.source === 'Microsoft-Windows-Kernel-Power' && Number(e.id) === 41) || e.source === 'Microsoft-Windows-WER-SystemErrorReporting' || /GPU reset|ring \S+ timeout/.test(e.message || '');
    if (!sys) continue;
    const s = sessions.find((x) => e.time >= x.start && e.time <= (x.end || new Date().toISOString()));
    if (s) add({ appid: s.appid, name: s.name }, e, 'system', L('system crash while playing', 'systemkrasj mens du spilte'));
  }
  return [...byGame.values()].map((g) => {
    const uniq = [];
    for (const c of g.crashes.sort((a, b) => (a.time < b.time ? 1 : -1))) if (!uniq.find((u) => u.time === c.time && u.kind === c.kind)) uniq.push(c);
    return { ...g, crashes: uniq, count: uniq.length, last: uniq[0] && uniq[0].time };
  }).sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1));
}

// Proton writes ~/steam-<appid>.log when PROTON_LOG=1 is set for a game.
function protonLogs(home = os.homedir(), games = []) {
  if (IS_WIN) return [];
  let files = [];
  try { files = fs.readdirSync(home).filter((f) => /^steam-\d+\.log$/.test(f)); } catch {}
  return files.map((f) => {
    const p = path.join(home, f);
    const appid = f.match(/\d+/)[0];
    const st = fs.statSync(p);
    const text = readTail(p, 400 * 1024);
    const errLines = text.split('\n').filter((l) => /^[\da-f]+:err:|err:|Unhandled exception|wine: Unhandled|fixme:dbghelp/i.test(l) && !/fixme:/.test(l));
    const game = games.find((g) => g.appid === appid);
    return {
      appid, name: game ? game.name : `App ${appid}`, file: p, modified: st.mtime.toISOString(), sizeKB: Math.round(st.size / 1024),
      errors: errLines.length, sample: errLines.slice(-6).join('\n'), unhandled: /Unhandled exception|wine: Unhandled/i.test(text),
    };
  }).sort((a, b) => (a.modified < b.modified ? 1 : -1));
}

function readTail(p, bytes) {
  try {
    const fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

// ---------- shader caches ----------

function dirSize(dir, limit = 200000) {
  let total = 0;
  let count = 0;
  const stack = [dir];
  while (stack.length && count < limit) {
    const d = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else { try { total += fs.statSync(p).size; count++; } catch {} }
    }
  }
  return total;
}

function shaderCacheLocations(home = os.homedir(), env = process.env, steam = null) {
  const locs = [];
  const add = (id, label, dir, note) => { if (fs.existsSync(dir)) locs.push({ id, label, dir, note }); };
  if (IS_WIN) {
    const la = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    add('amd-dx', 'AMD DirectX cache', path.join(la, 'AMD', 'DxCache'));
    add('amd-dxc', 'AMD DirectX 12 cache', path.join(la, 'AMD', 'DxcCache'));
    add('amd-vk', 'AMD Vulkan cache', path.join(la, 'AMD', 'VkCache'));
    add('amd-gl', 'AMD OpenGL cache', path.join(la, 'AMD', 'GLCache'));
    add('d3d', 'Windows DirectX shader cache', path.join(la, 'D3DSCache'));
    add('nv-dx', 'NVIDIA DirectX cache', path.join(la, 'NVIDIA', 'DXCache'));
    add('nv-gl', 'NVIDIA OpenGL cache', path.join(la, 'NVIDIA', 'GLCache'));
  } else {
    const cache = env.XDG_CACHE_HOME || path.join(home, '.cache');
    add('mesa', 'Mesa shader cache', path.join(cache, 'mesa_shader_cache'));
    add('mesa-db', 'Mesa shader cache (database)', path.join(cache, 'mesa_shader_cache_db'));
    add('radv', 'RADV built-in shaders', path.join(cache, 'radv_builtin_shaders'));
    add('nv-gl', 'NVIDIA shader cache', path.join(cache, 'nvidia', 'GLCache'));
    add('dxvk', 'DXVK state cache (global)', path.join(cache, 'dxvk'));
  }
  const s = steam || steamLibrary();
  for (const lib of s.libraries) {
    const sc = path.join(lib, 'steamapps', 'shadercache');
    let ids = [];
    try { ids = fs.readdirSync(sc).filter((x) => /^\d+$/.test(x)); } catch {}
    for (const id of ids) {
      const g = s.games.find((x) => x.appid === id);
      add('steam:' + id, `Steam: ${g ? g.name : 'App ' + id}`, path.join(sc, id), 'steam');
    }
  }
  return locs;
}

function listShaderCaches(opts = {}) {
  return shaderCacheLocations(opts.home, opts.env, opts.steam).map((l) => ({ ...l, bytes: dirSize(l.dir) }));
}

// Deletes the contents of the chosen cache folders (never the folder itself).
function clearShaderCaches(ids, opts = {}) {
  const locs = shaderCacheLocations(opts.home, opts.env, opts.steam);
  let freed = 0;
  const done = [];
  for (const id of ids) {
    const l = locs.find((x) => x.id === id);
    if (!l) continue;
    const before = dirSize(l.dir);
    let ents = [];
    try { ents = fs.readdirSync(l.dir); } catch {}
    for (const e of ents) { try { fs.rmSync(path.join(l.dir, e), { recursive: true, force: true }); } catch {} }
    const after = dirSize(l.dir);
    freed += Math.max(0, before - after);
    done.push({ id, label: l.label, freed: Math.max(0, before - after), leftover: after });
  }
  return { freed, done };
}

// ---------- running game detection (game mode) ----------

// Linux: scan /proc. Steam starts games through "reaper SteamLaunch AppId=N".
// Installers Steam runs before a game starts (and that can hang): they must
// not count as "playing".
const NOT_A_GAME = /_CommonRedist|Steamworks Shared|iscriptevaluator|vcredist|vc_redist|dxsetup|directx|dotnet|UE4PrereqSetup|UEPrereqSetup|EasyAntiCheat_EOS_Setup|steamerrorreporter|steamwebhelper/i;
const norm = (p) => String(p).replace(/\\/g, '/').replace(/^[A-Z]:/i, '').toLowerCase();

function runningGameLinux(procRoot = '/proc', games = []) {
  let pids = [];
  try { pids = fs.readdirSync(procRoot).filter((x) => /^\d+$/.test(x)); } catch { return null; }
  const cmds = [];
  for (const pid of pids) {
    const cmd = readSafe(path.join(procRoot, pid, 'cmdline')).replace(/\0/g, ' ').trim();
    if (cmd) cmds.push(cmd);
  }
  // A real game process: runs from steamapps/common (the Windows path under
  // Proton looks like Z:\home\…\steamapps\common\Game\game.exe) and is not a
  // Proton/runtime tool or an installer.
  const gameProcs = cmds.filter((c) => /steamapps[\\/]common[\\/]/i.test(c) && !NOT_A_GAME.test(c) &&
    !/steamapps[\\/]common[\\/](Proton[^\\/]*|SteamLinuxRuntime[^\\/]*|Steam Linux Runtime[^\\/]*)[\\/][^ ]*(proton|_v2-entry-point|pressure-vessel|wineserver|reaper)\b/i.test(c.split(' ')[0]));
  for (const cmd of cmds) {
    const m = cmd.match(/SteamLaunch AppId=(\d+)/);
    if (!m || m[1] === '0') continue;
    const g = games.find((x) => x.appid === m[1]);
    const dir = g ? norm(g.dir) : null;
    const real = dir ? gameProcs.some((c) => norm(c).includes(dir.split('/steamapps/common/')[1] ? 'steamapps/common/' + dir.split('/steamapps/common/')[1] : dir)) : gameProcs.length > 0;
    if (real) return { appid: m[1], name: g ? g.name : `App ${m[1]}` };
  }
  for (const c of gameProcs) {
    const g = gameForPath(c.split(' ').find((a) => /steamapps[\\/]common[\\/]/i.test(a)) || '', games);
    if (g && !g.proton) return { appid: g.appid, name: g.name };
  }
  for (const c of cmds) if (/(^|\/)(gamescope|lutris-wrapper|legendary|heroic-gogdl)\b/.test(c.split(' ')[0] || '')) return { appid: null, name: L('A game', 'Et spill') };
  return null;
}

// Windows: process paths come from PowerShell (see windows.js).
function runningGameFromPaths(paths, games) {
  for (const p of paths) {
    if (NOT_A_GAME.test(p)) continue;
    const g = gameForPath(p, games);
    if (g) return { appid: g.appid, name: g.name };
  }
  return null;
}

module.exports = {
  parseLibraryFolders, parseAppManifest, steamLibrary, gameForPath, processFromGpuMessage,
  collectGameCrashes, protonLogs, listShaderCaches, clearShaderCaches, shaderCacheLocations,
  runningGameLinux, runningGameFromPaths, dirSize,
};
