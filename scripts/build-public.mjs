// Makes dist/: the files of the public page, with the rules that the browser must follow.
// `npm run build:web` must run first. Then: npm run deploy:public (see docs/RUN.md).
import fs from 'node:fs';
import { root } from '../server/config.mjs';
import { headersFor } from '../server/headers.mjs';

// The test of the public page has its own folder, and its own chain on this computer, which the page may ask.
const out = (process.argv[2] || 'dist') + '/';
const alsoAsk = (process.env.HATFUL_ALSO_ASK || '').split(' ').filter(Boolean);
fs.rmSync(root(out), { recursive: true, force: true });
fs.cpSync(root('web'), root(out), { recursive: true, filter: (p) => !/[\\/]web[\\/]src([\\/]|$)/.test(p) });
const lines = (headers) => Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`).join('\n');
fs.writeFileSync(root(out + '_headers'), `/*
${lines(headersFor({ alsoAsk }))}

/vendor/part-*
${lines({ 'cache-control': 'public, max-age=31536000, immutable' })}
`);
// Only these questions run a function. Every file of the page is free and without a limit.
fs.writeFileSync(root(out + '_routes.json'), JSON.stringify({ version: 1, include: ['/api/*', '/zcash/*', '/keeper'], exclude: [] }) + '\n');
const size = fs.readdirSync(root(out), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.statSync(`${f.parentPath}/${f.name}`).size);
console.log(`${out}: ${size.length} files, ${(size.reduce((a, b) => a + b, 0) / 1e6).toFixed(1)} MB, the largest ${(Math.max(...size) / 1e6).toFixed(1)} MB (the limit for one file is 25 MiB)`);
