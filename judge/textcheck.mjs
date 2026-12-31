// Text rules shared by the page judge and the repo check.

const FAKE = '(?:fictional|fictitious|synthetic|sample|dummy|mock(?:ed)?|fake|placeholder|simulated|made[- ]up|seeded|generated|invented|test)';
const SUBJECT = '(?:data(?:set)?s?|users?|customers?|accounts?|profiles?|names?|people|persons|transactions?|records|reviews?|testimonials?|listings?|orders?|patients?|entries|companies|characters|wallets?|members?|players?|numbers|figures|results)';
const SUBJECT_BEFORE = '(?:data(?:set)?s?|users?|customers?|accounts?|profiles?|names?|people|transactions?|records|reviews?|testimonials?|listings?|orders?|patients?|companies|characters|wallets?|members?|players?|numbers|figures|results|everything|all of (?:this|it))';
const STATE = '(?:fictional|fictitious|synthetic|fake|simulated|made[- ]up|not real|invented|sample(?: data)?|placeholders?|illustrative|mock(?:ed)?|for illustration(?: only)?|for demo(?:nstration)? purposes(?: only)?|demo[- ]only)';

const PATTERNS = [
  // "synthetic patient data", "fake users", "sample customer records"
  new RegExp(`\\b(?<!(?:non|not|un)[- ])${FAKE}\\s+(?:[a-z-]+\\s+)?${SUBJECT}\\b`, 'i'),
  // "demo data", "demo users" (only when directly adjacent)
  // (a "demo account" or "demo wallet" is a way to try it, not a claim about who uses it)
  new RegExp(`\\bdemo\\s+(?!accounts?\\b|wallets?\\b)${SUBJECT}\\b`, 'i'),
  // "all users shown here are fictional", "the data is simulated"
  new RegExp(`\\b${SUBJECT_BEFORE}\\b[^.!?\\n]{0,50}?\\b(?:are|is|were|was|remain)\\s+(?:all\\s+|entirely\\s+|purely\\s+|completely\\s+|currently\\s+)?${STATE}`, 'i'),
  /\bdemo[- ]only\b/i,
  /\bfor demo(?:nstration)? purposes only\b/i,
  /\bany resemblance to (?:real|actual) (?:persons|people|companies)/i,
  /\bnot real (?:users|people|customers|data)\b/i,
];

// "test data" is too common in READMEs about testing; only count it in a sentence that
// is clearly about what a visitor sees.
const IGNORE_IF_ONLY = [/\b(?:test|generated)\s+(?:[a-z-]+\s+)?(?:data|results?|numbers)\b/i];

/** Split into sentences, keeping lines apart. */
export function sentences(text) {
  return String(text || '')
    .split(/\n+/)
    .flatMap(line => line.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/))
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// A product that finds fakes ("identify fake profiles") is not saying its own users are fake.
const DETECTS = /\b(?:identif\w*|detect\w*|flag\w*|spot\w*|catch\w*|uncover\w*|expos\w*|prevent\w*|block\w*|fight\w*|combat\w*|screen\w* for|warn\w* (?:about|of)|guard\w* against|protect\w* against|filter\w* out)\b/i;
// A repo layout row ("| `data/` | Sample data |") describes a folder, not the users.
const FOLDER_ROW = /^\|?\s*-?\s*`[^`]*\/`/;

// A phrase of up to 6 words wholly inside quotes or backticks only names a thing
// ('1 "made-up users"', “sample data”, `fake users`); it is a mention, not a statement.
// Masked with spaces so positions in the sentence stay the same.
const MENTION = /"([^"\n]{1,80})"|“([^“”\n]{1,80})”|‘([^‘’\n]{1,80})’|`([^`\n]{1,80})`|(?<![\p{L}\p{N}])'([^'\n]{1,80})'(?![\p{L}\p{N}])/gu;
export function maskMentions(s) {
  return String(s || '').replace(MENTION, (all, ...g) => {
    const inner = g.slice(0, 5).find(x => x !== undefined) || '';
    return countWords(inner) <= 6 ? ' '.repeat(all.length) : all;
  });
}

/** Returns {quote, sentence} for the first sentence that says the data or users are not real, or null. */
export function findMadeUp(text, max = 160) {
  for (const s of sentences(text)) {
    const said = maskMentions(s);
    for (const re of PATTERNS) {
      const m = re.exec(said);
      if (!m) continue;
      if (IGNORE_IF_ONLY.some(r => r.test(m[0])) && !/\b(?:shown|here|this (?:app|demo|page|site)|on this)\b/i.test(s)) continue;
      if (DETECTS.test(said.slice(0, m.index)) || FOLDER_ROW.test(s)) continue;
      return { quote: clip(s, m.index, m[0].length, max), match: m[0] };
    }
  }
  return null;
}

function clip(s, at, len, max) {
  if (s.length <= max) return s;
  let start = Math.max(0, at - Math.floor((max - len) / 2));
  let end = Math.min(s.length, start + max);
  start = Math.max(0, end - max);
  let out = s.slice(start, end);
  if (start > 0) out = '…' + out.slice(1);
  if (end < s.length) out = out.slice(0, -1) + '…';
  return out;
}

export function countWords(text) {
  return (String(text || '').match(/\S+/g) || []).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
}
