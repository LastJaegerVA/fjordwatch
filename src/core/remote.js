// Read-only status page on the local network (for your phone or another
// PC running Fjordwatch). Off by default. Every request needs the secret
// token; nothing can be changed through it.
const http = require('http');
const os = require('os');
const crypto = require('crypto');

let server = null;

// Tailscale gives every device an address in 100.64.0.0/10.
const isTailscale = (ip) => { const m = /^100\.(\d+)\./.exec(ip); return !!m && +m[1] >= 64 && +m[1] <= 127; };

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address) || isTailscale(a.address))) out.push(a.address);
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

// The overview page (kept for callers that render it directly).
function page(st, lang) {
  const t = st.tests || {};
  return require('./remote-pages').render('', st, { token: st.token, lang, host: st.host, version: st.version, live: !!((t.stress && t.stress.running) || (t.mem && t.mem.running)) });
}

const pages = require('./remote-pages');

// getStatus(): Promise<object> for the overview and /api/status,
// getSection(name): Promise<object> for the other pages, getGuideHtml(): string
function start({ port, token, getStatus, getSection, getGuideHtml, lang }) {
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
      const section = url.pathname === '/index.html' ? '' : url.pathname.replace(/^\/+|\/+$/g, '');
      if (pages.sectionIds().includes(section) && (section === '' || getSection)) {
        const st = await getStatus();
        const data = section === '' ? st : await getSection(section);
        const t = st.tests || {};
        const live = !!((t.stress && t.stress.running) || (t.mem && t.mem.running));
        res.writeHead(200, { ...common, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(pages.render(section, data, { token, lang: lang(), host: st.host, version: st.version, live }));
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

module.exports = { start, stop, running, newToken, lanAddresses, isTailscale, fetchOther, page, safeEqual };
