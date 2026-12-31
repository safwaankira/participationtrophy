// GitHub repo checks. All GitHub access goes through an injected ghFetch(path) that
// resolves {status, body} (body already parsed JSON), so tests use fixtures and
// production can use a gateway. Optional checkLink(url) resolves {status, code}.
import { findMadeUp, maskMentions } from '../judge/textcheck.mjs';

export const MAX_COMMITS = 300;
const PER_PAGE = 100;

export function parseRepoUrl(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!/^(www\.)?github\.com$/i.test(u.hostname)) return null;
  const [owner, repo] = u.pathname.split('/').filter(Boolean);
  if (!owner || !repo) return null;
  const name = repo.replace(/\.git$/, '');
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name)) return null;
  return { owner, repo: name };
}

const BADGE = /shields\.io|badgen\.net|badge\.fury|\/badge(?:\.svg)?|\/badges?\/|travis-ci|circleci\.com|codecov\.io|coveralls\.io|app\.netlify\.com\/sites\/.*\/deploys|vercel\.com\/button|deploy-button|forthebadge|\.svg(?:\?|$)|\.png(?:\?|$)|\.jpe?g(?:\?|$)|\.gif(?:\?|$)|\.webp(?:\?|$)/i;
const NOT_DEMO_HOST = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org|npmjs\.com|pypi\.org|crates\.io|nextjs\.org|react\.dev|reactjs\.org|vuejs\.org|svelte\.dev|kit\.svelte\.dev|tailwindcss\.com|vitejs\.dev|vite\.dev|nodejs\.org|python\.org|developer\.mozilla\.org|typescriptlang\.org|docs\.[\w-]+\.\w+|readthedocs\.io|stackoverflow\.com|wikipedia\.org|x\.com|twitter\.com|linkedin\.com|discord\.gg|discord\.com|t\.me|telegram\.me|medium\.com|dev\.to|opensource\.org|choosealicense\.com|creativecommons\.org|shields\.io|vercel\.com|netlify\.com|fly\.io|heroku\.com|render\.com|railway\.app|openai\.com|anthropic\.com|huggingface\.co\/docs|ethereum\.org|solidity\.readthedocs|getfoundry\.sh|book\.getfoundry\.sh|hardhat\.org|viem\.sh|wagmi\.sh|dorahacks\.io|devpost\.com|ethglobal\.com)$/i;
const VIDEO_HOST = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|loom\.com|streamable\.com|twitch\.tv|wistia\.com|vidyard\.com|tiktok\.com)$/i;
const DEMO_WORDS = /\b(demo|live|try|app|site|website|play|deployed|deployment|preview|launch|hosted|url|link|visit|open)\b/i;

