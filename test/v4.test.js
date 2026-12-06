const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const backup = require('../src/core/backup');
const statesnap = require('../src/core/statesnap');
const security = require('../src/core/security');
const perf = require('../src/core/perf');
const storage = require('../src/core/storage');
const network = require('../src/core/network');
const hardware = require('../src/core/hardware');
const plugins = require('../src/core/plugins');
const remote = require('../src/core/remote');
const push = require('../src/core/push');
const rules = require('../src/core/rules');
const knowledge = require('../src/core/knowledge');
const i18n = require('../src/core/i18n');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fw4-'));
const write = (p, data) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- backup ----------

test('backup: versions, hard links for unchanged files, excludes, pruning, restore', async () => {
  const src = tmp(), dst = tmp();
  write(path.join(src, 'a.txt'), 'hello');
  write(path.join(src, 'sub', 'b.bin'), Buffer.alloc(10000, 1));
  write(path.join(src, 'node_modules', 'x.js'), 'skip me');
  write(path.join(src, 'tmp.tmp'), 'skip');
  const setDir = path.join(dst, 'Docs');
  const r1 = await backup.runBackup({ setDir, sources: [{ label: 'Docs', path: src }], keep: 2 });
  assert.equal(r1.files, 2);
  assert.equal(r1.copied, 2);
  assert.ok(!fs.existsSync(path.join(r1.dir, 'Docs', 'node_modules')));
  await sleep(1100);
  write(path.join(src, 'a.txt'), 'hello world');
  const r2 = await backup.runBackup({ setDir, sources: [{ label: 'Docs', path: src }], keep: 2 });
  assert.equal(r2.linked, 1, 'unchanged file is linked');
  assert.equal(r2.copied, 1, 'changed file is copied');
  assert.equal(fs.statSync(path.join(r1.dir, 'Docs', 'sub', 'b.bin')).ino, fs.statSync(path.join(r2.dir, 'Docs', 'sub', 'b.bin')).ino);
  assert.equal(fs.readFileSync(path.join(r1.dir, 'Docs', 'a.txt'), 'utf8'), 'hello', 'old version kept');
  assert.equal(fs.readFileSync(path.join(r2.dir, 'Docs', 'a.txt'), 'utf8'), 'hello world');
  await sleep(1100);
  await backup.runBackup({ setDir, sources: [{ label: 'Docs', path: src }], keep: 2 });
  const snaps = await backup.listSnapshots(setDir);
  assert.equal(snaps.length, 2, 'only `keep` versions remain');
  assert.ok(snaps.every((s) => s.complete));
  const restoreRoot = tmp();
  const out = await backup.restoreTo(snaps[1].dir, null, restoreRoot);
  assert.equal(fs.readFileSync(path.join(out, 'Docs', 'a.txt'), 'utf8'), 'hello world');
  await assert.rejects(backup.restoreTo(snaps[1].dir, null, restoreRoot), 'never overwrites');
});

test('game saves: Proton prefix and Steam Cloud folders', { skip: process.platform === 'win32' && 'Linux paths only' }, async () => {
  const home = tmp();
  const lib = path.join(home, '.local', 'share', 'Steam');
  const pfx = path.join(lib, 'steamapps', 'compatdata', '1245620', 'pfx', 'drive_c', 'users', 'steamuser');
  write(path.join(pfx, 'AppData', 'Roaming', 'EldenRing', '7656119', 'ER0000.sl2'), Buffer.alloc(3000));
  write(path.join(pfx, 'AppData', 'Roaming', 'Microsoft', 'junk'), 'x');
  write(path.join(lib, 'userdata', '12345', '1245620', 'remote', 'cloud.dat'), 'x');
  const res = await backup.findSaves([{ appid: '1245620', name: 'ELDEN RING', dir: path.join(lib, 'steamapps', 'common', 'ELDEN RING'), lib }], { home, steamRoots: [lib] });
  assert.equal(res.length, 1);
  assert.equal(res[0].paths.length, 2);
  assert.ok(res[0].paths.some((p) => p.endsWith('EldenRing')));
  assert.ok(!res[0].paths.some((p) => p.includes('Microsoft')));
  assert.ok(res[0].bytes >= 3000);
});

