// Fjordwatch Memory test: a multi-threaded RAM tester that runs inside Windows
// or Linux. Uses the classic MemTest86-style algorithms (own address, walking
// bits, moving inversions, block move, modulo-20, random data, bit fade) on
// every core at once, so the memory controller is under real load. That is
// what exposes unstable EXPO/XMP settings. Every error records which of the
// 64 data bits flipped, which tells a bad module apart from bad settings.
//
// Honest limit: a program can only test the RAM the operating system gives
// it, never the part Windows itself is using. For that, boot MemTest86.
//
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const os = require('os');
const fs = require('fs');
const { Worker } = require('worker_threads');
const { L } = require('./i18n');

// Order inside one pass, and how many full read/write sweeps over the memory each one makes.
// extra: tests MemTest86 does not have.
const TESTS = [
  { id: 'addrwalk', sweeps: 0.2 },
  { id: 'addr', sweeps: 4 },
  { id: 'walk', sweeps: 4, extra: true },
  { id: 'checker', sweeps: 5, extra: true },
  { id: 'movinv01', sweeps: 10 },
  { id: 'movinv8', sweeps: 5 },
  { id: 'movinv32', sweeps: 5 },
  { id: 'movinvrand', sweeps: 5 },
  { id: 'blockmove', sweeps: 4 },
  { id: 'mod20', sweeps: 2 },
  { id: 'random', sweeps: 2 },
  { id: 'randaccess', sweeps: 6, extra: true },
  { id: 'crosscheck', sweeps: 4, extra: true },
  { id: 'bitfade', sweeps: 4 },
];
const TEST_IDS = TESTS.map((t) => t.id);

const TEST_INFO = () => ({
  addrwalk: { name: L('Address lines', 'Adresselinjer'), what: L('Writes to addresses one address bit apart and checks that writing one never changes another. Finds broken or shorted address lines.', 'Skriver til adresser som skiller seg med én adressebit, og sjekker at én skriving aldri endrer en annen. Finner ødelagte eller kortsluttede adresselinjer.') },
  checker: { name: L('Checkerboard', 'Sjakkbrett'), what: L('Alternating 0101… and 1010… words, flipped back and forth. The worst case for interference between neighbouring cells.', 'Vekslende 0101… og 1010… i nabo-ordene, snudd frem og tilbake. Verste tilfelle for forstyrrelser mellom naboceller.') },
  movinv32: { name: L('Moving inversions, 32-bit walking', 'Flyttende inversjoner, 32-bits vandring'), what: L('A single bit that shifts one position for every word, with inversions. Finds faults that depend on the exact bit pattern on the bus.', 'En enkelt bit som flytter seg én posisjon for hvert ord, med inversjoner. Finner feil som avhenger av det nøyaktige bitmønsteret på bussen.') },
  randaccess: { name: L('Random access', 'Tilfeldig tilgang'), what: L('Visits every word in a random order across gigabytes, so the CPU cache can not help. Hammers the memory controller and timings the way games do, and is very good at finding unstable EXPO/XMP.', 'Besøker hvert ord i tilfeldig rekkefølge over flere gigabyte, så CPU-cachen ikke kan hjelpe. Belaster minnekontrolleren og timingene slik spill gjør, og er svært god til å finne ustabil EXPO/XMP.') },
  crosscheck: { name: L('Cross-core check', 'Krysskjerne-sjekk'), what: L('One CPU core writes, another core reads it back. Finds errors in the link between the cores and the memory (on Ryzen: the Infinity Fabric), which single-core tests never see.', 'Én CPU-kjerne skriver, en annen kjerne leser det tilbake. Finner feil i koblingen mellom kjernene og minnet (på Ryzen: Infinity Fabric), som tester på én kjerne aldri ser.') },
  addr: { name: L('Own address', 'Egen adresse'), what: L('Every word stores its own address. Finds addressing faults: two places in memory that are really the same.', 'Hvert ord lagrer sin egen adresse. Finner adressefeil: to steder i minnet som egentlig er det samme.') },
  walk: { name: L('Walking ones and zeros', 'Vandrende enere og nuller'), what: L('A single 1 (then a single 0) walks through all 32 bit positions. Finds data lines that are stuck or shorted together.', 'En enkelt 1 (deretter en enkelt 0) vandrer gjennom alle 32 bitposisjoner. Finner datalinjer som henger fast eller er kortsluttet.') },
  movinv01: { name: L('Moving inversions, 0s and 1s', 'Flyttende inversjoner, 0 og 1'), what: L('Fills memory with all 0s or all 1s, then flips each word up and down the memory. Finds cells disturbed by their neighbours.', 'Fyller minnet med bare 0 eller 1 og snur hvert ord oppover og nedover. Finner celler som påvirkes av naboene.') },
  movinv8: { name: L('Moving inversions, 8-bit pattern', 'Flyttende inversjoner, 8-bits mønster'), what: L('The same, with a pattern that changes each pass. Finds faults that depend on which bits are set nearby.', 'Det samme, med et mønster som endres hver runde. Finner feil som avhenger av hvilke biter som er satt i nærheten.') },
  movinvrand: { name: L('Moving inversions, random', 'Flyttende inversjoner, tilfeldig'), what: L('The same with random data in every word. Finds data-dependent faults the fixed patterns miss.', 'Det samme med tilfeldige data i hvert ord. Finner datavhengige feil de faste mønstrene ikke fanger.') },
  blockmove: { name: L('Block move', 'Blokkflytting'), what: L('Copies large blocks back and forth at full speed. Puts the most strain on the memory controller and timings.', 'Kopierer store blokker frem og tilbake i full fart. Belaster minnekontrolleren og timingene mest.') },
  mod20: { name: L('Modulo-20', 'Modulo-20'), what: L('Writes a pattern to every 20th word and the opposite everywhere else. Finds faults that the other tests hide by overwriting.', 'Skriver et mønster til hvert 20. ord og det motsatte ellers. Finner feil som de andre testene skjuler ved å skrive over.') },
  random: { name: L('Random data', 'Tilfeldige data'), what: L('Fresh random data each pass. A broad check that keeps finding new combinations.', 'Nye tilfeldige data hver runde. En bred sjekk som stadig finner nye kombinasjoner.') },
  bitfade: { name: L('Bit fade', 'Bitfading'), what: L('Writes all 0s, waits, checks; then all 1s, waits, checks. Finds memory that loses data when left alone (refresh or heat problems).', 'Skriver bare 0, venter, sjekker; deretter bare 1, venter, sjekker. Finner minne som mister data når det står i ro (refresh- eller varmeproblemer).') },
});

