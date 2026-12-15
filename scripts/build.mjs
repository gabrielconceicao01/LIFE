// Gera dist/main.js (TypeScript -> JavaScript) e a pasta www/ (site pronto para publicar e para o APK).
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2018',
  outfile: 'dist/main.js',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
});

const FILES = ['index.html', 'style.css', 'config.js', 'manifest.webmanifest', 'sw.js'];
const FOLDERS = ['assets', 'icons', 'dist'];

await rm('www', { recursive: true, force: true });
await mkdir('www', { recursive: true });
for (const file of FILES) {
  await cp(file, join('www', file));
}
for (const folder of FOLDERS) {
  await cp(folder, join('www', folder), { recursive: true });
}

// Versão do cache offline = resumo dos arquivos (muda sempre que o app muda).
const hash = createHash('sha1');
const walk = async (dir) => {
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(path);
    } else if (entry.name !== 'sw.js') {
      hash.update(entry.name).update(await readFile(path));
    }
  }
};
await walk('www');
const version = hash.digest('hex').slice(0, 10);
const sw = (await readFile('sw.js', 'utf8')).replace('__VERSION__', version);
await writeFile(join('www', 'sw.js'), sw);
console.log(`OK: www/ pronto (versão do cache ${version})`);
