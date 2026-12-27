// Starts a program's file as a child, and starts it again each time the child ends with the code AGAIN.
//
// Why: the mixnet library opens one tunnel in the life of a program. When the way out of that tunnel
// goes silent, the tunnel stays broken, and only a new program helps. It happened on the live round.
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';

export const AGAIN = 75;

/** In the first program this never returns: it only watches. In the child it returns at once. */
export async function runAsChild(file, args = process.argv.slice(2), { pause = 5000, log = () => {} } = {}) {
  if (process.env.HATFUL_CHILD) {
    // Without the first program nobody watches this one, so it ends too. It ends the hard way, because
    // the mixnet library can hold up a normal end.
    const end = () => process.kill(process.pid, 'SIGKILL');
    if (!process.connected) end();
    process.on('disconnect', end);
    return;
  }
  const code = await new Promise((done) => {
    const run = () => fork(file, args, { env: { ...process.env, HATFUL_CHILD: '1' }, windowsHide: true }).on('exit', (c) => {
      if (c !== AGAIN) return done(c ?? 1);
      log('the program starts again');
      setTimeout(run, pause);
    });
    run();
  });
  process.exit(code);
}

/**
 * Lets only one program at a time work in a folder. Two keepers once wrote into the same block file, and
 * no count was possible after that. The name is held by the system and is free again when the program
 * ends, however it ends. Windows and Linux have such names. On another system this does nothing.
 */
export function onlyOneIn(folder) {
  const start = { win32: '\\\\.\\pipe\\', linux: '\0' }[process.platform];
  if (!start) return Promise.resolve();
  const name = 'hatful-' + createHash('sha256').update(path.resolve(folder).toLowerCase()).digest('hex').slice(0, 24);
  return new Promise((done, fail) => {
    const held = net.createServer((s) => s.destroy());
    held.once('error', () => fail(new Error(`another program already works in ${folder}`)));
    held.listen(start + name, () => { held.unref(); done(held); });
  });
}
