// Starts a program's file as a child, and starts it again each time the child ends with the code AGAIN.
//
// Why: the mixnet library opens one tunnel in the life of a program. When the way out of that tunnel
// goes silent, the tunnel stays broken, and only a new program helps. It happened on the live round.
import { fork } from 'node:child_process';

export const AGAIN = 75;

/** In the first program this never returns: it only watches. In the child it returns at once. */
export async function runAsChild(file, args = process.argv.slice(2), { pause = 5000, log = () => {} } = {}) {
  if (process.env.HATFUL_CHILD) {
    process.on('disconnect', () => process.exit(0)); // the first program is gone, so nobody watches this one
    return;
  }
  const code = await new Promise((done) => {
    const run = () => fork(file, args, { env: { ...process.env, HATFUL_CHILD: '1' } }).on('exit', (c) => {
      if (c !== AGAIN) return done(c ?? 1);
      log('the program starts again');
      setTimeout(run, pause);
    });
    run();
  });
  process.exit(code);
}
