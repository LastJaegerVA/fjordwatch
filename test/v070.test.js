const test = require('node:test');
const assert = require('node:assert');
const mt = require('../src/core/memtest');

const MEM = { free: 8e9, commit: 8e9, total: 8e9 };
async function run(opts) {
  const r = new mt.MemTestRunner();
  const done = new Promise((ok) => { r.onFinish = ok; });
  await r.start({ threads: 2, bytes: 32 * 2 ** 20, passes: 1, bitFadeSec: 1, ...opts }, MEM);
  return { r, done };
}

test('memory test: a clean run finds no errors in any test', async () => {
  const { done } = await run({ tests: mt.TEST_IDS });
  const res = await done;
  assert.strictEqual(res.errors, 0);
  assert.strictEqual(res.passesDone, 1);
  assert.strictEqual(res.reason, 'done');
  assert.ok(res.allocated >= 30 * 2 ** 20);
});

test('memory test: every algorithm catches a flipped bit, on the right data bit', async () => {
  for (const tst of mt.TEST_IDS) {
    // Block move copies the second half over the first, so flip a bit in the second half.
    // addrwalk only uses power-of-two words; 1 is odd, so bit 4 there is data bit 36 too.
    const word0 = 0; const word = tst === 'blockmove' ? 2 * 2 ** 20 + 77 : tst === 'addrwalk' ? 1 : 77; // odd word: bit 4 -> data bit 36
    const { done } = await run({ tests: [tst], inject: { test: tst, pass: 0, chunk: 0, word, bit: 4 } });
    const res = await done;
    // Block move copies the bad word, so it is seen in both halves.
    assert.strictEqual(res.errors, tst === 'blockmove' ? 2 : 1, tst);
    assert.deepStrictEqual(Object.keys(res.byTest), [tst]);
    assert.strictEqual(res.lanes.findIndex((n) => n > 0), 36, tst);
    assert.strictEqual(res.errs[0].exp ^ res.errs[0].got, 16, tst);
  }
});

test('memory test: Stop works, also during the bit fade wait', async () => {
  const a = await run({ tests: ['random'], passes: 0 });
  setTimeout(() => a.r.stop(), 800);
  const ra = await a.done;
  assert.strictEqual(ra.reason, 'stopped');
  assert.ok(ra.passesDone >= 1);
  const b = await run({ tests: ['bitfade'], bitFadeSec: 120 });
  const t0 = Date.now();
  setTimeout(() => b.r.stop(), 500);
  await b.done;
  assert.ok(Date.now() - t0 < 5000);
});

test('memory test: budget respects free RAM, commit limit and headroom', () => {
  const G = 2 ** 30;
  assert.strictEqual(mt.budget({ free: 40 * G, commit: 40 * G, total: 64 * G }, 100), Math.floor((40 * G - 6.4 * G) / 2 ** 20) * 2 ** 20);
  // A small page file (AtlasOS): commit is the limit.
  assert.ok(mt.budget({ free: 40 * G, commit: 10 * G, total: 64 * G }, 100) < 4 * G);
  assert.strictEqual(mt.budget({ free: 2 * G, commit: 2 * G, total: 16 * G }, 100), 0);
});

test('memory test: diagnosis tells settings, a bad module and fading apart', () => {
  const lanes = (pairs) => { const a = new Array(64).fill(0); for (const [i, n] of pairs) a[i] = n; return a; };
  const ram = { rated: 6000, running: 6000 };
  assert.strictEqual(mt.diagnose({ errors: 0, bytesTested: 1e10, passes: 3, totalBytes: 3.4e10 }).verdict, 'passed');
  const one = mt.diagnose({ errors: 40, lanes: lanes([[13, 40]]), byTest: { movinv01: 30, random: 10 }, bytesTested: 1e10, passes: 1, ram });
  assert.match(one.title, /data bit 13/);
  const unstable = mt.diagnose({ errors: 40, lanes: lanes([[1, 5], [9, 6], [22, 7], [40, 8], [55, 14]]), byTest: { blockmove: 40 }, bytesTested: 1e10, passes: 1, ram });
  assert.match(unstable.title, /unstable/);
  assert.ok(unstable.advice.some((a) => /EXPO/.test(a)));
  assert.match(mt.diagnose({ errors: 6, lanes: lanes([[3, 2], [50, 4]]), byTest: { bitfade: 6 }, bytesTested: 1e10, passes: 1 }).title, /left alone/);
  assert.match(mt.diagnose({ errors: 1, lanes: lanes([[3, 1]]), byTest: { random: 1 }, bytesTested: 1e10, passes: 1, ram }).title, /1 memory error/);
  assert.strictEqual(mt.diagnose({ errors: 0, bytesTested: 0 }).verdict, 'failed');
});

test('memory test: time estimate adds the bit fade waits', () => {
  const s = mt.estimate({ tests: ['random'], bytes: 2 ** 30, passes: 2, bitFadeMs: 0 }, 2 ** 30);
  assert.strictEqual(s, 4); // 2 sweeps × 2 passes at 1 GB/s
  const f = mt.estimate({ tests: ['bitfade'], bytes: 2 ** 30, passes: 1, bitFadeMs: 60000 }, 2 ** 30);
  assert.strictEqual(f, 124); // 4 sweeps + 2 × 60 s
});
