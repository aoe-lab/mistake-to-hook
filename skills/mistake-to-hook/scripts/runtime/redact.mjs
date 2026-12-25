// Masks secrets in text. Pattern based, so it can miss formats it does not know.
const MASK = '__REDACTED__'; // means nothing to a shell, so a masked command can still be replayed
const NAMES =
  'password|passwd|passphrase|secret|token(?!i[sz]|_?(?:count|limit|budget|usage)|s[\\w-]{0,40}["\']?\\s*[:=]\\s*\\d{1,9}(?![\\w.-]))|api[_-]?key|access[_-]?key|private[_-]?key|credential|[_-]pass(?![a-z])|[_-]pwd(?![a-z])';
// A value: \"escaped quotes\", "double", 'single', or up to the next separator. A comma ends it only before a space or a quote.
const QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;
// abc'def ghi': more quoted text belongs to the same word. After a quote that closes an outer one comes a space or one of the signs below.
const PIECE = String.raw`"[^\s"',;:&|()<>{}\[\]\\/][^"\n]*"|'[^\s"',;:&|()<>{}\[\]\\/][^'\n]*'`;
const VALUE = String.raw`(?:\\+"[^"\\\n]*|${QUOTED}|(?:[^\s"',;&)}\\]|,(?=[^\s"'])|\\[^\w\s"'\\]|\\ )+(?:${PIECE})*)`;
const ARGUMENT = String.raw`(?:${QUOTED}|(?:\\.|[^\s"'\\;&|])+)(?:${PIECE}|(?<=:)(?:${QUOTED})|(?<=["'])[^\s"';&|)]+)*`;
// The start of a curl command: quoted text, continued lines and escaped characters belong to it.
const CURL = String.raw`\b(?:curl|wget)\b(?:\\\r?\n|\\.|${QUOTED}|[^\n|;&"'\\]){0,500}?`;
const CHAIN = String.raw`(?:\\\r?\n|\\.|${QUOTED}|[^\n|;&"'\\]){0,500}?`; // the rest of one command up to an option
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, MASK],
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/)(?:[^\s/'"]+|[^\s/:@'"]{0,200}:[^\s@'"]{1,500})@/gi, `$1${MASK}@`],
  // A header inside quotes is masked up to the closing quote, a header line up to its end, anything else up to a space.
  [/((["'])authorization\s*:\s*)((?:bearer|basic|token|digest)\s+)?(?:(?!\2)[^\n])+/gi, `$1$3${MASK}`],
  [/^([<>*\s]{0,10}authorization\s*:\s*)((?:bearer|basic|token|digest)\s+)?[^\n]+/gim, `$1$2${MASK}`],
  [
    /\b(authorization\\*["'`]?\s*(?::=|=>|[:=]|(?<=["'`])\s*,)\s*\\*(["'`]))((?:bearer|basic|token|digest)\s+)?(?:(?!\2)[^\n\\])+/gi,
    `$1$3${MASK}`,
  ],
  [/\b(authorization\s*[:=]\s*)((?:bearer|basic|token|digest)\s+)?[^\s"';&|[]+/gi, `$1$2${MASK}`],
  [/\b(bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, `$1${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, MASK],
  [
    /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}|\bnpm_[A-Za-z0-9]{20,}|\bxox[a-z]-[\w-]{10,}|\bAKIA[A-Z0-9]{12,}|\bAIza[\w-]{30,}/g,
    MASK,
  ],
  [
    new RegExp(String.raw`((?:^|[\s"'{,;(&?\\=/:])[\w.-]{0,200}(?:${NAMES})[\w-]{0,200}\\*["']?\s*(?::=|=>|={1,3}|:)\s*)${VALUE}`, 'gim'),
    `$1${MASK}`,
  ],
  [
    new RegExp(String.raw`(\s--?[\w-]{0,100}(?:password|passwd|passphrase|token|secret|api-key|access-key)(?:[ \t]+|=))${ARGUMENT}`, 'gi'),
    `$1${MASK}`,
  ],
  [
    new RegExp(String.raw`(${CURL}\s(?:-[#0-9aBfgGiIjJklLMnNOpqRsSvZ]*[uU]|--(?:proxy-)?user)(?:[ \t=]|\\\r?\n)*)${ARGUMENT}`, 'g'),
    `$1${MASK}`,
  ],
  [
    new RegExp(
      String.raw`(\bsshpass[ \t]+-p[ \t]*|(?:^|[\n;&|]|\bsudo)[ \t]*mysql(?:dump|admin)?[ \t][^\n|;&]{0,500}?(?<=\s)-p)${ARGUMENT}`,
      'g',
    ),
    `$1${MASK}`,
  ],
  // Options that hold a secret only in these programs.
  [
    new RegExp(
      String.raw`(\b(?:(?:docker|podman|nerdctl|buildah)[ \t]+login|helm[ \t]+registry[ \t]+login)\b${CHAIN}[ \t]-p[ \t=]*)${ARGUMENT}`,
      'g',
    ),
    `$1${MASK}`,
  ],
  [new RegExp(String.raw`(\bredis-cli\b${CHAIN}[ \t]-a[ \t]*)${ARGUMENT}`, 'g'), `$1${MASK}`],
  [new RegExp(String.raw`(\bopenssl\b${CHAIN}[ \t](?:-k[ \t]+|-pass(?:in|out)?[ \t]+["']?pass:))${ARGUMENT}`, 'g'), `$1${MASK}`],
  [
    new RegExp(
      String.raw`(\baws[ \t]+configure[ \t]+set[ \t]+(?:[\w.-]+\.)?(?:aws_secret_access_key|aws_session_token)[ \t]+)${ARGUMENT}`,
      'g',
    ),
    `$1${MASK}`,
  ],
  [/(\bhttps:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/)[^\s"'<>)]+/g, `$1${MASK}`],
  [/((?:\s-[a-z]*H|--header)[ \t=]*(["'])[\w-]*-(?:auth|key)[\w-]*\s*:\s*)(?:(?!\2)[^\n])+/gi, `$1${MASK}`],
];

export function redact(text) {
  let out = String(text ?? '');
  for (const [re, to] of RULES)
    out = out.replace(re, (all, ...groups) => to.replace(/\$(\d)/g, (_, n) => (typeof groups[n - 1] === 'string' ? groups[n - 1] : '')));
  return out;
}
