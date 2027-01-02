// Findings to verdict. Pure functions: no I/O, no clock, no randomness.
// Code decides the reason; a model may only offer the award title and the clerk line,
// and checkLine() throws out anything it could have made up.

export const THRESHOLDS = {
  slowMs: 5000,          // first useful text or image later than 5.0 s
  wordsFirstScreen: 180, // over 180 visible words at 1280x800
  oneDayHours: 24,
  awardMax: 34,
  clerkMax: 140,
};

// Severity order from SPEC.md.
export const ORDER = ['broken_page', 'locked_door', 'slow', 'too_much_to_read', 'missing_piece', 'no_live_page', 'one_day_build', 'made_up_user', 'unproven_claim', 'sideways_scroll', 'default_title', 'no_preview'];

// Findings with no loss of their own borrow the closest loss from this pool.
export const FLOP_POOL = { sideways_scroll: 'wrong_first_impression', default_title: 'wrong_first_impression', no_preview: 'wrong_first_impression' };

// Untouched framework defaults, compared case-insensitively after trim.
export const DEFAULT_TITLES = ['', 'Vite App', 'Vite + React', 'Vite + React + TS', 'Vite + Vue', 'Vite + Svelte', 'Create Next App', 'React App', 'Next.js App', 'Document', 'Untitled', 'Untitled Document', 'Home', 'index', 'My App', 'My Google AI Studio App', 'Svelte app', 'Nuxt App', 'Lovable App', 'v0 App'];
const DEFAULT_SET = new Set(DEFAULT_TITLES.map(t => t.toLowerCase()));
export const isDefaultTitle = t => DEFAULT_SET.has(String(t ?? '').trim().toLowerCase());

const secs = ms => (Math.round(ms / 100) / 10).toFixed(1);

