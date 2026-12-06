import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { accountServer } from './server.mjs';
import { changeAdmin } from './admin.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQT5sFAAGvARgAtziPAAAAAElFTkSuQmCC';
const station = {id:'vostok', coordinates:[106.8, -78.46666666666667]};
const route = {kind:'route', title:'Поход', text:'Участок пути', stationId:null, coordinates:[[106,-78],[110,-79]]};

test('публикация, привязка, цвет, хранение фото и отзыв полномочий', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-publications-'));
  const filename = join(dir, 'accounts.db');
  const catalogPath = join(dir, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({stations:[station]}));
  // An account database from the previous release has no role or publication tables.
  const legacy = new DatabaseSync(filename);
  legacy.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, salt TEXT NOT NULL, password BLOB NOT NULL);');
  legacy.close();
  let srv, origin;
  async function start() {
    srv = accountServer({filename, catalogPath, secure:false});
    await new Promise((resolve,reject) => srv.once('error',reject).listen(0,'127.0.0.1',resolve));
    origin = 'http://127.0.0.1:' + srv.address().port;
  }
  async function stop() {
    await new Promise(resolve => srv.close(resolve));
    srv = null;
  }
  t.after(async () => { if (srv?.listening) await stop(); rmSync(dir, {recursive:true, force:true}); });
  await start();
  function request(path, {method = 'GET', body, cookie = '', site = origin} = {}) {
    return fetch(origin + '/api/account/' + path, {method, headers:{origin:site, cookie, 'content-type':'application/json'},
      body:body === undefined ? undefined : JSON.stringify(body)});
  }

  assert.deepEqual(await (await request('publications')).json(), {publications:[]});
  assert.equal((await request('publications', {method:'POST', body:route})).status,401);
  const credentials = {email:'editor@example.org', name:'Полярник', password:'atlas-test-password'};
  const signUp = await request('register', {method:'POST', body:{...credentials, isAdmin:true}});
  assert.equal(signUp.status,201);
  const cookie = signUp.headers.get('set-cookie').split(';')[0];
  const create = (item,site) => request('publications', {method:'POST', body:item, cookie, site});
  const me = async () => (await (await request('me',{cookie})).json()).user;
  assert.equal((await me()).isAdmin,false);
  assert.equal((await create(route)).status,403);
  assert.throws(() => changeAdmin(filename, 'grant', 'absent@example.org'), /не найден/);
  changeAdmin(filename, 'grant', credentials.email.toUpperCase());
  assert.equal((await me()).isAdmin,true);
  assert.equal((await create(route, 'https://other.invalid')).status,403);
  assert.equal((await create({...route,coordinates:[[12,-85]]})).status,400);
  assert.equal((await create({...route,coordinates:[[12,-85],[12,-85]]})).status,400);
  assert.equal((await create({...route,coordinates:[[181,-80],[0,-75]]})).status,400);
  assert.equal((await create({...route,stationId:'missing'})).status,400);

  const first = await create(route);
  assert.equal(first.status,201);
  const {publication:line} = await first.json();
  assert.deepEqual(line.coordinates,route.coordinates);
  const {publication:second} = await (await create({...route,stationId:station.id})).json();
  assert.notEqual(line.color,second.color);
  assert.equal(second.stationId,station.id);

  const note = {kind:'note',title:'Лагерь',text:'Отметка в журнале',stationId:station.id,coordinates:[]};
  const {publication:marker} = await (await create(note)).json();
  assert.deepEqual(marker.coordinates,[station.coordinates]);
  assert.equal((await create({...note,stationId:null})).status,400);
  const photo = {kind:'photo',title:'Снимок',text:'',coordinates:[[20,-83]],photo:{type:'image/png',data:png}};
  assert.equal((await create({...photo,photo:{type:'image/jpeg',data:png}})).status,400);
  assert.equal((await create({...photo,photo:{type:'image/svg+xml',data:png}})).status,400);
  assert.equal((await create({...photo,photo:{type:'image/png',data:'AA=='}})).status,400);
  const uploaded = await create(photo);
  assert.equal(uploaded.status,201);
  const {publication:image} = await uploaded.json();
  assert.equal(image.photoUrl,'/api/account/publications/'+image.id+'/photo');

  await stop();
  await start();
  const {publications} = await (await request('publications')).json();
  assert.equal(publications.length,4);
  assert.deepEqual(publications.find(item => item.id === line.id),line);
  assert.deepEqual(Object.keys(publications[0]).sort(),['id','kind','title','text','coordinates','stationId','photoUrl','color'].sort());
  const file = await fetch(origin+image.photoUrl);
  assert.equal(file.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'),png);
  const erase = site => request('publications/'+image.id, {method:'DELETE',cookie,site});
  assert.equal((await erase('https://other.invalid')).status,403);
  changeAdmin(filename, 'revoke', credentials.email);
  assert.equal((await me()).isAdmin,false);
  assert.equal((await create(route)).status,403);
  assert.equal((await erase()).status,403);
  changeAdmin(filename,'grant',credentials.email);
  assert.equal((await erase()).status,200);
  assert.equal((await fetch(origin+image.photoUrl)).status,404);
  assert.equal((await erase()).status,404);

  const photoEntry = {type:'image/png', data:png, caption:'Первая стоянка'};
  const event = {kind:'event', title:'На плато', text:'Описание стоянки', coordinates:[[107,-78.5]],
    routeIds:[second.id,line.id], photos:[photoEntry,{type:'image/png', data:png}]};
  assert.equal((await request('publications',{method:'POST', body:event})).status,401);
  assert.equal((await create({...event, routeIds:[marker.id]})).status,400);
  assert.equal((await create({...event, routeIds:[line.id,line.id]})).status,400);
  assert.equal((await create({...event, photos:[photoEntry,{type:'image/png',data:'AA=='}]})).status,400);
  assert.equal((await create({...event, photos:Array(7).fill(photoEntry)})).status,400);
  assert.equal((await create({...event, photos:[{...photoEntry, caption:'а'.repeat(501)}]})).status,400);
  assert.equal((await create({...note, photos:[photoEntry]})).status,400);
  const beforeEvents = (await (await request('publications')).json()).publications;
  assert.equal(beforeEvents.length,3, 'Отклонённые события не должны оставлять точек');
  const createdEvent = await create(event);
  assert.equal(createdEvent.status,201);
  const {publication:stopEvent} = await createdEvent.json();
  assert.equal(stopEvent.kind,'event');
  assert.deepEqual(stopEvent.routeIds,[second.id,line.id]);
  assert.deepEqual(stopEvent.photos, ['Первая стоянка',''].map((caption,index) => ({
    url:`/api/account/publications/${stopEvent.id}/photos/${index}`, caption
  })));
  await stop();
  await start();
  const listed = (await (await request('publications')).json()).publications;
  assert.deepEqual(listed.find(p => p.id === stopEvent.id),stopEvent);
  for (const p of stopEvent.photos) {
    const file = await fetch(origin+p.url);
    assert.equal(file.headers.get('content-type'),'image/png');
    assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'),png);
  }
  assert.equal((await request('publications/'+stopEvent.id+'/photos/2')).status,404);
  assert.equal((await request('publications/'+second.id, {method:'DELETE',cookie})).status,200);
  const after = (await (await request('publications')).json()).publications;
  assert.deepEqual(after.find(p => p.id === stopEvent.id).routeIds,[line.id]);
  assert.equal((await request('publications/'+stopEvent.id, {method:'DELETE',cookie})).status,200);
  assert.equal((await fetch(origin+stopEvent.photos[0].url)).status,404);
  const empty = await create({kind:'event', title:'Стоянка', stationId:station.id, coordinates:[]});
  assert.equal(empty.status,201);
  const {publication:bareEvent} = await empty.json();
  assert.deepEqual(bareEvent.photos,[]);
  assert.deepEqual(bareEvent.routeIds,[]);
  assert.deepEqual(bareEvent.coordinates,[station.coordinates]);
});
