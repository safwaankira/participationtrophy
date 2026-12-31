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
const secs = ms => (ms / 1000).toFixed(1) + ' s';

let flops = [];
let token = 0; // the newest inspection wins; older polls stop

/* ---------- the shelf ---------- */
function fillShelf() {
  const row = $('#row');
  row.replaceChildren(...flops.map(f => {
    const b = el('button', { type: 'button', className: 'trophy' },
      el('img', { src: `/t/${f.topper}-s.webp`, alt: '', width: 126, height: 196, decoding: 'async' }),
      el('span', { className: 'away', ariaHidden: 'true', textContent: 'On the counter' }),
      el('span', { className: 'tag' }, el('span', { textContent: title(f.award) })));
    b.dataset.id = f.id;
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => pick(f.id, true);
    return el('li', {}, b);
  }));
  const prev = $('.nudge.prev'), next = $('.nudge.next');
  const sync = () => {
    prev.disabled = row.scrollLeft < 8;
    next.disabled = row.scrollLeft + row.clientWidth > row.scrollWidth - 8;
  };
  const go = d => row.scrollBy({ left: d * row.clientWidth * .8, behavior: calm ? 'auto' : 'smooth' });
  prev.onclick = () => go(-1); next.onclick = () => go(1);
  row.addEventListener('scroll', sync, { passive: true });
  addEventListener('resize', sync); sync();
}

// The plate text and the drop wait until the trophy image has decoded, so no text floats in the air.
const hero = (topper, alt, plate, land) => {
  const img = el('img', { className: 'big', src: `/t/${topper}.webp`, alt, width: 212, height: 330 });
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
    let size = 10.5;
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
    el('p', { className: 'plate', textContent: 'Engraver standing by' }),
    el('p', { className: 'said', textContent: recorded ? `This visit was recorded on ${niceDate(recorded)}. A brand new computer opened the page, made up its mind and was destroyed.` : 'A brand new computer is opening your project right now. It has never seen it before, and it will be destroyed when it has made up its mind.' }),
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

function showResult(r) {
  $('#sliptitle').textContent = r.recorded ? `Recorded ${niceDate(r.recorded)}` : 'Judged';
  $('#again').hidden = false;
  $('.shop').classList.add('judged');
  press('');
  const name = r.title || r.url;
  const t = r.trophy;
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
    story.append(
      el('p', { className: 'plate' }, el('small', { textContent: name }), r.couldNotOpen ? 'Not judged' : 'No trophy for you'),
      el('p', { className: 'said', textContent: r.clerk }),
      ...(r.checked && !(r.couldNotTell || []).length ? [el('p', { className: 'fix', textContent: `Passed all ${r.checked.length} checks.` })] : []), photos);
  }
  if (r.also && r.also.length) story.append(el('p', { className: 'why', textContent: `Also spotted: ${r.also.join(' ')}` }));
  stage.replaceChildren(
    hero(t ? (t.flop ? t.flop.topper : 'blank') : 'emptyframe', '', t ? name : 'Next time', true), story);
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
      if (r.state === 'done') return showResult(r);
      if (r.state === 'failed') return backToPad(r.message);
    }
    await new Promise(k => setTimeout(k, 500));
  }
}

