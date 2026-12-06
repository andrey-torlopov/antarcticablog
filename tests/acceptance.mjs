import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = new URL(process.env.BASE_URL || 'http://web:8080');
const output = process.env.RESULTS_DIR || 'test-results';
await mkdir(output, { recursive: true });
const get = (pathname, options) => fetch(new URL(pathname, base), options);
const manifestResponse = await get('/data/manifest.json');
assert.equal(manifestResponse.status, 200);
const manifest = await manifestResponse.json();
const { release_id: release, files } = manifest;
const entry = file => '/data/' + files[file].path;
const index = await (await get(entry('stations-index.json'))).json();
const geo = await (await get(entry('stations.geojson'))).json();
const runs = [];
const externalRequests = new Set();
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

async function check(scenario, action) {
  try {
    const observation = await action();
    runs.push({ scenario, passed: true, observation });
    console.log(release, scenario, '✓', observation);
  } catch (error) {
    runs.push({ scenario, passed: false, observation: error.message });
    console.error(release, scenario, '✗', error.message);
    process.exitCode = 1;
  }
}
async function newContext(options = {}) {
  const context = await browser.newContext({ baseURL: base.href, viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...options });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin) return route.continue();
    externalRequests.add(url.href);
    return route.abort();
  });
  return context;
}
const at = async (context, handler) => { try { return await handler(await context.newPage()); } finally { await context.close(); } };
const visibleRows = page => page.locator('[data-station-row]:visible');
const rowsMatch = (page, count) => page.waitForFunction(expected => [...document.querySelectorAll('[data-station-row]')].filter(row => !row.hidden).length === expected, count);
const normalize = name => name.toLowerCase().replaceAll('ё','е').replace(/[^\p{L}\p{N}]/gu, '');
const labels = index.map(row => normalize(row.name_ru));

