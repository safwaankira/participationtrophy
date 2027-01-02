const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k !== null && k !== undefined));
  return n;
};
const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
const title = s => s.charAt(0) + s.slice(1).toLowerCase()
  .replace(/\bi\b/g, 'I').replace(/\bme\b/g, 'me');
const niceDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const FIELD = { padlock: '#1B3273', checklist: '#2B2D35', clock: '#4A2262', ghost: '#14503F', crystalball: '#0E4C5C', envelope: '#1B3273', turtle: '#4A2262', emptyframe: '#14503F', four: '#322A74', santa: '#14503F', tape: '#2B2D35', brokenchain: '#2B2D35', megaphone: '#0E4C5C', magnifier: '#2B2D35', blank: '#322A74' };
const secs = ms => (ms / 1000).toFixed(1) + ' s';

let flops = [];
let token = 0; // the newest inspection wins; older polls stop

/* ---------- the shelf ---------- */
function fillShelf() {
  const row = $('#row');
  row.replaceChildren(...flops.map(f => {
    const b = el('button', { type: 'button', className: 'trophy' },
      el('img', { src: `/t/${f.topper}-s.webp`, alt: '', width: 108, height: 119, decoding: 'async' }),
      el('span', { className: 'tag' }, el('span', { textContent: title(f.award) })));
    b.dataset.id = f.id;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => pick(f.id, true);
    return el('li', {}, b);
  }));
  const prev = $('.nudge.prev'), next = $('.nudge.next'), shelf = $('.shelf');
  const sync = () => {
    prev.disabled = row.scrollLeft < 8;
    next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
    shelf.classList.toggle('more-left', !prev.disabled); shelf.classList.toggle('more-right', !next.disabled);
    // Desktop: a trophy that overlaps a shown arrow's button is hidden (CSS .under-arrow).
    const wide = innerWidth > 820, box = shelf.getBoundingClientRect(), edge = 62; // arrow: 16px inset + 46px wide
    for (const li of row.children) {
      const parts = [li.querySelector('img'), li.querySelector('.tag span')].filter(Boolean).map(e => e.getBoundingClientRect());
      const left = Math.min(...parts.map(r => r.left)), right = Math.max(...parts.map(r => r.right)); // what is drawn, not the 132px slot
      li.classList.toggle('under-arrow', wide && ((!next.disabled && right > box.right - edge) || (!prev.disabled && left < box.left + edge)));
    }
  };
  const go = d => row.scrollBy({ left: d * row.clientWidth * .8, behavior: calm ? 'auto' : 'smooth' });
  prev.onclick = () => go(-1); next.onclick = () => go(1);
  row.addEventListener('scroll', sync, { passive: true });
  addEventListener('resize', sync); sync();
}

// The plate text and the drop wait until the trophy image has decoded, so no text floats in the air.
const hero = (topper, alt, plate, land) => {
  document.documentElement.style.setProperty('--field', FIELD[topper] || '#1B3273');
  const img = el('img', { className: 'big', src: `/t/${topper}.webp`, alt, width: 500, height: 550 });
  const box = el('div', { className: 'hero pending' }, img,
    el('span', { className: 'engraved', ariaHidden: 'true' }, el('span', { textContent: plate })));
  const show = () => { box.classList.remove('pending'); if (land) img.classList.add('land'); requestAnimationFrame(fitPlates); };
  (img.decode ? img.decode() : Promise.resolve()).then(show, show);
  return box;
};