/** Apply the SPEC table. Returns {findings, checked, couldNotTell}. */
export function evaluate(page, repo) {
  const found = {};
  const checked = [];
  const cnt = [];
  const mark = (check, result, value) => checked.push({ check, result, ...(value !== undefined ? { value } : {}) });
  const add = (reason, evidence, say) => { found[reason] = { reason, evidence, say }; };
  const notVisited = page && (page.refused || page.notJudged);
  const pageVisited = page && !notVisited;

  if (page) {
    for (const c of page.couldNotTell || []) cnt.push(c);
    if (notVisited) {
      for (const k of ['broken_page', 'locked_door', 'slow', 'too_much_to_read', 'missing_piece', 'sideways_scroll', 'default_title', 'no_preview']) mark(k, "couldn't tell", page.refused ? 'not visited' : 'not judged');
    } else if (page.asleep) {
      // The host showed its own "waking up" page: the app exists, a judge waits, and nothing
      // else on the first screen is the project's.
      add('slow', { asleep: page.asleep, url: page.finalUrl || page.url }, `The host showed "${page.asleep.slice(0, 60)}" instead of the app: it was asleep, and a judge waits while it wakes.`);
      mark('slow', 'flagged', 'asleep');
      for (const k of ['broken_page', 'locked_door', 'too_much_to_read', 'missing_piece', 'sideways_scroll', 'default_title', 'no_preview']) mark(k, "couldn't tell", 'host was waking the app');
    } else {
      // broken_page
      const errs = page.errors || [];
      const noResp = errs.find(e => /^no response in/.test(e));
      const noDns = errs.find(e => /does not resolve/.test(e));
      if (page.status !== null && page.status >= 400) add('broken_page', { status: page.status, url: page.finalUrl || page.url }, `The page answered HTTP ${page.status}.`);
      else if (noResp) add('broken_page', { error: noResp, url: page.url }, `No response in ${noResp.match(/\d+/)[0]} seconds.`);
      else if (noDns) add('broken_page', { error: noDns, url: page.url }, 'The address does not resolve.');
      else if (page.status === null) add('broken_page', { error: errs[0] || 'no response', url: page.url }, `The page did not load: ${String(errs[0] || 'no response').slice(0, 80)}.`);
      else if (page.emptyAt10s) add('broken_page', { emptyAtSeconds: 10, url: page.finalUrl || page.url }, 'The first screen was still empty after 10 seconds.');
      mark('broken_page', found.broken_page ? 'flagged' : 'passed', page.status);
      const loaded = !found.broken_page;

      // locked_door
      if (loaded && page.door && page.door.locked) add('locked_door', { evidence: page.door.evidence }, `The only way past the first screen is ${page.door.evidence.map(e => `"${e}"`).join(', ')}.`);
      mark('locked_door', !loaded ? 'not run' : found.locked_door ? 'flagged' : 'passed', page.door ? page.door.evidence : undefined);

      // slow
      if (loaded && page.firstContentMs !== null && page.firstContentMs > THRESHOLDS.slowMs) add('slow', { firstContentMs: page.firstContentMs, seconds: secs(page.firstContentMs), runs: page.firstContentRuns }, `The first useful content took ${secs(page.firstContentMs)} seconds to appear${(page.firstContentRuns || []).filter(x => x !== null).length === 2 ? ', on the faster of two loads' : ''}.`);
      mark('slow', !loaded ? 'not run' : page.firstContentMs === null ? "couldn't tell" : found.slow ? 'flagged' : 'passed', page.firstContentMs);

      // too_much_to_read
      if (loaded && page.wordsFirstScreen > THRESHOLDS.wordsFirstScreen) add('too_much_to_read', { words: page.wordsFirstScreen, limit: THRESHOLDS.wordsFirstScreen }, `${page.wordsFirstScreen} words on the first screen, before anything happens.`);
      mark('too_much_to_read', !loaded ? 'not run' : page.wordsFirstScreen === null ? "couldn't tell" : found.too_much_to_read ? 'flagged' : 'passed', page.wordsFirstScreen);

      // missing_piece
      const L = page.links || { checked: 0, dead: [], unsure: 0 };
      if (loaded && L.dead && L.dead.length) {
        const d = L.dead[0];
        add('missing_piece', { dead: L.dead, count: L.dead.length, checked: L.checked, href: d.href, status: d.status },
          `${L.dead.length} of the first ${L.checked} links ${L.dead.length === 1 ? 'is' : 'are'} dead: ${d.text ? `"${d.text.slice(0, 40)}" ` : ''}${d.href.slice(0, 80)} answered ${d.status === 'ENOTFOUND' ? 'with no such host' : d.status}.`);
      }
      mark('missing_piece', !loaded ? 'not run' : found.missing_piece ? 'flagged' : L.checked === 0 ? "couldn't tell" : 'passed', { checked: L.checked, dead: (L.dead || []).length, unsure: L.unsure });

      // sideways_scroll: measured on the phone view after it settled; no measure = couldn't tell
      const ph = page.phone;
      if (loaded && ph && ph.sideways) {
        const px = ph.scrollWidth - ph.innerWidth;
        add('sideways_scroll', { tooWidePx: px, scrollWidth: ph.scrollWidth, innerWidth: ph.innerWidth }, `On a ${ph.innerWidth} px wide phone the page is ${px} px too wide and scrolls sideways.`);
      }
      mark('sideways_scroll', !loaded ? 'not run' : !ph ? "couldn't tell" : found.sideways_scroll ? 'flagged' : 'passed', ph ? ph.scrollWidth - ph.innerWidth : undefined);

      // default_title and no_preview: only from a read taken after the page settled
      const meta = page.meta;
      const settled = !!(meta && meta.settled);
      if (loaded && settled && isDefaultTitle(page.title)) {
        add('default_title', { title: page.title || '' }, page.title ? `The browser tab still says "${page.title}".` : 'The browser tab has no title at all.');
      }
      mark('default_title', !loaded ? 'not run' : !settled ? "couldn't tell" : found.default_title ? 'flagged' : 'passed', page.title || '');
      if (loaded && settled && !meta.ogImage && !meta.twitterImage) {
        add('no_preview', { lookedFor: ['og:image', 'twitter:image'], ogTitle: !!meta.ogTitle }, 'No og:image or twitter:image tag, so a shared link shows no picture.');
      }
      mark('no_preview', !loaded ? 'not run' : !settled ? "couldn't tell" : found.no_preview ? 'flagged' : 'passed', meta ? { ogImage: meta.ogImage, twitterImage: meta.twitterImage, ogTitle: meta.ogTitle } : undefined);
    }
  }

  if (repo) {
    for (const c of repo.couldNotTell || []) cnt.push(c);
    if (!repo.ok) {
      for (const k of ['no_live_page', 'one_day_build', 'unproven_claim']) mark(k, "couldn't tell", repo.private ? 'private or missing' : 'no repo data');
    } else {
      // no_live_page: a page we visited and that loaded counts as live.
      const pageLive = pageVisited && !found.broken_page;
      if (!pageLive) {
        const noCandidates = !(repo.demoCandidates || []).length;
        if (noCandidates || (repo.liveChecked && !repo.liveLink)) {
          add('no_live_page', { homepage: repo.homepage, tried: repo.liveTried || [] },
            noCandidates ? 'No demo link in the README and nothing in the homepage field.' : `None of the ${repo.liveTried.length} demo links in the README or homepage field opened.`);
        }
        mark('no_live_page', found.no_live_page ? 'flagged' : repo.liveLink ? 'passed' : "couldn't tell", repo.liveLink ? repo.liveLink.href : undefined);
      } else mark('no_live_page', 'passed', page.finalUrl || page.url);

      // one_day_build
      const c = repo.commits;
      if (repo.oneDayBuild) {
        add('one_day_build', { commits: c.count, hours: c.hours, first: c.first, last: c.last },
          c.count === 1 ? 'The whole repo is a single commit.' : `All ${c.count} commits landed within ${c.hours} hours.`);
      }
      mark('one_day_build', found.one_day_build ? 'flagged' : (repo.fork ? 'passed (fork)' : c.capped ? 'passed (300+ commits)' : 'passed'), { commits: c.count, days: c.days, hours: c.hours });

      // unproven_claim
      const bare = (repo.claims || []).filter(x => !x.supported);
      if (bare.length) add('unproven_claim', { claim: bare[0].line, lineNo: bare[0].lineNo, count: bare.length },
        `"${bare[0].line.slice(0, 90)}" has no link, test or data file within 3 lines.`);
      mark('unproven_claim', found.unproven_claim ? 'flagged' : 'passed', { claims: (repo.claims || []).length, unproven: bare.length });
    }
  }

  // made_up_user: page or README
  const quote = (pageVisited && page.madeUp) || (repo && repo.ok && repo.madeUp) || null;
  if (quote) add('made_up_user', { quote, where: pageVisited && page.madeUp ? 'page' : 'README' }, `It says so itself: "${quote}"`);
  if (page || repo) mark('made_up_user', found.made_up_user ? 'flagged' : 'passed');

  const findings = ORDER.filter(r => found[r]).map(r => found[r]);
  checked.sort((a, b) => ORDER.indexOf(a.check) - ORDER.indexOf(b.check));
  return { findings, checked, couldNotTell: [...new Set(cnt)] };
}