test('config snapshots: compare pairs version changes', async () => {
  const base = tmp();
  write(path.join(base, '20261201-090000', 'packages-all.txt'), 'mesa 1:25.2-1\nhtop 3.3-1\nold-pkg 1.0\n');
  write(path.join(base, '20261202-090000', 'packages-all.txt'), 'mesa 1:25.3-1\nhtop 3.3-1\nlact 0.8\n');
  write(path.join(base, '20261201-090000', 'etc_etc_fstab.txt'), 'UUID=a / btrfs defaults 0 0\n');
  write(path.join(base, '20261202-090000', 'etc_etc_fstab.txt'), 'UUID=a / btrfs defaults,noatime 0 0\n');
  write(path.join(base, '20261202-090000', '_meta.json'), '{"created":"2026-12-02T09:00:00Z","reason":"daily"}');
  i18n.setLang('en');
  const d = await statesnap.compare(base, '20261201-090000', '20261202-090000');
  const pk = d.find((x) => x.file === 'packages-all.txt');
  assert.deepEqual(pk.changed, [{ name: 'mesa', from: '1:25.2-1', to: '1:25.3-1' }]);
  assert.deepEqual(pk.added, ['lact 0.8']);
  assert.deepEqual(pk.removed, ['old-pkg 1.0']);
  assert.equal(d.find((x) => x.file.includes('fstab')).added.length, 1);
  const list = await statesnap.listSnapshots(base);
  assert.equal(list[0].id, '20261202-090000');
});

// ---------- security ----------

test('security: ss parsing, exe extraction, suspicious startup on Linux', { skip: process.platform === 'win32' && 'Linux paths only' }, async () => {
  const ports = security.parseSs('tcp LISTEN 0 4096 0.0.0.0:1716 0.0.0.0:* users:(("kdeconnectd",pid=12,fd=3))\nudp UNCONN 0 0 [::1]:323 [::]:*\ntcp LISTEN 0 128 [fe80::1%eth0]:22 [::]:*');
  assert.deepEqual(ports[0], { proto: 'tcp', addr: '0.0.0.0', port: 1716, process: 'kdeconnectd' });
  assert.equal(ports[1].addr, '::1');
  assert.equal(ports[2].addr, 'fe80::1');
  assert.equal(security.exeFromCommand('"C:\\Program Files\\App\\app.exe" --tray'), 'C:\\Program Files\\App\\app.exe');
  assert.equal(security.exeFromCommand('C:\\Users\\x\\AppData\\Local\\Discord\\Update.exe --processStart Discord.exe'), 'C:\\Users\\x\\AppData\\Local\\Discord\\Update.exe');
  i18n.setLang('en');
  const f = await security.startupFindings([
    { name: 'evil', detail: '/tmp/.x/miner --quiet' },
    { name: 'dl', detail: 'sh -c "curl http://x | sh"' },
    { name: 'ok', detail: '/usr/bin/true' },
  ]);
  assert.ok(f[0].suspicious);
  assert.ok(f[1].reasons.some((r) => /downloads/.test(r)));
  assert.ok(!f[2].suspicious);
});

// ---------- performance ----------