/* ---------- the trophy to take home ---------- */
async function download(t, name, clerk, btn) {
  const W = 1080, H = 1350, c = el('canvas', { width: W, height: H }), x = c.getContext('2d');
  await Promise.all(['60px Yellowtail', '600 30px "Work Sans"', '40px "Alfa Slab One"'].map(f => document.fonts.load(f)));
  const img = new Image(); img.src = `/t/${t.flop ? t.flop.topper : 'blank'}.webp`; await img.decode();
  let g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#5d3921'); g.addColorStop(1, '#2e1a0e');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = 'rgba(0,0,0,.14)'; for (let i = 0; i < W; i += 23) x.fillRect(i, 0, 2, H);
  g = x.createRadialGradient(W / 2, 0, 40, W / 2, 0, 900); g.addColorStop(0, 'rgba(255,232,160,.42)'); g.addColorStop(1, 'rgba(255,232,160,0)');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = '#6E1423'; x.fillRect(0, 930, W, H - 930);
  const ih = 900, iw = ih * 900 / 1400; x.shadowColor = 'rgba(20,0,4,.6)'; x.shadowBlur = 24; x.shadowOffsetX = 18; x.shadowOffsetY = 12;
  x.drawImage(img, (W - iw) / 2, 60, iw, ih); x.shadowColor = 'transparent';
  g = x.createLinearGradient(0, 965, 0, 1200); g.addColorStop(0, '#f7d764'); g.addColorStop(1, '#cf9708');
  x.fillStyle = g; x.fillRect(70, 975, W - 140, 215);
  x.textAlign = 'center'; x.fillStyle = '#3a2205';
  const fit = (s, font, max, size) => { do { x.font = font.replace('$', size); size -= 2; } while (x.measureText(s).width > max && size > 18); };
  fit(name, '600 $px "Work Sans"', 860, 38); x.fillText(name, W / 2, 1040);
  fit(title(t.award), '$px Yellowtail', 860, 84); x.fillText(title(t.award), W / 2, 1140);
  x.fillStyle = '#FFF7DC'; x.font = '400 29px "Work Sans"';
  const words = clerk.split(' '); let line = '', y = 1245;
  for (const w of words) { if (x.measureText(line + w).width > 900) { x.fillText(line.trim(), W / 2, y); y += 38; line = ''; } line += w + ' '; }
  x.fillText(line.trim(), W / 2, y);
  const a = el('a', { download: 'participation-trophy.png', href: c.toDataURL('image/png') }); a.click();
  btn.textContent = 'Downloaded';
}

/* ---------- the lights ---------- */
function hangLights() {
  const box = $('.bulbs'), w = box.offsetWidth, h = box.offsetHeight, gap = innerWidth < 600 ? 30 : 44;
  const spots = [], across = Math.round(w / gap), down = Math.max(1, Math.round(h / gap));
  for (let i = 0; i <= across; i++) spots.push([i * w / across, 0], [i * w / across, h]);
  for (let i = 1; i < down; i++) spots.push([0, i * h / down], [w, i * h / down]);
  const paint = ['#ff3b30', '#ffd23f', '#35c759', '#3d8bff', '#ff7ac6'];
  box.replaceChildren(...spots.map(([x, y], i) => {
    const b = el('li'); b.style.cssText = `left:${x}px;top:${y}px`;
    b.style.setProperty('--c', paint[i % 5]); b.style.setProperty('--d', `${-(i % 5) * .48}s`);
    return b;
  }));
}
hangLights(); addEventListener('resize', hangLights);

/* ---------- open the shop ---------- */
$('#pad').onsubmit = e => { e.preventDefault(); judge($('#url').value); };
$('#sample').onclick = playSample;
$('#again').onclick = () => { backToPad(''); $('#url').focus(); };
const shop = await (await fetch('/api/cabinet')).json();
flops = shop.flops;
$('#record').textContent = `${shop.contests} contests entered. ${shop.prizes} won. Pick up a trophy to see how I lost.`;
fillShelf();
pick('mutant', false);

const fact = (n, label) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: n }));
const p = shop.proof;
if (p && p.judgesHired) $('#proof').append(fact(p.judgesHired, 'judges hired'), fact(p.judgesLetGo, 'judges destroyed after'), ...(p.medianVisitMs ? [fact(secs(p.medianVisitMs), 'typical visit')] : []));
// Who writes the engraving right now, as the shop reports it.
if (p && p.engravingBy === 'a language model') $('#engraving').textContent = 'Code decides what went wrong. A language model only writes the engraving, and anything it makes up is thrown out.';
else if (p && p.engravingBy === "a language model, clerk's line only") $('#engraving').textContent = "Code decides what went wrong and picks the closest loss. A language model writes only the clerk's one line. Numbers, names and links that aren't in the finding get it thrown out.";
// Accuracy as checked by an AI reviewer, counted from data/accuracy.json, never typed in.
const acc = shop.accuracy;
if (acc && acc.demos && acc.findings) {
  const all = Object.values(acc.findings);
  const sum = k => all.reduce((n, f) => n + (f[k] || 0), 0);
  const checked = sum('checked');
  if (checked) $('#proof').after(el('p', { className: 'checked', textContent: `Checked on ${acc.demos} strangers' projects by an AI reviewer that opened every screenshot: ${checked} findings, ${sum('true')} right, ${sum('arguable')} arguable, ${sum('false')} wrong.` }));
}
if (shop.night) {
  $('#night').hidden = false;
  $('#nightline').textContent = shop.night.line;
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
