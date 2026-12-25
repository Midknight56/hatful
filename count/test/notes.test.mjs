import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readNote, writeNote } from '../../server/notes.mjs';
import { Flows } from '../../server/mixnet.mjs';

const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hatful-notes-'));

test('a note comes back as it was written, and nothing is left beside it', () => {
  const file = path.join(folder(), 'deep', 'note.json');
  writeNote(file, { a: 1 });
  writeNote(file, { a: 2 });
  assert.deepEqual(readNote(file), { a: 2 });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['note.json']);
});

test('a stop in the middle of a write leaves the last whole note', () => {
  const file = path.join(folder(), 'note.json');
  writeNote(file, { a: 1 });
  fs.writeFileSync(file + '.new', '{"a":2,"b'); // the power went away here
  assert.deepEqual(readNote(file), { a: 1 });
});

test('a broken or missing note does not stop a start', () => {
  const file = path.join(folder(), 'flows.json');
  assert.equal(readNote(file), null);
  fs.writeFileSync(file, '');
  assert.equal(readNote(file), null);
  assert.deepEqual(new Flows(file, 'a round').data.flows, {});
});