// ---------- the worker (runs in its own thread) ----------
// Written as a plain function so it can be sent to the thread as source code
// (works inside the packaged app) and also tested directly.
function memtestWorker() {
  const { parentPort, workerData } = require('worker_threads');
  const { bytes, tests, passes, bitFadeMs, ctrl: ctrlBuf, seed, inject, id, threads } = workerData;
  const { receiveMessageOnPort } = require('worker_threads');
  const ctrl = new Int32Array(ctrlBuf);
  const STOP = {};
  const stopped = () => Atomics.load(ctrl, 0) === 1;
  const check = () => { if (stopped()) throw STOP; };

  // Reserve memory. If Windows refuses (commit limit, small page file), fall back
  // to smaller chunks, give the last one back as headroom, and test what we got.
  const SIZES = [64, 16, 4].map((m) => m * 1048576);
  // Test hook: act as if the thread ran out of JavaScript heap while there are more than oomAbove threads.
  if (workerData.inject && workerData.inject.oomAbove != null && workerData.threads > workerData.inject.oomAbove) throw new Error('Worker terminated due to reaching memory limit: JS heap out of memory');
  // Heap numbers go with every report, so a thread that is stopped for running
  // out of memory leaves a trace of how far it got.
  const heapNow = () => { try { const h = require('v8').getHeapStatistics(); return { used: h.used_heap_size, limit: h.heap_size_limit, ext: h.external_memory || 0 }; } catch { return null; } };
  const chunks = [];
  let allocated = 0, allocError = null, si = 0, lastNote = 0;
  while (allocated < bytes && si < SIZES.length) {
    const want = Math.min(SIZES[si], bytes - allocated);
    if (want < 4096) break;
    try {
      const a = new Uint32Array(new SharedArrayBuffer(want));
      for (let i = 0; i < a.length; i += 1024) a[i] = 0; // commit the pages now
      chunks.push(a); allocated += want;
    } catch (e) { allocError = (e && e.message) || String(e); si++; continue; }
    if (Date.now() - lastNote > 400) { parentPort.postMessage({ t: 'alloc', allocated, heap: heapNow() }); lastNote = Date.now(); }
    if (stopped()) break;
  }
  if (allocError && chunks.length > 1) allocated -= chunks.pop().byteLength;
  parentPort.postMessage({ t: 'ready', allocated, allocError, heap: heapNow(), bufs: chunks.map((c) => c.buffer) });

  // Wait for the other threads' memory (for the cross-core check).
  let peers = [], cross = false;
  while (Atomics.load(ctrl, 1) === 0 && !stopped()) Atomics.wait(ctrl, 1, 0, 500);
  for (let m; (m = receiveMessageOnPort(parentPort));) if (m.message && m.message.t === 'peers') { peers = m.message.bufs.map((b) => new Uint32Array(b)); cross = m.message.cross; }

  // All threads meet here before going on (cross-core check only).
  function barrier() {
    const gen = Atomics.load(ctrl, 3);
    if (Atomics.add(ctrl, 2, 1) === threads - 1) { Atomics.store(ctrl, 2, 0); Atomics.add(ctrl, 3, 1); Atomics.notify(ctrl, 3); return; }
    while (Atomics.load(ctrl, 3) === gen) { check(); Atomics.wait(ctrl, 3, gen, 500); }
  }

  // Error bookkeeping. lane = bit position in the 64-bit word the memory bus
  // carries; it survives virtual memory, because pages keep their offsets.
  const lanes = new Array(64).fill(0);
  const byTest = {};
  let errors = 0, bytesDone = 0, sent = [], waitedMs = 0;
  function bad(test, ci, i, exp, got) {
    errors++; byTest[test] = (byTest[test] || 0) + 1;
    const x = (exp ^ got) >>> 0;
    for (let b = 0; b < 32; b++) if (x & (1 << b)) lanes[(i & 1) * 32 + b]++;
    if (sent.length < 20) sent.push({ test, chunk: ci, word: i, exp: exp >>> 0, got: got >>> 0 });
  }
  let lastPost = 0, curTest = '', curPass = 0;
  function post(force) {
    const now = Date.now();
    if (!force && now - lastPost < 400) return;
    lastPost = now;
    parentPort.postMessage({ t: 'p', test: curTest, pass: curPass, bytesDone, waitedMs, errors, lanes, byTest, errs: sent });
    sent = [];
  }
  const swept = (a) => { bytesDone += a.byteLength; post(false); };

  // Fault injection for tests: flip one bit right after the first write of a test.
  function maybeInject(test, pass) {
    if (!inject || inject.done || inject.test !== test || inject.pass !== pass || id !== 0) return;
    const a = chunks[inject.chunk || 0];
    if (a) { a[inject.word] ^= (1 << inject.bit); inject.done = true; }
  }

  // Per-word hash: lets random patterns be recomputed in any order.
  const h32 = (i, s) => {
    let x = (i ^ s) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
    return (x ^ (x >>> 16)) >>> 0;
  };

  function verifyConst(test, p) {
    for (let ci = 0; ci < chunks.length; ci++) {
      check(); const a = chunks[ci];
      for (let i = 0; i < a.length; i++) if (a[i] !== p) bad(test, ci, i, p, a[i]);
      swept(a);
    }
  }
  function fillConst(p) { for (const a of chunks) { check(); a.fill(p); swept(a); } }

  // Moving inversions: fill p; ascending: check p, write ~p; descending: check ~p, write p.
  function movingInversions(test, pass, valAt) {
    const n = chunks.length;
    for (let ci = 0; ci < n; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) a[i] = valAt(ci, i); swept(a); }
    maybeInject(test, pass);
    for (let ci = 0; ci < n; ci++) {
      check(); const a = chunks[ci];
      for (let i = 0; i < a.length; i++) { const v = valAt(ci, i); if (a[i] !== v) bad(test, ci, i, v, a[i]); a[i] = ~v; }
      swept(a); swept(a);
    }
    for (let ci = n - 1; ci >= 0; ci--) {
      check(); const a = chunks[ci];
      for (let i = a.length - 1; i >= 0; i--) { const v = ~valAt(ci, i) >>> 0; if (a[i] !== v) bad(test, ci, i, v, a[i]); a[i] = ~v; }
      swept(a); swept(a);
    }
  }

  const RUN = {
    addrwalk(pass) {
      for (let ci = 0; ci < chunks.length; ci++) {
        check(); const a = chunks[ci]; const s = (seed + pass) >>> 0;
        const idx = [0]; for (let k = 1; k < a.length; k <<= 1) idx.push(k);
        const val = (j) => (h32(j + 1, s) | 1) >>> 0;
        idx.forEach((x, j) => { a[x] = val(j); });
        if (ci === 0) maybeInject('addrwalk', pass);
        // Write each address on its own and check that no other one changed.
        for (let j = 0; j < idx.length; j++) {
          a[idx[j]] = ~val(j) >>> 0;
          for (let q = 0; q < idx.length; q++) { const e = q === j ? ~val(q) >>> 0 : val(q); if (a[idx[q]] !== e) { bad('addrwalk', ci, idx[q], e, a[idx[q]]); a[idx[q]] = e; } }
          a[idx[j]] = val(j);
        }
        bytesDone += a.byteLength * 0.2; post(false);
      }
    },
    checker(pass) { movingInversions('checker', pass, (ci, i) => ((i ^ pass) & 1 ? 0x55555555 : 0xaaaaaaaa)); },
    movinv32(pass) { movingInversions('movinv32', pass, (ci, i) => (1 << ((i + pass) & 31)) >>> 0); },
    randaccess(pass) {
      // Every word once, in a random order, jumping between chunks so the cache
      // can not help. A full-period LCG per chunk walks its words in random order.
      const s = (seed ^ Math.imul(pass + 1, 0x9e3779b9)) >>> 0;
      for (let round = 0; round < 3; round++) {
        const st = chunks.map((a) => { let m = 1; while (m < a.length) m <<= 1; return { m: m - 1, x: (h32(round, s) & (m - 1)) >>> 0, left: a.length }; });
        let live = chunks.length, k = 0;
        const A = 1664525, C = (h32(round + 7, s) | 1) >>> 0;
        while (live > 0) {
          if ((k & 0xfffff) === 0) check();
          const ci = k % chunks.length; k++;
          const c = st[ci]; if (!c.left) continue;
          const a = chunks[ci];
          let x = c.x;
          do { x = (Math.imul(A, x) + C) & c.m; } while (x >= a.length);
          c.x = x;
          const base = h32((ci << 24) + x, s);
          if (round === 0) a[x] = base;
          else { const e = round === 1 ? base : ~base >>> 0; if (a[x] !== e) bad('randaccess', ci, x, e, a[x]); a[x] = ~e; }
          if (--c.left === 0) { live--; swept(a); swept(a); }
        }
        if (round === 0) maybeInject('randaccess', pass);
      }
    },
    crosscheck(pass) {
      if (!cross) return;
      const s = (workerData.sharedSeed * 7 + pass) >>> 0; // the same for all threads
      const mine = (ci, i, owner) => h32((owner << 28) ^ (ci << 22) ^ i, s);
      for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) a[i] = mine(ci, i, id); swept(a); }
      maybeInject('crosscheck', pass);
      barrier();
      // Check the neighbour's memory (written by another core) and flip it.
      const owner = (id + 1) % threads;
      for (let ci = 0; ci < peers.length; ci++) { check(); const a = peers[ci]; for (let i = 0; i < a.length; i++) { const e = mine(ci, i, owner); if (a[i] !== e) bad('crosscheck', ci, i, e, a[i]); a[i] = ~e; } swept(a); swept(a); }
      barrier();
      // Our own memory was flipped by the other neighbour's core.
      for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) { const e = ~mine(ci, i, id) >>> 0; if (a[i] !== e) bad('crosscheck', ci, i, e, a[i]); } swept(a); }
      barrier();
    },
    addr(pass) {
      for (const inv of [0, 0xffffffff]) {
        const v = (ci, i) => ((((ci << 22) ^ i ^ (id << 28)) ^ inv) >>> 0);
        for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) a[i] = v(ci, i); swept(a); }
        if (!inv) maybeInject('addr', pass);
        for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) { const e = v(ci, i); if (a[i] !== e) bad('addr', ci, i, e, a[i]); } swept(a); }
      }
    },
    walk(pass) {
      for (const inv of [0, 0xffffffff]) {
        for (const a of chunks) { check(); for (let i = 0; i < a.length; i++) a[i] = ((1 << (i & 31)) ^ inv) >>> 0; swept(a); }
        if (!inv) maybeInject('walk', pass);
        for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) { const e = ((1 << (i & 31)) ^ inv) >>> 0; if (a[i] !== e) bad('walk', ci, i, e, a[i]); } swept(a); }
      }
    },
    movinv01(pass) { movingInversions('movinv01', pass, () => 0); movingInversions('movinv01', pass + 1e6, () => 0xffffffff); },
    movinv8(pass) { const p = (0x01010101 << (pass % 8)) >>> 0; movingInversions('movinv8', pass, () => p); },
    movinvrand(pass) { const s = (seed + pass * 7919) >>> 0; movingInversions('movinvrand', pass, (ci, i) => h32((ci << 24) + i, s)); },
    blockmove(pass) {
      const s = (seed ^ (pass * 104729)) >>> 0;
      for (let ci = 0; ci < chunks.length; ci++) {
        check(); const a = chunks[ci]; const half = a.length >>> 1;
        for (let i = 0; i < a.length; i++) a[i] = h32((ci << 24) + i, s);
        maybeInject('blockmove', pass);
        a.copyWithin(0, half, half * 2); // first half := second half
        for (let i = 0; i < half; i++) { const e = h32((ci << 24) + i + half, s); if (a[i] !== e) bad('blockmove', ci, i, e, a[i]); }
        a.copyWithin(half, 0, half); // second half := first half (same data)
        for (let i = half; i < half * 2; i++) { const e = h32((ci << 24) + i, s); if (a[i] !== e) bad('blockmove', ci, i, e, a[i]); }
        swept(a); swept(a); swept(a); swept(a);
      }
    },
    mod20(pass) {
      const k = pass % 20; const p = (h32(pass, seed) | 1) >>> 0; const q = ~p >>> 0;
      for (const a of chunks) { check(); for (let i = 0, m = 0; i < a.length; i++, m = m === 19 ? 0 : m + 1) a[i] = m === k ? p : q; swept(a); }
      maybeInject('mod20', pass);
      for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0, m = 0; i < a.length; i++, m = m === 19 ? 0 : m + 1) { const e = m === k ? p : q; if (a[i] !== e) bad('mod20', ci, i, e, a[i]); } swept(a); }
    },
    random(pass) {
      const s = (seed * 31 + pass * 2654435761) >>> 0;
      for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) a[i] = h32((ci << 24) + i, s); swept(a); }
      maybeInject('random', pass);
      for (let ci = 0; ci < chunks.length; ci++) { check(); const a = chunks[ci]; for (let i = 0; i < a.length; i++) { const e = h32((ci << 24) + i, s); if (a[i] !== e) bad('random', ci, i, e, a[i]); } swept(a); }
    },
    bitfade(pass) {
      for (const p of [0, 0xffffffff]) {
        fillConst(p);
        if (!p) maybeInject('bitfade', pass);
        post(true);
        // Sleep without using the CPU; Stop wakes it up.
        // The time spent waiting is reported, so it is not counted as slow memory.
        const from = Date.now(), until = from + bitFadeMs;
        while (Date.now() < until) { check(); Atomics.wait(ctrl, 0, 0, Math.min(1000, until - Date.now())); }
        waitedMs += Date.now() - from;
        verifyConst('bitfade', p);
      }
    },
  };

  let passDone = 0;
  try {
    if (!chunks.length) throw STOP;
    for (let pass = 0; passes === 0 || pass < passes; pass++) {
      curPass = pass;
      for (const t of tests) { curTest = t; post(true); RUN[t](pass); }
      passDone = pass + 1;
      parentPort.postMessage({ t: 'pass', passes: passDone });
    }
  } catch (e) {
    if (e !== STOP) parentPort.postMessage({ t: 'crash', message: (e && e.message) || String(e) });
  }
  curTest = '';
  post(true);
  parentPort.postMessage({ t: 'done', passes: passDone, allocated });
}