/** Every link in a markdown/HTML README with its line number and text. */
export function readmeLinks(md) {
  const lines = String(md || '').split('\n');
  const out = [];
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    if (fence) return;
    const seen = new Set();
    const push = (href, text, image) => {
      href = href.trim().replace(/[)>.,;]+$/, '');
      if (seen.has(href)) return;
      seen.add(href);
      out.push({ href, text: (text || '').trim(), line: i, image: !!image });
    };
    // images first, so their URLs are known as images
    for (const m of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) push(m[2], m[1], true);
    for (const m of line.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) push(m[1], '', true);
    for (const m of line.matchAll(/(?<!!)\[((?:[^\[\]]|!\[[^\]]*\]\([^)]*\))*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const inner = m[1];
      const isImg = /^\s*!\[/.test(inner) && inner.replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim() === '';
      push(m[2], inner.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1'), isImg);
    }
    for (const m of line.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi)) push(m[1], m[2].replace(/<[^>]+>/g, ''), /<img/i.test(m[2]) && !m[2].replace(/<[^>]+>/g, '').trim());
    for (const m of line.matchAll(/(?<![("'=\w])(https?:\/\/[^\s<>()"'\]]+)/g)) push(m[1], '', false);
  });
  return out;
}

const hostOf = h => { try { return new URL(h).hostname.toLowerCase(); } catch { return ''; } };

/** Candidate demo links, preferred ones first, and video links. */
export function demoLinks(md) {
  const lines = String(md || '').split('\n');
  const links = readmeLinks(md);
  const demos = [], videos = [];
  for (const l of links) {
    if (!/^https?:\/\//i.test(l.href)) continue;
    const host = hostOf(l.href);
    if (!host) continue;
    if (VIDEO_HOST.test(host) || /\.(mp4|webm|mov)(\?|$)/i.test(l.href)) { videos.push(l.href); continue; }
    if (l.image || BADGE.test(l.href)) continue;
    if (NOT_DEMO_HOST.test(host)) continue;
    const near = [lines[l.line - 1], lines[l.line]].join(' ');
    const preferred = DEMO_WORDS.test(l.text) || DEMO_WORDS.test(near);
    demos.push({ href: l.href, text: l.text.slice(0, 80), preferred });
  }
  demos.sort((a, b) => (b.preferred - a.preferred));
  const uniq = [...new Map(demos.map(d => [d.href, d])).values()];
  return { demos: uniq, videos: [...new Set(videos)] };
}

const CLAIM_RES = [
  /(?<![\w/#=.-])\d+(?:\.\d+)?\s?%/,
  /\b\d+(?:\.\d+)?\s?[x×]\s+(?:faster|cheaper|smaller|quicker|better|more|less|lower|higher|speed-?up|throughput|reduction|improvement)/i,
  /\b\d+(?:\.\d+)?\s?[x×]\b(?=[^\n]*\b(?:faster|cheaper|speed|cost|latency|performance|than)\b)/i,
];
const FRACTION = /(?<![\w/.:-])(\d{1,4})\s?\/\s?(\d{1,4})(?![\w/.:-])/g;
const PROOF_DIRS = '(?:tests?|__tests__|spec|bench(?:mark)?s?|evals?|evaluation|proof|proofs|data|results?)';
const PATH_RE = new RegExp(`(?:^|[\\s\`(\\["'/])((?:\\.?\\/)?(?:[\\w.-]+\\/)*${PROOF_DIRS}(?:\\/[\\w./-]*)?|(?:[\\w.-]+\\/)*[\\w.-]*(?:test|bench|eval|proof|result)[\\w.-]*\\.\\w{1,5})(?=$|[\\s\`)\\]"',:;])`, 'gi');

function stripUrls(line) {
  return line.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\]\([^)]*\)/g, '] ').replace(/https?:\/\/\S+/g, ' ').replace(/<[^>]+>/g, ' ');
}

// A link counts as support unless it points at a video, a badge, or framework/social sites.
const CODE_HOST = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)$/i;
const isProofHost = h => !!h && !VIDEO_HOST.test(h) && (CODE_HOST.test(h) || !NOT_DEMO_HOST.test(h));

// A percentage or fraction is a claim only when the line (or its table header) reports a result:
// settings, thresholds, ranges, weights and versions ("within 2%", "0–100 %", "Windows 10/11") are not.
const RESULT_WORDS = /\b(?:faster|slower|quicker|cheaper|fewer|better|worse|reduc\w*|improv\w*|increas\w*|decreas\w*|boost\w*|sav(?:e|es|ed|ing|ings)|cuts?|accura\w*|precision|recall|auroc|auc|f1|success(?:ful)?|hit[- ]rate|win rate|uptime|outperform\w*|caught|miss(?:es|ed)?|correct(?:ly)?|showed|shows that|found that|benchmark\w*)\b/i;
const PEOPLE_AFTER = /(?:%|\d\s?\/\s?\d+)\s+(?:of\s+)?(?:all\s+|the\s+|our\s+)?(?:users|people|customers|patients|developers|teams|companies|respondents|participants|students|visitors)\b/i;

// A number given as a bound or a target ("within 2%", "less than 1.5%", "the 80% target") is a rule, not a result.
const BOUND = /(?:at least|at most|up to|within|below|above|under|over|more than|less than|min(?:imum)?|max(?:imum)?|[<>≤≥])\s*[~≈]?\d[\d.,]*\s?%|\d[\d.,]*\s?%\s+(?:target|threshold|limit|cap|goal|cut-?off)\b/gi;

/** A line is a claim if one of its sentences holds a result number and a result word. */
export function isClaimLine(line, context = '') {
  const parts = maskMentions(stripUrls(line)).split(/(?<=[.!?;])\s+(?=[A-Z*_(\["'`])/);
  return parts.some(p => isClaimSentence(p.replace(BOUND, ' '), context));
}

function isClaimSentence(s, context) {
  if (CLAIM_RES.slice(1).some(r => r.test(s))) return true; // "3x faster" carries its own comparison
  let numeric = CLAIM_RES[0].test(s);
  for (const m of numeric ? [] : s.matchAll(FRACTION)) {
    const a = +m[1], b = +m[2];
    const dateLike = ((b <= 12 && a <= 31) || (a <= 12 && b <= 31)) && /\b(19|20)\d\d\b/.test(s); // 25/12 or 12/25 next to a year
    if (b >= 2 && a <= b && !(a === 24 && b === 7) && !dateLike) { numeric = true; break; }
  }
  if (!numeric) return false;
  return RESULT_WORDS.test(s) || PEOPLE_AFTER.test(s) || (!!context && RESULT_WORDS.test(stripUrls(context)));
}

const TABLE_ROW = /^\s*\|/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** Claims with whether a link or an existing proof path sits within 3 lines. */
export function findClaims(md, treePaths = null) {
  const lines = String(md || '').split('\n');
  const claims = [];
  let fence = false;
  const pathExists = p => {
    if (!treePaths) return true; // tree unknown: accept the mention
    const clean = p.replace(/^\.?\//, '').replace(/\/$/, '');
    return treePaths.some(t => t === clean || t.startsWith(clean + '/'));
  };
  const support = i => {
    for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j++) {
      const l = lines[j];
      const links = readmeLinks(l).filter(x => !x.image && !BADGE.test(x.href));
      if (links.some(x => /^https?:\/\//.test(x.href) && isProofHost(hostOf(x.href)))) return { by: 'link', at: j + 1 };
      for (const x of links) if (!/^[a-z]+:/i.test(x.href) && !x.href.startsWith('#') && pathExists(x.href.split('#')[0])) return { by: 'path', at: j + 1, path: x.href };
      for (const m of l.matchAll(PATH_RE)) if (pathExists(m[1])) return { by: 'path', at: j + 1, path: m[1] };
    }
    return null;
  };
  let header = '';
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    if (fence) return;
    if (!TABLE_ROW.test(line)) header = '';
    else if (TABLE_RULE.test(lines[i + 1] || '')) { header = line; return; } // a table header is not a claim
    else if (TABLE_RULE.test(line)) return;
    if (!isClaimLine(line, header)) return;
    const s = support(i);
    claims.push({ line: line.trim().replace(/\s+/g, ' ').slice(0, 200), lineNo: i + 1, supported: !!s, by: s ? s.by : null, ...(s && s.path ? { path: s.path } : {}) });
  });
  return claims;
}

export function commitStats(dates) {
  const ts = dates.map(d => Date.parse(d)).filter(Number.isFinite).sort((a, b) => a - b);
  if (!ts.length) return { count: 0, first: null, last: null, days: 0, hours: null };
  const days = new Set(ts.map(t => new Date(t).toISOString().slice(0, 10))).size;
  return {
    count: ts.length,
    first: new Date(ts[0]).toISOString(),
    last: new Date(ts.at(-1)).toISOString(),
    days,
    hours: Math.round((ts.at(-1) - ts[0]) / 36e5 * 10) / 10,
  };
}

/** Check one GitHub repo. Never throws. */
export async function checkRepo(repoUrl, { ghFetch, checkLink = null } = {}) {
  const res = {
    repoUrl: String(repoUrl), owner: null, repo: null, ok: false, fork: false, private: false,
    commits: { count: 0, capped: false, first: null, last: null, days: 0, hours: null },
    homepage: null, demoLinks: [], videoLinks: [], liveLink: null, liveChecked: false,
    claims: [], madeUp: null, oneDayBuild: false, couldNotTell: [], errors: [],
  };
  const p = parseRepoUrl(repoUrl);
  if (!p) { res.couldNotTell.push('not a github.com/<owner>/<repo> address'); return res; }
  Object.assign(res, p);
  const base = `/repos/${p.owner}/${p.repo}`;
  const get = async path => { try { return await ghFetch(path); } catch (e) { return { status: 0, body: null, error: String(e.message || e) }; } };

  const meta = await get(base);
  if (meta.status !== 200 || !meta.body) {
    res.private = meta.status === 404 || meta.status === 403;
    res.couldNotTell.push(meta.status === 404 ? 'repo is private or missing' : `GitHub answered ${meta.status || 'nothing'}`);
    return res;
  }
  const m = meta.body;
  res.ok = true;
  res.fork = !!m.fork;
  res.homepage = m.homepage ? String(m.homepage).trim() || null : null;
  if (res.homepage && !/^https?:\/\//i.test(res.homepage)) res.homepage = 'https://' + res.homepage;

  // README
  let readme = '';
  const r = await get(`${base}/readme`);
  if (r.status === 200 && r.body) {
    readme = r.body.content ? Buffer.from(r.body.content, r.body.encoding || 'base64').toString('utf8') : (typeof r.body === 'string' ? r.body : '');
  } else res.couldNotTell.push(r.status === 404 ? 'no README' : `README: GitHub answered ${r.status}`);
  res.readmeChars = readme.length;

  // file tree, to confirm proof paths exist
  let tree = null;
  const t = await get(`${base}/git/trees/${encodeURIComponent(m.default_branch || 'HEAD')}?recursive=1`);
  if (t.status === 200 && t.body && Array.isArray(t.body.tree)) tree = t.body.tree.map(x => x.path);
  else res.couldNotTell.push('file list unavailable: proof paths taken on trust');

  // commits, up to 300
  const dates = [];
  let capped = false, commitErr = null;
  for (let page = 1; page <= MAX_COMMITS / PER_PAGE; page++) {
    const c = await get(`${base}/commits?per_page=${PER_PAGE}&page=${page}`);
    if (c.status === 409) break; // empty repository
    if (c.status !== 200 || !Array.isArray(c.body)) { commitErr = c.status; break; }
    for (const x of c.body) dates.push(x.commit?.author?.date || x.commit?.committer?.date);
    if (c.body.length < PER_PAGE) break;
    if (page === MAX_COMMITS / PER_PAGE) capped = true;
  }
  if (commitErr !== null) res.couldNotTell.push(`commits: GitHub answered ${commitErr}`);
  res.commits = { ...commitStats(dates), capped };

  // one-day build: a single commit, or 2+ all within 24 h. Never for forks or 300+ commits.
  const cs = res.commits;
  res.oneDayBuild = commitErr === null && !res.fork && !capped && cs.count >= 1 && (cs.count === 1 || cs.hours <= 24);

  const d = demoLinks(readme);
  res.demoLinks = d.demos.slice(0, 10);
  res.videoLinks = d.videos.slice(0, 10);
  res.claims = findClaims(readme, tree).slice(0, 20);
  const mu = findMadeUp(readme.replace(/```[\s\S]*?```/g, ' '));
  res.madeUp = mu ? mu.quote : null;

  // a working demo: homepage first, then preferred README links, max 4 tries
  const candidates = [...new Set([res.homepage, ...res.demoLinks.map(x => x.href)].filter(Boolean))].slice(0, 4);
  res.demoCandidates = candidates;
  if (checkLink && candidates.length) {
    res.liveChecked = true;
    const tried = [];
    for (const href of candidates) {
      let s;
      try { s = await checkLink(href); } catch (e) { s = { status: null, code: 'ERROR' }; }
      tried.push({ href, status: s.status ?? s.code ?? null });
      if (s.status !== null && s.status !== undefined && s.status < 400) { res.liveLink = { href, status: s.status }; break; }
      // blocked by bot protection: it answers, so count it as alive but say so
      if ([401, 403, 429, 999].includes(s.status)) { res.liveLink = { href, status: s.status, unsure: true }; break; }
    }
    res.liveTried = tried;
  }
  return res;
}
