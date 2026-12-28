import { randomUUID } from 'node:crypto';
import { check } from './auth.js';

const MAX_FOLDERS = 40;
const MAX_PREFS = 1000;
const AUTHORIZED = `EXISTS(SELECT 1 FROM members m WHERE m.chatId=c.id AND m.userId=p.userId)
  AND (c.spaceId IS NULL OR EXISTS(SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=c.spaceId AND sm.userId=p.userId))`;

export function init(db) {
  db.sql.exec(`
    CREATE TABLE IF NOT EXISTS connectFolders (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, nameKey TEXT NOT NULL,
      UNIQUE(userId,nameKey), UNIQUE(userId,id)
    );
    CREATE TABLE IF NOT EXISTS connectChatPrefs (
      userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      folderId TEXT, pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
      CHECK(NOT(pinned=1 AND archived=1)),
      PRIMARY KEY(userId,chatId),
      FOREIGN KEY(chatId,userId) REFERENCES members(chatId,userId) ON DELETE CASCADE,
      FOREIGN KEY(userId,folderId) REFERENCES connectFolders(userId,id)
    );
    CREATE INDEX IF NOT EXISTS connectPrefsFolder ON connectChatPrefs(userId,folderId);
  `);
}

export function snapshot(db,userId) {
  const folders = db.all('SELECT id,name FROM connectFolders WHERE userId=? ORDER BY nameKey,id LIMIT ?',userId,MAX_FOLDERS);
  const prefs = db.all(`SELECT p.chatId,p.folderId,p.pinned,p.archived FROM connectChatPrefs p
    JOIN chats c ON c.id=p.chatId WHERE p.userId=? AND ${AUTHORIZED}
    ORDER BY p.chatId LIMIT ?`,userId,MAX_PREFS).map(p=>({...p,pinned:!!p.pinned,archived:!!p.archived}));
  return {folders,prefs};
}

function cleanName(value) {
  check(typeof value==='string' && value.length<=80,'Имя папки: от 1 до 80 символов');
  const name=value.trim();
  check(name && !/[\p{Cc}\p{Cs}]/u.test(name),'Имя папки: от 1 до 80 символов без управляющих символов');
  const key=name.normalize('NFKC').toLowerCase();
  check(key.trim(),'Введите название папки');
  return {name,key};
}
function validRef(value) {
  return typeof value==='string' && value.length>0 && value.length<=128 && !/[\p{Cc}\p{Cs}]/u.test(value);
}
function exact(body,fields) {
  check(body && typeof body==='object' && !Array.isArray(body) &&
    Object.keys(body).length===fields.length && fields.every(f=>Object.hasOwn(body,f)),'Некорректные данные');
}
function folder(db,userId,id) {
  check(validRef(id),'Некорректный идентификатор');
  const row=db.get('SELECT id,name FROM connectFolders WHERE userId=? AND id=?',userId,id);
  check(row,'Папка не найдена',404);
  return row;
}
function authorizedChat(db,userId,id) {
  check(validRef(id),'Некорректный идентификатор');
  check(db.get(`SELECT 1 FROM chats c JOIN members m ON m.chatId=c.id
    WHERE c.id=? AND m.userId=? AND (c.spaceId IS NULL OR EXISTS
      (SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=c.spaceId AND sm.userId=m.userId))`,id,userId),
    'Чат недоступен',403);
}
function result(db,userId){return {data:snapshot(db,userId),audience:[userId]};}