const WORKER_SRC = `(${memtestWorker.toString()})()`;

// ---------- memory budget ----------
// Windows refuses memory past the commit limit (RAM + page file), so look at
// both free physical memory and free commit. AtlasOS often has a tiny page file.
async function windowsMemory(ps) {
  try {
    const r = await ps('$o = Get-CimInstance Win32_OperatingSystem; "$($o.FreePhysicalMemory) $($o.FreeVirtualMemory) $($o.TotalVisibleMemorySize)"', { timeout: 20000 });
    const [freePhys, freeCommit, total] = r.stdout.trim().split(/\s+/).map((x) => Number(x) * 1024);
    if (freePhys > 0) return { free: freePhys, commit: freeCommit || freePhys, total: total || os.totalmem() };
  } catch {}
  return null;
}

function linuxMemory() {
  try {
    const m = fs.readFileSync('/proc/meminfo', 'utf8');
    const kb = (k) => { const x = m.match(new RegExp(k + ':\\s+(\\d+)')); return x ? Number(x[1]) * 1024 : 0; };
    return { free: kb('MemAvailable'), commit: Infinity, total: kb('MemTotal') };
  } catch { return { free: os.freemem(), commit: Infinity, total: os.totalmem() }; }
}

// How much to test: pct of what is free, never into swap or past the commit
// limit, always leaving headroom (3 GB, or 10 % of RAM if more) for the system.
function budget(mem, pct) {
  const headroom = Math.max(3 * 2 ** 30, mem.total * 0.1);
  const usable = Math.min(mem.free, mem.commit) - headroom;
  return Math.max(0, Math.floor((usable * Math.max(0.1, Math.min(1, pct / 100))) / 2 ** 20) * 2 ** 20);
}