try {
  await check('AT-01 · охват и прямые адреса', async () => {
    assert.equal(new Set(index.map(s => s.id)).size, index.length);
    assert.equal(index.filter(s => s.has_point).length, geo.features.length);
    for (const name of ['Восток','Амундсен—Скотт','Мак-Мердо','Палмер','Ротера','Сигни','Кейси','Дейвис','Моусон']) {
      assert.ok(labels.some(s => s.includes(normalize(name))), name);
    }
    const titles = new Set();
    for (const row of index) {
      const res = await get(row.url);
      assert.equal(res.status, 200, row.url);
      const html = await res.text();
      assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, row.url);
      assert.ok(html.includes(release), row.url);
      const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
      assert.ok(title && !titles.has(title), row.url);
      titles.add(title);
    }
    return index.length + ' страниц станций, ' + geo.features.length + ' обзорных точек';
  });
  await check('AT-03 · карта и Южный полюс', async () => at(await newContext(), async page => {
    await page.goto('/?station=vostok');
    await page.locator('[data-map-state="ready"] .atlas-map-viewport canvas').first().waitFor();
    await page.locator('[data-station-row="vostok"].selected').waitFor();
    const overview = page.getByRole('button', { name: 'Весь континент' });
    await overview.click();
    const viewport = page.locator('.atlas-map-viewport');
    const rect = await viewport.boundingBox();
    await viewport.click({ position: { x: rect.width/2, y: rect.height/2 } });
    await page.getByRole('button', {name: 'Южный полюс', exact:true}).click();
    await page.waitForURL(/station=geographic-south-pole/);
    await page.goto('/?country=AU&station=vostok');
    await page.locator('.conflict:not([hidden]) [data-resolve]').click();
    assert.equal(new URL(page.url()).searchParams.get('country'), null);
    return 'Обзор, раздельный выбор географического полюса и станции, устранение конфликта фильтра';
  }));
  await check('AT-13 · отдельная вкладка полноэкранной карты', async () => {
    for (const width of [360, 1280]) await at(await newContext({viewport: {width, height: 900}}), async page => {
      await page.goto('/');
      const [tab] = await Promise.all([
        page.waitForEvent('popup'),
        page.getByRole('link', {name: 'Открыть карту', exact: true}).click()
      ]);
      await tab.waitForURL(new URL('/map/', base).href);
      assert.equal(new URL(page.url()).pathname, '/', 'Исходная вкладка должна остаться на главной');
      const viewport = tab.locator('#atlas-map[data-map-state="ready"] .atlas-map-viewport');
      await viewport.locator('canvas').first().waitFor();
      const rect = await viewport.boundingBox();
      const size = tab.viewportSize();
      assert.ok(rect && size, 'Ожидалось видимое полотно карты');
      for (const [axis, expected] of Object.entries({x: 0, y: 0, width: size.width, height: size.height})) {
        assert.ok(Math.abs(rect[axis] - expected) <= 1, width + ' px: ' + axis + ' = ' + rect[axis] + ', ожидалось ' + expected);
      }
      if (await tab.evaluate(() => document.fullscreenEnabled)) {
        await tab.getByRole('button', {name: 'На весь экран', exact: true}).click();
        await tab.waitForFunction(() => Boolean(document.fullscreenElement));
        await tab.getByRole('button', {name: 'Выйти из полноэкранного режима'}).click();
        await tab.waitForFunction(() => !document.fullscreenElement);
      }
      const scale = tab.locator('.ol-scale-line-inner');
      const previousScale = await scale.innerText();
      await tab.getByRole('button', {name: 'Приблизить', exact: true}).click();
      await tab.waitForFunction(old => document.querySelector('.ol-scale-line-inner')?.textContent !== old, previousScale);
      const directoryToggle = tab.locator('[data-directory-toggle]');
      await directoryToggle.click();
      const search = tab.getByRole('searchbox');
      await search.fill('Восток');
      await tab.locator('[data-on-map="vostok"]').click();
      await tab.waitForURL(/station=vostok/);
      assert.equal(await directoryToggle.getAttribute('aria-expanded'), 'false');
      await tab.close();

      const station = index.find(s => s.id === 'vostok');
      await page.goto(station.url);
      const link = page.getByRole('link', {name: 'На карте', exact: true});
      const dest = new URL(await link.getAttribute('href'), base);
      assert.equal(dest.pathname, '/map/');
      assert.equal(dest.searchParams.get('station'), station.id);
      const [mapTab] = await Promise.all([page.waitForEvent('popup'), link.click()]);
      await mapTab.waitForURL(dest.href);
      const popup = mapTab.getByRole('region', {name: station.name_ru, exact: true});
      await popup.waitFor();
      assert.equal(await popup.locator('.atlas-map-popup-title').innerText(), station.name_ru);
      assert.equal(await popup.getByRole('link').getAttribute('href'), station.url);
    });
    return 'Новая вкладка /map/, полотно от края до края и рабочий зум при 360/1280 px; ссылка со станции выбирает Восток';
  });
  await check('AT-04 · поиск, совместные фильтры и история', async () => at(await newContext(), async page => {
    await page.goto('/stations/');
    const search = page.getByRole('searchbox');
    for (const [text, id] of [['Восток','vostok'], ['vostok','vostok'], ['Амундсен—Скотт','amundsen-scott'], ['Amundsen Scott','amundsen-scott']]) {
      await search.fill(text);
      await rowsMatch(page,1);
      assert.equal(await visibleRows(page).first().getAttribute('data-station-row'), id);
    }
    await page.goto('/stations/?country=AU&seasonality=year_round');
    const count = index.filter(s => s.country_codes.includes('AU') && s.seasonality === 'year_round').length;
    await rowsMatch(page,count);
    await page.reload();
    await rowsMatch(page,count);
    await page.locator('.filtered [data-reset]').click();
    await rowsMatch(page,index.length);
    await page.goBack();
    await rowsMatch(page,count);
    await page.goto('/stations/?q=Сигни&seasonality=seasonal');
    await rowsMatch(page,1);
    await search.fill('Несуществующая станция 93841');
    await rowsMatch(page,0);
    assert.match(await page.locator('.empty').innerText(), /93841/);
    await page.locator('.empty [data-reset]').click();
    await rowsMatch(page,index.length);
    return 'Проверены четыре варианта имени, станция Сигни, Австралия, пустой результат, сброс и возврат';
  }));
  await check('AT-05 · сезоны, фото и научные данные', async () => at(await newContext(), async page => {
    for (const id of ['vostok','amundsen-scott']) {
      await page.goto('/stations/' + id + '/#season-2026-27');
      const season = page.locator('#season-2026-27');
      await season.waitFor();
      const text = await season.innerText();
      if (id === 'vostok') assert.match(text, /план/i);
      else { assert.match(text, /Justin Hiemstra/i); assert.match(text, /Dane Kleiner/i); }
      assert.ok(await page.locator('main img[alt]').count() > 0);
      for (const year of ['2026','2027']) {
        await page.locator('#timeline-year').selectOption(year);
        assert.ok(await season.isVisible(), id + ' · ' + year);
      }
    }
    await page.goto('/datasets/');
    for (const doi of ['10.25921/kcry-ae86','10.7910/DVN/MMIIZA']) {
      assert.ok(await page.locator('a').evaluateAll((links,d) => links.some(a => a.href.toLowerCase().includes(d.toLowerCase())), doi));
    }
    return 'Оба прямых якоря, локальные фото, статус плана и участники IceCube, два набора DOI';
  }));
  await check('AT-14 · заполненные разделы и якоря карточек', async () => at(await newContext(), async page => {
    const basic = ['about', 'location', 'references'];
    const detailed = ['about', 'location', 'photos', 'history', 'research', 'references'];
    for (const [id, expected] of [
      ['mcmurdo', basic], ['sobral', ['about', 'references']],
      ['vostok', detailed], ['amundsen-scott', detailed]
    ]) {
      await page.goto('/stations/' + id + '/');
      const sections = await page.locator('main article.prose > section[id]').evaluateAll(nodes => nodes.map(node => node.id));
      const anchors = await page.locator('.section-nav a[href^="#"]').evaluateAll(links => links.map(link => link.hash.slice(1)));
      assert.deepEqual(sections, expected, id + ': содержимое разделов');
      assert.deepEqual(anchors, expected, id + ': ссылки оглавления');
      if (id === 'sobral') assert.equal(await page.getByRole('link', {name: 'На карте', exact: true}).count(), 0);
      if (id === 'vostok' || id === 'amundsen-scott') {
        const nextSeason = page.locator('#season-2026-27');
        const withTeam = id === 'vostok' ? page.locator('#season-2025-26') : nextSeason;
        assert.equal(await withTeam.getByRole('heading', {name: 'Участники', exact: true}).count(), 1);
        assert.match(await withTeam.innerText(), id === 'vostok' ? /Сергей Ступников/ : /Dane Kleiner/);
        if (id === 'vostok') {
          assert.equal(await nextSeason.getByRole('heading', {name: 'Участники', exact: true}).count(), 0);
          assert.match(await nextSeason.innerText(), /план/i);
        }
      }
    }
    return 'Оглавление соответствует разделам у Мак-Мердо, Собраля и обоих пилотов; отображены подтверждённые участники и план Востока';
  }));
  await check('AT-06 · атрибуция, фотографии и открытая выгрузка', async () => at(await newContext(), async page => {
    const open = await (await get(entry('stations-open.geojson'))).json();
    const mapped = new Set(geo.features.map(f => f.id));
    assert.equal(open.type,'FeatureCollection');
    assert.ok(open.features.every(f => mapped.has(f.id)));
    const published = new Set(Object.values(files).map(f => new URL(f.path, new URL('/data/manifest.json',base)).href));
    for (const id of ['vostok','amundsen-scott']) {
      await page.goto('/stations/' + id + '/');
      const photo = page.locator('figure img').first();
      await photo.scrollIntoViewIfNeeded();
      await photo.evaluate(image => image.decode());
      assert.ok(await photo.getAttribute('alt'));
      assert.ok(published.has(await photo.evaluate(image => image.currentSrc)));
      const figure = photo.locator('..');
      assert.ok(await figure.getByRole('link',{name:/CC BY/}).count());
    }
    await page.goto('/sources/');
    assert.ok(await page.locator('a[href*="creativecommons.org"]').count() > 0);
    assert.equal(externalRequests.size, 0, [...externalRequests].join(', '));
    return open.features.length + ' открытых точек, авторство и лицензии фотографий, все изображения с текущего origin';
  }));
  await check('AT-07 · сбой фона, повтор, страницы без JavaScript', async () => {
    await at(await newContext(), async page => {
      await page.route('**/coast.topo.json', route => route.abort());
      await page.goto('/');
      await page.getByText('Карта не загрузилась', {exact:false}).first().waitFor();
      await page.unroute('**/coast.topo.json');
      const retry = page.getByRole('button', {name: /повторить/i});
      await retry.first().click();
      await page.locator('[data-map-state="ready"] .atlas-map-viewport canvas').first().waitFor();
      await page.getByText('Карта не загрузилась', {exact:false}).first().waitFor({state:'hidden'});
    });
    await at(await newContext({javaScriptEnabled:false}), async page => {
      await page.goto('/stations/vostok/#season-2026-27');
      await page.locator('#season-2026-27').waitFor();
      assert.ok(await page.locator('main a[href^="https://"]').count() > 0);
      await page.goto('/stations/');
      assert.equal(await visibleRows(page).count(), index.length);
    });
    return 'Сторонняя сеть заблокирована, локальный фон восстанавливается, каталог и карточка читаются без JS';
  });
  await check('AT-08 · экран, клавиатура и 404', async () => {
    for (const width of [360,1280]) await at(await newContext({ viewport:{width,height:900} }), async page => {
      await page.goto('/');
      await page.locator('[data-map-state="ready"] .atlas-map-viewport canvas').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'переполнение ' + width);
      await page.screenshot({path: output + '/atlas-' + width + '.png', fullPage: true});
      if (width === 360) {
        await page.locator('button[data-pane="list"]').click();
        const initiator = page.locator('[data-on-map="vostok"]');
        await initiator.focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(/station=vostok/);
        assert.equal(await page.locator('button[data-pane="map"]').getAttribute('aria-pressed'),'true');
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Закрыть карточку');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-on-map') === 'vostok');
        assert.equal(await page.locator('button[data-pane="list"]').getAttribute('aria-pressed'),'true');
      }
      await page.goto('/stations/');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await page.getByRole('searchbox').focus();
      await page.keyboard.type('vostok');
      await rowsMatch(page, 1);
      await page.addStyleTag({content:'html{font-size:125%!important}'});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'увеличенный текст ' + width);
      const unknown = await page.goto('/несуществующая-страница-атласа/');
      assert.equal(unknown.status(),404);
      assert.ok(await page.locator('main a[href="/stations/"]').count() > 0);
    });
    return 'Ширины 360 и 1280, переход с клавиатуры, увеличение текста, мобильный выбор, настоящая 404';
  });
  await check('AT-10 · актуальность между выпусками', async () => {
    const point = geo.features.find(f => f.properties.review_due_on);
    assert.ok(point, 'У выпуска должна быть хотя бы одна проверенная точка');
    const due = point.properties.review_due_on;
    for (const offset of [-1, 0, 1]) await at(await newContext(), async page => {
      const day = new Date(due + 'T12:00:00.000Z');
      day.setUTCDate(day.getUTCDate() + offset);
      await page.clock.setFixedTime(day);
      await page.goto(point.properties.url);
      await page.waitForFunction(expected => document.querySelector('[data-due]')?.textContent === expected, offset > 0 ? 'Требует проверки' : 'Срок проверки не истёк');
    });
    return 'Статус карточки пересчитан в браузере до даты ' + due + ', в день срока и на следующий день';
  });
  await check('AT-11 · пути и контрольные суммы выпуска', async () => {
    assert.match(manifestResponse.headers.get('cache-control') || '', /no-cache/);
    for (const info of Object.values(files)) {
      const response = await get(new URL(info.path, new URL('/data/manifest.json',base)).pathname);
      assert.equal(response.status,200,info.path);
      assert.match(response.headers.get('cache-control') || '', /immutable/, info.path);
      assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), info.sha256, info.path);
    }
    assert.equal(externalRequests.size, 0, [...externalRequests].join(', '));
    return 'По HTTP пересчитаны SHA-256 всех ' + Object.keys(files).length + ' ресурсов и проверены политики кеширования';
  });
} finally {
  await browser.close();
  await writeFile(output + '/acceptance.json', JSON.stringify({ release_id:release, verified_at:new Date().toISOString(), scenarios:runs }, null, 2) + '\n');
}
