const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const games = require('../src/core/games');
const knowledge = require('../src/core/knowledge');
const wear = require('../src/core/wear');
const ai = require('../src/core/ai');
const { attachRollbacks } = require('../src/core/insights');
const { parseSmartJson, parseBootList } = require('../src/core/linux');
const i18n = require('../src/core/i18n');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fw-test-'));

function fakeSteam(home) {
  const root = path.join(home, '.local', 'share', 'Steam');
  const lib2 = path.join(home, 'Games', 'SteamLibrary');
  for (const [lib, id, name, dir] of [[root, '1091500', 'Cyberpunk 2077', 'Cyberpunk 2077'], [lib2, '1245620', 'ELDEN RING', 'ELDEN RING'], [root, '2805730', 'Proton 9.0', 'Proton 9.0']]) {
    fs.mkdirSync(path.join(lib, 'steamapps', 'common', dir), { recursive: true });
    fs.writeFileSync(path.join(lib, 'steamapps', `appmanifest_${id}.acf`), `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${dir}"\n}\n`);
  }
  fs.writeFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${root}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${lib2}"\n\t}\n}\n`);
  return { root, lib2 };
}

test('Steam library: libraries, manifests, Proton skipped', () => {
  const home = tmp();
  fakeSteam(home);
  const lib = games.steamLibrary([path.join(home, '.local', 'share', 'Steam')]);
  assert.equal(lib.libraries.length, 2);
  assert.deepEqual(lib.games.map((g) => g.name).sort(), ['Cyberpunk 2077', 'ELDEN RING']);
});

test('game matching by path and GPU message', () => {
  const g = [{ appid: '1', name: 'Cyberpunk 2077', dir: 'D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077' }];
  assert.equal(games.gameForPath('D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077\\bin\\x64\\Cyberpunk2077.exe', g).appid, '1');
  assert.equal(games.gameForPath('C:\\Program Files\\Epic Games\\Fortnite\\FortniteGame\\Binaries\\Win64\\x.exe', g).name, 'Fortnite');
  assert.equal(games.gameForPath('C:\\Windows\\explorer.exe', g), null);
  assert.ok(games.gameForPath('/home/x/.local/share/Steam/steamapps/common/Proton 9.0/files/bin/wine64-preloader', []).proton);
  assert.deepEqual(games.processFromGpuMessage('amdgpu: ring gfx timeout Process information: process Cyberpunk2077.e pid 4242 thread Cyberpunk2077.e pid 4242'), { name: 'Cyberpunk2077.e', pid: 4242 });
  assert.equal(games.processFromGpuMessage('nothing here'), null);
});

test('game crash collection (Windows event, coredump, GPU, mid-session BSOD)', () => {
  const lib = [
    { appid: '1091500', name: 'Cyberpunk 2077', dir: 'D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077' },
    { appid: '1245620', name: 'ELDEN RING', dir: '/home/u/.local/share/Steam/steamapps/common/ELDEN RING' },
  ];
  const props = Array(14).fill('');
  props[0] = 'Cyberpunk2077.exe'; props[3] = 'amdxx64.dll'; props[10] = 'D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077\\bin\\x64\\Cyberpunk2077.exe';
  const ev = [
    { time: '2026-12-01T20:00:00Z', source: 'Application Error', id: 1000, props },
    { time: '2026-12-01T21:00:00Z', log: 'coredump', exe: '/home/u/.local/share/Steam/steamapps/common/ELDEN RING/Game/eldenring.exe', message: 'crashed', props: [] },
    { time: '2026-12-01T22:00:00Z', source: 'kernel', message: 'amdgpu: ring gfx timeout Process information: process Cyberpunk2077.e pid 1 thread x pid 1', props: [] },
    { time: '2026-12-02T10:30:00Z', source: 'Microsoft-Windows-Kernel-Power', id: 41, props: ['0'] },
  ];
  const sessions = [{ appid: '1245620', name: 'ELDEN RING', start: '2026-12-02T10:00:00Z', end: '2026-12-02T11:00:00Z' }];
  const r = games.collectGameCrashes(ev, lib, sessions);
  const cp = r.find((x) => x.appid === '1091500');
  assert.equal(cp.count, 2);
  assert.match(cp.crashes.find((c) => c.kind === 'crash').detail, /amdxx64/);
  const er = r.find((x) => x.appid === '1245620');
  assert.equal(er.count, 2);
  assert.ok(er.crashes.some((c) => c.kind === 'system'));
});

