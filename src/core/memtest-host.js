// Runs one share of the memory test in its own process.
// Electron keeps all ArrayBuffers of one process inside a 16 GB area (the V8
// sandbox), so a test of more memory than that is spread over several
// processes. Each process runs a normal MemTestRunner with its own threads and
// reports its status to the app.
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const { MemTestRunner } = require('./memtest');
const i18n = require('./i18n');

const chan = process.parentPort
  ? { send: (m) => process.parentPort.postMessage(m), on: (f) => process.parentPort.on('message', (e) => f(e.data)) }
  : { send: (m) => process.send(m), on: (f) => process.on('message', f) };

const runner = new MemTestRunner();
let timer = null;
const report = () => { try { chan.send({ t: 'status', st: runner.status() }); } catch {} };

runner.onRetry = (x) => chan.send({ t: 'retry', ...x });
runner.onFinish = (res) => {
  clearInterval(timer);
  chan.send({ t: 'finish', res });
  setTimeout(() => process.exit(0), 300);
};

// If the app goes away, stop too.
if (!process.parentPort) process.on('disconnect', () => process.exit(0));

chan.on(async (m) => {
  if (!m) return;
  if (m.t === 'start') {
    if (m.lang) i18n.setLang(m.lang);
    try {
      await runner.start(m.opts, m.mem);
      report();
      timer = setInterval(report, 500);
    } catch (e) {
      chan.send({ t: 'fail', message: (e && e.message) || String(e) });
      setTimeout(() => process.exit(0), 300);
    }
  }
  if (m.t === 'stop') runner.stop(m.reason || 'stopped').catch(() => {});
});
