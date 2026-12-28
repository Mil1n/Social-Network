import { randomUUID } from 'node:crypto';
import { check, now } from './auth.js';

const MAX_POLLS = 100;
const PAGE_SIZE = 20;
export function init(db) {
  db.sql.exec(`
    CREATE TABLE IF NOT EXISTS connectPolls (
      id TEXT PRIMARY KEY, chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      authorId TEXT NOT NULL REFERENCES users(id), question TEXT NOT NULL,
      options TEXT NOT NULL, createdAt TEXT NOT NULL, closedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS connectPollsChat ON connectPolls(chatId,createdAt DESC,id DESC);
    CREATE TABLE IF NOT EXISTS connectPollVotes (
      pollId TEXT NOT NULL REFERENCES connectPolls(id) ON DELETE CASCADE,
      userId TEXT NOT NULL REFERENCES users(id), optionId INTEGER NOT NULL CHECK(optionId BETWEEN 0 AND 5),
      PRIMARY KEY(pollId,userId)
    );
  `);
}
const activeMembers = ` FROM members m JOIN users u ON u.id=m.userId AND u.suspended=0
  JOIN chats c ON c.id=m.chatId AND c.type='group'
  WHERE m.chatId=? AND (c.spaceId IS NULL OR EXISTS(
    SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=c.spaceId AND sm.userId=m.userId
  ))`;