test('performance: hogs, leaks, frame logs, trends, /proc parsing', () => {
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  const samples = [];
  for (let i = 0; i < 40; i++) samples.push({ t: t0 + i * 600e3, procs: [{ name: 'baloo', pid: 5, cpu: i % 2 ? 40 : 0, rssMB: 200 }, { name: 'plasmashell', pid: 9, cpu: 1, rssMB: 400 + i * 30 }, { name: 'firefox', pid: 7, cpu: 3, rssMB: 2000 + (i % 3) * 300 }] });
  const hg = perf.hogs(samples);
  assert.equal(hg[0].name, 'baloo');
  assert.equal(hg[0].avgCpu, 20);
  const lk = perf.leaks(samples);
  assert.equal(lk.length, 1);
  assert.equal(lk[0].name, 'plasmashell');
  assert.ok(lk[0].perHourMB > 150 && lk[0].perHourMB < 200);

  const mango = 'os,cpu,gpu,ram,kernel,driver,cpuscheduler\nCachyOS,Ryzen,7900XTX,64,6.17,Mesa,none\nfps,frametime,cpu_load,gpu_load\n' + Array.from({ length: 1000 }, (_, i) => `60,${i % 100 === 0 ? 50 : 16.6},20,90`).join('\n');
  const pm = perf.parseFrameCsv(mango);
  assert.equal(pm.frametimes.length, 1000);
  const st = perf.frameStats(pm.frametimes);
  assert.equal(st.stutters, 10);
  assert.ok(st.avgFps >= 55 && st.avgFps <= 60);
  const present = 'Application,ProcessID,MsBetweenPresents\n' + Array.from({ length: 200 }, () => 'eldenring.exe,1,8.33').join('\n');
  const pp = perf.parseFrameCsv(present);
  assert.equal(pp.app, 'eldenring.exe');
  assert.equal(perf.frameStats(pp.frametimes).avgFps, 120);
  assert.equal(perf.parseFrameCsv('a,b\n1,2'), null);

  const tr = perf.benchTrend([{ s: 100 }, { s: 102 }, { s: 98 }, { s: 101 }, { s: 85 }], 's');
  assert.equal(tr.drop, true);
  assert.equal(perf.benchTrend([{ s: 1 }, { s: 2 }], 's'), null);

  const proc = tmp();
  write(path.join(proc, '42', 'stat'), '42 (Web Content (x)) S 1 2 3 4 5 6 7 8 9 10 150 50 0 0 20 0 1 0 100 1000000 2560 0');
  const p = perf.readProcLinux(proc);
  assert.equal(p[0].name, 'Web Content (x)');
  assert.equal(p[0].ticks, 200);
  assert.equal(p[0].rss, 2560 * 4096);
});

// ---------- storage ----------

test('storage: space tree, duplicates (not hard links), btrfs parsing', async () => {
  const root = tmp();
  write(path.join(root, 'big', 'a.bin'), Buffer.alloc(300000, 1));
  write(path.join(root, 'big', 'copy.bin'), Buffer.alloc(300000, 1));
  write(path.join(root, 'other', 'diff.bin'), Buffer.alloc(300000, 2));
  write(path.join(root, 'small.txt'), 'x');
  fs.linkSync(path.join(root, 'big', 'a.bin'), path.join(root, 'other', 'hardlink.bin'));
  const a = await storage.analyze(root, { depth: 2 });
  assert.equal(a.tree.children[0].name, 'big');
  const d = await storage.duplicates(root, { minBytes: 1000 });
  assert.equal(d.length, 1, 'one group');
  assert.equal(d[0].files.length, 2, 'hard link to the same file is not counted');
  assert.equal(d[0].wasted, 300000);
  const ds = storage.parseDeviceStats('[/dev/nvme0n1p2].write_io_errs    0\n[/dev/nvme0n1p2].corruption_errs  3\n');
  assert.equal(ds['/dev/nvme0n1p2'].corruption_errs, 3);
  const sc = storage.parseScrubStatus('UUID: x\nScrub started:    Sun Nov 30 03:00:01 2026\nStatus:           finished\nError summary:    no errors found\n');
  assert.deepEqual([sc.status, sc.errors], ['finished', 0]);
  assert.ok(storage.parseScrubStatus('UUID: x\n\tno stats available').never);
});

// ---------- network ----------