test('Proton logs and shader caches on a fake home', { skip: process.platform === 'win32' && 'Linux paths only' }, () => {
  const home = tmp();
  fakeSteam(home);
  fs.writeFileSync(path.join(home, 'steam-1091500.log'), 'ok line\n0124:err:vulkan:init failed\nwine: Unhandled page fault\n');
  const logs = games.protonLogs(home, [{ appid: '1091500', name: 'Cyberpunk 2077' }]);
  assert.equal(logs[0].name, 'Cyberpunk 2077');
  assert.equal(logs[0].unhandled, true);
  assert.ok(logs[0].errors >= 1);

  const mesa = path.join(home, '.cache', 'mesa_shader_cache', 'ab');
  fs.mkdirSync(mesa, { recursive: true });
  fs.writeFileSync(path.join(mesa, 'blob'), Buffer.alloc(50000));
  const sc = path.join(home, '.local', 'share', 'Steam', 'steamapps', 'shadercache', '1091500');
  fs.mkdirSync(sc, { recursive: true });
  fs.writeFileSync(path.join(sc, 'fozpipelinesv6'), Buffer.alloc(20000));
  const steam = games.steamLibrary([path.join(home, '.local', 'share', 'Steam')]);
  const list = games.listShaderCaches({ home, env: {}, steam });
  const ids = list.map((x) => x.id);
  assert.ok(ids.includes('mesa'));
  assert.ok(ids.includes('steam:1091500'));
  assert.equal(list.find((x) => x.id === 'mesa').bytes, 50000);
  assert.equal(list.find((x) => x.id === 'steam:1091500').label, 'Steam: Cyberpunk 2077');
  const r = games.clearShaderCaches(['mesa', 'steam:1091500', 'not-a-cache'], { home, env: {}, steam });
  assert.equal(r.freed, 70000);
  assert.ok(fs.existsSync(path.join(home, '.cache', 'mesa_shader_cache')), 'folder itself is kept');
  assert.equal(fs.readdirSync(path.join(home, '.cache', 'mesa_shader_cache')).length, 0);
});

test('running game detection from a fake /proc', () => {
  const proc = tmp();
  const mk = (pid, args) => { fs.mkdirSync(path.join(proc, String(pid))); fs.writeFileSync(path.join(proc, String(pid), 'cmdline'), args.join('\0')); };
  mk(1, ['/sbin/init']);
  mk(200, ['/usr/bin/firefox']);
  assert.equal(games.runningGameLinux(proc, []), null);
  mk(300, ['/home/u/.local/share/Steam/ubuntu12_32/reaper', 'SteamLaunch', 'AppId=1245620', '--', 'x']);
  assert.equal(games.runningGameLinux(proc, [{ appid: '1245620', name: 'ELDEN RING', dir: '/home/u/.local/share/Steam/steamapps/common/ELDEN RING' }]), null, 'launcher alone is not a game');
  mk(301, ['Z:\\home\\u\\.local\\share\\Steam\\steamapps\\common\\ELDEN RING\\Game\\eldenring.exe']);
  assert.deepEqual(games.runningGameLinux(proc, [{ appid: '1245620', name: 'ELDEN RING', dir: '/home/u/.local/share/Steam/steamapps/common/ELDEN RING' }]), { appid: '1245620', name: 'ELDEN RING' });
  assert.equal(games.runningGameFromPaths(['C:\\Windows\\explorer.exe', 'D:\\SteamLibrary\\steamapps\\common\\Hades\\Hades.exe'], []).name, 'Hades');
});