function group(db,userId,chatId) {
  check(typeof chatId === 'string' && chatId.length > 0 && chatId.length <= 120,'Группа недоступна',403);
  const c=db.get('SELECT c.*'+activeMembers+' AND m.userId=?',chatId,userId);
  check(c,'Группа недоступна',403);
  return c;
}
function audience(db,chatId) {
  return db.all('SELECT m.userId'+activeMembers,chatId).map(row=>row.userId);
}
function getPoll(db,userId,id) {
  check(typeof id==='string' && id.length<=120,'Опрос недоступен',404);
  const poll=db.get(`SELECT p.* FROM connectPolls p JOIN chats c ON c.id=p.chatId AND c.type='group'
    JOIN members m ON m.chatId=c.id AND m.userId=?
    WHERE p.id=? AND (c.spaceId IS NULL OR EXISTS(
      SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=c.spaceId AND sm.userId=m.userId
    ))`,userId,id);
  check(poll,'Опрос недоступен',404);
  const chat=group(db,userId,poll.chatId);
  return {poll,chat};
}
function serialize(db,userId,poll,chat) {
  const options=JSON.parse(poll.options);
  const counts=db.all(`SELECT v.optionId,count(*) n FROM connectPollVotes v
    JOIN members m ON m.userId=v.userId AND m.chatId=?
    JOIN users u ON u.id=v.userId AND u.suspended=0
    WHERE v.pollId=? AND (? IS NULL OR EXISTS(
      SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=? AND sm.userId=v.userId
    )) GROUP BY v.optionId`,chat.id,poll.id,chat.spaceId,chat.spaceId);
  const tally=options.map((text,id)=>({id,text,count:counts.find(x=>x.optionId===id)?.n||0}));
  const own=db.get('SELECT optionId FROM connectPollVotes WHERE pollId=? AND userId=?',poll.id,userId);
  return {id:poll.id,chatId:chat.id,question:poll.question,createdAt:poll.createdAt,
    closedAt:poll.closedAt||null,canClose:!poll.closedAt&&(poll.authorId===userId||chat.createdBy===userId),
    ownChoice:own?.optionId??null,totalVotes:tally.reduce((n,x)=>n+x.count,0),options:tally};
}
function cleanText(value,max,message) {
  check(typeof value==='string',message);
  const text=value.trim();
  check(text.length>=1&&text.length<=max&&!/[\u0000-\u001f\u007f]/.test(text),message);
  return text;
}
function exact(body,keys) {
  check(body && typeof body === 'object' && !Array.isArray(body) &&
    Object.keys(body).length===keys.length && keys.every(key=>Object.hasOwn(body,key)),'Неверные данные опроса');
}
export function normalizeCreate(body) {
  exact(body,['chatId','question','options']);
  const question=cleanText(body.question,180,'Вопрос: от 1 до 180 символов');
  check(Array.isArray(body.options)&&body.options.length>=2&&body.options.length<=6,'Нужно от 2 до 6 вариантов');
  const options=body.options.map(value=>cleanText(value,80,'Вариант: от 1 до 80 символов'));
  check(new Set(options.map(s=>s.normalize('NFKC').toLowerCase())).size===options.length,'Варианты должны отличаться');
  return {chatId:body.chatId,question,options};
}
export function handle(db,userId,method,parts,query,body,session) {
  // Caller authenticates the session and wraps writes in its BEGIN IMMEDIATE transaction.
  // Authorization below is derived from current membership, never from cached client state.
  check(db.get('SELECT 1 FROM users WHERE id=? AND suspended=0',userId),'Сеанс завершён',401);
  if(session?.id) check(db.get('SELECT 1 FROM sessions WHERE id=? AND userId=? AND expiresAt>?',session.id,userId,Date.now()),'Сеанс завершён',401);
  if(method==='GET' && parts.length===0) {
    const chat=group(db,userId,query.get('chatId'));
    const raw=query.get('page')??'1';
    check(/^[1-5]$/.test(raw),'Неверная страница');
    const page=Number(raw);
    const rows=db.all('SELECT * FROM connectPolls WHERE chatId=? ORDER BY createdAt DESC,id DESC LIMIT ? OFFSET ?',
      chat.id,PAGE_SIZE+1,(page-1)*PAGE_SIZE);
    return {data:{polls:rows.slice(0,PAGE_SIZE).map(poll=>serialize(db,userId,poll,chat)),page,hasMore:rows.length>PAGE_SIZE}};
  }
  if(method==='POST'&&parts.length===0) {
    const {chatId,question,options}=normalizeCreate(body);
    const chat=group(db,userId,chatId);
    check(db.get('SELECT count(*) n FROM connectPolls WHERE chatId=?',chat.id).n<MAX_POLLS,'Лимит: 100 опросов на группу',409);
    const id=randomUUID();
    db.run('INSERT INTO connectPolls(id,chatId,authorId,question,options,createdAt) VALUES(?,?,?,?,?,?)',
      id,chat.id,userId,question,JSON.stringify(options),now());
    return {data:{poll:serialize(db,userId,db.get('SELECT * FROM connectPolls WHERE id=?',id),chat)},audience:audience(db,chat.id)};
  }
  if(method==='PATCH'&&parts.length===2&&['vote','close'].includes(parts[1])) {
    const {poll,chat}=getPoll(db,userId,parts[0]);
    check(!poll.closedAt,'Опрос уже завершён',409);
    if(parts[1]==='vote') {
      exact(body,['optionId']);
      const optionId=body.optionId;
      check(optionId===null || (Number.isInteger(optionId)&&optionId>=0&&optionId<JSON.parse(poll.options).length),'Выберите вариант');
      if(optionId===null) db.run('DELETE FROM connectPollVotes WHERE pollId=? AND userId=?',poll.id,userId);
      else db.run(`INSERT INTO connectPollVotes(pollId,userId,optionId) VALUES(?,?,?)
        ON CONFLICT(pollId,userId) DO UPDATE SET optionId=excluded.optionId`,poll.id,userId,optionId);
    } else {
      exact(body,[]);
      check(poll.authorId===userId||chat.createdBy===userId,'Закрыть может автор или владелец группы',403);
      db.run('UPDATE connectPolls SET closedAt=? WHERE id=?',now(),poll.id);
    }
    return {data:{poll:serialize(db,userId,db.get('SELECT * FROM connectPolls WHERE id=?',poll.id),chat)},audience:audience(db,chat.id)};
  }
  check(false,'Маршрут не найден',404);
}