// The plate text shrinks until it fits inside the gold plate (down to 8px), then is squeezed
// sideways like a crowded engraving (down to 70%); an ellipsis only after that.
function fitPlates() {
  for (const box of document.querySelectorAll('.engraved')) {
    const t = box.firstElementChild;
    if (!t) continue;
    t.classList.remove('squeezed'); t.style.transform = ''; t.style.width = '';
    let size = 24;
    t.style.fontSize = size + 'px';
    while (t.scrollWidth > t.clientWidth && size > 8) { size -= 0.5; t.style.fontSize = size + 'px'; }
    const room = t.clientWidth, need = t.scrollWidth, k = room / need;
    if (need > room && k >= 0.7) { t.classList.add('squeezed'); t.style.width = need + 'px'; t.style.transform = `scaleX(${k.toFixed(3)})`; }
  }
}
new MutationObserver(() => requestAnimationFrame(fitPlates)).observe(document.body, { childList: true, subtree: true });
addEventListener('resize', () => requestAnimationFrame(fitPlates));
document.fonts?.ready.then(fitPlates);

// Short hyphenated words ("sign-in") never break across lines.
const keepWords = text => String(text || '').split(/(\b[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+\b)/u)
  .map((part, i) => i % 2 ? el('span', { className: 'nowrap', textContent: part }) : part);

function press(id) {
  for (const b of document.querySelectorAll('.trophy')) b.setAttribute('aria-pressed', String(b.dataset.id === id));
}

function pick(id, byHand) {
  const f = flops.find(x => x.id === id);
  if (!f) return;
  // A finished result on show goes back to the form, so its slip never sits beside another trophy.
  // A judging run that is still going keeps its slip.
  if (byHand && !$('#slipwrap').hidden && !$('#again').hidden) backToPad('');
  press(id);
  const stage = $('#stage');
  stage.removeAttribute('data-result');
  stage.replaceChildren(
    hero(f.topper, `Trophy: ${title(f.award)}`, niceDate(f.date).replace(/(\w{3})\w*$/, '$1'), byHand),
    el('div', { className: 'story' },
      el('p', { className: 'plate', textContent: title(f.award) }),
      el('p', { className: 'said' }, ...keepWords(f.what)),
      el('p', { className: 'why' }, ...keepWords(f.why)),
      el('p', { className: 'fix', textContent: f.rule }),
      el('p', { className: 'where' }, `${f.contest}, ${niceDate(f.date)}. `,
        f.link ? el('a', { href: f.link, target: '_blank', rel: 'noopener', textContent: 'See the result' }) : null)));
  if (byHand && innerWidth <= 820) stage.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
}

/* ---------- judging ---------- */
function showSlip(url, recorded) {
  $('#pad').hidden = true; $('#slipwrap').hidden = false; $('#again').hidden = true;
  $('#sliptitle').textContent = 'Judging now';
  $('#slipurl').textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  $('#slip').replaceChildren();
  press('');
  const wait = hero('blank', '', 'You?', true); wait.classList.add('waiting');
  $('#stage').replaceChildren(wait, el('div', { className: 'story' },
    el('p', { className: 'plate', textContent: 'Your judge is on its way' }),
    el('p', { className: 'said', textContent: recorded ? `This visit was recorded on ${niceDate(recorded)}. A fresh Fly Sprite opened the page, made up its mind and was destroyed.` : 'A fresh Fly Sprite is opening your project right now. It has never seen it before, and it gets destroyed when it has made up its mind.' }),
    recorded ? null : el('p', { className: 'fix', textContent: 'This usually takes about ten seconds.' })));
}
function backToPad(note) {
  token++;
  $('#pad').hidden = false; $('#slipwrap').hidden = true;
  $('#padnote').textContent = note || '';
  $('.shop').classList.remove('judged');
}
function drawSlip(steps, running) {
  const items = steps.map((s, i) => {
    const now = running && i === steps.length - 1 && s.ms == null;
    return el('li', { className: now ? 'now' : '' }, el('span', { textContent: s.label }), el('b', { textContent: now ? '' : s.ms != null ? secs(s.ms) : '' }));
  });
  $('#slip').replaceChildren(...items);
}

// What each check means when it went right, for the list under a passed project.
const WENT_RIGHT = {
  broken_page: 'Page loads fine', locked_door: 'Usable without sign-in, wallet or password',
  slow: 'Shows something useful within 5 seconds', too_much_to_read: '180 words or fewer on the first screen',
  missing_piece: 'No dead links among the first ones it tried', no_live_page: 'Repo has a working demo link',
  one_day_build: 'Commits span more than one day', made_up_user: 'Nothing says users or data are made up',
  unproven_claim: 'No number in the README without proof near it', sideways_scroll: 'Fits a phone without sideways scroll',
  default_title: 'Browser tab has its own name', no_preview: 'Link shows a picture when shared',
};
// Only checks that really passed are counted. A fork's commit dates are not its maker's, so that one is left out.
function passedChecks(r) {
  const ran = (r.checked || []).filter(c => c.result !== 'passed (fork)');
  const passed = ran.filter(c => /^passed/.test(c.result));
  return { passed, unsure: ran.length - passed.length };
}

function showResult(r) {
  $('#sliptitle').textContent = r.recorded ? `Recorded ${niceDate(r.recorded)}` : 'Judged';
  $('#again').hidden = false;
  $('.shop').classList.add('judged');
  press('');
  const name = r.title || r.url;
  const t = r.trophy;
  let base = name;
  const stage = $('#stage');
  const photos = el('div', { className: 'photos' }, ...(r.shots || []).map(s =>
    el('figure', {}, el('img', { src: s.src, alt: s.alt, loading: 'eager' }), el('figcaption', { textContent: s.caption || (t ? t.say : 'What the judge saw') }))));
  const story = el('div', { className: 'story', id: 'result', tabIndex: -1 });
  if (t) {
    story.append(
      el('p', { className: 'plate' }, el('small', { textContent: name }), title(t.award)),
      el('p', { className: 'said', textContent: r.clerk }),
      el('p', { className: 'fix', textContent: r.fix }));
    if (t.flop) {
      const b = el('a', { href: '#row', textContent: title(t.flop.award) });
      b.onclick = e => { e.preventDefault(); pick(t.flop.id, true); };
      story.append(el('p', { className: 'where' }, `I lost this way too, at ${t.flop.contest}: `, b, '.'));
    }
    const take = el('button', { type: 'button', className: 'take', textContent: 'Download trophy' });
    take.onclick = () => download(t, name, r.clerk, take);
    story.append(photos, take);
  } else {
    const { passed, unsure } = passedChecks(r);
    const n = passed.length;
    base = !n ? 'Not judged' : unsure ? name : 'ALL CLEAR';
    const see = el('button', { type: 'button', className: 'sample', textContent: 'See a losing trophy (replay)' });
    see.onclick = playSample;
    story.append(
      el('p', { className: 'plate' }, el('small', { textContent: name }), !n ? 'Not judged' : unsure ? 'Nothing wrong found' : 'You passed. Off you go.'),
      el('p', { className: 'said', textContent: n ? r.clerk : "The judge couldn't get a proper look, so it isn't saying either way." }),
      ...(n ? [el('details', { className: 'passed' },
        el('summary', { textContent: unsure ? `${n} checks passed, ${unsure} it couldn't tell` : `See the ${n} checks you passed` }),
        el('ul', {}, ...passed.map(c => el('li', { textContent: WENT_RIGHT[c.check] || c.check }))))] : []),
      photos, see);
  }
  const more = el('button', { type: 'button', className: 'take more', textContent: 'Judge another' });
  more.onclick = () => $('#again').click();
  story.append(more);
  if (r.also && r.also.length) story.append(el('p', { className: 'why', textContent: `Also spotted: ${r.also.join(' ')}` }));
  stage.replaceChildren(
    hero(t ? (t.flop ? t.flop.topper : 'blank') : 'emptyframe', '', base, true), story);
  if (innerWidth <= 820) stage.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
  story.focus({ preventScroll: true });
}

async function playSample() {
  const mine = ++token;
  const r = await (await fetch('/api/sample')).json();
  if (mine !== token) return;
  showSlip(r.url, r.recorded);
  $('#sliptitle').textContent = `Recorded ${niceDate(r.recorded)}`;
  for (let i = 1; i <= r.steps.length; i++) {
    drawSlip(r.steps.slice(0, i), false);
    await new Promise(k => setTimeout(k, calm ? 0 : 260));
    if (mine !== token) return;
  }
  showResult(r);
}

async function judge(raw) {
  let url = raw.trim();
  if (!url) { $('#padnote').textContent = 'Paste a link first, or judge the sample.'; $('#url').focus(); return; }
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  $('#padnote').textContent = '';
  const mine = ++token;
  let job;
  try {
    const res = await fetch('/api/inspect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
    job = await res.json();
    if (!res.ok) return backToPad(job.message || 'The shop could not take that link. Try again.');
  } catch { return backToPad('The shop did not answer. Check your connection and try again.'); }
  if (mine !== token) return;
  showSlip(url);
  for (let misses = 0; mine === token;) {
    let r;
    try { r = await (await fetch(`/api/inspect/${job.id}`)).json(); misses = 0; }
    catch { if (++misses > 5) return backToPad('Lost touch with the judge. Try again.'); }
    if (mine !== token) return;
    if (r) {
      drawSlip(r.steps || [], r.state !== 'done');
      if (r.state === 'done') { showResult(r); return refreshProof(); }
      if (r.state === 'failed') return backToPad(r.message);
    }
    await new Promise(k => setTimeout(k, 500));
  }
}

/* ---------- the trophy to take home ---------- */
async function download(t, name, clerk, btn) {
  const W = 1080, H = 1350, c = el('canvas', { width: W, height: H }), x = c.getContext('2d');
  const F = '"Bricolage Grotesque Variable"', topper = t.flop ? t.flop.topper : 'blank';
  await Promise.all([`800 60px ${F}`, `500 30px ${F}`].map(f => document.fonts.load(f)));
  const img = new Image(); img.src = `/t/${topper}.webp`; await img.decode();
  x.fillStyle = FIELD[topper] || '#1B3273'; x.fillRect(0, 0, W, H);
  const wrap = (s, font, max) => { x.font = font; const out = []; let l = ''; for (const w of s.split(' ')) { if (l && x.measureText(`${l} ${w}`).width > max) { out.push(l); l = w; } else l = l ? `${l} ${w}` : w; } out.push(l); return out; };
  x.fillStyle = '#FFF7E8'; x.textBaseline = 'top';
  x.font = `600 38px ${F}`; x.fillText('Participation Trophy', 70, 66);
  let y = 122, size = 104, lines = wrap(title(t.award), `800 ${size}px ${F}`, W - 140);
  while (lines.length > 2 && size > 60) { size -= 6; lines = wrap(title(t.award), `800 ${size}px ${F}`, W - 140); }
  for (const l of lines) { x.fillText(l, 70, y); y += size; }
  const ih = 1130 - y, iw = ih * 10 / 11;
  x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 40; x.shadowOffsetX = 20; x.shadowOffsetY = 12;
  x.drawImage(img, (W - iw) / 2, y + 24, iw, ih); x.shadowColor = 'transparent';
  // the name, on the base, as on the page
  let ns = 44; const plate = name.length > 28 ? name.slice(0, 27) + '\u2026' : name;
  do { x.font = `700 ${ns}px ${F}`; ns -= 1; } while (x.measureText(plate).width > iw * .38 && ns > 16);
  x.fillStyle = '#15120E'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(plate, W / 2, y + 24 + ih * .915);
  x.fillStyle = '#FFF7E8'; x.textAlign = 'left'; x.textBaseline = 'top';
  let cy = 1190; for (const l of wrap(clerk, `500 34px ${F}`, W - 140)) { x.fillText(l, 70, cy); cy += 42; }
  const a = el('a', { download: 'participation-trophy.png', href: c.toDataURL('image/png') }); a.click();
  btn.textContent = 'Downloaded';
}

/* ---------- open the shop ---------- */
$('#pad').onsubmit = e => { e.preventDefault(); judge($('#url').value); };
$('#sample').onclick = playSample;
$('#again').onclick = () => { backToPad(''); $('#url').focus(); };
const shop = await (await fetch('/api/cabinet')).json();
flops = shop.flops;
$('#record').textContent = `My ${shop.contests} contests. Won ${shop.prizes}.`;
fillShelf();
// A link sent before this list arrived keeps its place: the opening trophy never covers a judging or a result.
if (!token) pick('mutant', false);

const fact = (n, label) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: n }));
function drawProof(p, acc) {
  $('#proof').replaceChildren(...(p && p.judgesHired ? [fact(p.judgesHired, 'judges hired'), fact(p.judgesLetGo, 'judges destroyed after'), ...(p.medianVisitMs ? [fact(secs(p.medianVisitMs), 'typical visit')] : [])] : []));
  // Who writes the engraving right now, as the shop reports it.
  if (p && p.engravingBy === 'a language model') $('#engraving').textContent = 'Code decides what went wrong. A language model only writes the engraving, and anything it makes up is thrown out.';
  else if (p && p.engravingBy === "a language model, clerk's line only") $('#engraving').textContent = "Code decides what went wrong and picks the closest loss. A language model writes only the clerk's one line. Numbers, names and links that aren't in the finding get it thrown out.";
  else $('#engraving').textContent = 'Code decides what went wrong and picks the closest loss. No language model has a say.';
  // Accuracy as checked by an AI reviewer, counted from data/accuracy.json, never typed in.
  document.querySelector('.checked')?.remove();
  if (acc && acc.demos && acc.findings) {
    const all = Object.values(acc.findings);
    const sum = k => all.reduce((n, f) => n + (f[k] || 0), 0);
    const checked = sum('checked');
    if (checked) $('#proof').after(el('p', { className: 'checked', textContent: `Checked on ${acc.demos} strangers' projects by the same AI that wrote the rules, so not a blind test: ${checked} findings, ${sum('true')} right, ${sum('arguable')} arguable, ${sum('false')} wrong.` }));
  }
}
drawProof(shop.proof, shop.accuracy);
// After a live result the counts have moved: fetch them again so the footer is not stale.
async function refreshProof() {
  try { const c = await (await fetch('/api/cabinet')).json(); drawProof(c.proof, c.accuracy); } catch { /* the old numbers stay */ }
}
if (shop.night) {
  $('#night').hidden = false;
  const NOT_CODE = 'It opens the live pages only, not the code.';
  $('#nightline').textContent = shop.night.line.includes(NOT_CODE) ? shop.night.line : shop.night.line.replace(/Nothing to engrave\.(?=( |$))/, `Nothing to engrave. ${NOT_CODE}`);
  const word = { fixed: 'Fixed since the last round.', new: 'New since the last round.', changed: 'Different from the last round.', same: 'Same as the last round.' };
  $('#nightlist').append(...shop.night.visits.map(v => el('li', {}, el('a', { href: v.url, textContent: v.name, target: '_blank', rel: 'noopener' }),
    ` ${v.say || 'Nothing to engrave.'} ${word[v.change] || ''}`)));
}

// Once the page is idle, fetch the hero-size trophies one by one (the waiting trophy first), so the
// waiting trophy and the result trophy appear at once. Skipped when the visitor asked to save data.
function preloadHeroes() {
  if (navigator.connection?.saveData) return;
  const names = [...new Set(['blank', 'emptyframe', ...flops.map(f => f.topper)])];
  const next = () => {
    const n = names.shift();
    if (!n) return;
    const img = new Image();
    img.src = `/t/${n}.webp`;
    (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => setTimeout(next, 50));
  };
  next();
}
const whenIdle = window.requestIdleCallback || (f => setTimeout(f, 1200));
const startPreload = () => whenIdle(preloadHeroes, { timeout: 4000 });
if (document.readyState === 'complete') startPreload(); else addEventListener('load', startPreload);
