// 0.7.1: a thread that runs out of JavaScript heap while reserving memory
// makes the runner start again with fewer threads instead of failing.
const test = require('node:test');
const assert = require('node:assert');
const mt = require('../src/core/memtest');

test('memory test retries with fewer threads after a thread runs out of heap', async () => {
  const r = new mt.MemTestRunner();
  const retries = [];
  r.onRetry = (x) => retries.push(x);
  const res = await new Promise((resolve) => {
    r.onFinish = resolve;
    r.start({ tests: ['addr'], passes: 1, threads: 2, bytes: 64 * 2 ** 20, inject: { oomAbove: 1 } }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 });
  });
  assert.strictEqual(retries.length, 1);
  assert.deepStrictEqual([retries[0].from, retries[0].to], [2, 1]);
  assert.strictEqual(res.crash, null);
  assert.strictEqual(res.reason, 'done');
  assert.strictEqual(res.threads, 1);
  assert.strictEqual(res.errors, 0);
  assert.strictEqual(res.retries, 1);
});

test('memory test can be stopped while it is restarting', async () => {
  const r = new mt.MemTestRunner();
  const res = await new Promise((resolve) => {
    r.onFinish = resolve;
    // Stop at the moment the runner is about to start again.
    r.onRetry = () => { r.stop(); };
    r.start({ tests: ['addr'], passes: 0, threads: 2, bytes: 64 * 2 ** 20, inject: { oomAbove: 0 } }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 });
  });
  assert.strictEqual(res.reason, 'stopped');
  assert.strictEqual(res.running, false);
});

test('memory test never uses more than 16 threads', () => {
  assert.strictEqual(mt.MAX_THREADS, 16);
  assert.ok(mt.defaultThreads() <= 16);
});

test('memory test pool spreads a big test over several processes and adds up the results', async () => {
  const p = new mt.MemTestPool();
  const res = await new Promise((resolve) => {
    p.onFinish = resolve;
    p.start({ tests: ['addr', 'crosscheck'], passes: 1, threads: 2, bytes: 96 * 2 ** 20, perProcess: 40 * 2 ** 20 }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 });
  });
  assert.strictEqual(res.processes, 3);
  assert.strictEqual(res.threads, 3);
  assert.strictEqual(res.reason, 'done');
  assert.strictEqual(res.crash, null);
  assert.strictEqual(res.errors, 0);
  assert.strictEqual(res.passesDone, 1);
  assert.ok(Math.abs(res.allocated - 96 * 2 ** 20) < 3 * 4096, String(res.allocated));
});

test('memory test pool finds an injected fault in a process and reports the lane', async () => {
  const p = new mt.MemTestPool();
  const res = await new Promise((resolve) => {
    p.onFinish = resolve;
    p.start({ tests: ['addr'], passes: 1, threads: 2, bytes: 64 * 2 ** 20, perProcess: 40 * 2 ** 20, inject: { test: 'addr', pass: 0, chunk: 0, word: 101, bit: 4 } }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 });
  });
  assert.ok(res.errors >= 1);
  assert.ok(res.lanes[32 + 4] >= 1);
});

test('memory test pool reports a test process that dies', async () => {
  const fake = () => {
    let exit; return { send: () => setTimeout(() => exit(3, 'boom'), 50), onMessage: () => {}, onExit: (f) => { exit = f; }, kill: () => {} };
  };
  const p = new mt.MemTestPool(fake);
  const res = await new Promise((resolve) => { p.onFinish = resolve; p.start({ tests: ['addr'], passes: 1, threads: 1, bytes: 32 * 2 ** 20 }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 }); });
  assert.strictEqual(res.reason, 'crash');
  assert.match(res.crash, /boom/);
  assert.strictEqual(res.running, false);
});

test('memory test pool can be stopped', async () => {
  const p = new mt.MemTestPool();
  let fin = null; p.onFinish = (r) => { fin = r; };
  await p.start({ tests: ['addr'], passes: 0, threads: 2, bytes: 64 * 2 ** 20, perProcess: 40 * 2 ** 20 }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 });
  await new Promise((r) => setTimeout(r, 1500));
  const st = await p.stop();
  assert.strictEqual(st.running, false);
  assert.ok(fin);
  assert.strictEqual(fin.reason, 'stopped');
});

