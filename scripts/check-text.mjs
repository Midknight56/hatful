// Checks the words people will read: no dash between two words, no long dash, and no unfinished note.
// It reads the README, the docs and the page. Code blocks, inline code, links and file paths are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { root } from '../server/config.mjs';

const files = ['README.md', ...fs.readdirSync(root('docs')).filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f), 'web/index.html'];
const ALLOW = new Set(['e2e', 'x-', 'utf-8', 'no-store', 'no-cache']);
let faults = 0;
for (const file of files) {
  let text = fs.readFileSync(root(file), 'utf8');
  if (file.endsWith('.html')) text = text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' ');
  text = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/\]\([^)]*\)/g, ']').replace(/https?:\/\/\S+/g, ' ');
  text.split('\n').forEach((line, i) => {
    const hits = [...line.matchAll(/[A-Za-z]+-[A-Za-z]+(?:-[A-Za-z]+)*|\u2014|\u2013/g)].map((m) => m[0]).filter((w) => !ALLOW.has(w.toLowerCase()));
    const names = [...line.matchAll(/\b(todo|fixme|lorem)\b/gi)].map((m) => m[0]);
    for (const w of [...hits, ...names]) { faults++; console.log(`${file}:${i + 1}  ${w}`); }
  });
}
console.log(faults ? `${faults} words to fix` : `words are clean in ${files.length} files`);
process.exit(faults ? 1 : 0);
