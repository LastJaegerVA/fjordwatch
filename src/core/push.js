// Phone notifications through ntfy (ntfy.sh or self-hosted) and Discord webhooks.
const { L } = require('./i18n');

const validNtfy = (u) => /^https:\/\/[\w.-]+(:\d+)?\/[\w-]{1,64}$/.test(String(u || ''));
const validDiscord = (u) => /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(String(u || ''));

async function send(fetchImpl, cfg, { title, body, priority = 'default', host }) {
  const jobs = [];
  if (cfg.ntfyUrl && validNtfy(cfg.ntfyUrl)) {
    jobs.push(fetchImpl(cfg.ntfyUrl, { method: 'POST', body: body || '', headers: { Title: encodeURIComponent(`${title}${host ? ' — ' + host : ''}`).replace(/%20/g, ' '), Priority: priority === 'high' ? '4' : '3', Tags: 'computer' } }).then((r) => { if (!r.ok) throw new Error('ntfy ' + r.status); }));
  }
  if (cfg.discordWebhook && validDiscord(cfg.discordWebhook)) {
    jobs.push(fetchImpl(cfg.discordWebhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'Fjordwatch', content: `**${title}**${host ? ' (' + host + ')' : ''}\n${body || ''}`.slice(0, 1900) }) }).then((r) => { if (!r.ok) throw new Error('Discord ' + r.status); }));
  }
  const res = await Promise.allSettled(jobs);
  const failed = res.filter((r) => r.status === 'rejected').map((r) => r.reason.message);
  return { sent: jobs.length - failed.length, failed };
}

module.exports = { send, validNtfy, validDiscord };
