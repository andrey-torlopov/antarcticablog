import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const maxPhotoBytes = 5 * 1024 * 1024;
const maxGalleryBytes = 12 * 1024 * 1024;
export const publicationBodyLimit = Math.ceil(maxGalleryBytes / 3) * 4 + 128 * 1024;
export const publicationPath = '/api/account/publications';
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const colors = ['#17669A', '#AA4527', '#31724B', '#794899', '#936014', '#127579', '#9E416B', '#555C9D'];
const fail = (status, message) => Object.assign(new Error(message), {status});
// Include captions and ordering in the index. Image bytes are read only for an individual photo.
const selectPublications = `SELECT p.id, p.kind, p.title, p.text, p.station_id, p.coordinates, p.color,
  e.publication_id AS event_id,
  CASE WHEN e.publication_id IS NOT NULL THEN (
    SELECT json_group_array(route_id ORDER BY position) FROM map_event_routes WHERE event_id=p.id
  ) END AS routes,
  CASE WHEN e.publication_id IS NOT NULL THEN (
    SELECT json_group_array(caption ORDER BY position) FROM map_event_photos WHERE event_id=p.id
  ) END AS captions
  FROM map_publications p LEFT JOIN map_events e ON e.publication_id=p.id`;

export function initPublications(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS map_admins (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS map_publications (
      id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('route','note','photo')),
      title TEXT NOT NULL, text TEXT NOT NULL, station_id TEXT, coordinates TEXT NOT NULL,
      color TEXT UNIQUE, photo BLOB, photo_type TEXT, author_id INTEGER NOT NULL REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS map_events (
      publication_id TEXT PRIMARY KEY NOT NULL REFERENCES map_publications(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS map_event_routes (
      event_id TEXT NOT NULL REFERENCES map_events(publication_id) ON DELETE CASCADE,
      route_id TEXT NOT NULL REFERENCES map_publications(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, PRIMARY KEY(event_id, position), UNIQUE(event_id,route_id)
    );
    CREATE INDEX IF NOT EXISTS map_event_routes_by_route ON map_event_routes(route_id);
    CREATE TABLE IF NOT EXISTS map_event_photos (
      event_id TEXT NOT NULL REFERENCES map_events(publication_id) ON DELETE CASCADE,
      position INTEGER NOT NULL, photo BLOB NOT NULL, photo_type TEXT NOT NULL, caption TEXT NOT NULL,
      PRIMARY KEY(event_id, position)
    );`);
}

export function isAdmin(db, userId) {
  return !!db.prepare('SELECT 1 FROM map_admins WHERE user_id = ?').get(userId);
}

function publicFields(row) {
  const result = {
    id: row.id, kind: row.event_id ? 'event' : row.kind, title: row.title, text: row.text,
    stationId: row.station_id, coordinates: JSON.parse(row.coordinates), color: row.color,
    photoUrl: row.kind === 'photo' ? `${publicationPath}/${row.id}/photo` : null
  };
  if (row.event_id) {
    result.routeIds = JSON.parse(row.routes);
    result.photos = JSON.parse(row.captions).map((caption, index) => ({
      url: `${publicationPath}/${row.id}/photos/${index}`, caption
    }));
  }
  return result;
}

export function listPublications(db) {
  return db.prepare(selectPublications + ' ORDER BY p.rowid DESC').all().map(publicFields);
}

function validPoint(point) {
  if (!Array.isArray(point) || point.length !== 2) return false;
  const [lon, lat] = point;
  return Number.isFinite(lon) && lon >= -180 && lon <= 180 &&
    Number.isFinite(lat) && lat >= -90 && lat <= -60;
}

function readStation(catalogPath, id) {
  let stations;
  try {
    stations = JSON.parse(readFileSync(catalogPath, 'utf8')).stations;
    if (!Array.isArray(stations)) throw new Error();
  } catch {
    throw fail(503, 'Каталог станций временно недоступен. Повторите публикацию позже.');
  }
  const station = stations.find(item => item.id === id);
  if (!station) throw fail(400, 'Станция отсутствует в текущем каталоге.');
  return station;
}

function decodePhoto(photo) {
  if (!photoTypes.has(photo?.type) || typeof photo.data !== 'string' || !photo.data.length) {
    throw fail(400, 'Приложите фотографию JPEG, PNG или WebP.');
  }
  if (photo.data.length > Math.ceil(maxPhotoBytes / 3) * 4) throw fail(413, 'Размер фотографии превышает 5 МиБ.');
  const bytes = Buffer.from(photo.data, 'base64');
  if (bytes.length > maxPhotoBytes) throw fail(413, 'Размер фотографии превышает 5 МиБ.');
  if (bytes.toString('base64') !== photo.data) throw fail(400, 'Некорректная кодировка фотографии.');
  let match;
  if (photo.type === 'image/png') {
    match = bytes.length >= 45 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 &&
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND';
  } else if (photo.type === 'image/webp') {
    match = bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('ascii', 8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16));
  } else {
    match = bytes.length >= 4 && bytes.subarray(0, 3).toString('hex') === 'ffd8ff' &&
      bytes.readUInt16BE(bytes.length - 2) === 0xffd9;
  }
  if (!match) throw fail(400, 'Содержимое файла не соответствует формату фотографии.');
  return bytes;
}

export function parsePublication(input, catalogPath) {
  const {kind, stationId = null, photo} = input;
  if (!['route', 'photo', 'note', 'event'].includes(kind)) throw fail(400, 'Выберите тип публикации.');
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 120) {
    throw fail(400, 'Введите заголовок длиной до 120 символов.');
  }
  const text = input.text ?? '';
  if (typeof text !== 'string' || text.trim().length > 4000 || (kind === 'note' && !text.trim())) {
    throw fail(400, 'Введите текст до 4000 символов. Для заметки текст обязателен.');
  }
  const points = input.coordinates;
  if (!Array.isArray(points) || points.length > 500 || !points.every(validPoint)) {
    throw fail(400, 'Координаты вводятся парами [долгота, широта]. Долгота от −180 до 180°, широта от −90 до −60°, максимум 500 точек.');
  }
  if (stationId !== null && (typeof stationId !== 'string' || !stationId || stationId.length > 128)) {
    throw fail(400, 'Выберите станцию из каталога.');
  }
  const station = stationId === null ? null : readStation(catalogPath, stationId);
  let coordinates = points;
  if (kind === 'route') {
    if (points.length < 2 || !points.some(([lon, lat]) => lon !== points[0][0] || lat !== points[0][1])) {
      throw fail(400, 'Укажите хотя бы две разные точки маршрута.');
    }
  } else if (!points.length && station && validPoint(station.coordinates)) {
    coordinates = [station.coordinates];
  } else if (points.length !== 1) {
    throw fail(400, 'Укажите одну точку или выберите станцию с известными координатами.');
  }
  if (kind !== 'photo' && photo != null) throw fail(400, 'Изображение можно добавить к публикации типа «Фото».');
  const item = {
    kind, title: input.title.trim(), text: text.trim(), stationId, coordinates,
    photo: kind === 'photo' ? decodePhoto(photo) : null, photoType: kind === 'photo' ? photo.type : null
  };
  if (kind === 'event') {
    const {routeIds = [], photos = []} = input;
    if (!Array.isArray(routeIds) || routeIds.length > 8 || new Set(routeIds).size !== routeIds.length ||
        routeIds.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) {
      throw fail(400, 'Выберите до восьми разных маршрутов.');
    }
    if (!Array.isArray(photos) || photos.length > 6) throw fail(400, 'К событию можно приложить до шести фотографий.');
    let total = 0;
    item.photos = photos.map(photo => {
      const {caption = ''} = photo ?? {};
      if (typeof caption !== 'string' || caption.trim().length > 500) throw fail(400, 'Подпись к фото должна быть короче 501 символа.');
      const bytes = decodePhoto(photo);
      total += bytes.length;
      if (total > maxGalleryBytes) throw fail(413, 'Общий размер фотографий события превышает 12 МиБ.');
      return {type: photo.type, bytes, caption: caption.trim()};
    });
    item.routeIds = routeIds;
  } else if (input.photos !== undefined || input.routeIds !== undefined) {
    throw fail(400, 'Галерею и привязку к маршрутам можно добавить к событию.');
  }
  return item;
}

function nextColor(db) {
  const used = new Set(db.prepare('SELECT color FROM map_publications WHERE color IS NOT NULL').all().map(row => row.color));
  for (const color of colors) if (!used.has(color)) return color;
  // Step around the color wheel, varying lightness across turns on densely drawn maps.
  for (let i = 0; ; i++) {
    const hue = (i * 137.507764 + 32) % 360;
    const lightness = [35, 44, 30][i % 3];
    const color = `hsl(${hue.toFixed(5)}, 67%, ${lightness}%)`;
    if (!used.has(color)) return color;
  }
}

// The caller holds a write transaction across the role check, color selection and insert.
export function insertPublication(db, item, authorId, id = randomUUID()) {
  const isEvent = item.kind === 'event';
  if (isEvent) {
    const route = db.prepare("SELECT 1 FROM map_publications WHERE id=? AND kind='route'");
    if (item.routeIds.some(routeId => !route.get(routeId))) throw fail(400, 'Привязанный маршрут не найден.');
  }
  const color = item.kind === 'route' ? nextColor(db) : null;
  const coordinates = JSON.stringify(item.coordinates);
  db.prepare(`INSERT INTO map_publications
    (id,kind,title,text,station_id,coordinates,color,photo,photo_type,author_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, isEvent ? 'note' : item.kind, item.title, item.text, item.stationId, coordinates, color,
      item.photo, item.photoType, authorId);
  if (isEvent) {
    // The base point remains readable as a note by earlier releases using the same volume.
    db.prepare('INSERT INTO map_events(publication_id) VALUES (?)').run(id);
    const link = db.prepare('INSERT INTO map_event_routes(event_id,route_id,position) VALUES (?,?,?)');
    item.routeIds.forEach((routeId, position) => link.run(id, routeId, position));
    const addPhoto = db.prepare('INSERT INTO map_event_photos(event_id,position,photo,photo_type,caption) VALUES (?,?,?,?,?)');
    item.photos.forEach((photo, position) => addPhoto.run(id, position, photo.bytes, photo.type, photo.caption));
  }
  return publicFields(db.prepare(selectPublications + ' WHERE p.id=?').get(id));
}

export function removePublication(db, id) {
  if (!db.prepare('DELETE FROM map_publications WHERE id = ?').run(id).changes) {
    throw fail(404, 'Публикация не найдена.');
  }
}

export function servePhoto(db, res, id, index) {
  const row = index === undefined
    ? db.prepare("SELECT photo, photo_type FROM map_publications WHERE id = ? AND kind = 'photo'").get(id)
    : db.prepare('SELECT photo, photo_type FROM map_event_photos WHERE event_id = ? AND position = ?').get(id, index);
  if (!row) throw fail(404, 'Фотография не найдена.');
  res.writeHead(200, {
    'Content-Type': row.photo_type, 'Content-Length': row.photo.length, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  res.end(row.photo);
}
