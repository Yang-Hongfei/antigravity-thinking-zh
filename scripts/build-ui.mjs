import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = dirname(__dirname);
const distDir = join(root, 'dist');
mkdirSync(distDir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [join(root, 'src', 'ui', 'app.mjs')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  write: false,
});

const bundledJs = result.outputFiles[0].text;
const template = readFileSync(join(root, 'src', 'ui', 'index.html'), 'utf8');
const finalHtml = template.replace('<!-- INLINE_APP_SCRIPT -->', () => `<script>${bundledJs}</script>`);

const outPath = join(distDir, 'app.html');
writeFileSync(outPath, finalHtml, 'utf8');
console.log(`Built ${outPath} (${(Buffer.byteLength(finalHtml, 'utf8') / 1024).toFixed(1)} KB)`);
