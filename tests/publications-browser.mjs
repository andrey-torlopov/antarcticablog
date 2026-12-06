import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const base = process.env.PUBLICATIONS_TEST_URL;
const email = process.env.ATLAS_TEST_EMAIL;
const password = process.env.ATLAS_TEST_PASSWORD;
if (base !== 'http://localhost:8080' || !email || !password) {
  throw Error('Для изолированного web-контейнера задайте PUBLICATIONS_TEST_URL=http://localhost:8080 и учётные данные назначенного тестового администратора ATLAS_TEST_EMAIL и ATLAS_TEST_PASSWORD.');
}
const browser = await chromium.launch({args:['--no-sandbox']});
const endpoint = '/api/account/publications';
const tag = randomUUID().slice(0,8);
const titles = ['Маршрут по карте', 'Маршрут по координатам', 'Полевой снимок', 'Дневник станции'].map(label => label + ' ' + tag);
const note = 'Наблюдения на станции Восток.';
const photoCaption = 'Проверка полевой камеры.';

try {
  const page = await browser.newPage({baseURL:base,viewport:{width:1280,height:840}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/profile/');
  const login = page.locator('[data-request="login"]');
  await login.getByLabel('Электронная почта').fill(email);
  await login.getByLabel('Пароль').fill(password);
  await login.getByRole('button').click();
  await page.getByRole('link',{name:'Редактор публикаций на карте'}).click();
  const form = page.locator('#publication-form');
  const points = form.locator('[name=points]');
  const picker = page.locator('#location-picker[data-ready=true]');

  async function begin(kind, title) {
    await form.locator('.editor-kinds label').filter({hasText:kind}).click();
    await form.getByLabel('Название').fill(title);
  }
  async function publish(title) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === base + endpoint && r.request().method() === 'POST'),
      form.getByRole('button',{name:'Опубликовать на карте'}).click()
    ]);
    const result = await response.json();
    assert.equal(response.status(),201,result.error);
    const link = page.locator('#published-list').getByRole('link',{name:title,exact:true});
    await link.waitFor();
    assert.equal(await link.getAttribute('href'),'/map/?publication=' + result.publication.id);
    return result.publication;
  }

  await begin('Маршрут',titles[0]);
  await picker.waitFor();
  const bounds = await picker.boundingBox();
  // Keep the clicks on the continent while avoiding traces left by an interrupted run.
  const offset = byte => (parseInt(tag.slice(byte*2,byte*2+2),16) / 255 - .5) * .1;
  for (const [i,[x,y]] of [[.52,.42],[.67,.54]].entries()) {
    await picker.click({position:{x:bounds.width*(x+offset(i*2)),y:bounds.height*(y+offset(i*2+1))}});
    await page.waitForFunction(n => document.querySelector('[name=points]').value.trim().split('\n').filter(Boolean).length === n, i+1);
  }
  const picked = (await points.inputValue()).split('\n').map(line => line.split(/\s+/).map(Number).reverse());
  const first = await publish(titles[0]);
  assert.deepEqual(first.coordinates,picked);

  await begin('Маршрут',titles[1]);
  const nearby = picked.map(([lon,lat]) => [lon,lat + 1]);
  await points.fill(nearby.map(([lon,lat])=>lat + ' ' + lon).join('\n'));
  const second = await publish(titles[1]);
  assert.deepEqual(second.coordinates,nearby);
  assert.ok(first.color && second.color && first.color !== second.color);

  await begin('Фото',titles[2]);
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d').fillRect(0,0,8,8);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  await form.locator('input[type=file]').setInputFiles({name:'snow.png',mimeType:'image/png',buffer:png});
  await form.locator('[name=text]').fill(photoCaption);
  await points.fill('-78.47 106.80');
  const photo = await publish(titles[2]);
  assert.deepEqual(photo.coordinates,[[106.8,-78.47]]);

  await begin('Заметка',titles[3]);
  await form.locator('[name=text]').fill(note);
  await form.getByLabel('Станция',{exact:true}).selectOption('vostok');
  const record = await publish(titles[3]);
  assert.equal(record.stationId,'vostok');
  assert.equal(record.coordinates.length,1);

  const eventTitle = 'Остановка на плато ' + tag;
  await begin('Событие',eventTitle);
  await form.locator('[name=text]').fill('Фотографии с места остановки.');
  await form.getByRole('checkbox',{name:first.title,exact:true}).check();
  await form.getByRole('checkbox',{name:second.title,exact:true}).check();
  await points.fill('-74.5 98.25');
  const upload = form.getByLabel('Добавить фотографии события');
  const captions = ['Прибытие на стоянку', 'Лагерь на плато'];
  for (const [index,filename] of ['arrival.png','camp.png'].entries()) {
    await upload.setInputFiles({name:filename,mimeType:'image/png',buffer:png});
    await form.getByLabel('Подпись к фото «' + filename + '»').fill(captions[index]);
  }
  assert.equal(await form.locator('#draft-gallery img').count(),2);
  const event = await publish(eventTitle);
  assert.equal(event.kind,'event');
  assert.deepEqual(event.coordinates,[[98.25,-74.5]]);
  assert.deepEqual(new Set(event.routeIds),new Set([first.id,second.id]));
  assert.deepEqual(event.photos.map(item => item.caption),captions);
  assert.equal(await form.locator('#draft-gallery li').count(),0);
  await page.getByRole('link',{name:'← Личный профиль'}).click();
  await page.getByRole('button',{name:'Выйти из профиля'}).click();
  await page.getByText('Вы вышли из профиля.').waitFor();
  const guest = await (await page.request.get('/api/account/me')).json();
  assert.equal(guest.user,null);
  for (const item of event.photos) {
    const r = await page.request.get(item.url);
    assert.ok(r.ok());
    assert.deepEqual(await r.body(),png);
  }

  await page.goto('/map/?publication=' + first.id);
  const popup = page.locator('.atlas-map-popup');
  await page.getByRole('region',{name:first.title,exact:true}).waitFor();
  assert.match(await popup.innerText(),/Точек маршрута: 2/);
  // Compare rendered pixels with the two server-assigned CSS colors, including HSL.
  await page.waitForFunction(colors => {
    const sample = document.createElement('canvas').getContext('2d');
    const ink = colors.map(color => {
      sample.fillStyle=color; sample.fillRect(0,0,1,1);
      const [r,g,b] = sample.getImageData(0,0,1,1).data;
      return (r<<16) | (g<<8) | b;
    });
    const wanted = new Set(ink);
    for (const canvas of document.querySelectorAll('.atlas-map-viewport canvas')) {
      const px=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      for(let i=0;i<px.length;i+=4) if (px[i+3]) wanted.delete((px[i]<<16) | (px[i+1]<<8) | px[i+2]);
      if (!wanted.size) return true;
    }
    return false;
  },[first.color,second.color]);
  const layers = page.getByRole('button',{name:'Слои',exact:true});
  await layers.click();
  const toggle = page.getByRole('checkbox',{name:'Маршруты, фото и заметки'});
  await toggle.uncheck();
  await popup.waitFor({state:'hidden'});
  await toggle.check();
  const list = page.getByRole('combobox',{name:'Выбрать публикацию на карте'});
  await list.selectOption(photo.id);
  assert.equal(await popup.locator('.atlas-publication-text').innerText(),photoCaption);
  const image = popup.getByRole('img',{name:photo.title});
  await image.evaluate(img=>img.decode());
  assert.equal(await image.evaluate(img=>img.naturalWidth),8);
  assert.deepEqual(await (await page.request.get(photo.photoUrl)).body(),png);

  await page.setViewportSize({width:360,height:780});
  await page.goto('/map/?publication=' + record.id);
  await page.getByRole('region',{name:record.title,exact:true}).waitFor();
  assert.equal(await popup.locator('.atlas-publication-text').innerText(),note);
  assert.equal(await popup.getByRole('link',{name:/Восток/}).getAttribute('href'),base + '/stations/vostok/');
  const fits = () => page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await fits(),'Карта должна помещаться в мобильном окне.');

  async function denied(status) {
    const code = await page.evaluate(async path => {
      const res = await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'note',title:'Проверка прав',text:'Запись',stationId:'vostok',coordinates:[]})});
      return res.status;
    },endpoint);
    assert.equal(code,status);
  }
  await denied(401);
  await page.goto('/profile/');
  await page.getByRole('button',{name:'Регистрация',exact:true}).click();
  const register = page.locator('[data-request=register]');
  await register.getByLabel('Имя').fill('Читатель');
  await register.getByLabel('Электронная почта').fill('reader-'+tag+'@example.invalid');
  await register.getByLabel('Пароль').fill('Проверочный-читатель-' + tag);
  await register.getByRole('button').click();
  await page.getByText('Профиль создан.').waitFor();
  assert.equal(await page.getByRole('link',{name:'Редактор публикаций на карте'}).count(),0);
  await page.goto('/profile/publications/');
  await page.getByText('Публикации доступны для редактирования только администраторам.').waitFor();
  assert.equal(await form.isVisible(),false);
  await denied(403);

  await page.locator('.primary').getByRole('link',{name:'О проекте'}).click();
  await page.getByRole('heading',{name:'О проекте',level:1}).waitFor();
  for (const id of ['map','stations','expeditions','research','photos']) {
    const section = page.locator('section#'+id);
    assert.ok(await section.locator('.originals a[href^="http"]').count(),id);
    const screen = section.locator('.screen img');
    await screen.scrollIntoViewIfNeeded();
    await screen.evaluate(img=>img.decode());
    assert.ok(await screen.evaluate(img=>img.naturalWidth >= 400 && Boolean(img.alt)),id);
    const target = await section.locator('.screen').getAttribute('href');
    assert.ok(target?.startsWith('/'),id);
    const response = await page.request.get(target, {headers:{'Accept-Encoding':'identity'}});
    assert.equal(response.status(),200,target);
    const anchor = new URL(target,base).hash.slice(1);
    if (anchor) assert.ok((await response.text()).includes('id="'+anchor+'"'),target);
  }
  assert.ok(await fits(),'Страница «О проекте» должна помещаться в мобильном окне.');
  assert.deepEqual(errors,[]);
  console.log('Проверены ввод маршрутов, цвета на карте, фото и заметка у станции, событие с двумя подписями и связями с маршрутами, гостевое чтение, права записи и пять разделов страницы «О проекте».');
} finally { await browser.close(); }
