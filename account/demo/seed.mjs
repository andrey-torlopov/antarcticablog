import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {insertPublication, parsePublication} from '../publications.mjs';

// Explicit operator command. Normal service startup never restores a removed example.
const dbPath = process.env.ACCOUNT_DB || '/state/accounts.db';
const catalogPath = process.env.ATLAS_CATALOG || '/atlas-data/current/catalog.json';
const {stations} = JSON.parse(readFileSync(catalogPath, 'utf8'));
function endpoint(id) {
  const point = stations.find(station => station.id === id)?.coordinates;
  if (!Array.isArray(point) || point.length !== 2) throw Error('Нет точки станции ' + id);
  return point;
}
const from = endpoint('mirny'), to = endpoint('vostok'), stop = [97.5, -72.4];
const west = '9fd55afe-4e47-532d-93a4-f985a54cc68f';
const east = '9563adaf-8e38-5146-9d3a-e566bf184d43';
const event = 'a90dc766-7d9b-5bf7-a155-e8444a4aa448';
const records = [
  {id:west, kind:'route', title:'Мирный — Восток · западный вариант',
    text:'Демонстрационный маршрут. От побережья линия уходит к западу, затем поворачивает вглубь материка. У отметки «Привал на плато» она встречается с восточным вариантом.',
    stationId:'mirny', coordinates:[from, [90.8,-68.5], [91.9,-70.5], stop, [96.2,-74.7], [100.7,-76.65], to]},
  {id:east, kind:'route', title:'Мирный — Восток · восточный вариант',
    text:'Демонстрационный маршрут. После выхода из Мирного путь огибает плато с востока, проходит через общий привал и продолжается до станции Восток.',
    stationId:'vostok', coordinates:[from, [96.6,-68.3], [99.65,-70.4], stop, [103.3,-74.0], [107.8,-76.3], to]},
  {id:event, kind:'event', title:'Привал на плато', stationId:null, coordinates:[stop], routeIds:[west,east],
    text:'Условный привал примерно на полпути из Мирного на Восток. В галерее — архивные снимки двух станций, откуда начинается и где заканчивается пример маршрута.',
    photos:[
      {type:'image/jpeg', data:readFileSync(new URL('./mirny-2007.jpg',import.meta.url)).toString('base64'),
        caption:'Старт в Мирном. Гусеничная техника на станции, 18 марта 2007 года. Алексей Красовский, «ЧТЗ». CC BY 3.0.'},
      {type:'image/jpeg', data:readFileSync(join(dirname(catalogPath),'media','vostok-2017.jpg')).toString('base64'),
        caption:'Финиш на Востоке. Заготовка воды у прежнего комплекса станции, 19 февраля 2017 года. Захар Акулов (Akulovz). CC BY 4.0.'}
    ]}
];

const db = new DatabaseSync(dbPath, {allowExtension:false});
try {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
  try {
    // The reserved identifier cannot be used as an email or granted a web session.
    const owner = 'system:atlas-route-examples';
    const findOwner = db.prepare('SELECT id FROM users WHERE email=?');
    const author = findOwner.get(owner) ?? {id: db.prepare(
      'INSERT INTO users(email,name,salt,password) VALUES(?,?,?,?)'
    ).run(owner, 'Примеры атласа', randomBytes(16).toString('hex'), randomBytes(64)).lastInsertRowid};
    const byId = db.prepare('SELECT author_id FROM map_publications WHERE id=?');
    for (const record of records) {
      const current = byId.get(record.id);
      if (current && current.author_id !== author.id) throw Error('ID уже занят другой публикацией: ' + record.id);
      if (!current) insertPublication(db, parsePublication(record, catalogPath), author.id, record.id);
    }
    // A previous deletion of a route also removed its link to the event.
    const link = db.prepare('INSERT OR IGNORE INTO map_event_routes(event_id,route_id,position) VALUES(?,?,?)');
    [west,east].forEach((routeId,position) => link.run(event,routeId,position));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  for (const {id,title} of records) console.log(title + ' → /map/?publication=' + id);
} finally { db.close(); }
