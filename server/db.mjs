import { DatabaseSync } from 'node:sqlite';
import { argon2 as argon2Callback, randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const argon2 = promisify(argon2Callback);
const ARGON_MEMORY = 65536;
const ARGON_PASSES = 3;
const ARGON_PARALLELISM = 1;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export const nowISO = () => new Date().toISOString();

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = Buffer.from(await argon2('argon2id', {
    message: Buffer.from(password), nonce: salt, parallelism: ARGON_PARALLELISM,
    tagLength: 32, memory: ARGON_MEMORY, passes: ARGON_PASSES,
  }));
  return `$argon2id$v=19$m=${ARGON_MEMORY},t=${ARGON_PASSES},p=${ARGON_PARALLELISM}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password, encoded) {
  if (encoded.startsWith('$argon2id$')) {
    const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(encoded);
    if (!match) return false;
    const [, memoryText, passesText, parallelismText, saltText, hashText] = match;
    const memory = Number(memoryText), passes = Number(passesText), parallelism = Number(parallelismText);
    if (![memory, passes, parallelism].every(Number.isSafeInteger) || memory < 8192 || memory > 262144 || passes < 1 || passes > 10 || parallelism < 1 || parallelism > 8) return false;
    const expected = Buffer.from(hashText || '', 'base64url');
    const nonce = Buffer.from(saltText || '', 'base64url');
    if (expected.length !== 32 || nonce.length !== 16) return false;
    const actual = Buffer.from(await argon2('argon2id', {
      message: Buffer.from(password), nonce,
      parallelism, tagLength: expected.length, memory, passes,
    }));
    return timingSafeEqual(actual, expected);
  }
  // Existing scrypt rows are accepted only for a successful one-time migration on login.
  const [salt, expected] = encoded.split(':');
  if (!salt || !/^[0-9a-f]{128}$/.test(expected || '')) return false;
  const key = await scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(key, Buffer.from(expected, 'hex'));
}

export const passwordNeedsUpgrade = encoded => !encoded.startsWith('$argon2id$');

export function openDatabase(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
    PRAGMA locking_mode=EXCLUSIVE;
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','user')),
      enabled INTEGER NOT NULL DEFAULT 1, downloadRate INTEGER NOT NULL DEFAULT 5242880,
      uploadRate INTEGER NOT NULL DEFAULT 0, quotaBytes INTEGER NOT NULL DEFAULT 10737418240,
      maxConnections INTEGER NOT NULL DEFAULT 8, loginCount INTEGER NOT NULL DEFAULT 0,
      onboardingCompleted INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL, csrf TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      folder TEXT NOT NULL, visibility TEXT NOT NULL CHECK(visibility IN ('private','public')),
      ownerId TEXT NOT NULL REFERENCES users(id), createdAt TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'oss', localName TEXT NOT NULL DEFAULT '', localFolder TEXT NOT NULL DEFAULT ''
    );
    -- 字节只按内容存一份，files 行退化为指向它的索引。blobs.id 取"第一个写入这份字节的
    -- files 行 id"，因此物理文件名依旧是 <DATA_DIR>/files/<files.id>，历史数据不用搬家。
    -- refCount=0 表示"已退休"：最后一条索引没了，字节由启动对账收拾，行本身随后被清理。
    CREATE TABLE IF NOT EXISTS blobs (
      id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'oss' CHECK(source IN ('oss','local')),
      localName TEXT NOT NULL DEFAULT '', refCount INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS blobs_sha256 ON blobs(sha256);
    CREATE INDEX IF NOT EXISTS files_owner ON files(ownerId);
    CREATE TABLE IF NOT EXISTS folders (
      path TEXT PRIMARY KEY, ownerId TEXT NOT NULL REFERENCES users(id), createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS folders_owner ON folders(ownerId);
    CREATE TABLE IF NOT EXISTS links (
      token TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id),
      fileId TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, action TEXT NOT NULL,
      target TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
    );
    -- Every HTTP request lands here, separately from the key-operation audit trail in logs,
    -- so the operations view stays readable and can be pruned on its own schedule.
    CREATE TABLE IF NOT EXISTS request_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, method TEXT NOT NULL, path TEXT NOT NULL,
      status INTEGER NOT NULL, durationMs INTEGER NOT NULL DEFAULT 0, username TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '', peerIp TEXT NOT NULL DEFAULT '', requestId TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_mfa (
      userId TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      secret TEXT NOT NULL, lastStep INTEGER NOT NULL DEFAULT -1
    );
    CREATE TABLE IF NOT EXISTS trusted_auth (
      token TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ip TEXT NOT NULL, expires INTEGER NOT NULL
    );
    DROP TABLE IF EXISTS password_recovery_totp;
    DROP TABLE IF EXISTS admin_reset_totp;
    CREATE TABLE IF NOT EXISTS password_recovery_failures (
      scope TEXT NOT NULL, subject TEXT NOT NULL, failedAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS password_recovery_failure_lookup ON password_recovery_failures(scope,subject,failedAt);
    CREATE INDEX IF NOT EXISTS password_recovery_failure_expiry ON password_recovery_failures(failedAt);
    CREATE TABLE IF NOT EXISTS password_recovery_locks (
      scope TEXT NOT NULL, subject TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(scope,subject)
    );
    CREATE TABLE IF NOT EXISTS security_state (name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, rpId TEXT NOT NULL, publicKey BLOB NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0, transports TEXT NOT NULL DEFAULT '[]',
      createdAt TEXT NOT NULL, lastUsedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(userId);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(userId);
    CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);
    CREATE INDEX IF NOT EXISTS files_visibility ON files(visibility);
    CREATE INDEX IF NOT EXISTS files_created ON files(createdAt DESC);
    CREATE INDEX IF NOT EXISTS trusted_auth_expires ON trusted_auth(expires);
    CREATE INDEX IF NOT EXISTS trusted_auth_user ON trusted_auth(userId);
    CREATE INDEX IF NOT EXISTS links_user ON links(userId);
    CREATE INDEX IF NOT EXISTS links_file ON links(fileId);
    CREATE INDEX IF NOT EXISTS request_logs_created ON request_logs(createdAt);
    CREATE INDEX IF NOT EXISTS request_logs_user ON request_logs(username);
  `);
    const columns = db.prepare('PRAGMA table_info(sessions)').all();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!columns.some(c => c.name === 'mfaVerified')) db.exec('ALTER TABLE sessions ADD COLUMN mfaVerified INTEGER NOT NULL DEFAULT 0');
      if (!columns.some(c => c.name === 'reauthUntil')) db.exec('ALTER TABLE sessions ADD COLUMN reauthUntil INTEGER NOT NULL DEFAULT 0');
      if (!columns.some(c => c.name === 'csrf')) db.exec("ALTER TABLE sessions ADD COLUMN csrf TEXT NOT NULL DEFAULT ''");
      db.exec('PRAGMA user_version=3; COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const userSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get()?.sql || '';
    if (!userSchema.includes("'user'")) {
      db.exec(`
        PRAGMA foreign_keys=OFF;
        BEGIN IMMEDIATE;
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','user')),
          enabled INTEGER NOT NULL DEFAULT 1, downloadRate INTEGER NOT NULL DEFAULT 5242880,
          uploadRate INTEGER NOT NULL DEFAULT 0, quotaBytes INTEGER NOT NULL DEFAULT 10737418240,
          maxConnections INTEGER NOT NULL DEFAULT 8, createdAt TEXT NOT NULL
        );
        INSERT INTO users_new(id,username,password,role,enabled,downloadRate,uploadRate,quotaBytes,maxConnections,createdAt)
          SELECT id,username,password,CASE WHEN role='admin' THEN 'admin' ELSE 'user' END,enabled,downloadRate,uploadRate,quotaBytes,maxConnections,createdAt FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
        COMMIT;
        PRAGMA foreign_keys=ON;
      `);
    }
    if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='admin_trust'").get()) {
      db.exec('BEGIN IMMEDIATE; INSERT OR IGNORE INTO trusted_auth(token,userId,ip,expires) SELECT token,userId,ip,expires FROM admin_trust; DROP TABLE admin_trust; COMMIT;');
    }
    const fileSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='files'").get()?.sql || '';
    if (fileSchema.includes("'shared'")) {
      db.exec(`
        PRAGMA foreign_keys=OFF;
        BEGIN IMMEDIATE;
        CREATE TABLE files_new (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL CHECK(size >= 0), sha256 TEXT NOT NULL,
          folder TEXT NOT NULL, visibility TEXT NOT NULL CHECK(visibility IN ('public','private')),
          ownerId TEXT NOT NULL REFERENCES users(id), createdAt TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'oss', localName TEXT NOT NULL DEFAULT '', localFolder TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO files_new(id,name,size,sha256,folder,visibility,ownerId,createdAt,source,localName,localFolder)
          SELECT id,name,size,sha256,folder,CASE WHEN visibility='shared' THEN 'public' ELSE 'private' END,ownerId,createdAt,'oss','','' FROM files;
        DROP TABLE files;
        ALTER TABLE files_new RENAME TO files;
        COMMIT;
        PRAGMA foreign_keys=ON;
      `);
    }
    const fileColumns = db.prepare('PRAGMA table_info(files)').all();
    if (!fileColumns.some(column => column.name === 'mime')) db.exec("ALTER TABLE files ADD COLUMN mime TEXT NOT NULL DEFAULT 'application/octet-stream'");
    // Which storage holds the bytes: 'oss' for web uploads, 'local' for files reconciled from
    // LOCAL_FILES_DIR. Stored explicitly so a record is never deleted merely because it is
    // missing from the *other* storage.
    if (!fileColumns.some(column => column.name === 'source')) db.exec("ALTER TABLE files ADD COLUMN source TEXT NOT NULL DEFAULT 'oss'");
    // For source='local' only: where the bytes live *inside* LOCAL_FILES_DIR. The display name is
    // files.name, the physical name is files.localName — they differ so a hand-placed file keeps
    // its original name on disk as well as in the UI.
    if (!fileColumns.some(column => column.name === 'localName')) db.exec("ALTER TABLE files ADD COLUMN localName TEXT NOT NULL DEFAULT ''");
    if (!fileColumns.some(column => column.name === 'localFolder')) db.exec("ALTER TABLE files ADD COLUMN localFolder TEXT NOT NULL DEFAULT ''");
    // 指向 blobs 的索引列。空串 = 这份记录没有 blob：source='local' 的行恒为空串，它们的字节
    // 跟着记录走，生命周期与去重层无关。
    if (!fileColumns.some(column => column.name === 'blobId')) db.exec("ALTER TABLE files ADD COLUMN blobId TEXT NOT NULL DEFAULT ''");
    if (!fileColumns.some(column => column.name === 'modifiedAt')) db.exec("ALTER TABLE files ADD COLUMN modifiedAt TEXT NOT NULL DEFAULT ''");
    if (!fileColumns.some(column => column.name === 'downloadCount')) db.exec('ALTER TABLE files ADD COLUMN downloadCount INTEGER NOT NULL DEFAULT 0');
    db.exec('CREATE INDEX IF NOT EXISTS files_blob ON files(blobId)');
    db.exec('CREATE INDEX IF NOT EXISTS files_folder_name ON files(folder,name)');
    db.exec('CREATE INDEX IF NOT EXISTS blobs_size ON blobs(size)');
    const logColumns = db.prepare('PRAGMA table_info(logs)').all();
    const requestLogColumns = db.prepare('PRAGMA table_info(request_logs)').all();
    const userColumns = db.prepare('PRAGMA table_info(users)').all();
    if (!userColumns.some(column => column.name === 'email')) db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''");
    const hasLoginCount = userColumns.some(column => column.name === 'loginCount');
    const hasOnboardingCompleted = userColumns.some(column => column.name === 'onboardingCompleted');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [name, type, fallback] of [
        ['userId', 'TEXT', "''"], ['ip', 'TEXT', "''"], ['route', 'TEXT', "''"],
        ['method', 'TEXT', "''"], ['result', 'TEXT', "''"], ['requestId', 'TEXT', "''"], ['riskScore', 'INTEGER', '0'],
      ]) if (!logColumns.some(column => column.name === name)) db.exec(`ALTER TABLE logs ADD COLUMN ${name} ${type} NOT NULL DEFAULT ${fallback}`);
      if (!requestLogColumns.some(column => column.name === 'peerIp')) db.exec("ALTER TABLE request_logs ADD COLUMN peerIp TEXT NOT NULL DEFAULT ''");
      if (!requestLogColumns.some(column => column.name === 'beijingDay')) {
        if (requestLogColumns.some(column => column.name === 'logDay')) db.exec('ALTER TABLE request_logs RENAME COLUMN logDay TO beijingDay');
        else db.exec("ALTER TABLE request_logs ADD COLUMN beijingDay TEXT NOT NULL DEFAULT ''");
        db.exec("UPDATE request_logs SET beijingDay=COALESCE(date(createdAt,'+8 hours'), beijingDay); DROP INDEX IF EXISTS request_logs_day_id");
      }
      db.exec('CREATE INDEX IF NOT EXISTS request_logs_beijing_day_id ON request_logs(beijingDay,id)');
      if (!hasLoginCount) db.exec('ALTER TABLE users ADD COLUMN loginCount INTEGER NOT NULL DEFAULT 0');
      if (!hasOnboardingCompleted) db.exec('ALTER TABLE users ADD COLUMN onboardingCompleted INTEGER NOT NULL DEFAULT 0');
      // Existing accounts predate the first-login tutorial. Mark them complete during the one-time
      // migration so only accounts created through the registration flow enter the tutorial.
      if (!hasLoginCount || !hasOnboardingCompleted) db.exec('UPDATE users SET loginCount=1,onboardingCompleted=1 WHERE loginCount=0 AND onboardingCompleted=0');
      // Sign-up invitations, created here rather than in the block above: invites references
      // users(id), and an old database rebuilds the users table further up (DROP + RENAME).
      // `code` holds the plaintext code so the admin list can display and copy it; `codeHash` is
      // kept alongside as the indexed, collision-free lookup key. Storing the code in the clear is
      // a deliberate trade (a database or backup read exposes live codes) made so an administrator
      // can re-send a code without regenerating it.
      db.exec(`
        CREATE TABLE IF NOT EXISTS invites (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL DEFAULT '', codeHash TEXT NOT NULL UNIQUE,
          createdBy TEXT NOT NULL REFERENCES users(id), note TEXT NOT NULL DEFAULT '',
          maxUses INTEGER NOT NULL, usedCount INTEGER NOT NULL DEFAULT 0,
          exhaustedAt TEXT, expires INTEGER NOT NULL, createdAt TEXT NOT NULL,
          downloadRate INTEGER NOT NULL DEFAULT 5242880, uploadRate INTEGER NOT NULL DEFAULT 0,
          quotaBytes INTEGER NOT NULL DEFAULT 0, maxConnections INTEGER NOT NULL DEFAULT 8
        );
        CREATE TABLE IF NOT EXISTS invite_uses (
          inviteId TEXT NOT NULL REFERENCES invites(id), userId TEXT NOT NULL REFERENCES users(id),
          ip TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL, PRIMARY KEY (inviteId, userId)
        );
        CREATE INDEX IF NOT EXISTS invites_state ON invites(exhaustedAt, expires);
        CREATE INDEX IF NOT EXISTS invite_uses_user ON invite_uses(userId);
      `);
      // v9. `code` carries the plaintext so the admin list can show and re-send it.
      const inviteColumns = db.prepare('PRAGMA table_info(invites)').all();
      if (!inviteColumns.some(column => column.name === 'code')) {
        db.exec("ALTER TABLE invites ADD COLUMN code TEXT NOT NULL DEFAULT ''");
      }
      // A row without a code can never be redeemed (see the register handler), so it is dead weight
      // rather than data. This runs on EVERY startup, not only when the column was just added: a
      // `node --watch` restart landing between two edits once left rows whose code was written as
      // the empty default, and the one-shot cleanup never ran again for them.
      db.exec("DELETE FROM invites WHERE (code IS NULL OR code='') AND usedCount=0 AND id NOT IN (SELECT inviteId FROM invite_uses)");
      // 去重层的自愈，每次启动都跑一遍，纯同步 SQL、不碰磁盘：
      // a) 老库的 oss 行 blobId 一律指向自己，于是存量字节原地就能被新上传复用；
      // b) 缺 blobs 行的 oss 记录补一条，id 取记录 id —— 物理文件名不变，无需移动任何文件；
      // c) refCount 由 files 表重算，进程在两次写入之间崩溃留下的偏差下次启动即被抹平；
      // d) refCount<=0 的 blob 已经退休，行是真垃圾，删掉后它的字节由 app 的启动对账清走。
      db.exec(`
        UPDATE files SET blobId=id WHERE source='oss' AND (blobId='' OR blobId NOT IN (SELECT id FROM blobs));
        INSERT OR IGNORE INTO blobs(id,sha256,size,source,localName,refCount,createdAt)
          SELECT id,sha256,size,'oss','',0,createdAt FROM files WHERE source='oss' AND blobId=id
          AND NOT EXISTS(SELECT 1 FROM blobs b WHERE b.id=files.id);
        UPDATE blobs SET refCount=(SELECT COUNT(*) FROM files f WHERE f.blobId=blobs.id);
        DELETE FROM blobs WHERE refCount<=0;
      `);
      db.exec('PRAGMA user_version=10; COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    db.exec(`
      CREATE INDEX IF NOT EXISTS files_owner ON files(ownerId);
      CREATE INDEX IF NOT EXISTS files_visibility ON files(visibility);
      CREATE INDEX IF NOT EXISTS files_created ON files(createdAt DESC);
    `);
  } catch (error) { db.close(); throw error; }
  return db;
}