test('known issues attach to matching problems only', () => {
  i18n.setLang('en');
  knowledge.loadDb();
  const probs = [
    { rule: 'noise', count: 4, events: [{ source: 'Microsoft-Windows-DistributedCOM', id: 10016, props: [] }] },
    { rule: 'win.kp41', count: 2, events: [{ source: 'Microsoft-Windows-Kernel-Power', id: 41, props: ['0'] }] },
    { rule: 'win.whea', count: 1, events: [{ source: 'Microsoft-Windows-WHEA-Logger', id: 19, props: [] }] },
    { rule: 'win.appcrash', count: 1, events: [{ source: 'Application Error', id: 1000, props: [] }] },
  ];
  const r = knowledge.annotate(probs, 'windows');
  assert.ok(r[0].known.some((k) => k.id === 'win-dcom-10016'));
  assert.ok(r[1].known.some((k) => k.id === 'win-kp41-zero'));
  assert.ok(r[1].known.some((k) => k.id === 'any-expo'), 'kp41 + whea = 3 hardware crashes');
  assert.ok(!r[3].known, 'app crash has no known issue');
  const lx = knowledge.annotate([{ rule: 'lx.disk', count: 1, sample: 'nvme nvme0: controller is down; will reset' }], 'linux');
  assert.ok(lx[0].known.some((k) => k.id === 'lx-nvme-apst'));
  assert.ok(!knowledge.annotate([{ rule: 'lx.disk', count: 1, sample: 'ata1: error' }], 'linux')[0].known);
  i18n.setLang('nb');
  assert.match(knowledge.annotate([probs[0]], 'windows')[0].known[0].title, /ufarlig/);
  i18n.setLang('en');
});

test('remote known-issue DB replaces entries with the same id', () => {
  knowledge.loadDb({ version: 2, issues: [{ id: 'win-dcom-10016', platform: 'windows', match: { source: 'X' }, title: 'changed', text: 't' }] });
  const r = knowledge.annotate([{ rule: 'noise', count: 1, events: [{ source: 'Microsoft-Windows-DistributedCOM', id: 10016 }] }], 'windows');
  assert.ok(!r[0].known || !r[0].known.some((k) => k.id === 'win-dcom-10016'));
  knowledge.loadDb();
});

test('pattern detection', () => {
  i18n.setLang('en');
  const base = Date.parse('2026-12-01T20:00:00Z');
  const at = (min) => new Date(base + min * 60e3).toISOString();
  const crashes = [0, 60, 120, 180].map((m) => ({ time: at(m), severity: 'high', title: 'GPU hung', rule: 'lx.gpuhang' }));
  const sessions = [{ name: 'ELDEN RING', start: at(-10), end: at(200) }];
  const wakes = [at(-3), at(57), at(117)];
  const temps = crashes.map((c) => ({ t: Date.parse(c.time) - 60e3, max: 94 }));
  const p = knowledge.detectPatterns({ crashes, sessions, wakes, temps });
  const ids = p.map((x) => x.id);
  assert.ok(ids.includes('games'));
  assert.match(p.find((x) => x.id === 'games').text, /ELDEN RING/);
  assert.ok(ids.includes('wake'));
  assert.ok(ids.includes('heat'));
  const mod = knowledge.detectPatterns({ crashes: [
    { time: at(0), severity: 'medium', title: 'a crashed', app: 'a.exe', module: 'overlay64.dll' },
    { time: at(500), severity: 'medium', title: 'b crashed', app: 'b.exe', module: 'overlay64.dll' },
  ] });
  assert.ok(mod.some((x) => x.id === 'module:overlay64.dll'));
  assert.equal(knowledge.detectPatterns({ crashes: [crashes[0]] }).length, 0, 'one crash is not a pattern');
});

test('disk wear history and projection', () => {
  const day = 864e5;
  let h = {};
  const t0 = Date.parse('2026-01-01');
  for (let i = 0; i <= 6; i++) h = wear.addReading(h, [{ id: 'S1', wearPct: 10 + i * 2, mediaErrors: 0 }], t0 + i * 30 * day);
  h = wear.addReading(h, [{ id: 'S1', wearPct: 22, mediaErrors: 0 }], t0 + 180 * day + 3600e3);
  assert.equal(h.S1.length, 7, 'same-day readings replace each other');
  const p = wear.project(h.S1, t0 + 180 * day);
  assert.ok(Math.abs(p.perYear - 24.3) < 0.5, 'about 2 % per 30 days');
  assert.ok(p.yearsLeft > 3 && p.yearsLeft < 3.4);
  assert.ok(wear.project([{ t: 0, wearPct: 1 }, { t: 2 * day, wearPct: 1 }]).tooEarly);
  const a = wear.assess({ ok: false, mediaErrors: 3, wearPct: 95 }, []);
  assert.equal(a.warnings.length, 3);
});