test('remote view: every page renders, escapes text and hides secrets', async () => {
  const remote = require('../src/core/remote');
  const http = require('http');
  const get = (url) => new Promise((resolve, reject) => { http.get(url, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', reject); });
  const token = remote.newToken();
  const port = 48000 + Math.floor(Math.random() * 1000);
  const evil = '<img src=x onerror=alert(1)>';
  await remote.start({
    port, token, lang: () => 'nb', getGuideHtml: () => '',
    getStatus: async () => ({ host: 'PC', version: '0.7.4', time: new Date().toISOString(), health: { score: 90, label: 'Bra' }, problems: [], temps: [], updates: 0, tests: { mem: { running: true, progress: 0.5, eta: 600, elapsed: 60, errors: 0, gb: 31.7, gbPerSec: 30, pass: 1, passes: 6, test: evil } } }),
    getSection: async (name) => ({
      tests: { live: { mem: { running: true, progress: 0.5, eta: 600, elapsed: 60, errors: 1, gb: 31.7, gbPerSec: 30, pass: 1, passes: 6, test: 'x', byTest: { 'Random': 1 } } }, memHistory: [{ time: new Date().toISOString(), preset: 'extensive', bytes: 2 ** 34, passes: 6, errors: 0, diag: { title: evil } }], stressHistory: [] },
      problems: { problems: [{ title: evil, severity: 'high', count: 2, last: new Date().toISOString(), explanation: 'x', advice: ['a'], known: [], sample: evil }] },
      crashes: { crashes: [{ title: 'GPU', severity: 'high', status: 'watching', count: 3, last: new Date().toISOString(), daysQuiet: 2, quietGoal: 7, nextTitle: 'Update', tried: [] }] },
      advice: { findings: [{ title: 'RAM', detail: 'd', steps: ['s'], impact: 'high' }], applied: [] },
      hardware: { overview: { rows: [['CPU', 'Ryzen']], gpus: [], disks: [{ name: 'SSD', health: 'PASSED', ok: true }] }, sensors: { temps: [{ name: 'CPU', value: 91 }], fans: [{ name: 'Fan', rpm: 900 }], power: [] }, wear: [] },
      updates: { updates: { groups: [{ title: 'Apps', items: [{ title: 'Discord', detail: '1 → 2' }] }] }, checked: new Date().toISOString() },
      log: { log: 'line one\n' + evil },
      settings: { settings: { remoteToken: 'SECRET-TOKEN', ntfyUrl: 'https://ntfy.sh/secret-topic', discordWebhook: 'https://discord.com/api/webhooks/1/secret', notify: true, remotePort: 47800 } },
    })[name],
  });
  try {
    for (const p of ['', 'tests', 'problems', 'crashes', 'advice', 'hardware', 'updates', 'log', 'settings']) {
      assert.equal((await get(`http://127.0.0.1:${port}/${p}`)).status, 401, p);
      const r = await get(`http://127.0.0.1:${port}/${p}?token=${token}`);
      assert.equal(r.status, 200, p);
      assert.ok(!r.body.includes('<img src=x'), 'escaped on ' + p);
      assert.ok(r.body.includes(`/tests?token=${token}`), 'nav on ' + p);
    }
    const st = (await get(`http://127.0.0.1:${port}/settings?token=${token}`)).body;
    assert.ok(!/SECRET-TOKEN|secret-topic|webhooks\/1\/secret/.test(st));
    assert.match(st, /satt \(skjult\)/);
    assert.match((await get(`http://127.0.0.1:${port}/?token=${token}`)).body, /http-equiv="refresh" content="5"/);
    assert.equal((await get(`http://127.0.0.1:${port}/nope?token=${token}`)).status, 404);
  } finally { remote.stop(); }
});

test('Tailscale addresses are recognised', () => {
  const remote = require('../src/core/remote');
  assert.ok(remote.isTailscale('100.101.12.7'));
  assert.ok(!remote.isTailscale('100.20.1.1'));
  assert.ok(!remote.isTailscale('192.168.1.5'));
});

test('memory test speed leaves out the bit fade waits', async () => {
  const r = new mt.MemTestRunner();
  const res = await new Promise((resolve) => {
    r.onFinish = resolve;
    r.start({ tests: ['addr', 'bitfade'], passes: 1, threads: 1, bytes: 32 * 2 ** 20, bitFadeSec: 2 }, { total: 8 * 2 ** 30, free: 4 * 2 ** 30, commit: 4 * 2 ** 30 });
  });
  assert.strictEqual(res.errors, 0);
  const wallSpeed = res.bytesTested * (4 + 4) / res.elapsed; // rough lower bound of a speed that counts the 4 s of waiting
  assert.ok(res.elapsed >= 4, 'waited ' + res.elapsed);
  assert.ok(res.gbPerSec * 2 ** 30 > wallSpeed, `${res.gbPerSec} GB/s should be above the wall-clock speed`);
});

test('a spot-fix message names the drive and repairs that drive, not only C:', () => {
  const rules = require('../src/core/rules');
  const e = { source: 'Ntfs', id: 98, level: 3, message: 'Volum A: (\\Device\\HarddiskVolume5) må kobles fra en kort stund for å utføre en punktreparasjon. Kjør CHKDSK /SPOTFIX lokalt fra kommandolinjen eller kjør REPAIR-VOLUME <stasjon:> lokalt eller eksternt fra PowerShell.' };
  const r = rules.windowsRule(e);
  assert.strictEqual(r.key, 'disk:spot:A:');
  assert.match(r.title, /A:/);
  assert.deepStrictEqual(r.fixes.map((f) => [f.id, f.arg]), [['win.spotfix', 'A:'], ['win.chkdsk', 'A:']]);
  const en = rules.windowsRule({ source: 'Ntfs', id: 55, message: 'A corruption was discovered in the file system structure on volume D:.' });
  assert.ok(!en.fixes.some((f) => f.arg && f.arg !== 'D:'));
  const none = rules.windowsRule({ source: 'disk', id: 7, message: 'The device, \\Device\\Harddisk2\\DR2, has a bad block.' });
  assert.deepStrictEqual(none.fixes.map((f) => f.arg || null), [null, null]);
});
