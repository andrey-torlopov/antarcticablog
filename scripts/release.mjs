import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeReleaseData } from '../tools/export.mjs';
import { filesIn, publicationSettings, readJson, sha256, writeJson } from './release-lib.mjs';

export async function stageRelease() {
  publicationSettings(process.env);
  const catalog = await readJson('data/catalog.json');
  const release = catalog.release_id;
  if (!/^[0-9a-z][a-z0-9._-]+$/i.test(release)) throw Error('Неверный ID выпуска');
  const credit = await readJson('geo/coast-credit.json');
  const actual = sha256(await readFile('geo/coast.topo.json'));
  if (actual !== credit.output_sha256) throw Error('Хеш производного фона отличается от принятой версии');
  await mkdir('public/data/releases', { recursive: true });
  const tmp = await mkdtemp('public/data/.preparing-');
  try {
    await writeReleaseData(tmp);
    await copyFile('geo/coast.topo.json', path.join(tmp, 'coast.topo.json'));
    const files = {};
    for (const file of await filesIn(tmp)) {
      const name = path.relative(tmp, file);
      files[name] = { path: 'releases/' + release + '/' + name, sha256: sha256(await readFile(file)) };
    }
    const destination = 'public/data/releases/' + release;
    await mkdir(destination, { recursive: true });
    for (const name of Object.keys(files)) {
      const target = path.join(destination, name);
      await mkdir(path.dirname(target), { recursive: true });
      await rename(path.join(tmp, name), target);
    }
    for (const existing of await filesIn(destination)) {
      if (!files[path.relative(destination, existing)]) await rm(existing);
    }
    const manifest = {
      release_id: release, schema_version: catalog.schema_version, published_at: catalog.published_at, files
    };
    await writeJson(tmp + '/manifest.json', manifest);
    await rename(tmp + '/manifest.json', 'public/data/manifest.json');
    console.log('Данные подготовлены · ' + release + ' · файлов: ' + Object.keys(files).length);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await stageRelease();
}
