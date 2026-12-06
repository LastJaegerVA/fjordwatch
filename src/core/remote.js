// Read-only status page on the local network (for your phone or another
// PC running Fjordwatch). Off by default. Every request needs the secret
// token; nothing can be changed through it.
const http = require('http');
const os = require('os');
const crypto = require('crypto');

let server = null;

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) out.push(a.address);
    }
  }
  return out;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(st, lang) {
  const nb = lang === 'nb';
  const t = (en, no) => (nb ? no : en);
  const sev = { high: '#e5636b', medium: '#e9a84a', low: '#7fa7c9' };
  const probs = (st.problems || []).map((p) => `<li><b style="color:${sev[p.severity] || '#8ba3b8'}">${esc(p.severity)}</b> ${esc(p.title)} <span class="m">${p.count}×</span></li>`).join('') || `<li class="ok">${t('No problems', 'Ingen problemer')}</li>`;
  const temps = (st.temps || []).map((x) => `<li>${esc(x.name)} <b>${esc(x.value)} ${esc(x.unit)}</b></li>`).join('');
  return `<!DOCTYPE html><html lang="${nb ? 'nb' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fjordwatch — ${esc(st.host)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0d1620;color:#e4edf5;margin:0;padding:16px}h1{font-size:20px;margin:0 0 4px}.m{color:#8ba3b8}.card{background:#132130;border:1px solid #243a50;border-radius:12px;padding:12px 14px;margin:12px 0}.score{font-size:40px;font-weight:700}ul{padding-left:18px;margin:6px 0}.ok{color:#5cc48c}a{color:#4fb3d9}</style></head><body>
<h1>${esc(st.host)}</h1><div class="m">Fjordwatch ${esc(st.version)} · ${t('updated', 'oppdatert')} ${esc(new Date(st.time).toLocaleString(nb ? 'nb-NO' : 'en-GB'))}${st.game ? ' · 🎮 ' + esc(st.game) : ''}</div>
<div class="card"><div class="score">${st.health ? st.health.score : '–'}</div><div>${st.health ? esc(st.health.label) : ''}</div></div>
<div class="card"><b>${t('Problems (last 2 days)', 'Problemer (siste 2 dager)')}</b><ul>${probs}</ul></div>
${temps ? `<div class="card"><b>${t('Temperatures', 'Temperaturer')}</b><ul>${temps}</ul></div>` : ''}
<div class="card"><b>${t('Updates waiting', 'Ventende oppdateringer')}:</b> ${st.updates == null ? '–' : st.updates}</div>
<div class="card"><a href="guide?token=${esc(st.token)}">${t('Boot repair guide', 'Veiledning for oppstartsreparasjon')}</a></div>
<p class="m">${t('Read-only. Nothing can be changed from this page.', 'Bare lesing. Ingenting kan endres fra denne siden.')}</p></body></html>`;
}

// getStatus(): Promise<object>, getGuideHtml(): string
function start({ port, token, getStatus, getGuideHtml, lang }) {
  stop();
  const hits = new Map();
  server = http.createServer(async (req, res) => {
    const ip = req.socket.remoteAddress || '';
    const now = Date.now();
    const h = (hits.get(ip) || []).filter((x) => now - x < 60000);
    h.push(now); hits.set(ip, h);
    if (h.length > 60) { res.writeHead(429); return res.end(); }
    const url = new URL(req.url, 'http://x');
    const tok = url.searchParams.get('token') || (req.headers.authorization || '').replace(/^Bearer /, '');
    const common = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" , 'Referrer-Policy': 'no-referrer' };
    if (req.method !== 'GET') { res.writeHead(405, common); return res.end(); }
    if (!safeEqual(tok, token)) { res.writeHead(401, { ...common, 'Content-Type': 'text/plain' }); return res.end('Fjordwatch: token required'); }
    try {
      if (url.pathname === '/api/status') {
        const st = await getStatus();
        res.writeHead(200, { ...common, 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(st));
      }
      if (url.pathname === '/guide') {
        res.writeHead(200, { ...common, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(getGuideHtml());
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const st = await getStatus();
        res.writeHead(200, { ...common, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(page({ ...st, token }, lang()));
      }
      res.writeHead(404, common); res.end();
    } catch (e) {
      res.writeHead(500, { ...common, 'Content-Type': 'text/plain' }); res.end('error');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve({ port, urls: lanAddresses().map((a) => `http://${a}:${port}/?token=${token}`) }));
  });
}

function stop() { if (server) { try { server.close(); } catch {} server = null; } }
const running = () => !!server;
const newToken = () => crypto.randomBytes(18).toString('base64url');

// Fetch another PC's status (its remote page must be on).
async function fetchOther(fetchImpl, pc) {
  const base = String(pc.url).replace(/\/+$/, '').replace(/\/\?token=.*$/, '');
  if (!/^https?:\/\/[\w.-]+(:\d+)?$/.test(base)) throw new Error('Invalid address');
  const r = await fetchImpl(`${base}/api/status`, { headers: { Authorization: 'Bearer ' + pc.token } });
  if (r.status === 401) throw new Error('Wrong token');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

module.exports = { start, stop, running, newToken, lanAddresses, fetchOther, page, safeEqual };
