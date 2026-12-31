#!/usr/bin/env node
// How often is the cold judge right? Runs the local judge on every demo in research/demos.json
// (git-ignored) and the repo checks through `gh api` GETs, storing raw results and the judge's
// own JPEG screenshots under research/accuracy/<round>/<n>/. Resumable: finished entries are skipped.
//
//   node tools/accuracy.mjs run [--round r1] [--only 3,7,12] [--redo] [--jobs 3]
//   node tools/accuracy.mjs report [--round r1]      totals from stored raw results (re-evaluated
//                                                   with the current src/verdict.mjs)
//   node tools/accuracy.mjs list <kind> [--round r1] one line per project with that finding
//
// Nothing here prints or writes a project name outside research/.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRepo, parseRepoUrl } from '../src/repo.mjs';
import { evaluate, ORDER } from '../src/verdict.mjs';
import { publicGitHub } from '../src/connectors.mjs';
import { safeRequest } from '../judge/urlcheck.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMOS = path.join(ROOT, 'research', 'demos.json');
const BASE = path.join(ROOT, 'research', 'accuracy');

const args = process.argv.slice(2);
const cmd = args[0] || 'report';
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const round = opt('round', 'r1');
const jobs = Math.max(1, +opt('jobs', 3));
const only = opt('only', null)?.split(',').map(Number) || null;
const redo = args.includes('--redo');
const dirOf = n => path.join(BASE, round, String(n));

const loadDemos = () => JSON.parse(readFileSync(DEMOS, 'utf8'));
const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

// ---- GitHub through the gh CLI (as logged in), GETs only ----
let ghCalls = 0;
function ghRaw(p) {
  return new Promise(resolve => {
    ghCalls++;
    execFile('gh', ['api', '--method', 'GET', '--include', p], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 }, (err, stdout) => {
      const s = String(stdout || '');
      const m = /^HTTP\/[\d.]+ (\d{3})/.exec(s);
      const status = m ? +m[1] : 0;
      const sep = s.indexOf('\r\n\r\n') >= 0 ? s.indexOf('\r\n\r\n') + 4 : s.indexOf('\n\n') + 2;
      const remaining = /x-ratelimit-remaining:\s*(\d+)/i.exec(s.slice(0, sep));
      let body = null;
      try { body = JSON.parse(s.slice(sep)); } catch {}
      resolve({ status: status || (err ? 0 : 200), body, remaining: remaining ? +remaining[1] : null });
    });
  });
}
let lowRate = false;
async function ghGet(p) {
  for (let i = 0; i < 3; i++) {
    const r = await ghRaw(p);
    if (r.remaining !== null && r.remaining < 100) lowRate = true;
    if (r.status === 403 && r.remaining === 0) { console.error('GitHub rate limit reached; stopping repo checks'); lowRate = true; return r; }
    if (r.status >= 500 || r.status === 0) { await sleep(1500 * (i + 1)); continue; }
    return r;
  }
  return { status: 0, body: null };
}

// ---- the page visit as a child process, as in a visit fork ----
function runVisit(url, out) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(ROOT, 'judge', 'visit.mjs'), url, '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    p.stdout.on('data', d => { so += d; });
    p.stderr.on('data', () => {});
    const kill = setTimeout(() => p.kill('SIGKILL'), 45000);
    p.on('close', code => {
      clearTimeout(kill);
      const line = so.trim().split('\n').filter(Boolean).at(-1);
      let r = null; try { r = JSON.parse(line); } catch {}
      resolve({ result: r || { url, ok: false, errors: ['judge error: no JSON'], couldNotTell: [] }, exit: code, wallMs: Date.now() - t0 });
    });
  });
}

