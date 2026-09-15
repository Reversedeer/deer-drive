// Offline recovery: stop the application first. The database's exclusive lock prevents live resets.
import path from 'node:path';
import { access } from 'node:fs/promises';
import { openDatabase } from './db.mjs';

const username = process.argv[2];
if (!username || process.argv[3] !== '--confirm') throw new Error('Usage: node server/reset-mfa.mjs USERNAME --confirm (application must be stopped)');
const filename = path.resolve(process.env.DATA_DIR || 'data', 'deer-drive.sqlite');
await access(filename); // A wrong directory must not create an empty database.
const db = openDatabase(filename);
try {
  const user = db.prepare("SELECT id FROM users WHERE username=? AND role='admin' AND enabled=1").get(username);
  if (!user) throw new Error('Enabled administrator not found');
  db.exec('BEGIN IMMEDIATE');
  try {
    const removed = db.prepare('DELETE FROM admin_mfa WHERE userId=?').run(user.id);
    if (Number(removed.changes)) db.prepare("INSERT INTO logs(username,action,target,bytes,createdAt) VALUES(?,'mfa_delete','离线重置',0,?)").run(username, new Date().toISOString());
    db.prepare('DELETE FROM sessions WHERE userId=?').run(user.id);
    db.prepare('DELETE FROM links WHERE userId=?').run(user.id);
    db.prepare('DELETE FROM trusted_auth WHERE userId=?').run(user.id);
    db.prepare("INSERT INTO logs(username,action,target,bytes,createdAt) VALUES(?,'mfa_offline_reset','',0,?)").run(username, new Date().toISOString());
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  console.log('MFA reset. Existing sessions and links revoked. Next password login from an allowed network requires enrollment.');
} finally { db.close(); }