test('SMART JSON (NVMe + SATA) and boot list parsing', () => {
  const nvme = { device: { name: '/dev/nvme0n1' }, model_name: 'Samsung SSD 990 PRO 2TB', serial_number: 'S6X', smart_status: { passed: true }, nvme_smart_health_information_log: { percentage_used: 3, data_units_written: 75000000, media_errors: 0 }, temperature: { current: 41 }, power_on_time: { hours: 2210 }, user_capacity: { bytes: 2000398934016 } };
  const sata = { device: { name: '/dev/sda' }, model_name: 'CT1000MX500', serial_number: 'X1', smart_status: { passed: true }, rotation_rate: 0, ata_smart_attributes: { table: [{ id: 202, value: 97 }, { id: 241, raw: { value: 2e10 } }, { id: 5, raw: { value: 0 } }] } };
  const r = parseSmartJson(JSON.stringify(nvme) + '\n@@FW@@\n' + JSON.stringify(sata) + '\n@@FW@@\n');
  assert.equal(r.length, 2);
  assert.equal(r[0].wearPct, 3);
  assert.equal(r[0].writtenTB, 38.4);
  assert.equal(r[1].wearPct, 3);
  assert.equal(r[1].writtenTB, 10.2);
  const boots = parseBootList('IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY\n -1 0a1b2c Mon 2026-11-30 08:00:01 CET Mon 2026-11-30 23:00:00 CET\n  0 3d4e5f Tue 2026-12-01 07:59:00 CET Tue 2026-12-01 23:10:00 CET\n');
  assert.equal(boots.length, 2);
});

test('auto-rollback suggestion picks the restore point just before the change', () => {
  const s = [{ crash: 'GPU hung', changes: [{ time: '2026-12-01T10:05:00Z', title: 'mesa' }] }];
  const actions = [
    { type: 'restore', id: '200', time: '2026-11-20T10:00:00Z' },
    { type: 'restore', id: '214', time: '2026-12-01T10:00:00Z' },
    { type: 'restore', id: '215', time: '2026-12-01T12:00:00Z' },
    { type: 'restore', time: '2026-12-01T10:01:00Z' },
  ];
  assert.equal(attachRollbacks(s, actions)[0].rollback.id, '214');
  assert.ok(!attachRollbacks(s, [{ type: 'restore', id: '1', time: '2026-11-01T00:00:00Z' }])[0].rollback, 'too old');
});

test('Ask Claude: request shape, answer, errors', async () => {
  let sent;
  const fetchImpl = async (url, opts) => { sent = { url, opts }; return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'claude-sonnet-5-5', content: [{ type: 'text', text: '## Likely cause\n- GPU driver' }], usage: { input_tokens: 100, output_tokens: 50 } }) }; };
  i18n.setLang('nb');
  const r = await ai.askClaude({ apiKey: 'sk-test', report: 'x'.repeat(30000), question: 'hvorfor?', fetchImpl });
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.opts.headers['x-api-key'], 'sk-test');
  const body = JSON.parse(sent.opts.body);
  assert.equal(body.model, ai.DEFAULT_MODEL);
  assert.match(body.system, /Norwegian/);
  assert.ok(body.messages[0].content.length < 25000, 'report is capped');
  assert.equal(r.tokens, 150);
  assert.match(r.answer, /GPU driver/);
  i18n.setLang('en');
  await assert.rejects(ai.askClaude({ apiKey: '', report: 'x', fetchImpl }), /API key/);
  await assert.rejects(ai.askClaude({ apiKey: 'bad', report: 'x', fetchImpl: async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"invalid x-api-key"}}' }) }), /not accepted/);
});