async function one(d) {
  const dir = dirOf(d.n);
  if (!redo && existsSync(path.join(dir, 'done.json'))) return 'skip';
  await fs.mkdir(dir, { recursive: true });
  const t0 = Date.now();
  const [v, repo] = await Promise.all([
    runVisit(d.url, dir),
    parseRepoUrl(d.repo) && !lowRate
      ? checkRepo(d.repo, { ghFetch: publicGitHub(ghGet), checkLink: href => safeRequest(href, { timeoutMs: 6000 }) })
      : Promise.resolve(null),
  ]);
  // Store screenshots relative to the folder, as the judge wrote them.
  v.result.shots = (v.result.shots || []).map(f => path.basename(f));
  await fs.writeFile(path.join(dir, 'page.json'), JSON.stringify(v.result, null, 1));
  if (repo) await fs.writeFile(path.join(dir, 'repo.json'), JSON.stringify(repo, null, 1));
  await fs.writeFile(path.join(dir, 'done.json'), JSON.stringify({ exit: v.exit, wallMs: v.wallMs, totalMs: Date.now() - t0, at: new Date().toISOString() }));
  return 'done';
}

async function runAll() {
  const demos = loadDemos().filter(d => !only || only.includes(d.n));
  let i = 0, done = 0;
  const worker = async () => {
    while (i < demos.length) {
      const d = demos[i++];
      const s = await one(d);
      done++;
      if (s !== 'skip') console.error(`${done}/${demos.length} #${d.n} ${s}  gh calls ${ghCalls}`);
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
}

// ---- totals ----
const NOT_JUDGED_PAGE = p => !p || p.refused || p.notJudged || (p.status === null && (p.errors || []).some(e => /^(judge error|hard limit)/.test(e)));

export function summarise(rows) {
  const s = { demos: rows.length, judged: 0, trophies: 0, trophiesPage: 0, clean: 0, cleanPage: 0, couldNotJudge: 0, findings: {}, findingsPage: {}, topReason: {}, topReasonPage: {}, ms: [] };
  for (const k of ORDER) { s.findings[k] = 0; s.findingsPage[k] = 0; }
  for (const r of rows) {
    if (!r.page) { s.couldNotJudge++; continue; }
    // couldNotJudge: the page could not be judged (bot wall, refused, judge error). Its repo checks still count.
    if (NOT_JUDGED_PAGE(r.page)) s.couldNotJudge++; else s.judged++;
    if (NOT_JUDGED_PAGE(r.page) && !(r.repo && r.repo.ok)) continue;
    if (r.page.timings?.totalMs) s.ms.push(r.page.timings.totalMs);
    const both = evaluate(NOT_JUDGED_PAGE(r.page) ? null : r.page, r.repo && r.repo.ok ? r.repo : r.repo);
    const alone = NOT_JUDGED_PAGE(r.page) ? null : evaluate(r.page, null);
    for (const f of both.findings) s.findings[f.reason]++;
    if (both.findings.length) { s.trophies++; s.topReason[both.findings[0].reason] = (s.topReason[both.findings[0].reason] || 0) + 1; } else s.clean++;
    if (alone) {
      for (const f of alone.findings) s.findingsPage[f.reason]++;
      if (alone.findings.length) { s.trophiesPage++; s.topReasonPage[alone.findings[0].reason] = (s.topReasonPage[alone.findings[0].reason] || 0) + 1; } else s.cleanPage++;
    }
  }
  const sorted = [...s.ms].sort((a, b) => a - b);
  const q = p => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : null;
  s.medianMs = q(0.5); s.p95Ms = q(0.95);
  delete s.ms;
  return s;
}

function loadRows(r = round) {
  return loadDemos().map(d => {
    const dir = path.join(BASE, r, String(d.n));
    return { n: d.n, dir, page: readJson(path.join(dir, 'page.json')), repo: readJson(path.join(dir, 'repo.json')), done: readJson(path.join(dir, 'done.json')) };
  });
}

if (cmd === 'run') {
  await runAll();
  console.log(JSON.stringify(summarise(loadRows()), null, 1));
} else if (cmd === 'report') {
  console.log(JSON.stringify(summarise(loadRows()), null, 1));
} else if (cmd === 'list') {
  const kind = args[1];
  for (const r of loadRows()) {
    if (!r.page) continue;
    const pg = NOT_JUDGED_PAGE(r.page) ? null : r.page;
    const e = evaluate(pg, r.repo);
    const f = e.findings.find(x => x.reason === kind);
    if (f) console.log(JSON.stringify({ n: r.n, dir: path.relative(ROOT, r.dir), evidence: f.evidence, say: f.say }));
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
