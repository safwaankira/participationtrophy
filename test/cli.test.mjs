// The CLI: exactly one JSON object on stdout, step lines on stderr, exit codes,
// and no way to switch on the local-address allowance from outside.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFixtures } from './fixtures/server.mjs';

const CLI = fileURLToPath(new URL('../judge/visit.mjs', import.meta.url));
function runCli(args, env = {}) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('close', code => resolve({ code, out, err }));
  });
}
const one = out => {
  const lines = out.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, `stdout has ${lines.length} lines`);
  return JSON.parse(lines[0]);
};

let fx;
before(async () => { fx = await startFixtures(); });
after(() => fx.close());

describe('CLI', { concurrency: true }, () => {
  test('no URL: usage error, exit 2', async () => {
    const r = await runCli([]);
    assert.equal(r.code, 2);
    assert.match(one(r.out).errors[0], /usage/);
  });
  test('refused URL: one JSON object, exit 0, steps on stderr', async () => {
    const r = await runCli(['http://10.0.0.1/', '--out', '/tmp/pt-cli-never-made']);
    assert.equal(r.code, 0);
    const j = one(r.out);
    assert.match(j.refused, /IP address/);
    assert.deepEqual(j.shots, []);
    const steps = r.err.split('\n').filter(Boolean).map(l => JSON.parse(l));
    assert.deepEqual(steps.map(s => s.step), ['urlcheck', 'done']);
  });
  test('an address that does not resolve: exit 0, error recorded', async () => {
    const r = await runCli(['https://no-such-host.invalid/']);
    assert.equal(r.code, 0);
    assert.match(one(r.out).errors.join(' '), /does not resolve/);
  });
  test('127.0.0.1 stays refused whatever env or flag a caller sets', async () => {
    const url = fx.base + '/clean.html';
    for (const [args, env] of [[[url], { JUDGE_ALLOW_LOCAL: '1' }], [[url, '--allow-local'], {}], [['--allowLocal', url], { ALLOW_LOCAL: 'true' }]]) {
      const r = await runCli(args, env);
      const j = one(r.out);
      assert.ok(j.refused, `${args} ${JSON.stringify(env)}`);
      assert.equal(j.status, null);
    }
  });
});
