// Optional "Ask Claude" diagnosis. Sends the problem report the user has
// already seen to the Anthropic API with the user's own key.
const { L, getLang, LANGS } = require('./i18n');

const API = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MAX_REPORT = 24000;

function buildPrompt(report, question) {
  const lang = LANGS.find((l) => l.code === getLang()) || LANGS[0];
  const system = [
    'You are a careful PC troubleshooting expert helping a home user.',
    'You get a diagnostic report from Fjordwatch, a PC maintenance app (Windows or Linux).',
    'Give the most likely causes ranked by probability, with the evidence from the report for each.',
    'Then give concrete next steps in order, starting with the safest and cheapest.',
    'Say clearly when the evidence is weak. Never recommend registry hacks, disabling security features or random "optimizer" tools.',
    'Do not invent facts that are not in the report; if you need more information, say what to check.',
    'Keep it under 400 words. Use short headings and bullet points.',
    `Answer in ${lang.code === 'nb' ? 'Norwegian (bokmål)' : lang.code === 'en' ? 'English' : lang.name}.`,
  ].join(' ');
  const user = `${question ? 'Question from the user: ' + question + '\n\n' : ''}Fjordwatch report:\n\n${report.slice(0, MAX_REPORT)}`;
  return { system, user };
}

async function askClaude({ apiKey, model, report, question, fetchImpl }) {
  if (!apiKey) throw new Error(L('Add your Anthropic API key in Settings first.', 'Legg inn Anthropic API-nøkkelen din i Innstillinger først.'));
  const { system, user } = buildPrompt(report, question);
  const res = await fetchImpl(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: model || DEFAULT_MODEL, max_tokens: 1500, system, messages: [{ role: 'user', content: user }] }),
  });
  const body = await res.text();
  let data;
  try { data = JSON.parse(body); } catch { data = null; }
  if (!res.ok) {
    const msg = data && data.error ? data.error.message : body.slice(0, 200);
    if (res.status === 401) throw new Error(L('The API key was not accepted.', 'API-nøkkelen ble ikke godtatt.'));
    throw new Error(`Anthropic API ${res.status}: ${msg}`);
  }
  const answer = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
  return { answer, model: data.model, tokens: data.usage ? data.usage.input_tokens + data.usage.output_tokens : null };
}

module.exports = { askClaude, buildPrompt, DEFAULT_MODEL, MAX_REPORT };