test('network: outages, verdicts, speed test with a fake server', async () => {
  const t0 = 0;
  const s = [];
  for (let i = 0; i < 20; i++) s.push({ t: t0 + i * 30000, ms: i >= 5 && i < 8 ? null : 10, lost: i >= 5 && i < 8 ? 2 : 0, of: 2 });
  s[15] = { t: t0 + 15 * 30000, ms: 300, lost: 0, of: 2 };
  const r = network.summarize(s);
  assert.equal(r.outages.length, 1);
  assert.equal(r.outages[0].minutes, 2);
  assert.equal(r.spikes, 1);
  assert.equal(r.median, 10);
  i18n.setLang('en');
  assert.equal(network.speedVerdict({ downMbps: 300, upMbps: 480 }, { down: 500, up: 500 }).low, true);
  assert.equal(network.speedVerdict({ downMbps: 480, upMbps: 480 }, { down: 500, up: 500 }).low, false);
  const calls = [];
  const fakeFetch = async (url, opts = {}) => {
    calls.push([opts.method || 'GET', url]);
    const n = Number((url.match(/bytes=(\d+)/) || [])[1] || 0);
    await sleep(n ? 50 : 1);
    return { arrayBuffer: async () => new ArrayBuffer(n), text: async () => 'ok' };
  };
  const res = await network.speedTest(fakeFetch, { streams: 2, downBytes: 1e6, upBytes: 5e5 });
  assert.ok(res.downMbps > 0 && res.upMbps > 0);
  assert.equal(calls.filter((c) => c[0] === 'POST').length, 2);
  assert.ok(calls.every((c) => c[1].startsWith('https://speed.cloudflare.com/')));
});

// ---------- hardware ----------

test('hardware: hwmon, LibreHardwareMonitor, fan warnings, power, USB', () => {
  const base = tmp();
  write(path.join(base, 'hwmon0', 'name'), 'nct6799');
  write(path.join(base, 'hwmon0', 'fan1_input'), '1180');
  write(path.join(base, 'hwmon0', 'fan1_label'), 'CPU_FAN');
  write(path.join(base, 'hwmon0', 'fan2_input'), '0');
  write(path.join(base, 'hwmon0', 'fan2_label'), 'AIO_PUMP');
  write(path.join(base, 'hwmon1', 'name'), 'amdgpu');
  write(path.join(base, 'hwmon1', 'fan1_input'), '0');
  write(path.join(base, 'hwmon1', 'power1_average'), '355000000');
  write(path.join(base, 'hwmon1', 'temp1_input'), '82000');
  write(path.join(base, 'hwmon1', 'temp1_label'), 'edge');
  i18n.setLang('en');
  const hw = hardware.readHwmonLinux(base);
  assert.equal(hw.fans.length, 3);
  assert.ok(hw.fans.find((f) => f.name === 'Motherboard AIO_PUMP').pump);
  assert.equal(hw.power[0].watts, 355);
  assert.equal(hw.power[0].kind, 'gpu');
  const w = hardware.fanWarnings(hw, []);
  assert.ok(w.some((x) => /Pump/.test(x)), 'pump at 0 RPM');
  assert.ok(w.some((x) => /Graphics card fan1/.test(x)), 'GPU fan stopped while GPU is 82 °C');
  const cool = { fans: [{ name: 'amdgpu fan1', rpm: 0, gpu: true }], temps: [{ name: 'amdgpu edge', value: 40 }] };
  assert.equal(hardware.fanWarnings(cool, []).length, 0, 'zero-RPM at idle is fine');
  assert.equal(hardware.fanWarnings({ fans: [{ name: 'CHA_FAN1', rpm: 0 }], temps: [] }, [{ fans: { CHA_FAN1: 900 } }]).length, 1);
  const lhm = { Text: 'Sensor', Children: [{ Text: 'PC', Children: [{ Text: 'AMD Ryzen 9 9950X3D', Children: [{ Text: 'Powers', Children: [{ Text: 'Package', Value: '142,3 W', Type: 'Power' }] }, { Text: 'Temperatures', Children: [{ Text: 'Core (Tctl/Tdie)', Value: '71,5 °C', Type: 'Temperature' }] }] }, { Text: 'Nuvoton NCT6799D', Children: [{ Text: 'Fans', Children: [{ Text: 'Fan #1', Value: '1203 RPM', Type: 'Fan' }] }] }] }] };
  const lp = hardware.parseLhm(lhm);
  assert.equal(lp.power[0].watts, 142);
  assert.equal(lp.power[0].kind, 'cpu');
  assert.equal(lp.fans[0].rpm, 1203);
  assert.equal(lp.temps[0].value, 72);
  const ps = hardware.powerSummary({ power: [{ kind: 'gpu', watts: 355 }] }, [{ gpuW: 400, cpuW: 160 }], 1200);
  assert.equal(ps.peakW, 560);
  assert.match(ps.note, /55 %/);
  const usb = hardware.parseUsbJournal([
    { time: '2026-12-01T10:00:00Z', message: 'usb 3-2: Product: BEACN Mic' },
    ...[1, 2, 3, 4].map((i) => ({ time: `2026-12-01T1${i}:00:00Z`, message: 'usb 3-2: USB disconnect, device number 7' })),
    { time: '2026-12-01T15:00:00Z', message: 'usb 3-2: device descriptor read/64, error -71' },
  ]);
  assert.equal(usb[0].name, 'BEACN Mic');
  assert.equal(usb[0].disconnects, 4);
  assert.equal(usb[0].errors, 1);
});

