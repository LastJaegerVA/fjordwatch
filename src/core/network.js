// Network: connection monitor (TCP connect times to two independent hosts,
// language independent and needs no admin rights), outage detection,
// speed tests via Cloudflare and summaries.
const net = require('net');
const dns = require('dns').promises;
const { L } = require('./i18n');

const TARGETS = [{ host: '1.1.1.1', port: 443, label: 'Cloudflare' }, { host: '8.8.8.8', port: 443, label: 'Google' }];

function tcpPing(host, port, timeout = 3000) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok ? Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10 : null); };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function probe() {
  const res = await Promise.all(TARGETS.map((t) => tcpPing(t.host, t.port)));
  let dnsMs = null;
  const t0 = Date.now();
  try { await dns.resolve4('cloudflare.com'); dnsMs = Date.now() - t0; } catch { dnsMs = null; }
  const ok = res.filter((x) => x != null);
  return { t: Date.now(), ms: ok.length ? Math.min(...ok) : null, lost: res.filter((x) => x == null).length, of: res.length, dnsMs };
}

// samples: [{t, ms, lost, of}] -> outages (both targets unreachable), stats.
function summarize(samples, intervalMs = 30000) {
  const outages = [];
  let cur = null;
  for (const s of samples) {
    const down = s.lost === s.of;
    if (down && !cur) cur = { start: s.t, end: s.t };
    else if (down && cur) cur.end = s.t;
    else if (!down && cur) { outages.push({ ...cur, end: cur.end + intervalMs }); cur = null; }
  }
  if (cur) outages.push({ ...cur, end: cur.end + intervalMs, ongoing: true });
  const ms = samples.map((s) => s.ms).filter((x) => x != null).sort((a, b) => a - b);
  const pct = (p) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * p))] : null);
  const lossPct = samples.length ? Math.round((samples.reduce((n, s) => n + s.lost, 0) / samples.reduce((n, s) => n + s.of, 0)) * 1000) / 10 : 0;
  const spikes = samples.filter((s) => s.ms != null && pct(0.5) != null && s.ms > Math.max(100, pct(0.5) * 4)).length;
  return {
    samples: samples.length, median: pct(0.5), p95: pct(0.95), lossPct, spikes,
    outages: outages.map((o) => ({ start: new Date(o.start).toISOString(), end: new Date(o.end).toISOString(), minutes: Math.max(1, Math.round((o.end - o.start) / 60000)), ongoing: !!o.ongoing })),
  };
}

// Speed test against Cloudflare's public speed endpoints (several streams
// in parallel so fast lines like 500/500 are measured properly).
async function speedTest(fetchImpl, { streams = 4, downBytes = 25e6, upBytes = 10e6, onProgress = () => {} } = {}) {
  const lat = [];
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    const r = await fetchImpl('https://speed.cloudflare.com/__down?bytes=0', { cache: 'no-store' });
    await r.arrayBuffer();
    lat.push(Date.now() - t0);
  }
  onProgress('download');
  let t0 = Date.now();
  const down = await Promise.all(Array.from({ length: streams }, async () => {
    const r = await fetchImpl(`https://speed.cloudflare.com/__down?bytes=${downBytes}`, { cache: 'no-store' });
    return (await r.arrayBuffer()).byteLength;
  }));
  const downSec = (Date.now() - t0) / 1000;
  onProgress('upload');
  const body = Buffer.alloc(upBytes, 97);
  t0 = Date.now();
  await Promise.all(Array.from({ length: streams }, async () => {
    const r = await fetchImpl('https://speed.cloudflare.com/__up', { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
    await r.text();
  }));
  const upSec = (Date.now() - t0) / 1000;
  lat.sort((a, b) => a - b);
  return {
    time: new Date().toISOString(),
    downMbps: Math.round((down.reduce((a, b) => a + b, 0) * 8) / downSec / 1e6),
    upMbps: Math.round((upBytes * streams * 8) / upSec / 1e6),
    latencyMs: lat[Math.floor(lat.length / 2)],
  };
}

function speedVerdict(result, plan) {
  if (!plan || !plan.down) return null;
  const d = Math.round((result.downMbps / plan.down) * 100);
  const u = plan.up ? Math.round((result.upMbps / plan.up) * 100) : null;
  const low = d < 70 || (u != null && u < 70);
  return {
    downPct: d, upPct: u, low,
    text: low
      ? L(`Below 70 % of your plan. Test again on a wired connection; if it stays low, restart the router and contact your provider.`, `Under 70 % av abonnementet. Test igjen med kablet tilkobling; er det fortsatt lavt, start ruteren på nytt og kontakt leverandøren.`)
      : L('In line with your plan.', 'I tråd med abonnementet ditt.'),
  };
}

module.exports = { tcpPing, probe, summarize, speedTest, speedVerdict, TARGETS };
