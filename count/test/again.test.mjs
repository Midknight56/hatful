import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tunnelIsDead } from '../tunnel.mjs';

const again = pathToFileURL(path.resolve(import.meta.dirname, '../../server/again.mjs')).href;
function program(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-again-'));
  const file = path.join(dir, 'program.mjs');
  fs.writeFileSync(file, `import fs from 'node:fs'; import { AGAIN, runAsChild } from ${JSON.stringify(again)};
await runAsChild(import.meta.filename, [], { pause: 10 });
const list = ${JSON.stringify(path.join(dir, 'starts.txt'))}; fs.appendFileSync(list, process.pid + '\\n');
const starts = fs.readFileSync(list, 'utf8').trim().split('\\n').length; ${body}`);
  const { HATFUL_CHILD, ...env } = process.env;
  return { starts: () => { try { return fs.readFileSync(path.join(dir, 'starts.txt'), 'utf8').trim().split('\n').map(Number); } catch { return []; } }, first: spawn(process.execPath, [file], { env, stdio: 'ignore', windowsHide: true }) };
}
const lives = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (is) => { for (const end = Date.now() + 15000; !is(); await new Promise((r) => setTimeout(r, 50))) assert.ok(Date.now() < end, 'it took too long'); };

test('a program that asks for it starts again, and its last code comes through', async () => {
  const p = program('process.exit(starts < 3 ? AGAIN : 4);');
  assert.equal(await new Promise((done) => p.first.on('exit', done)), 4);
  assert.equal(p.starts().length, 3);
});

test('when the first program is killed, its child ends too', async () => {
  const p = program('setInterval(() => {}, 1000);');
  await until(() => p.starts().length === 1);
  const [child] = p.starts();
  assert.ok(lives(child));
  p.first.kill('SIGKILL');
  await until(() => !lives(child));
});

test('a second program cannot work in the same folder, and the name is free after a hard stop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-one-'));
  const code = `const { onlyOneIn } = await import(${JSON.stringify(again)}); await onlyOneIn(${JSON.stringify(dir)}); console.log('mine'); setInterval(() => {}, 1000);`;
  const run = () => spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const works = (p) => new Promise((done) => { p.stdout.once('data', () => done(true)); p.once('exit', () => done(false)); });
  const first = run();
  assert.ok(await works(first));
  assert.ok(!await works(run()));
  first.kill('SIGKILL');
  await new Promise((done) => first.once('exit', done));
  const third = run();
  assert.ok(await works(third));
  third.kill('SIGKILL');
});

test('only a broken tunnel counts as dead, not one lost question', () => {
  assert.ok(tunnelIsDead(new Error('tunnel error: tunnel not ready: Failed { reason: ExitSilent }')));
  assert.ok(!tunnelIsDead(new Error('operation timed out')));
  assert.ok(!tunnelIsDead(undefined));
});