export function handle(db,userId,method,parts,query,body,session) {
  check(typeof userId==='string' && userId.length>0,'Нет доступа',403);
  check(!query || ![...query.keys()].length,'Некорректные параметры');
  if(method==='GET' && !parts.length)return {data:snapshot(db,userId)};
  if(method==='POST' && parts.length===1 && parts[0]==='folder'){
    exact(body,['name']);
    const {name,key}=cleanName(body.name);
    check(!db.get('SELECT 1 FROM connectFolders WHERE userId=? AND nameKey=?',userId,key),'Папка с таким именем уже есть',409);
    check(db.get('SELECT count(*) n FROM connectFolders WHERE userId=?',userId).n<MAX_FOLDERS,'Достигнут лимит папок (40)',409);
    db.run('INSERT INTO connectFolders(id,userId,name,nameKey) VALUES(?,?,?,?)',randomUUID(),userId,name,key);
    return result(db,userId);
  }
  if(parts.length===2 && parts[0]==='folder' && method==='PATCH'){
    exact(body,['name']);folder(db,userId,parts[1]);
    const {name,key}=cleanName(body.name);
    check(!db.get('SELECT 1 FROM connectFolders WHERE userId=? AND nameKey=? AND id<>?',userId,key,parts[1]),'Папка с таким именем уже есть',409);
    db.run('UPDATE connectFolders SET name=?,nameKey=? WHERE userId=? AND id=?',name,key,userId,parts[1]);
    return result(db,userId);
  }
  if(parts.length===2 && parts[0]==='folder' && method==='DELETE'){
    check(body===undefined || body===null || (typeof body==='object'&&!Array.isArray(body)&&!Object.keys(body).length),'Некорректные данные');
    folder(db,userId,parts[1]);
    check(!db.get(`SELECT 1 FROM connectChatPrefs p JOIN chats c ON c.id=p.chatId
      WHERE p.userId=? AND p.folderId=? AND ${AUTHORIZED} LIMIT 1`,userId,parts[1]),
      'Сначала перенесите чаты из папки',409);
    // Stale prefs from a revoked space membership are invisible and must not
    // prevent deleting an otherwise empty folder. No chat/message changes.
    db.run('UPDATE connectChatPrefs SET folderId=NULL WHERE userId=? AND folderId=?',userId,parts[1]);
    db.run('DELETE FROM connectChatPrefs WHERE userId=? AND folderId IS NULL AND pinned=0 AND archived=0',userId);
    db.run('DELETE FROM connectFolders WHERE userId=? AND id=?',userId,parts[1]);
    return result(db,userId);
  }
  if(parts.length===2 && parts[0]==='chat' && method==='PATCH'){
    check(body && typeof body==='object' && !Array.isArray(body) && Object.keys(body).length &&
      Object.keys(body).every(k=>['folderId','pinned','archived'].includes(k)),'Некорректные данные');
    authorizedChat(db,userId,parts[1]);
    const old=db.get('SELECT folderId,pinned,archived FROM connectChatPrefs WHERE userId=? AND chatId=?',userId,parts[1]);
    let folderId=old?.folderId??null,pinned=!!old?.pinned,archived=!!old?.archived;
    if(Object.hasOwn(body,'folderId')){
      check(body.folderId===null || validRef(body.folderId),'Некорректная папка');
      if(body.folderId!==null)folder(db,userId,body.folderId);
      folderId=body.folderId;
    }
    for(const k of ['pinned','archived'])if(Object.hasOwn(body,k))check(typeof body[k]==='boolean','Некорректный флаг');
    check(!(body.pinned===true&&body.archived===true),'Нельзя одновременно закрепить и архивировать чат');
    if(Object.hasOwn(body,'pinned'))pinned=body.pinned;
    if(Object.hasOwn(body,'archived'))archived=body.archived;
    if(body.archived===true)pinned=false;
    if(body.pinned===true)archived=false;
    if(folderId===null&&!pinned&&!archived){
      db.run('DELETE FROM connectChatPrefs WHERE userId=? AND chatId=?',userId,parts[1]);
    } else {
      if(!old)check(db.get('SELECT count(*) n FROM connectChatPrefs WHERE userId=?',userId).n<MAX_PREFS,'Достигнут лимит настроек чатов (1000)',409);
      db.run(`INSERT INTO connectChatPrefs(userId,chatId,folderId,pinned,archived) VALUES(?,?,?,?,?)
        ON CONFLICT(userId,chatId) DO UPDATE SET folderId=excluded.folderId,pinned=excluded.pinned,archived=excluded.archived`,
        userId,parts[1],folderId,Number(pinned),Number(archived));
    }
    return result(db,userId);
  }
  check(false,'Не найдено',404);
}
