import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';

export function changeAdmin(filename, action, email) {
  if (!['grant', 'revoke'].includes(action) || typeof email !== 'string' || !email.trim()) {
    throw new Error('Вызов: node admin.mjs grant|revoke адрес-почты');
  }
  if (!existsSync(filename)) throw new Error('База не найдена. Сначала запустите сервис профилей.');
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email.trim().toLowerCase());
    if (!user) throw new Error('Зарегистрированный профиль с таким адресом не найден.');
    if (action === 'grant') db.prepare('INSERT OR IGNORE INTO map_admins(user_id) VALUES (?)').run(user.id);
    else db.prepare('DELETE FROM map_admins WHERE user_id = ?').run(user.id);
    db.exec('COMMIT');
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Вызов: node admin.mjs grant|revoke адрес-почты');
    const [action, email] = process.argv.slice(2);
    changeAdmin(process.env.ACCOUNT_DB || '/state/accounts.db', action, email);
    console.log(action === 'grant' ? 'Права администратора выданы.' : 'Права администратора отозваны.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