// ---------- results ----------
// Turns the error pattern into a plain-language conclusion.
function diagnose({ errors, lanes = [], byTest = {}, bytesTested = 0, passes = 0, reason, ram = null, totalBytes = 0 }) {
  const info = TEST_INFO();
  const gb = (b) => (b / 2 ** 30).toFixed(1);
  const coverage = totalBytes ? Math.round((bytesTested / totalBytes) * 100) : null;
  const expoOn = ram && ram.rated && ram.running && ram.running >= ram.rated * 0.97 && ram.rated > 4800;
  if (!bytesTested) return { verdict: 'failed', title: L('The test could not run', 'Testen kunne ikke kjøres'), text: L('No memory could be reserved for testing. Close other programs and try again.', 'Det kunne ikke reserveres minne til testen. Lukk andre programmer og prøv igjen.'), advice: [] };
  if (!errors) {
    const enough = passes >= 2;
    return {
      verdict: passes >= 1 ? 'passed' : 'stopped',
      title: passes >= 1 ? L.t("No errors in {0} pass{1}", "Ingen feil på {0} runde{2}", [passes, passes === 1 ? '' : 'es', passes === 1 ? '' : 'r']) : L('Stopped before a full pass, no errors so far', 'Stoppet før en hel runde, ingen feil så langt'),
      text: L.t("{0} GB{1} was tested with every test, without a single wrong bit.", "{0} GB{2} ble testet med alle testene, uten en eneste feil bit.", [gb(bytesTested), coverage ? ` (${coverage} % of your RAM)` : '', coverage ? ` (${coverage} % av RAM-en)` : '']),
      advice: [
        !enough && passes >= 1 ? L('One pass catches most problems. For EXPO/XMP or new memory, run Standard or Overnight to be sure.', 'Én runde fanger de fleste problemer. For EXPO/XMP eller nytt minne, kjør Standard eller Natt for å være sikker.') : null,
        expoOn ? L('Your memory runs at its EXPO/XMP speed, and it held up. 👍', 'Minnet kjører på EXPO/XMP-hastigheten, og det holdt. 👍') : null,
        coverage && coverage < 70 ? L('Some RAM was in use by Windows and open programs and could not be tested. For full coverage, run MemTest86 from a USB stick.', 'Noe RAM var i bruk av Windows og åpne programmer og kunne ikke testes. For full dekning, kjør MemTest86 fra en USB-pinne.') : null,
      ].filter(Boolean),
    };
  }
  const total = lanes.reduce((a, b) => a + b, 0) || 1;
  const top = lanes.map((n, i) => ({ lane: i, n })).sort((a, b) => b.n - a.n);
  const oneLane = top[0].n / total >= 0.7 && errors >= 3;
  const onlyFade = Object.keys(byTest).length === 1 && byTest.bitfade;
  const tests = Object.entries(byTest).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${(info[k] || {}).name || k} (${n})`).join(', ');
  let title, text;
  const advice = [];
  if (onlyFade) {
    title = L('Memory loses data when left alone', 'Minnet mister data når det står i ro');
    text = L('Only the bit fade test found errors. The memory forgets data between refreshes, which usually means heat or a weak module.', 'Bare bitfading-testen fant feil. Minnet glemmer data mellom oppfriskninger, som oftest på grunn av varme eller en svak brikke.');
    advice.push(L('Make sure the memory gets airflow, then test again.', 'Sørg for at minnet får luft, og test igjen.'));
    if (expoOn) advice.push(L('Try EXPO/XMP off or one step slower: fast profiles can also cause this.', 'Prøv EXPO/XMP av eller ett hakk tregere: raske profiler kan også gi dette.'));
  } else if (oneLane) {
    title = L.t("The same bit keeps failing (data bit {0})", "Den samme biten feiler hele tiden (databit {0})", [top[0].lane]);
    text = L.t("{0} % of the wrong bits are on one data line. That points to one faulty memory module or a bad slot contact, not to settings.", "{0} % av de feile bitene er på én datalinje. Det peker mot én defekt minnebrikke eller dårlig kontakt i et spor, ikke mot innstillinger.", [Math.round((top[0].n / total) * 100)]);
    advice.push(L('Turn the PC off, reseat the memory modules, and test again.', 'Slå av PC-en, sett minnebrikkene inn på nytt, og test igjen.'));
    advice.push(L('If it still fails, test one module at a time (same slot) to find the bad one. A faulty module is a warranty case.', 'Hvis det fortsatt feiler, test én brikke om gangen (samme spor) for å finne den dårlige. En defekt brikke er en garantisak.'));
  } else if (errors <= 2) {
    title = L.t("{0} memory error{1} found", "{0} minnefeil funnet", [errors, errors === 1 ? '' : 's']);
    text = L('A single wrong bit is enough to crash a game or corrupt a file, so the memory is not fully stable. With this few errors the pattern can not yet tell bad settings from a bad module.', 'Én feil bit er nok til å krasje et spill eller ødelegge en fil, så minnet er ikke helt stabilt. Med så få feil kan mønsteret ennå ikke skille dårlige innstillinger fra en dårlig brikke.');
    if (expoOn) advice.push(L('Your memory runs at its EXPO/XMP speed: that is the most likely cause. Turn EXPO/XMP off (or one step slower) and test again.', 'Minnet kjører på EXPO/XMP-hastigheten: det er den mest sannsynlige årsaken. Slå av EXPO/XMP (eller ett hakk tregere) og test igjen.'));
    advice.push(L('Run the test again (Standard or Overnight). More errors will show which kind of problem it is.', 'Kjør testen igjen (Standard eller Natt). Flere feil vil vise hva slags problem det er.'));
  } else {
    title = L('Memory errors: unstable', 'Minnefeil: ustabilt');
    text = L.t("{0} wrong value{1}, spread over many bits and addresses. That pattern points to memory that runs too fast or too tight for this PC, not to one broken spot.", "{0} feil verdi{2}, spredt over mange biter og adresser. Det mønsteret peker mot minne som kjører for raskt eller for stramt for denne PC-en, ikke mot ett ødelagt punkt.", [errors, errors === 1 ? '' : 's', errors === 1 ? '' : 'er']);
    if (expoOn) {
      advice.push(L('Your memory runs at its EXPO/XMP speed. Turn EXPO/XMP off in the BIOS and test again: if the errors go away, the profile is too much for this CPU/board.', 'Minnet kjører på EXPO/XMP-hastigheten. Slå av EXPO/XMP i BIOS og test igjen: forsvinner feilene, er profilen for mye for denne CPU-en/hovedkortet.'));
      advice.push(L('To keep most of the speed: try one step lower (for example 6000 → 5600 MT/s), or update the BIOS, which often improves memory stability on AMD.', 'For å beholde mest fart: prøv ett hakk lavere (for eksempel 6000 → 5600 MT/s), eller oppdater BIOS, som ofte gir bedre minnestabilitet på AMD.'));
    } else {
      advice.push(L('Make sure the memory runs at default settings (EXPO/XMP off, no manual timings), then test again.', 'Sørg for at minnet kjører på standardinnstillinger (EXPO/XMP av, ingen manuelle timinger), og test igjen.'));
      advice.push(L('If it fails at default settings: update the BIOS, reseat the modules, then test one module at a time to find a faulty one.', 'Feiler det på standardinnstillinger: oppdater BIOS, sett brikkene inn på nytt, og test én brikke om gangen for å finne en defekt.'));
    }
  }
  advice.push(L.t("Errors found by: {0}.", "Feil funnet av: {0}.", [tests]));
  return { verdict: 'errors', title, text, advice, topLanes: top.filter((x) => x.n).slice(0, 4) };
}

// Planned work: sweeps over the tested memory per pass, plus bit fade waits.
function plan(tests, bytes, passes, bitFadeMs) {
  const sweeps = TESTS.filter((t) => tests.includes(t.id)).reduce((s, t) => s + t.sweeps, 0);
  return { bytesPerPass: sweeps * bytes, waitPerPass: tests.includes('bitfade') ? 2 * bitFadeMs : 0, passes };
}

// Seconds for the whole run at a given total speed (bytes/s).
function estimate({ tests, bytes, passes, bitFadeMs }, speed) {
  const p = plan(tests, bytes, passes || 1, bitFadeMs);
  return Math.round(((p.bytesPerPass / speed) + p.waitPerPass / 1000) * (passes || 1));
}

// ---------- runner (main process) ----------
class MemTestRunner {
  constructor() { this.workers = []; this.state = null; this.ctrl = null; }

  // opts: { tests, passes (0 = until stopped), pct, threads, bitFadeSec, bytes? (override), inject? }
  async start(opts, mem) {
    if (this.state && this.state.running) throw new Error(L('A memory test is already running.', 'En minnetest kjører allerede.'));
    const tests = (opts.tests || TEST_IDS).filter((t) => TEST_IDS.includes(t));
    if (!tests.length) throw new Error(L('Pick at least one test.', 'Velg minst én test.'));
    // More than 16 threads adds no memory bandwidth (two or four memory channels
    // are saturated long before that), but every thread is a whole JavaScript
    // engine of its own, which costs memory and start-up time.
    const threads = Math.max(1, Math.min(Number(opts.threads) || defaultThreads(), os.cpus().length, MAX_THREADS));
    const total = opts.bytes || budget(mem, Number(opts.pct) || 90);
    const per = Math.floor(total / threads / 4096) * 4096;
    if (per < 16 * 2 ** 20) throw new Error(L('There is not enough free memory to test. Close some programs and try again.', 'Det er ikke nok ledig minne å teste. Lukk noen programmer og prøv igjen.'));
    const bitFadeMs = Math.max(0, Number(opts.bitFadeSec) || 0) * 1000;
    const runTests = bitFadeMs ? tests : tests.filter((t) => t !== 'bitfade');
    const passes = Math.max(0, Number(opts.passes) || 0);
    this.launch = { total, tests: runTests, passes, bitFadeMs, inject: opts.inject || null, memTotal: mem ? mem.total : os.totalmem(), retries: 0 };
    this.spawn(threads);
    return this.status();
  }

  // Start the threads. Called again with fewer threads if a thread is stopped
  // for running out of JavaScript memory while it reserves the test memory.
  spawn(threads) {
    const L0 = this.launch;
    const per = Math.floor(L0.total / threads / 4096) * 4096;
    this.ctrl = new SharedArrayBuffer(16);
    const seed = (Date.now() ^ (Math.random() * 2 ** 31)) >>> 0;
    const prev = this.state;
    this.state = {
      running: true, started: prev ? prev.started : Date.now(), tests: L0.tests, passes: L0.passes, threads, planned: per * threads, perWorker: per, bitFadeMs: L0.bitFadeMs,
      memTotal: L0.memTotal, allocated: 0, allocList: new Array(threads).fill(0), ready: 0, allocError: null, bufs: new Array(threads).fill(null),
      w: Array.from({ length: threads }, () => ({ bytesDone: 0, waitedMs: 0, pass: 0, test: '', errors: 0, passes: 0, done: false, lanes: new Array(64).fill(0), byTest: {}, heap: null })),
      errs: [], crash: null, reason: null, finished: null, retries: L0.retries, retryNote: prev ? prev.retryNote : null, heapAtCrash: null,
    };
    const st = this.state;
    // The test memory lives outside the JavaScript heap, but newer engines count it
    // against the heap limit, so give every thread room for its own share.
    const heapMb = (L0.inject && L0.inject.heapMb) || Math.min(65536, Math.ceil(per / 2 ** 20) + 1024);
    this.workers = [];
    for (let i = 0; i < threads; i++) {
      const w = new Worker(WORKER_SRC, { eval: true, resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 64 }, workerData: { bytes: per, tests: L0.tests, passes: L0.passes, bitFadeMs: L0.bitFadeMs, ctrl: this.ctrl, seed: (seed + i * 977) >>> 0, sharedSeed: seed, inject: L0.inject, id: i, threads } });
      w.on('message', (m) => { if (this.state === st && !st.retrying) this.onMessage(i, m); });
      w.on('error', (e) => {
        if (this.state !== st || st.retrying) return;
        const msg = (e && e.message) || String(e);
        // Out of JavaScript memory before the test really started: try again with half the threads.
        const oom = (e && e.code === 'ERR_WORKER_OUT_OF_MEMORY') || /memory limit|out of memory/i.test(msg);
        const early = st.w.every((x) => x.bytesDone === 0);
        if (oom && early && st.reason == null && L0.retries < 3 && threads > 1) {
          L0.retries++;
          st.retryNote = msg; st.retrying = true;
          const old = this.workers;
          this.haltAll();
          Promise.all(old.map((x) => x.terminate().catch(() => {}))).then(() => {
            if (this.state !== st) return;
            if (this.onRetry) this.onRetry({ from: threads, to: Math.max(1, Math.floor(threads / 2)), message: msg, heap: st.w.map((x) => x.heap) });
            if (st.reason) { st.retrying = false; for (const x of st.w) x.done = true; this.checkDone(); return; } // stopped meanwhile
            this.spawn(Math.max(1, Math.floor(threads / 2)));
          });
          return;
        }
        st.crash = st.crash || msg; st.heapAtCrash = st.w[i].heap; st.w[i].done = true; this.haltAll(); this.checkDone();
      });
      w.on('exit', () => { if (this.state !== st || st.retrying) return; st.w[i].done = true; this.checkDone(); });
      this.workers.push(w);
    }
  }

  onMessage(i, m) {
    const s = this.state; if (!s) return;
    const w = s.w[i];
    if (m.heap) w.heap = m.heap;
    if (m.t === 'alloc' || m.t === 'ready' || m.t === 'done') { if (m.allocated != null) { s.allocList[i] = m.allocated; s.allocated = s.allocList.reduce((a, b) => a + b, 0); } }
    if (m.t === 'ready') {
      s.ready++; if (m.allocError) s.allocError = m.allocError; s.bufs[i] = m.bufs || [];
      if (s.ready === s.threads) {
        // Hand every thread its neighbour's memory, then let them all start.
        const cross = s.bufs.every((b) => b.length > 0);
        this.workers.forEach((w, k) => w.postMessage({ t: 'peers', cross, bufs: cross ? s.bufs[(k + 1) % s.threads] : [] }));
        s.bufs = null;
        const c = new Int32Array(this.ctrl); Atomics.store(c, 1, 1); Atomics.notify(c, 1);
      }
    }
    if (m.t === 'p') {
      Object.assign(w, { bytesDone: m.bytesDone, waitedMs: m.waitedMs || 0, pass: m.pass, test: m.test, errors: m.errors, lanes: m.lanes, byTest: m.byTest });
      for (const e of m.errs || []) if (s.errs.length < 60) s.errs.push({ ...e, thread: i, pass: m.pass, at: Date.now() });
    }
    if (m.t === 'pass') w.passes = m.passes;
    if (m.t === 'crash') { s.crash = s.crash || m.message; this.haltAll(); }
    if (m.t === 'done') { w.done = true; w.passes = m.passes; this.checkDone(); }
  }

  // If one thread fails, the others must not wait for it at a barrier.
  haltAll() { const c = new Int32Array(this.ctrl); Atomics.store(c, 0, 1); Atomics.store(c, 1, 1); Atomics.notify(c, 0); Atomics.notify(c, 1); Atomics.notify(c, 3); }

  checkDone() {
    const s = this.state;
    if (!s || !s.running || !s.w.every((w) => w.done)) return;
    s.running = false;
    s.reason = s.reason || (s.crash ? 'crash' : s.allocated === 0 ? 'nomem' : 'done');
    s.finished = Date.now();
    this.workers = [];
    if (this.onFinish) this.onFinish(this.result());
  }

  async stop(reason = 'stopped') {
    if (!this.state || !this.state.running) return this.status();
    this.state.reason = reason;
    if (this.state.retrying) return this.status(); // the retry sees the reason and finishes
    this.haltAll();
    const ws = this.workers;
    await new Promise((r) => setTimeout(r, 1500));
    await Promise.all(ws.map((w) => w.terminate().catch(() => {})));
    for (const w of this.state.w) w.done = true;
    this.checkDone();
    return this.status();
  }

  totals() {
    const s = this.state;
    const lanes = new Array(64).fill(0); const byTest = {};
    let errors = 0, bytesDone = 0;
    for (const w of s.w) {
      errors += w.errors; bytesDone += w.bytesDone;
      w.lanes.forEach((n, i) => { lanes[i] += n; });
      for (const [k, n] of Object.entries(w.byTest)) byTest[k] = (byTest[k] || 0) + n;
    }
    return { errors, bytesDone, lanes, byTest, passes: Math.min(...s.w.map((w) => w.passes)) };
  }

  status() {
    const s = this.state;
    if (!s) return { running: false };
    const t = this.totals();
    const elapsed = ((s.finished || Date.now()) - s.started) / 1000;
    const p = plan(s.tests, s.allocated || s.planned, s.passes || 1, s.bitFadeMs);
    const done = t.bytesDone;
    // Threads wait for bit fade at the same time, so the longest wait is the time
    // nobody was testing. Speed is measured over the rest.
    const waited = Math.max(0, ...s.w.map((w) => w.waitedMs || 0)) / 1000;
    const working = elapsed - waited;
    const speed = working > (s.finished ? 0.1 : 2) && done > 0 ? done / working : 0;
    let progress = null, eta = null;
    if (s.passes) {
      const totalBytes = p.bytesPerPass * s.passes;
      progress = Math.min(1, done / totalBytes);
      if (speed > 0) eta = Math.max(0, Math.round((totalBytes - done) / speed + (p.waitPerPass / 1000) * Math.max(0, s.passes - t.passes)));
    } else {
      progress = (done / p.bytesPerPass) % 1;
    }
    const cur = s.w[0];
    return {
      running: s.running, started: s.started, elapsed: Math.round(elapsed), tests: s.tests, passes: s.passes, threads: s.threads,
      planned: s.planned, allocated: s.allocated, allocating: s.ready < s.threads, allocError: s.allocError, memTotal: s.memTotal,
      test: cur.test, pass: cur.pass, passesDone: t.passes, errors: t.errors, lanes: t.lanes, byTest: t.byTest, errs: s.errs.slice(-30),
      gbPerSec: speed / 2 ** 30, progress, eta, reason: s.reason, crash: s.crash, bitFadeMs: s.bitFadeMs, retries: s.retries, retryNote: s.retryNote, heapAtCrash: s.heapAtCrash,
    };
  }

  result() {
    const st = this.status();
    return { ...st, bytesTested: st.allocated, finished: this.state.finished };
  }
}

// ---------- pool of test processes (main process) ----------
// Electron keeps every ArrayBuffer of a process inside a 16 GB area (the V8
// sandbox); when that is full, the thread is stopped with "JS heap out of
// memory". So the test is split over processes of at most PER_PROCESS bytes
// each, every one running its own MemTestRunner.
const PER_PROCESS = 12 * 2 ** 30;

function defaultSpawn() {
  const script = require('path').join(__dirname, 'memtest-host.js');
  let up = null;
  try { const e = require('electron'); up = e && typeof e === 'object' ? e.utilityProcess : null; } catch {}
  if (up && typeof up.fork === 'function') {
    const c = up.fork(script, [], { serviceName: 'Fjordwatch memory test', stdio: 'pipe' });
    let err = '';
    if (c.stdout) c.stdout.on('data', () => {});
    if (c.stderr) c.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    return { send: (m) => c.postMessage(m), onMessage: (f) => c.on('message', f), onExit: (f) => c.on('exit', (code) => f(code, err)), kill: () => { try { c.kill(); } catch {} } };
  }
  const c = require('child_process').fork(script, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let err = '';
  if (c.stderr) c.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  return { send: (m) => { try { c.send(m); } catch {} }, onMessage: (f) => c.on('message', f), onExit: (f) => c.on('exit', (code) => f(code, err)), kill: () => { try { c.kill(); } catch {} } };
}

class MemTestPool {
  constructor(spawn = defaultSpawn) { this.spawn = spawn; this.hosts = []; this.state = null; }

  async start(opts, mem) {
    if (this.state && this.state.running) throw new Error(L('A memory test is already running.', 'En minnetest kjører allerede.'));
    const tests = (opts.tests || TEST_IDS).filter((t) => TEST_IDS.includes(t));
    if (!tests.length) throw new Error(L('Pick at least one test.', 'Velg minst én test.'));
    let threads = Math.max(1, Math.min(Number(opts.threads) || defaultThreads(), os.cpus().length, MAX_THREADS));
    const total = opts.bytes || budget(mem, Number(opts.pct) || 90);
    const perProc = opts.perProcess || PER_PROCESS;
    const procs = Math.max(1, Math.ceil(total / perProc));
    threads = Math.max(threads, procs);
    if (Math.floor(total / threads / 4096) * 4096 < 16 * 2 ** 20) throw new Error(L('There is not enough free memory to test. Close some programs and try again.', 'Det er ikke nok ledig minne å teste. Lukk noen programmer og prøv igjen.'));
    const bitFadeMs = Math.max(0, Number(opts.bitFadeSec) || 0) * 1000;
    const runTests = bitFadeMs ? tests : tests.filter((t) => t !== 'bitfade');
    const passes = Math.max(0, Number(opts.passes) || 0);
    this.state = { running: true, started: Date.now(), finished: null, tests: runTests, passes, bitFadeMs, memTotal: mem ? mem.total : os.totalmem(), reason: null, crash: null, procs, threads };
    this.hosts = [];
    const lang = (() => { try { return require('./i18n').getLang(); } catch { return 'en'; } })();
    for (let i = 0; i < procs; i++) {
      const t = Math.floor(threads / procs) + (i < threads % procs ? 1 : 0);
      const bytes = Math.floor((total * t) / threads / 4096) * 4096;
      const h = { i, threads: t, bytes, st: null, res: null, done: false, crash: null };
      const c = this.spawn();
      h.c = c;
      c.onMessage((m) => this.onHost(h, m));
      c.onExit((code, err) => {
        if (h.done) return;
        h.done = true;
        if (!h.res) {
          const tail = String(err || '').trim().split('\n').pop();
          h.crash = (tail ? tail + ' ' : '') + L.t('(test process {0} stopped with code {1})', '(testprosess {0} stoppet med kode {1})', [i + 1, code]);
          if (!this.state.reason) { this.state.crash = this.state.crash || h.crash; this.stopHosts('crash'); }
        }
        this.checkDone();
      });
      c.send({ t: 'start', lang, mem, opts: { tests: runTests, passes, bitFadeSec: bitFadeMs / 1000, threads: t, bytes, inject: i === 0 ? opts.inject || null : null } });
      this.hosts.push(h);
    }
    return this.status();
  }

  onHost(h, m) {
    if (!m || !this.state) return;
    if (m.t === 'status') h.st = m.st;
    if (m.t === 'retry' && this.onRetry) this.onRetry(m);
    if (m.t === 'fail') { h.crash = m.message; h.done = true; this.state.crash = this.state.crash || m.message; this.stopHosts('crash'); this.checkDone(); }
    if (m.t === 'finish') {
      h.res = m.res; h.st = m.res; h.done = true;
      if (m.res.crash && !this.state.reason) { h.crash = m.res.crash; this.state.crash = this.state.crash || m.res.crash; this.stopHosts('crash'); }
      this.checkDone();
    }
  }

  stopHosts(reason) {
    for (const h of this.hosts) if (!h.done) h.c.send({ t: 'stop', reason });
  }

  checkDone() {
    const s = this.state;
    if (!s || !s.running || !this.hosts.every((h) => h.done)) return;
    s.running = false;
    s.finished = Date.now();
    // Every process says goodbye by itself; make sure none is left behind.
    const hosts = this.hosts;
    const t = setTimeout(() => { for (const h of hosts) h.c.kill(); }, 3000);
    if (t.unref) t.unref();
    if (this.onFinish) this.onFinish(this.result());
  }

  async stop(reason = 'stopped') {
    const s = this.state;
    if (!s || !s.running) return this.status();
    s.reason = s.reason || reason;
    this.stopHosts(reason);
    await new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => (!s.running || Date.now() - t0 > 6000 ? resolve() : setTimeout(tick, 100));
      tick();
    });
    if (s.running) { for (const h of this.hosts) if (!h.done) { h.c.kill(); h.done = true; } this.checkDone(); }
    return this.status();
  }

  status() {
    const s = this.state;
    if (!s) return { running: false };
    const sts = this.hosts.map((h) => h.st).filter(Boolean);
    const sum = (k) => sts.reduce((a, x) => a + (Number(x[k]) || 0), 0);
    const lanes = new Array(64).fill(0); const byTest = {}; let errs = [];
    for (const x of sts) {
      (x.lanes || []).forEach((n, i) => { lanes[i] += n; });
      for (const [k, n] of Object.entries(x.byTest || {})) byTest[k] = (byTest[k] || 0) + n;
      errs = errs.concat(x.errs || []);
    }
    const allocated = sum('allocated');
    const planned = this.hosts.reduce((a, h) => a + h.bytes, 0);
    const weight = (x) => Number(x.allocated) || 0;
    const wsum = sts.reduce((a, x) => a + weight(x), 0);
    const progress = sts.length && wsum ? sts.reduce((a, x) => a + (Number(x.progress) || 0) * weight(x), 0) / wsum : 0;
    const etas = sts.map((x) => x.eta).filter((x) => x != null);
    const first = this.hosts[0] && this.hosts[0].st ? this.hosts[0].st : {};
    const crashHost = this.hosts.find((h) => h.crash);
    const reasons = this.hosts.map((h) => (h.res ? h.res.reason : null));
    const reason = s.running ? null : (s.crash || crashHost ? 'crash' : s.reason || (allocated === 0 ? 'nomem' : reasons.find((r) => r) || 'done'));
    return {
      running: s.running, started: s.started, elapsed: Math.round(((s.finished || Date.now()) - s.started) / 1000), tests: s.tests, passes: s.passes,
      threads: sts.length ? sum('threads') : s.threads, processes: s.procs, planned, allocated,
      allocating: s.running && (sts.length < this.hosts.length || sts.some((x) => x.allocating)),
      allocError: (sts.find((x) => x.allocError) || {}).allocError || null, memTotal: s.memTotal,
      test: first.test || '', pass: first.pass || 0, passesDone: sts.length ? Math.min(...sts.map((x) => x.passesDone || 0)) : 0,
      errors: sum('errors'), lanes, byTest, errs: errs.slice(-30),
      gbPerSec: sum('gbPerSec'), progress, eta: etas.length ? Math.max(...etas) : null,
      reason, crash: s.crash || (crashHost ? crashHost.crash : null), bitFadeMs: s.bitFadeMs,
      retries: sum('retries'), retryNote: (sts.find((x) => x.retryNote) || {}).retryNote || null,
      heapAtCrash: (sts.find((x) => x.heapAtCrash) || {}).heapAtCrash || null,
    };
  }

  result() {
    const st = this.status();
    return { ...st, bytesTested: st.allocated, finished: this.state.finished };
  }
}

const MAX_THREADS = 16;
function defaultThreads() { return Math.max(2, Math.min(os.cpus().length - 2, MAX_THREADS)); }

module.exports = { MemTestRunner, MemTestPool, PER_PROCESS, memtestWorker, WORKER_SRC, TESTS, TEST_IDS, TEST_INFO, diagnose, plan, estimate, budget, windowsMemory, linuxMemory, defaultThreads, MAX_THREADS };
