// Settings for this computer live in a file named .env.local, which is never put in git.
// Each line is NAME=value. See docs/RUN.md for the names.
import fs from 'node:fs';
import { root } from './config.mjs';

export function loadEnv() {
  const file = root('.env.local');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
  }
}

export function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Put it in .env.local (see docs/RUN.md)`);
  return v;
}
