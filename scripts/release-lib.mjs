import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
export const writeJson = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n');

export async function filesIn(dir) {
  const paths = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) paths.push(...await filesIn(file));
    else if (item.isFile()) paths.push(file);
    else throw Error('В дереве публикации разрешены только обычные файлы: ' + file);
  }
  return paths.sort();
}

// Manifest paths are relative to /data/; immutable entries may refer to /_astro/.
export function immutablePath(relative, releaseId) {
  if (typeof relative !== 'string' || relative.includes('\\') || relative.includes('%')) throw Error('Недопустимый путь манифеста');
  if (!/^[0-9a-z][a-z0-9._-]+$/i.test(releaseId)) throw Error('Некорректный ID выпуска');
  const release = 'releases/' + releaseId + '/';
  const prefix = relative.startsWith(release) ? release : '../_astro/';
  if (!relative.startsWith(prefix) || relative.slice(prefix.length).split('/').some(segment =>
    !segment || segment === '.' || segment === '..')) throw Error('Неверный путь ресурса: ' + relative);
  return path.posix.normalize('data/' + relative);
}

export function publicationSettings(env) {
  const mode = env.ATLAS_MODE || 'preview';
  if (!['preview', 'public'].includes(mode)) throw Error('ATLAS_MODE: допустимы preview и public');
  const site = env.PUBLIC_SITE_URL ? new URL(env.PUBLIC_SITE_URL) : null;
  if (site && (site.protocol !== 'https:' || site.href !== site.origin + '/' || site.username || site.password)) {
    throw Error('PUBLIC_SITE_URL должен содержать только HTTPS origin');
  }
  if (env.PUBLIC_CORRECTIONS_URL) {
    const contact = new URL(env.PUBLIC_CORRECTIONS_URL);
    if (!['https:', 'mailto:'].includes(contact.protocol) || contact.username || contact.password) throw Error('Недопустимый PUBLIC_CORRECTIONS_URL');
  }
  if (mode === 'public' && (!site || !env.PUBLIC_CORRECTIONS_URL)) {
    throw Error('Для публичной сборки укажите PUBLIC_SITE_URL и PUBLIC_CORRECTIONS_URL');
  }
  return { site: site?.origin, mode };
}
