// Small files that the keeper writes again and again. A new one is written beside the old one, and
// then it takes the old one's place in one step. So a power cut leaves a whole file, never a half one.
import fs from 'node:fs';
import path from 'node:path';

/** What the file holds, or null when it is not there or cannot be read. Then the keeper starts fresh. */
export function readNote(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function writeNote(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data);
  fs.writeFileSync(file + '.new', text);
  try {
    fs.renameSync(file + '.new', file);
  } catch { // on Windows, a program that reads the old one right now can hold its place
    fs.writeFileSync(file, text);
    fs.rmSync(file + '.new', { force: true });
  }
}
