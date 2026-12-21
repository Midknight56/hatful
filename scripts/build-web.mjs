// Packs the wallet code for the browser: web/src/wallet.js and web/src/chain.js -> web/vendor/
import { build } from 'esbuild';
import { root } from '../server/config.mjs';

for (const name of ['wallet', 'chain']) {
  const out = await build({
    entryPoints: [root(`web/src/${name}.js`)], outfile: root(`web/vendor/${name}.js`),
    bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', metafile: true, logLevel: 'error',
  });
  const bytes = Object.values(out.metafile.outputs)[0].bytes;
  console.log(`web/vendor/${name}.js: ${(bytes / 1024).toFixed(1)} KB`);
}
