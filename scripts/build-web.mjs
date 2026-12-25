// Packs the page's own modules for the browser: web/src/*.js -> web/vendor/
// The proof maker (snarkjs, GPL 3.0) is not mixed in. It goes along as its own unchanged file,
// with its licence, and the page loads it only when a giver asks for a pass.
import fs from 'node:fs';
import { build } from 'esbuild';
import { root } from '../server/config.mjs';

fs.rmSync(root('web/vendor'), { recursive: true, force: true });
const out = await build({
  entryPoints: ['wallet', 'chain', 'private', 'opener'].map((name) => root(`web/src/${name}.js`)), outdir: root('web/vendor'),
  bundle: true, splitting: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', metafile: true, logLevel: 'error',
  conditions: ['browser'], chunkNames: 'part-[hash]',
});
fs.copyFileSync(root('counter/counter.wasm'), root('web/vendor/counter.wasm'));
fs.copyFileSync(root('node_modules/snarkjs/build/snarkjs.min.js'), root('web/vendor/snarkjs.min.js'));
fs.copyFileSync(root('node_modules/snarkjs/COPYING'), root('web/vendor/snarkjs-LICENCE.txt'));
for (const [file, { bytes }] of Object.entries(out.metafile.outputs)) console.log(`${file.replace(/^.*web\//, 'web/')}: ${(bytes / 1024).toFixed(1)} KB`);