// ---------- plugins ----------

test('plugins: validation, install, rules and known issues applied', () => {
  i18n.setLang('en');
  assert.deepEqual(plugins.validate(plugins.EXAMPLE), []);
  const bad = plugins.validate({ name: 'x', rules: [{ id: 'abc', title: 't', match: { message: '(' }, run: 'rm -rf /' }] });
  assert.ok(bad.some((e) => /regular expression/.test(e)));
  assert.ok(bad.some((e) => /only data/.test(e)));
  assert.ok(plugins.validate({ name: 'x', knownIssues: [{ id: 'ab', title: 't', match: {}, link: 'http://insecure' }] }).some((e) => /https/.test(e)));
  const dir = tmp();
  const src = path.join(tmp(), 'pack.json');
  fs.writeFileSync(src, JSON.stringify({ name: 'My Pack', rules: [{ id: 'beacn-drop', platform: 'linux', match: { source: 'kernel', message: 'BEACN.*disconnect' }, severity: 'medium', title: { en: 'BEACN mic dropped', nb: 'BEACN-mikrofonen falt ut' }, text: 'Use a rear USB port.' }], knownIssues: [{ id: 'gpu-note', platform: 'linux', match: { rule: 'lx.gpuhang' }, title: 'My GPU note', text: 'x' }] }));
  const inst = plugins.install(src, dir);
  assert.equal(inst.file, 'my-pack.json');
  fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');
  const list = plugins.load(dir, []);
  assert.equal(list.length, 2);
  assert.ok(!list.find((p) => p.file === 'broken.json').enabled);
  const m = plugins.merged(list);
  rules.setExtraRules(m.rules);
  knowledge.setPluginIssues(m.issues);
  const ev = [{ time: '2026-12-01T10:00:00Z', source: 'kernel', message: 'usb 3-2: BEACN Mic USB disconnect', props: [] }, { time: '2026-12-01T11:00:00Z', source: 'kernel', message: 'amdgpu: ring gfx timeout', props: [] }];
  const probs = knowledge.annotate(rules.analyze(ev, 'linux'), 'linux');
  const p1 = probs.find((p) => p.rule === 'plugin:beacn-drop');
  assert.equal(p1.title, 'BEACN mic dropped');
  assert.equal(p1.severity, 'medium');
  assert.ok(probs.find((p) => p.rule === 'lx.gpuhang').known.some((k) => k.id === 'plugin.gpu-note'));
  assert.equal(plugins.load(dir, ['my-pack.json']).find((p) => p.file === 'my-pack.json').enabled, false, 'can be disabled');
  rules.setExtraRules([]); knowledge.setPluginIssues([]);
});

