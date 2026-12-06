import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';

const base = new URL(process.env.BASE_URL || 'http://localhost:8080');
const westId = '9fd55afe-4e47-532d-93a4-f985a54cc68f';
const eastId = '9563adaf-8e38-5146-9d3a-e566bf184d43';
const eventId = 'a90dc766-7d9b-5bf7-a155-e8444a4aa448';
const mapURL = id => new URL('/map/?publication=' + id, base).href;

async function get(url) {
  const response = await fetch(new URL(url, base));
  assert.ok(response.ok, 'GET ' + url + ' → ' + response.status);
  return response;
}
async function json(url) {
  return (await get(url)).json();
}

function angularDistance([lon1,lat1], [lon2,lat2]) {
  const rad = Math.PI / 180;
  const h = Math.sin((lat2-lat1)*rad/2)**2 +
    Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin((lon2-lon1)*rad/2)**2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
function verifyRoute(route, start, end, stop) {
  assert.equal(route.kind, 'route');
  assert.deepEqual(route.coordinates[0], start);
  assert.deepEqual(route.coordinates.at(-1), end);
  let length = 0, toStop = null;
  for (let i=1; i<route.coordinates.length; i++) {
    const point = route.coordinates[i];
    length += angularDistance(route.coordinates[i-1], point);
    if (point[0] === stop[0] && point[1] === stop[1]) toStop = length;
  }
  assert.notEqual(toStop, null, route.title + ' должен проходить через событие');
  assert.ok(toStop / length >= .35 && toStop / length <= .65, route.title + ' должен проходить через событие в средней части пути');
}

const {publications} = await json('/api/account/publications');
function byId(id) {
  const matches = publications.filter(p => p.id === id);
  assert.equal(matches.length, 1, 'Ожидалась одна публикация ' + id);
  return matches[0];
}
const west = byId(westId), east = byId(eastId), event = byId(eventId);
const manifest = await json('/data/manifest.json');
const {features} = await json('/data/' + manifest.files['stations.geojson'].path);
const stationPoint = id => features.find(f => f.id === id).geometry.coordinates;
assert.equal(event.kind, 'event');
assert.deepEqual(new Set(event.routeIds), new Set([westId,eastId]));
assert.equal(event.coordinates.length, 1);
for (const route of [west,east]) verifyRoute(route, stationPoint('mirny'), stationPoint('vostok'), event.coordinates[0]);
assert.notDeepEqual(west.coordinates, east.coordinates);
assert.ok(west.color && east.color && west.color !== east.color);
assert.equal(event.photos.length, 2);
const hashes = [];
for (const photo of event.photos) {
  assert.ok(photo.caption.trim());
  const file = await get(photo.url);
  assert.match(file.headers.get('content-type'), /^image\/(jpeg|png|webp)$/);
  hashes.push(createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex'));
}
assert.notEqual(hashes[0], hashes[1], 'Две фотокарточки должны содержать разные снимки');

const browser = await chromium.launch({args:['--no-sandbox']});
try {
  for (const viewport of [{width:1280,height:840},{width:360,height:780}]) {
    const page = await browser.newPage({baseURL:base.origin, viewport});
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(mapURL(westId));
    await page.locator('#atlas-map[data-map-state="ready"] canvas').first().waitFor();
    function panel(item) { return page.getByRole('region', {name:item.title,exact:true}); }
    const toEvent = panel(west).getByRole('navigation', {name:'События на маршруте'}).getByRole('link', {name:event.title,exact:true});
    await toEvent.click();
    await page.waitForURL(mapURL(eventId));
    const gallery = panel(event).getByRole('region', {name:'Фотографии события',exact:true});
    const opener = gallery.getByRole('button', {name:/^Открыть фотографию 1\b/});
    const second = gallery.getByRole('button', {name:/^Открыть фотографию 2\b/});
    assert.equal(await gallery.locator('figure button').count(), 2);
    await opener.focus();
    await page.keyboard.press('Enter');
    const viewer = page.getByRole('dialog', {name:'Фотографии события «' + event.title + '»'});
    async function checkImage(index) {
      await viewer.getByText((index+1) + ' из 2', {exact:true}).waitFor();
      const image = viewer.getByRole('img', {name:event.photos[index].caption,exact:true});
      await image.evaluate(img => img.decode());
      assert.equal(await image.getAttribute('src'),event.photos[index].url);
      assert.ok(await image.evaluate(img => img.naturalWidth >= 200 && img.naturalHeight >= 150));
      assert.equal(await viewer.locator('figcaption').textContent(), event.photos[index].caption);
      const bounds = await viewer.boundingBox();
      assert.ok(bounds && bounds.x >= -1 && bounds.x + bounds.width <= viewport.width+1, 'Галерея должна помещаться по ширине');
    }
    await checkImage(0);
    await page.keyboard.press('ArrowRight');
    await checkImage(1);
    await viewer.getByRole('button', {name:'Предыдущая фотография'}).click();
    await checkImage(0);
    await page.keyboard.press('Escape');
    await viewer.waitFor({state:'hidden'});
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Открыть фотографию 1'));
    await second.click();
    await checkImage(1);
    await viewer.getByRole('button', {name:'Закрыть',exact:true}).click();
    const routes = panel(event).getByRole('navigation', {name:'Маршруты',exact:true});
    await routes.getByRole('link', {name:east.title,exact:true}).click();
    await page.waitForURL(mapURL(eastId));
    await panel(east).getByRole('link', {name:event.title,exact:true}).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('Мирный → Восток: проверены обе трассы и общая точка в середине, две разные фотографии с подписями, переходы между карточками и управление галереей при ширине 360 и 1280 пикселей.');
} finally { await browser.close(); }