/** Findings in severity order. */
export function findings(page, repo) { return evaluate(page, repo).findings; }

/** The reason: the first finding by severity, or null. */
export function reasonFor(list) { return list && list.length ? list[0].reason : null; }

// ---------- picking the closest loss ----------
const STOP = new Set('the a an and or but of to in on at for with from by is are was were be been it its this that these those my mine our we you your they their them i me as so not no only all just one two than then into over out up down off very more most can could would should will did does do had has have who what which when why how there here about after before also any each every few same such too own'.split(' '));
const tokens = s => new Set(String(s || '').toLowerCase().match(/[a-z][a-z'-]{2,}/g)?.filter(w => !STOP.has(w)) || []);

export function wordOverlap(text, flop) {
  const a = tokens(text);
  const b = tokens([flop.award, flop.what, flop.why, flop.rule, flop.contest].join(' '));
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of b) if (a.has(w)) n++;
  return n / Math.sqrt(b.size);
}

/** Pick among flops with that reason by scorer(text, flop). Returns a flop, or a Promise of one if the scorer is async. */
export function pickFlop(reason, text, flops, scorer = wordOverlap) {
  const want = FLOP_POOL[reason] || reason;
  const pool = (Array.isArray(flops) ? flops : flops?.flops || []).filter(f => f.reason === want);
  if (!pool.length) return null;
  if (pool.length === 1) return pool[0];
  const scores = pool.map(f => scorer(text, f));
  const choose = s => { let best = 0; s.forEach((v, i) => { if ((+v || 0) > (+s[best] || 0)) best = i; }); return pool[best]; };
  return scores.some(s => s && typeof s.then === 'function') ? Promise.all(scores).then(choose) : choose(scores);
}

// ---------- checking model text ----------
const INSULTS = ['stupid', 'idiot', 'idiots', 'idiotic', 'dumb', 'lazy', 'loser', 'losers', 'pathetic', 'moron', 'moronic', 'incompetent', 'clown', 'clowns', 'useless', 'worthless', 'amateur', 'amateurs', 'amateurish', 'fraud', 'scam', 'scammer', 'scammers', 'ugly', 'embarrassing', 'hack', 'hacks', 'suck', 'sucks', 'crap', 'crappy', 'shit', 'shitty', 'fuck', 'fucking', 'garbage', 'disgrace', 'clueless', 'talentless', 'liar', 'liars', 'cheat', 'cheater'];
const VOCAB = new Set(`for of to on in at by with without within from into onto off over under up down out about around across against among between through toward towards can't won't don't doesn't didn't isn't wasn't aren't couldn't wouldn't shouldn't haven't hasn't cannot can will would should could might must may shall be is are was were been being am do does did done have has had having get gets a above achievement add added after again ah all almost almost-there alone alpha also although always an and any anybody anyone anything anyway app apparently apps ask asked attempt attempts attendance attended audience available award award-winning awards back bad beat because before believe beloved below benchmark best beta better big biggest blank bold both bottom brave bravely bravest break breakfast brightest broke broken bronze build built but certificate champion champions choice claim claims clearly clerk click closest club come coming commit commits concept concepts congrats congratulations construction contribution contributions counter craft crowd cup cut cuts data day days deepest demo demos door doors during each early echo echoes effort efforts eight emptiest empty empty-handed engraved engraving enthusiasm enthusiastic error errors essay even eventually every everybody's everyone everything excellence fans fast faster few fewer fifty file filed filing find fine finest first first-place five fix fixed forty found four frankly friend friends front future gate gates get ghost ghosts give go gold good got graded grand grandest great greatest guest guests he heaviest hello her here heroic hi hidden his hm hmm honest honestly honor honour honourable hour hours how however hundred i i'd i'll i'm i've idea ideas if imaginary imperfect inside invisible invitation invite invites it it's its joke judge judged judges just keep key keys landing last last-minute late later launch launched least leave leaves left less let lifetime lightest line lines link links listen loaded loading lock locked locks log lonely long longest look lose lost loudest lovely lucky made make many mat maybe me meanwhile medal member members memorial mention mentions minute minutes missing more most move much my nearest nearly nearly-there never new next nice night nights nine no noble nobody nobody's none nor not nothing nowhere number numbers oh ok okay old once one only open or our outside outstanding page pages participation password patience pending people perfect perhaps person place plaque plastic please potential prayer private prize prizes promise promising proof proofs proudest public put queue quick quiet quietest read readme ready remove repo request ribbon right room rope runner runner-up saddest said say saying says screen screens second second-place seconds secret see send sent service services seven shame she shelf ship shipped short shortest show showed shows sign signed silence silent silver since site six slow slowest small smallest so some somebody someday somehow someone something soon sorriest sorry source sourced special spirit spirited start started starts still stop stranger strangers strong such supporting sure take takes tallest tell ten than thank thanks that the their them then there these they thirty this those though thousand three ticket tickets today told tomorrow tonight too took top town tried trophies trophy trust try twenty twice two under unknown unless unlocked unseen until us use used user users velvet very vision visionary visitor visitors wait waitlist wall wallet walls watch we week welcome well what when where whether which while who whom whose why widest win window windows won word words work worked working works worse worst wrong yes yesterday yet you you're your phone phones sideways impression forgettable name names nameless tag tags entry entries year years shared share sharing paste preview previews picture tab tabs chat thumb slide wide wider fit box bare text`.split(' '));
const TECH = new Set(['http', 'https', 'html', 'url', 'urls', 'api', 'apis', 'json', 'png', 'readme', 'ok', 'faq', 'ui', 'ux', 'cli', 'ci', 'pdf', 'id', 'ids']);

function flatten(v, out = []) {
  if (v === null || v === undefined) return out;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') { out.push(String(v)); return out; }
  if (Array.isArray(v)) { v.forEach(x => flatten(x, out)); return out; }
  if (typeof v === 'object') Object.values(v).forEach(x => flatten(x, out));
  return out;
}

// Tone examples shown to the model for the clerk's line. A candidate that repeats one is not used.
export const CLERK_EXAMPLES = [
  'It answered 404. I have engraved plaques for better error pages.',
  "Judges don't sign in. They leave.",
  'Nobody reads that many before they see it work.',
];
const words = s => String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);
/** True when a line equals a style example once normalised, or shares over 70% of its words with one
 *  (counted against the shorter of the two). */
export function copiesExample(line, examples = CLERK_EXAMPLES) {
  const a = words(line);
  if (!a.length) return false;
  return examples.some(ex => {
    const b = words(ex);
    if (a.join(' ') === b.join(' ')) return true;
    const A = new Set(a), B = new Set(b);
    let both = 0; for (const w of A) if (B.has(w)) both++;
    return both / Math.min(A.size, B.size) > 0.7;
  });
}

/**
 * Reject model text that invents things. evidence: any object (finding evidence, say lines,
 * the flop). opts: {max, title, kind:'award'|'clerk'}. Returns {ok, problems}.
 */
export function checkLine(line, evidence, opts = {}) {
  const kind = opts.kind || 'clerk';
  const max = opts.max ?? (kind === 'award' ? THRESHOLDS.awardMax : THRESHOLDS.clerkMax);
  const problems = [];
  const s = String(line ?? '').trim();
  const corpus = flatten([evidence, opts.title || '']).join(' \n ');
  const lc = corpus.toLowerCase();
  const corpusDigits = new Set(corpus.match(/\d+(?:[.,]\d+)*/g) || []);
  const corpusWords = new Set(lc.match(/[\p{L}\p{N}'’-]+/gu) || []);

  if (!s) problems.push('empty');
  if (s.length > max) problems.push(`longer than ${max} characters`);
  if (/[\u0000-\u001f]/.test(s)) problems.push('control characters');
  if (kind !== 'award' && s.includes('!')) problems.push('exclamation mark');

  for (const d of s.match(/\d+(?:[.,]\d+)*/g) || []) {
    if (!corpusDigits.has(d) && !lc.includes(d)) problems.push(`number not in evidence: ${d}`);
  }
  const urls = s.match(/\bhttps?:\/\/\S+|\bwww\.\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|io|app|dev|xyz|org|net|ai|co|sh|so|gg|me|fun|site|tech|fly\.dev)\b\S*/gi) || [];
  for (const u of urls) {
    const bare = u.replace(/[.,;:)"'’]+$/, '').toLowerCase();
    if (!lc.includes(bare)) problems.push(`link not in evidence: ${bare}`);
  }
  // Capitalised words count as names unless they are in the evidence, the title, the list of
  // ordinary words (at a sentence start or in an all-caps title) or a few tech acronyms.
  const allCaps = s === s.toUpperCase() && /[A-Z]/.test(s);
  for (const m of s.matchAll(/[\p{L}][\p{L}\p{N}'’-]*/gu)) {
    const w = m[0];
    if (!/^\p{Lu}/u.test(w)) continue;
    const low = w.toLowerCase().replace(/’/g, "'");
    const stem = low.replace(/'s$/, '');
    if (corpusWords.has(low) || corpusWords.has(stem) || TECH.has(low)) continue;
    const atStart = m.index === 0 || /[.!?:"“(]\s*$/.test(s.slice(0, m.index));
    const plainShape = /^\p{Lu}[\p{Ll}'’-]*$/u.test(w) || (allCaps && /^[\p{Lu}'’-]+$/u.test(w));
    if ((atStart || allCaps) && plainShape && (VOCAB.has(low) || VOCAB.has(stem))) continue;
    if (allCaps && low.length <= 2 && VOCAB.has(low)) continue;
    problems.push(`name not in evidence: ${w}`);
  }
  for (const w of s.toLowerCase().match(/[a-z]+/g) || []) if (INSULTS.includes(w)) problems.push(`insult: ${w}`);
  return { ok: problems.length === 0, problems };
}

// ---------- written templates ----------
const T = {
  broken_page: [
    e => ({ award: 'BEST SUPPORTING ERROR PAGE', clerk: e.status ? `It answered ${e.status}. I have engraved plaques for better error pages.` : 'Nothing came back. I waited, which is more than a judge will do.' }),
    e => ({ award: 'MOST ATTENDED EMPTY ROOM', clerk: e.emptyAtSeconds ? `Still blank after ${e.emptyAtSeconds} seconds. The judges will have left by then.` : e.status ? `HTTP ${e.status}. The judge sees that and nothing else.` : 'The page never turned up. The trophy did.' }),
  ],
  locked_door: [
    e => ({ award: 'FINEST LOCKED FRONT DOOR', clerk: `The only way in is ${q(e.evidence?.[0])}. Judges don't sign in. They leave.` }),
    e => ({ award: 'MEMBERS ONLY, MEMBERS NONE', clerk: `First screen offers ${q(e.evidence?.[0])} and nothing else. Nobody judging will ever see past it.` }),
  ],
  slow: [
    e => ({ award: 'LONGEST WAIT FOR A WELCOME', clerk: e.asleep ? 'It was asleep when the judge came. The host showed its waiting page, not the project. So will the next one.' : `${e.seconds} seconds before anything useful showed up. I timed it. So will they.` }),
    e => ({ award: 'PATIENCE OF THE JUDGES CUP', clerk: e.asleep ? 'First thing on screen was the host waking it up. That is all a judge would have seen.' : `Took ${e.seconds} seconds to say hello. Most judges give it five.` }),
  ],
  too_much_to_read: [
    e => ({ award: 'MOST WORDS BEFORE HELLO', clerk: `${e.words} words on the first screen. Nobody reads that many before they see it work.` }),
    e => ({ award: 'THE ESSAY NOBODY GRADED', clerk: `${e.words} words up front. I skimmed. The judges won't go that far.` }),
  ],
  missing_piece: [
    e => ({ award: 'BEST LINK TO NOWHERE', clerk: `A link on the page answers ${e.status}. Somebody will click that one first.` }),
    e => ({ award: 'MISSING PAGE MEMORIAL', clerk: `${e.count || e.dead?.length || 1} of the first ${e.checked} links lead nowhere. I tried each one so the judges don't have to.` }),
  ],
  no_live_page: [
    () => ({ award: "BEST APP YOU CAN'T OPEN", clerk: 'No working demo link in the README or the homepage field. A judge wants to open it, not build it.' }),
    () => ({ award: 'DEMO AVAILABLE ON REQUEST', clerk: 'There is code and no place to try it. Nobody on a judging panel builds a repo to see it work.' }),
  ],
  one_day_build: [
    e => ({ award: 'ONE NIGHT ONLY!', clerk: e.commits === 1 ? 'One commit, start to finish. Brave, and very easy to spot.' : `${e.commits} commits inside ${e.hours} hours. The engraving wrote itself.` }),
    e => ({ award: 'BUILT BEFORE BREAKFAST', clerk: e.commits === 1 ? 'The whole history is one commit. Judges read that as one sitting.' : `All ${e.commits} commits in ${e.hours} hours. Judges read that as one sitting.` }),
  ],
  made_up_user: [
    () => ({ award: 'MOST BELOVED IMAGINARY USERS', clerk: 'The page says its users are not real. The judges will believe it.' }),
    () => ({ award: "PEOPLE'S CHOICE (NO PEOPLE)", clerk: 'It says so itself: the data is made up. Honest, and the judges will take it at its word.' }),
  ],
  unproven_claim: [
    () => ({ award: "TRUST ME, IT'S FASTER", clerk: 'A big number in the README and no test, link or data next to it. Judges have heard big numbers before.' }),
    () => ({ award: 'BEST NUMBER WITHOUT A SOURCE', clerk: 'The claim is bold. The proof is missing. I have seen that pair lose before.' }),
  ],
  sideways_scroll: [
    e => ({ award: 'WIDEST PHONE SCREEN IN TOWN', clerk: `On a phone it is ${e.tooWidePx} px too wide. The judge's thumb will find that before the point of it.` }),
    e => ({ award: 'MOST SIDEWAYS FIRST IMPRESSION', clerk: `The page is ${e.tooWidePx} px wider than the phone it opened on. It wobbles sideways under every thumb.` }),
  ],
  default_title: [
    e => ({ award: 'MOST FORGETTABLE NAME TAG', clerk: e.title ? `The tab still says "${e.title}". In a row of open tabs, that one is nobody's.` : 'The tab has no name at all. In a row of open tabs, that one is nobody\'s.' }),
    e => ({ award: 'NAMELESS ENTRY OF THE YEAR', clerk: e.title ? `The tab reads "${e.title}", as it came out of the box. It will get lost among the others.` : 'The tab is blank. A judge with ten tabs open will lose this one first.' }),
  ],
  no_preview: [
    () => ({ award: 'INVISIBLE WHEN SHARED', clerk: 'No og:image or twitter:image tag. Paste the link in a chat and it arrives as a bare line of text.' }),
    () => ({ award: 'BEST BLANK LINK PREVIEW', clerk: 'Shared anywhere, this link shows no picture. It will scroll past unnoticed.' }),
  ],
};
const GENERIC = [
  () => ({ award: 'PARTICIPATION TROPHY', clerk: 'Something here will cost you. I engraved it anyway.' }),
  () => ({ award: 'HONOURABLE MENTION', clerk: 'Not the worst I have seen this week. Not the best either.' }),
];
const CLEAN = [
  'Good news. The judge checked your first screen, links, and any repo README or dates, and found none of its usual faults.',
  'I can set the chisel down. The judge found none of its faults on your first screen, links, or repo README and dates.',
];
const q = s => (s ? `"${String(s).slice(0, 40)}"` : 'a sign-in');

function hashOf(v) { let h = 0; for (const c of JSON.stringify(v ?? '')) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }

/** Written award and clerk line. variant: 0 or 1; default picks by evidence. */
export function template(reason, evidence = {}, variant) {
  const list = T[reason] || GENERIC;
  const i = variant === undefined ? hashOf(evidence) % list.length : Math.abs(variant) % list.length;
  return list[i](evidence || {});
}

export function cleanLine(variant = 0) { return CLEAN[Math.abs(variant) % CLEAN.length]; }

/**
 * The whole verdict. lines: optional {options:[{award, clerk}]} (or one {award, clerk}) offered by a
 * model. The first award and the first clerk line that pass checkLine are used, each on its own;
 * otherwise the written line stays. engrave: 'both' (award and clerk line) or 'clerk' (clerk line only).
 */
export function verdict(page, repo, { flops = [], scorer, lines = null, title = null, engrave = 'both' } = {}) {
  const { findings: list, checked, couldNotTell } = evaluate(page, repo);
  const base = { findings: list, checked, couldNotTell };
  if (!list.length) return { trophy: null, clerk: cleanLine(hashOf(page?.url || repo?.repoUrl || '')), ...base };
  const top = list[0];
  const text = [page?.title, page?.text, top.say].filter(Boolean).join(' ');
  const flop = pickFlop(top.reason, text, flops, scorer);
  const build = f => {
    const tpl = template(top.reason, top.evidence);
    const ev = { evidence: top.evidence, say: top.say };
    const t = title || page?.title || '';
    let award = tpl.award, clerk = tpl.clerk, source = 'template';
    if (lines) {
      const options = (Array.isArray(lines.options) ? lines.options : [lines]).map(o => typeof o === 'string' ? { clerk: o } : o || {});
      const first = (key, kind) => options.map(o => String(o[key] || '').trim()).find(x => x && checkLine(x, ev, { kind, title: t }).ok);
      const a = engrave === 'both' ? first('award', 'award') : undefined;
      // Clerk lines: never a copy of a style example, and only the first one that says "engraved plaques" may be used.
      let plaques = 0;
      const c = options.map(o => String(o.clerk || '').trim()).find(x => {
        if (!x) return false;
        const p = /engraved plaques/i.test(x) && ++plaques > 1;
        return !p && !copiesExample(x) && checkLine(x, ev, { kind: 'clerk', title: t }).ok;
      });
      if (a) award = a;
      if (c) clerk = c;
      source = a || c ? 'model' : 'template';
    }
    return { trophy: { reason: top.reason, award, say: top.say, evidence: top.evidence, flop: f ? { id: f.id, award: f.award, contest: f.contest, date: f.date, rule: f.rule, topper: f.topper } : null, source }, clerk, ...base };
  };
  return flop && typeof flop.then === 'function' ? flop.then(build) : build(flop);
}