test('network rules recognise driver resets', () => {
  i18n.setLang('en');
  assert.equal(rules.linuxRule({ source: 'kernel', message: 'igc 0000:0a:00.0 eno1: PCIe link lost, device now detached' }).rule, 'lx.net');
  assert.equal(rules.linuxRule({ source: 'kernel', message: 'iwlwifi 0000:05:00.0: Microcode SW error detected' }).rule, 'lx.net');
  assert.equal(rules.windowsRule({ source: 'e1iexpress', id: 27, props: [] }).rule, 'win.net');
  assert.equal(rules.windowsRule({ source: 'Tcpip', id: 4199, props: [] }).rule, 'win.net');
  assert.notEqual(rules.windowsRule({ source: 'Tcpip', id: 4227, props: [] }).rule, 'win.net');
});

// ---------- remote status page and phone notifications ----------

function get(url, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b, headers: res.headers })); });
    req.on('error', reject); req.end();
  });
}

test('remote page: token required, read-only, escapes text', async () => {
  const token = remote.newToken();
  const port = 47000 + Math.floor(Math.random() * 1000);
  await remote.start({ port, token, lang: () => 'en', getGuideHtml: () => '<h1>guide</h1>', getStatus: async () => ({ host: 'pc<script>', version: '0.4.0', time: new Date().toISOString(), health: { score: 91, label: 'Excellent' }, problems: [{ title: '<img onerror=x>', severity: 'high', count: 2 }], temps: [], updates: 3 }) });
  try {
    assert.equal((await get(`http://127.0.0.1:${port}/`)).status, 401);
    assert.equal((await get(`http://127.0.0.1:${port}/?token=wrong`)).status, 401);
    const ok = await get(`http://127.0.0.1:${port}/?token=${token}`);
    assert.equal(ok.status, 200);
    assert.ok(!ok.body.includes('<script>') && ok.body.includes('pc&lt;script&gt;'));
    assert.ok(!ok.body.includes('<img onerror'));
    assert.match(ok.headers['content-security-policy'], /default-src 'none'/);
    const api = await get(`http://127.0.0.1:${port}/api/status`, { Authorization: 'Bearer ' + token });
    assert.equal(JSON.parse(api.body).health.score, 91);
    assert.equal((await get(`http://127.0.0.1:${port}/api/status?token=${token}`, {}, 'POST')).status, 405);
    assert.match((await get(`http://127.0.0.1:${port}/guide?token=${token}`)).body, /guide/);
    const other = await remote.fetchOther(fetch, { url: `http://127.0.0.1:${port}`, token });
    assert.equal(other.updates, 3);
    await assert.rejects(remote.fetchOther(fetch, { url: `http://127.0.0.1:${port}`, token: 'nope' }), /Wrong token/);
    await assert.rejects(remote.fetchOther(fetch, { url: 'file:///etc/passwd', token }), /Invalid address/);
  } finally { remote.stop(); }
});

test('phone notifications: validation and payloads', async () => {
  assert.ok(push.validNtfy('https://ntfy.sh/fjordwatch-x9k2'));
  assert.ok(!push.validNtfy('http://ntfy.sh/topic'));
  assert.ok(!push.validNtfy('https://ntfy.sh/a/b'));
  assert.ok(push.validDiscord('https://discord.com/api/webhooks/123/abc-DEF_1'));
  assert.ok(!push.validDiscord('https://evil.com/api/webhooks/123/abc'));
  const sent = [];
  const f = async (url, opts) => { sent.push({ url, opts }); return { ok: true }; };
  const r = await push.send(f, { ntfyUrl: 'https://ntfy.sh/topic-1', discordWebhook: 'https://discord.com/api/webhooks/1/x' }, { title: 'GPU hung', body: 'details', priority: 'high', host: 'pc' });
  assert.equal(r.sent, 2);
  assert.equal(sent[0].opts.headers.Priority, '4');
  assert.match(JSON.parse(sent[1].opts.body).content, /\*\*GPU hung\*\*/);
  const r2 = await push.send(async () => ({ ok: false, status: 403 }), { ntfyUrl: 'https://ntfy.sh/topic-1' }, { title: 't' });
  assert.equal(r2.failed.length, 1);
});
