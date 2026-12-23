// Masks secrets in text. Pattern based, so it can miss formats it does not know.
const MASK = '[REDACTED]';
const NAMES = 'password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|[_-]pass|[_-]pwd';
// A value: \"escaped quotes\", "double", 'single', or up to the next separator.
const VALUE = String.raw`(?:\\+"[^"\\\n]*|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|[^\s"',;&)}\\]+)`;
const ARGUMENT = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|[^\s"']+)`;
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, MASK],
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/)(?:[^\s/'"]+|[^\s/:@'"]{0,200}:[^\s@'"]+)@/gi, `$1${MASK}@`],
  [/\b(authorization\\*["']?\s*[:=]\s*\\*["']?)((?:bearer|basic|token|digest)\s+)?[^"'\n\\]+/gi, `$1$2${MASK}`],
  [/\b(bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, `$1${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, MASK],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}|\bnpm_[A-Za-z0-9]{20,}|\bxox[a-z]-[\w-]{10,}|\bAKIA[A-Z0-9]{12,}|\bAIza[\w-]{30,}/g, MASK],
  [new RegExp(String.raw`((?:^|[\s"'{,;(&?\\])[\w.-]{0,200}(?:${NAMES})[\w-]{0,200}\\*["']?\s*[=:]\s*)${VALUE}`, 'gim'), `$1${MASK}`],
  [new RegExp(String.raw`(\s--?[\w-]{0,100}(?:password|passwd|passphrase|token|secret|api-key|access-key)(?:[ \t]+|=))${ARGUMENT}`, 'gi'), `$1${MASK}`],
  [new RegExp(String.raw`(\s(?:-u|--user)[ \t=]*["']?[^\s:"']{1,200}:)[^\s"']+`, 'g'), `$1${MASK}`],
  [new RegExp(String.raw`(\bsshpass[ \t]+-p[ \t]*|\bmysql(?:dump|admin)?\b[^\n|;&]{0,500}?\s-p)${ARGUMENT}`, 'g'), `$1${MASK}`],
];

export function redact(text) {
  let out = String(text ?? '');
  for (const [re, to] of RULES) out = out.replace(re, (all, ...groups) => to.replace(/\$(\d)/g, (_, n) => (typeof groups[n - 1] === 'string' ? groups[n - 1] : '')));
  return out;
}
