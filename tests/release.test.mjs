import { test } from 'node:test';
import { equal, throws } from 'node:assert/strict';
import { immutablePath, publicationSettings } from '../scripts/release-lib.mjs';

test('архив предыдущего выпуска принимает только неизменяемые пути из его версии', () => {
  equal(immutablePath('releases/v1/media/ice.jpg', 'v1'), 'data/releases/v1/media/ice.jpg');
  equal(immutablePath('../_astro/map.hash.js', 'v1'), '_astro/map.hash.js');
  throws(() => immutablePath('releases/../../private/secret', '../../private'));
  for (const path of ['releases/v2/map.json','../_astro/../../secret','../index.html','/etc/passwd','releases/v1/%2e%2e/a','releases/v1/a\\b']) {
    throws(() => immutablePath(path, 'v1'));
  }
});

test('публичные canonical и адрес исправлений обязательны при публикации', () => {
  equal(publicationSettings({}).mode, 'preview');
  throws(() => publicationSettings({ ATLAS_MODE: 'public' }));
  throws(() => publicationSettings({ PUBLIC_SITE_URL: 'https://example.com/base' }));
  throws(() => publicationSettings({ PUBLIC_CORRECTIONS_URL: 'javascript:alert(1)' }));
  equal(publicationSettings({ ATLAS_MODE: 'public', PUBLIC_SITE_URL: 'https://atlas.example', PUBLIC_CORRECTIONS_URL: 'mailto:edit@atlas.example' }).site, 'https://atlas.example');
});
