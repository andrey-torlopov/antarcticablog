import { brotliCompressSync, constants } from 'node:zlib';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { filesIn, immutablePath, publicationSettings, readJson, sha256, writeJson } from './release-lib.mjs';

const root = 'dist';
const { mode, site } = publicationSettings(process.env);
const manifest = await readJson(root + '/data/manifest.json');
const versionRoot = root + '/data/releases/' + manifest.release_id;

// Assets from public/ui have literal references, unlike Astro imports. Keep both the
// URL and all relative references inside the same immutable release directory.
const ui = root + '/ui';
if (await stat(ui).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; })) {
  for (const file of await filesIn(ui)) {
    const rel = path.relative(ui, file);
    await mkdir(path.dirname(versionRoot + '/ui/' + rel), { recursive: true });
    await copyFile(file, versionRoot + '/ui/' + rel);
  }
  await rm(ui, { recursive: true });
}

const pages = [];
for (const file of await filesIn(root)) {
  if (!file.endsWith('.html')) continue;
  const url = '/' + path.relative(root, file).replace(/index\.html$/, '');
  const markup = (await readFile(file, 'utf8')).replace(/(["'])(\/ui\/)/g, '$1/data/releases/' + manifest.release_id + '/ui/');
  if (/<(?:img|source|script|iframe)\b[^>]*\s(?:src|srcset)=["'](?:https?:)?\/\//i.test(markup)) {
    throw Error('Внешний встроенный ресурс: ' + url);
  }
  await writeFile(file, markup);
  if (url !== '/404.html' && !url.startsWith('/profile/') && !url.startsWith('/account/')) pages.push(url);
}

if (site) {
  const urls = pages.sort().map(url => '<url><loc>' + site + url + '</loc></url>');
  await writeFile(root + '/sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + urls.join('\n') + '\n</urlset>\n');
}
await writeFile(root + '/robots.txt', mode === 'public'
  ? 'User-agent: *\nDisallow: /account/\nDisallow: /api/\nSitemap: ' + site + '/sitemap.xml\n'
  : 'User-agent: *\nDisallow: /\n');

for (const file of await filesIn(root)) {
  const relative = path.relative(root, file);
  if (relative.startsWith('_astro/') || relative.startsWith('data/releases/' + manifest.release_id + '/')) {
    const url = path.relative(root + '/data', file);
    const key = relative.startsWith('_astro/') ? relative : path.relative(versionRoot, file);
    manifest.files[key] = { path: url, sha256: sha256(await readFile(file)) };
  }
}
await writeJson(root + '/data/manifest.json', manifest);

// Reuse only files listed and verified in a single previously approved manifest.
const previousRoot = 'previous/retained';
const previousFile = previousRoot + '/data/manifest.json';
const previous = await readJson(previousFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
if (previous) {
  if (previous.release_id === manifest.release_id) throw Error('Для изменения принятого выпуска назначьте новый release_id');
  for (const { path: file, sha256: expected } of Object.values(previous.files)) {
    const rel = immutablePath(file, previous.release_id);
    const bytes = await readFile(path.join(previousRoot, rel));
    if (sha256(bytes) !== expected) throw Error('Нарушена целостность предыдущего выпуска: ' + rel);
    const target = path.join(root, rel);
    const current = await readFile(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (current && sha256(current) !== expected) throw Error('Коллизия неизменяемого URL: ' + rel);
    if (!current) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
  }
}

for (const file of await filesIn(root)) {
  if (!/\.(?:json|geojson|css|js|xml|html)$/.test(file)) continue;
  const bytes = await readFile(file);
  if (bytes.length < 1024) continue;
  const compressed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 7 } });
  if (compressed.length < bytes.length) await writeFile(file + '.br', compressed);
}
console.log('Выпуск ' + manifest.release_id + ' · страниц: ' + pages.length + ' · режим: ' + mode);
