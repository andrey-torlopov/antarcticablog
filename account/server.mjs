import { createServer } from 'node:http';
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { initPublications, insertPublication, isAdmin, listPublications, parsePublication, publicationBodyLimit, publicationPath, removePublication, servePhoto } from './publications.mjs';

const derive = promisify(scrypt);
const lifetime = 60 * 60 * 24 * 14;
const cookieName = 'polar_session';
const digest = token => createHash('sha256').update(token).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });
const nameField = value => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw fail(400, 'Введите имя длиной до 100 символов.');
  return value.trim();
};
const emailField = value => {
  if (typeof value !== 'string' || value.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim())) throw fail(400, 'Проверьте адрес почты.');
  return value.trim().toLowerCase();
};
const passwordField = (value, fresh) => {
  if (typeof value !== 'string' || value.length < (fresh ? 12 : 1) || Buffer.byteLength(value) > 256) throw fail(400, 'Введите пароль. Для нового пароля нужно от 12 символов, максимум 256 байт.');
  return value;
};
async function passwordKey(value, salt) {
  return Buffer.from(await derive(value, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }));
}
async function readBody(request, limit = 8192) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw fail(415, 'Нужен запрос в формате JSON.');
  if (Number(request.headers['content-length']) > limit) throw fail(413, 'Запрос слишком большой.');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw fail(413, 'Запрос слишком большой.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error();
    return data;
  } catch { throw fail(400, 'Некорректный JSON.'); }
}
export function accountServer({ filename = '/state/accounts.db', secure = true, catalogPath = process.env.ATLAS_CATALOG || '/atlas-data/current/catalog.json' } = {}) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL, salt TEXT NOT NULL, password BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);`);
  initPublications(db);
  const limits = new Map();
  let activeDerivations = 0;
  const sweep = setInterval(() => {
    for (const [key, record] of limits) if (Date.now() >= record.until) limits.delete(key);
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
  }, 60000).unref();
  function throttle(key) {
    const now = Date.now();
    const item = limits.get(key);
    if (item && item.until > now && item.count >= 16) throw fail(429, 'Слишком много попыток. Попробуйте через 15 минут.');
    if (item && item.until > now) item.count++;
    else {
      if (limits.size >= 10000) throw fail(429, 'Сервис занят. Попробуйте позже.');
      limits.set(key, { count: 1, until: now + 900000 });
    }
  }
  const server = createServer(async (req, res) => {
    const path = req.url?.split('?')[0];
    const send = (status, obj) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}); res.end(JSON.stringify(obj)); };
    const userView = u => ({ name: u.name, email: u.email, isAdmin: isAdmin(db, u.id) });
    const sessionToken = /(?:^|;\s*)polar_session=([a-f0-9]{64})(?:$|;)/.exec(req.headers.cookie || '')?.[1];
    const setCookie = (value, maxAge) => res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/api/account/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
    const session = () => sessionToken && db.prepare('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>?').get(digest(sessionToken), Date.now());
    function requireAdmin() {
      const user = session();
      if (!user) throw fail(401, 'Войдите в профиль.');
      if (!isAdmin(db, user.id)) throw fail(403, 'Для публикации нужны права администратора.');
      return user;
    }
    const startSession = id => {
      const token = randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), id, Date.now() + lifetime * 1000);
      setCookie(token, lifetime);
    };
    let reserved = false;
    try {
      if (req.method === 'GET' && path === '/api/account/health') return send(200, { ok:true });
      if (req.method === 'GET' && path === '/api/account/me') { const u = session(); return send(200, { user: u ? userView(u) : null }); }
      const resource = /^\/api\/account\/publications\/([0-9a-f-]{36})(\/photo|\/photos\/([0-5]))?$/.exec(path);
      if (req.method === 'GET' && path === publicationPath) return send(200, {publications:listPublications(db)});
      if (req.method === 'GET' && resource?.[2]) {
        return servePhoto(db, res, resource[1], resource[3] === undefined ? undefined : Number(resource[3]));
      }
      const creating = req.method === 'POST' && path === publicationPath;
      const removing = req.method === 'DELETE' && resource && !resource[2];
      const accountAction = req.method === 'POST' &&
        ['/api/account/register','/api/account/login','/api/account/logout','/api/account/name','/api/account/password'].includes(path);
      if (!creating && !removing && !accountAction) return send(404, {error:'Страница не найдена.'});
      let origin;
      try { origin = new URL(req.headers.origin); } catch { throw fail(403, 'Запрос должен прийти со страницы атласа.'); }
      const loopback = ['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
      if (origin.host !== req.headers.host || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)) || (!secure && !loopback)) throw fail(403, 'Для этого адреса требуется защищённое соединение.');
      if (creating || removing) {
        requireAdmin();
        const item = creating ? parsePublication(await readBody(req, publicationBodyLimit), catalogPath) : null;
        db.exec('BEGIN IMMEDIATE');
        let result;
        try {
          const user = requireAdmin();
          if (creating) result = {publication:insertPublication(db, item, user.id)};
          else {
            removePublication(db, resource[1]);
            result = {deleted:true};
          }
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
        return send(creating ? 201 : 200, result);
      }
      const data = await readBody(req);
      if (path.endsWith('/logout')) {
        if (sessionToken) db.prepare('DELETE FROM sessions WHERE token=?').run(digest(sessionToken));
        setCookie('', 0);
        return send(200, {user:null});
      }
      if (path.endsWith('/name')) {
        const u = session();
        if (!u) throw fail(401, 'Войдите в профиль ещё раз.');
        u.name = nameField(data.name);
        db.prepare('UPDATE users SET name=? WHERE id=?').run(u.name,u.id);
        return send(200, {user:userView(u)});
      }
      const peer = req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() || req.socket.remoteAddress;
      throttle('ip:'+peer);
      if (activeDerivations >= 4) throw fail(429, 'Сервис занят. Попробуйте через минуту.');
      activeDerivations++;
      reserved = true;
      if (path.endsWith('/register')) {
        const name = nameField(data.name), email = emailField(data.email), password = passwordField(data.password, true);
        const salt = randomBytes(16).toString('hex'), key = await passwordKey(password, salt);
        const result = db.prepare('INSERT INTO users(email,name,salt,password) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING').run(email,name,salt,key);
        if (!result.changes) throw fail(409, 'Не удалось зарегистрировать этот адрес. Попробуйте войти.');
        startSession(result.lastInsertRowid);
        return send(201, { user:{name,email,isAdmin:false} });
      }
      const changing = path.endsWith('/password');
      const u = changing ? session() : db.prepare('SELECT * FROM users WHERE email=?').get(emailField(data.email));
      if (changing && !u) throw fail(401, 'Войдите в профиль ещё раз.');
      const value = passwordField(changing ? data.current : data.password, false);
      const check = await passwordKey(value,u?.salt || 'f97b6da492fc3d184ba906ff2bcd047d');
      if (!u || !timingSafeEqual(check, Buffer.from(u.password))) throw fail(401, changing ? 'Текущий пароль введён неверно.' : 'Проверьте почту и пароль.');
      if (changing) {
        const salt = randomBytes(16).toString('hex'), key = await passwordKey(passwordField(data.password,true),salt);
        db.exec('BEGIN IMMEDIATE');
        try {
          if (!session() || !db.prepare('UPDATE users SET salt=?,password=? WHERE id=? AND salt=?').run(salt,key,u.id,u.salt).changes) throw fail(409, 'Профиль изменился. Войдите ещё раз.');
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
          startSession(u.id);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      } else {
        if (!db.prepare('SELECT id FROM users WHERE id=? AND salt=?').get(u.id,u.salt)) throw fail(401, 'Пароль изменился. Войдите ещё раз.');
        startSession(u.id);
      }
      return send(200, { user:userView(u) });
    } catch (error) {
      send(error.status || 500, { error:error.status ? error.message : 'Сервис профилей временно недоступен.' });
    } finally { if (reserved) activeDerivations--; }
  });
  server.on('close', () => { clearInterval(sweep); db.close(); });
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = accountServer({filename:process.env.ACCOUNT_DB || '/state/accounts.db', secure:process.env.ACCOUNT_SECURE_COOKIE !== '0'});
  server.listen(8090,'0.0.0.0');
  process.on('SIGTERM', () => server.close());
}
