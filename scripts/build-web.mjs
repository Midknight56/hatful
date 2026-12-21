// Packs the wallet code for the browser: web/src/wallet.js -> web/vendor/wallet.js
import { build } from 'esbuild';
import { root } from '../server/config.mjs';

const out = await build({
  entryPoints: [root('web/src/wallet.js')], outfile: root('web/vendor/wallet.js'),
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', metafile: true, logLevel: 'error',
});
const bytes = Object.values(out.metafile.outputs)[0].bytes;
console.log(`web/vendor/wallet.js: ${(bytes / 1024).toFixed(1)} KB`);
