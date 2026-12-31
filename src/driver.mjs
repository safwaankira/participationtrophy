// How a judge gets hired and fired. Two drivers with the same shape:
// sprites (production): fork a throwaway Sprite, run the visit in it, destroy it. No token involved:
//   the platform knows which Sprite is asking and checks its service grants.
// local (development): run judge/visit.mjs as a child process.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const BRIDGE = 'http://sprite.internal/v1/sprites';
const TEMPLATE = process.env.JUDGE_TEMPLATE || 'coldjudge';
const CHECKPOINT = process.env.JUDGE_CHECKPOINT || 'v3';

async function control(sprite, action, body, timeoutMs) {
  const res = await fetch(`${BRIDGE}/${sprite}/control/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = {}; }
  if (!res.ok) throw Object.assign(new Error(`${action} answered ${res.status} ${json?.error?.code || ''}`.trim()), { status: res.status, code: json?.error?.code });
  return json;
}

export const sprites = {
  kind: 'sprite',
  async hire(name) { await control(TEMPLATE, 'fork', { checkpoint_id: CHECKPOINT, new_sprite_name: name }, 30000); },
  // The visitor's URL is an argument, never part of a shell string.
  async visit(name, url) {
    const r = await control(name, 'exec', { argv: ['/home/sprite/judge/run.sh', url], timeout_ms: 45000, stream: false, max_output_bytes: 2_000_000 }, 60000);
    return JSON.parse(String(r.stdout).trim().split('\n').at(-1));
  },
  async photo(name, which) {
    const r = await control(name, 'exec', { argv: ['base64', '-w0', `/tmp/visit/${which}.jpg`], timeout_ms: 10000, stream: false, max_output_bytes: 10_000_000 }, 15000);
    if (r.exit_status !== 0) throw new Error('no photo');
    return Buffer.from(r.stdout, 'base64');
  },
  async fire(name) {
    try { await control(name, 'destroy', {}, 20000); } catch (e) { if (e.status !== 404 && e.code !== 'not_found') throw e; }
  },
};

export const local = {
  kind: 'process',
  async hire() {},
  async visit(name, url) {
    const out = path.join(os.tmpdir(), name);
    return new Promise((resolve, reject) => {
      const p = spawn(process.execPath, ['judge/visit.mjs', url, '--out', out], { stdio: ['ignore', 'pipe', 'ignore'] });
      let s = ''; p.stdout.on('data', d => { s += d; });
      p.on('error', reject);
      p.on('close', () => { try { resolve(JSON.parse(s.trim().split('\n').at(-1))); } catch { reject(new Error('the judge said nothing')); } });
    });
  },
  async photo(name, which) { return fs.readFile(path.join(os.tmpdir(), name, `${which}.jpg`)); },
  async fire(name) { await fs.rm(path.join(os.tmpdir(), name), { recursive: true, force: true }); },
};
