const test = require('node:test');
const assert = require('node:assert');
const { Worker } = require('worker_threads');
const stress = require('../src/core/stresstest');

// Runs the RAM worker with ArrayBuffer failing after `limit` allocations,
// like Windows does when the commit limit is reached.
function runLimited(limit, bytes) {
  return new Promise((resolve) => {
    const code = `const _AB = ArrayBuffer; let k = 0; globalThis.ArrayBuffer = function (n) { if (++k > ${limit}) throw new RangeError('Array buffer allocation failed'); return new _AB(n); };` + stress.RAM_WORKER;
    const w = new Worker(code, { eval: true, workerData: { bytes } });
    const msgs = [];
    w.on('message', (m) => msgs.push(m));
    setTimeout(async () => { w.postMessage('stop'); await new Promise((r) => setTimeout(r, 300)); await w.terminate(); resolve(msgs); }, 1500);
  });
}

test('RAM worker: a refused allocation is reported, and what was reserved is tested', async () => {
  const msgs = await runLimited(3, 1024 * 1048576);
  const ready = msgs.find((m) => m.ready);
  assert.ok(ready, 'reports ready');
  assert.match(ready.allocError, /allocation failed/);
  assert.equal(ready.allocated, 512 * 1048576, 'keeps what it got, minus one chunk of headroom');
  assert.ok(msgs.some((m) => m.verified > 0), 'tests the reserved part');
});

test('RAM worker: nothing reserved is reported instead of silently showing 0 GB', async () => {
  const msgs = await runLimited(0, 256 * 1048576);
  const ready = msgs.find((m) => m.ready);
  assert.equal(ready.allocated, 0);
  assert.match(ready.allocError, /allocation failed/);
  assert.ok(msgs.some((m) => m.done), 'stops cleanly');
});
