// secretfield.js — fields whose value must never leave the page: passwords, one-time codes, cards.
//
// 🔴 Chrome fills saved logins in by itself, so a login page held the real password before anyone
//    typed, and `read` printed it (reported 2026-12-02).
// 🔵 ponytail: an eval that encodes the value (base64, split up) and a screenshot of a password the
//    page itself is showing are not caught — eval can compute anything it can see.

// Runs IN THE PAGE. Self-contained: it is sent as source.
function isSecret(n) {
  if (!n || !('value' in n) || !/^(input|textarea)$/i.test(n.tagName)) return false;
  const type = (n.type || '').toLowerCase();
  if (/^(button|submit|reset|image|checkbox|radio|file|range|color)$/.test(type)) return false;
  if (type === 'password') return true;
  if (/(^|\s)(current-password|new-password|one-time-code|cc-(number|csc|exp))/i.test(n.getAttribute('autocomplete') || '')) return true;
  // Shown with a "show password" button the type becomes text: the name and the label stay.
  const css = getComputedStyle(n);
  if (css.webkitTextSecurity && css.webkitTextSecurity !== 'none') return true;
  const words = [n.name, n.id, n.placeholder, n.getAttribute('aria-label'), ...[...(n.labels || [])].map((l) => l.innerText)]
    .join(' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  return /passw|passcode|passphrase|pwd|\bpass\b|(^|[^a-z])pw([^a-z]|$)|\botp\b|(^|[^a-z])(cvc|cvv)([^a-z]|$)|card.?num|비밀번호|패스워드|인증번호|카드번호/i.test(words);
}

// Runs IN THE PAGE: what the secret fields hold now, open shadow roots included.
function valuesInPage(secret) {
  const out = [];
  const walk = (root) => {
    for (const n of root.querySelectorAll('*')) {
      if (n.value && secret(n)) out.push(n.value);
      if (n.shadowRoot) walk(n.shadowRoot);
    }
  };
  walk(document);
  return [...new Set(out)];
}
const VALUES = `(${valuesInPage})(${isSecret})`;

// Every frame of a playwright page. Throws when the main frame cannot be asked.
async function valuesOf(page) {
  const ask = (f) => Promise.race([
    f.evaluate(VALUES),
    new Promise((_, no) => { setTimeout(() => no(new Error('no answer in 3s')), 3000); }),
  ]);
  const main = page.mainFrame();
  const rest = await Promise.all(page.frames().filter((f) => f !== main).map((f) => ask(f).catch(() => [])));
  return [...new Set([...await ask(main), ...rest.flat()])];
}

const HIDDEN = '(hidden)';
// A short value (a 3-digit code) only as the whole answer: inside text it would hit everything.
function hide(out, values) {
  if (!values.length) return out;
  if (typeof out === 'string') {
    let s = values.includes(out) ? HIDDEN : out;
    for (const v of [...values].sort((a, b) => b.length - a.length)) {
      if (v.length < 4) continue;
      for (const t of [v, JSON.stringify(v).slice(1, -1)]) s = s.split(t).join(HIDDEN);
    }
    return s;
  }
  if (typeof out === 'number') return values.includes(String(out)) ? HIDDEN : out;
  if (Array.isArray(out)) return out.map((x) => hide(x, values));
  if (out && typeof out === 'object') return Object.fromEntries(Object.entries(out).map(([k, v]) => [hide(k, values), hide(v, values)]));
  return out;
}

// Runs `fn` (an eval) and hides what the secret fields held before or after it.
// 🔴 Not asked before → not run: it would be let out unchecked. After it the page may have moved on.
async function guarded(values, fn) {
  let before;
  try { before = await values(); } catch (e) { throw new Error(`eval not run — the page's password fields could not be checked (${e.message.split('\n')[0]})`); }
  const all = async () => [...new Set([...before, ...await values().catch(() => [])])];
  try { const out = await fn(); return hide(out, await all()); } catch (e) { throw new Error(hide(e.message, await all())); }
}

module.exports = { isSecret, valuesInPage, VALUES, valuesOf, hide, guarded };
