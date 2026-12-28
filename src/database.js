import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { initConnect } from './connect.js';

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, displayName TEXT NOT NULL,
  passwordHash TEXT NOT NULL, role TEXT NOT NULL, createdAt TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT '{}', lastSeen TEXT, suspended INTEGER DEFAULT 0,
  otpSecret TEXT, otpCounter INTEGER, recoveryHash TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, userId TEXT REFERENCES users, digest TEXT UNIQUE NOT NULL,
  agent TEXT, createdAt TEXT, expiresAt INTEGER
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS invites (
  digest TEXT PRIMARY KEY, ownerId TEXT REFERENCES users, kind TEXT, targetId TEXT, expiresAt INTEGER
);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY, requesterId TEXT REFERENCES users, addresseeId TEXT REFERENCES users,
  status TEXT, createdAt TEXT
);
CREATE TABLE IF NOT EXISTS blocks (
  userId TEXT REFERENCES users, targetId TEXT REFERENCES users, PRIMARY KEY(userId,targetId)
);
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY, ownerId TEXT REFERENCES users, title TEXT, color TEXT
);
CREATE TABLE IF NOT EXISTS spaceMembers (
  spaceId TEXT REFERENCES spaces, userId TEXT REFERENCES users, PRIMARY KEY(spaceId,userId)
);
CREATE TABLE IF NOT EXISTS spaceItems (
  id TEXT PRIMARY KEY, spaceId TEXT NOT NULL REFERENCES spaces(id), authorId TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK(kind IN ('task','event')), title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  due TEXT NOT NULL DEFAULT '', completed INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS spaceItemsSpace ON spaceItems(spaceId,kind,due);
CREATE TABLE IF NOT EXISTS spaceRsvps (
  itemId TEXT NOT NULL REFERENCES spaceItems(id) ON DELETE CASCADE,
  userId TEXT NOT NULL REFERENCES users(id), PRIMARY KEY(itemId,userId)
);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY, title TEXT, type TEXT, createdBy TEXT REFERENCES users,
  createdAt TEXT, spaceId TEXT REFERENCES spaces, pinnedId TEXT
);
CREATE TABLE IF NOT EXISTS members (
  chatId TEXT REFERENCES chats, userId TEXT REFERENCES users, delivered INTEGER DEFAULT 0,
  seen INTEGER DEFAULT 0, PRIMARY KEY(chatId,userId)
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, ownerId TEXT REFERENCES users, name TEXT, mime TEXT,
  createdAt INTEGER, data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, chatId TEXT REFERENCES chats,
  authorId TEXT REFERENCES users, text TEXT, attachmentUrl TEXT, fileId TEXT REFERENCES files,
  replyToId TEXT, reactions TEXT DEFAULT '{}', createdAt TEXT, editedAt TEXT, deletedAt TEXT,
  forwarded TEXT, sticker TEXT
);
CREATE INDEX IF NOT EXISTS history ON messages(chatId,seq);
CREATE INDEX IF NOT EXISTS messageFiles ON messages(fileId);
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY, title TEXT, description TEXT, ownerId TEXT REFERENCES users,
  createdAt TEXT, spaceId TEXT REFERENCES spaces
);
CREATE TABLE IF NOT EXISTS subscribers (
  channelId TEXT REFERENCES channels, userId TEXT REFERENCES users, PRIMARY KEY(channelId,userId)
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY, channelId TEXT REFERENCES channels, authorId TEXT REFERENCES users,
  text TEXT, attachmentUrl TEXT, fileId TEXT REFERENCES files, createdAt TEXT
);
CREATE TABLE IF NOT EXISTS stories (
  id TEXT PRIMARY KEY, authorId TEXT REFERENCES users, fileId TEXT REFERENCES files,
  text TEXT, expiresAt INTEGER
);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, reporterId TEXT REFERENCES users, targetType TEXT,
  targetId TEXT, reason TEXT, status TEXT, createdAt TEXT
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, userId TEXT REFERENCES users, type TEXT, text TEXT, createdAt TEXT, read INTEGER
);
CREATE TABLE IF NOT EXISTS auditLogs (
  id TEXT PRIMARY KEY, userId TEXT REFERENCES users, action TEXT, createdAt TEXT
);
`;

export class Database {
  constructor(file) {
    this.legacy = file.endsWith('.json') ? file : null;
    this.file = this.legacy ? file.slice(0, -5) + '.sqlite' : file;
  }

  load() {
    if (this.file !== ':memory:') mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    this.sql = new DatabaseSync(this.file);
    this.sql.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
    this.sql.exec(schema);
    initConnect(this);
    if (!this.get("SELECT 1 FROM settings WHERE key='initialized'")) {
      this.transaction(() => {
        if (this.legacy && existsSync(this.legacy)) {
          this.importJson(JSON.parse(readFileSync(this.legacy, 'utf8')));
        }
        this.run("INSERT INTO settings VALUES ('initialized','1')");
      });
    }
  }

  get(query, ...args) { return this.sql.prepare(query).get(...args); }
  all(query, ...args) { return this.sql.prepare(query).all(...args); }
  run(query, ...args) { return this.sql.prepare(query).run(...args); }

  transaction(fn) {
    this.sql.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.sql.exec('COMMIT');
      return result;
    } catch (error) {
      this.sql.exec('ROLLBACK');
      throw error;
    }
  }

  // Only called on a fresh database. Old bearer tokens are deliberately retired.
  importJson(data) {
    if (!Array.isArray(data.users)) throw Error('Некорректный формат базы JSON');
    for (const u of data.users) {
      this.run(`INSERT INTO users(id,username,displayName,passwordHash,role,createdAt,profile)
        VALUES(?,?,?,?,?,?,?)`, u.id, u.username, u.displayName, u.passwordHash, u.role, u.createdAt,
        JSON.stringify({ bio: u.bio || '' }));
    }
    for (const c of data.chats || []) {
      this.run('INSERT INTO chats(id,title,type,createdBy,createdAt) VALUES(?,?,?,?,?)',
        c.id, c.title, c.type || 'group', c.createdBy, c.createdAt);
      for (const id of c.memberIds) {
        this.run('INSERT OR IGNORE INTO members(chatId,userId) SELECT ?,id FROM users WHERE id=?', c.id, id);
      }
    }
    for (const m of data.messages || []) {
      this.run(`INSERT INTO messages(id,chatId,authorId,text,attachmentUrl,replyToId,reactions,createdAt,editedAt,deletedAt)
        VALUES(?,?,?,?,?,?,?,?,?,?)`, m.id, m.chatId, m.authorId, m.text, m.attachmentUrl || '',
        m.replyToId || '', JSON.stringify(m.reactions || {}), m.createdAt, m.editedAt || null, m.deletedAt || null);
    }
    for (const c of data.chats || []) {
      for (const [id, at] of Object.entries(c.lastReadBy || {})) {
        const { seq } = this.get('SELECT coalesce(max(seq),0) seq FROM messages WHERE chatId=? AND createdAt<=?', c.id, at);
        this.run('UPDATE members SET seen=?,delivered=? WHERE chatId=? AND userId=?', seq, seq, c.id, id);
      }
    }
    for (const c of data.channels || []) {
      this.run('INSERT INTO channels(id,title,description,ownerId,createdAt) VALUES(?,?,?,?,?)',
        c.id, c.title, c.description || '', c.ownerId, c.createdAt);
      for (const id of c.subscriberIds) this.run('INSERT OR IGNORE INTO subscribers VALUES(?,?)', c.id, id);
    }
    for (const p of data.posts || []) {
      this.run('INSERT INTO posts VALUES(?,?,?,?,?,?,?)', p.id, p.channelId, p.authorId, p.text,
        p.attachmentUrl || '', null, p.createdAt);
    }
    for (const c of data.contacts || []) this.run('INSERT INTO contacts VALUES(?,?,?,?,?)',
      c.id, c.requesterId, c.addresseeId, c.status, c.createdAt);
    for (const r of data.reports || []) this.run('INSERT INTO reports VALUES(?,?,?,?,?,?,?)',
      r.id, r.reporterId, r.targetType, r.targetId, r.reason, r.status, r.createdAt);
    for (const n of data.notifications || []) this.run('INSERT INTO notifications VALUES(?,?,?,?,?,?)',
      n.id, n.userId, n.type, n.text, n.createdAt, Number(!!n.read));
    for (const a of data.auditLogs || []) this.run('INSERT INTO auditLogs VALUES(?,?,?,?)',
      a.id, a.userId, a.action, a.createdAt);
  }

  async snapshot() {
    if (this.file === ':memory:') return;
    const dir = this.file + '.backups';
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = new Date().toISOString().slice(0, 10) + '.sqlite';
    const target = join(dir, name);
    if (existsSync(target)) return;
    const pending = target + '.partial';
    await backup(this.sql, pending);
    renameSync(pending, target);
    const days = readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort();
    for (const old of days.slice(0, -7)) unlinkSync(join(dir, old));
  }
}
