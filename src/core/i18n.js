// Minimal two-language helper for text produced in the main process.
// Usage: L('English text', 'Norsk tekst')
let lang = 'en';

module.exports = {
  setLang(l) { lang = l === 'nb' ? 'nb' : 'en'; },
  getLang() { return lang; },
  L(en, nb) { return lang === 'nb' && nb ? nb : en; },
};
