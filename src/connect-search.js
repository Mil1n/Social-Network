import { createHash } from 'node:crypto';
import { check } from './auth.js';

const WINDOW=1000, MAX_QUERY=120, MAX_PAGE=50;
export function init(db) {
  db.run('CREATE INDEX IF NOT EXISTS connect_members_user ON members(userId,chatId)');
  db.run('CREATE INDEX IF NOT EXISTS connect_space_user ON spaceMembers(userId,spaceId)');
  db.run('CREATE INDEX IF NOT EXISTS connect_subscribers_user ON subscribers(userId,channelId)');
  db.run('CREATE INDEX IF NOT EXISTS connect_message_search_order ON messages(createdAt DESC,id DESC) WHERE deletedAt IS NULL');
  db.run('CREATE INDEX IF NOT EXISTS connect_post_search_order ON posts(createdAt DESC,id DESC)');
}
const fold=value=>String(value??'').normalize('NFKC').toLowerCase();
const compact=value=>String(value??'').normalize('NFKC').replace(/[\x00-\x1f\x7f]+/g,' ').replace(/\s+/gu,' ').trim();
const hideUrls=value=>value.replace(/(?:https?:\/\/|www\.)[^\s<>"']+/giu,'[ссылка]');
function excerpt(value,needle){
  const text=hideUrls(compact(value)), found=fold(text).indexOf(needle);
  const start=Math.max(0,found-55), stop=Math.min(text.length,start+220);
  return (start?'…':'')+text.slice(start,stop)+(stop<text.length?'…':'');
}
function binding(query,scope){return createHash('sha256').update(scope+'\0'+query).digest('hex').slice(0,24);}
function encodeCursor(row,key){return Buffer.from(JSON.stringify([key,row.createdAt,row.messageId,row.kind])).toString('base64url');}
function decodeCursor(cursor,key){
  if(!cursor)return null;
  try{
    check(cursor.length<=512&&/^[A-Za-z0-9_-]+$/.test(cursor),'Неверный курсор');
    const data=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
    check(Array.isArray(data)&&data.length===4&&data[0]===key&&typeof data[1]==='string'&&data[1].length<=80&&data[1].length>0&&typeof data[2]==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(data[2])&&['chat','channel'].includes(data[3]),'Неверный курсор');
    return {createdAt:data[1],messageId:data[2],kind:data[3]};
  }catch{check(false,'Неверный курсор поиска');}
}
function candidates(db,userId,scope,cursor) {
  const sources=[], args=[];
  function after(alias,kind){
    if(!cursor)return '';
    args.push(cursor.createdAt,cursor.createdAt,cursor.messageId,cursor.messageId,kind,cursor.kind);
    return `AND (${alias}.createdAt<? OR (${alias}.createdAt=? AND (${alias}.id<? OR (${alias}.id=? AND ?<?))))`;
  }
  if(scope!=='channels'){
    args.push(userId,userId,userId);
    sources.push(`SELECT 'chat' kind,m.id messageId,m.chatId roomId,m.createdAt AS createdAt,substr(m.text,1,4000) text,
       substr(f.name,1,160) attachmentName,u.displayName authorName,
       CASE WHEN c.type='direct' THEN COALESCE((SELECT peer.displayName FROM members p JOIN users peer ON peer.id=p.userId
         WHERE p.chatId=c.id AND p.userId<>? ORDER BY p.userId LIMIT 1),c.title) ELSE c.title END roomTitle
       FROM messages m JOIN chats c ON c.id=m.chatId JOIN members me ON me.chatId=c.id AND me.userId=?
       LEFT JOIN files f ON f.id=m.fileId LEFT JOIN users u ON u.id=m.authorId
       WHERE m.deletedAt IS NULL AND m.createdAt IS NOT NULL AND
       (c.spaceId IS NULL OR EXISTS(SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=c.spaceId AND sm.userId=?))
       ${after('m','chat')}`);
  }
  if(scope!=='chats'){
    args.push(userId,userId,userId);
    sources.push(`SELECT 'channel' kind,p.id messageId,p.channelId roomId,p.createdAt AS createdAt,substr(p.text,1,8000) text,
       substr(f.name,1,160) attachmentName,u.displayName authorName,c.title roomTitle
       FROM posts p JOIN channels c ON c.id=p.channelId LEFT JOIN files f ON f.id=p.fileId LEFT JOIN users u ON u.id=p.authorId
       WHERE p.createdAt IS NOT NULL AND
       (c.ownerId=? OR EXISTS(SELECT 1 FROM subscribers s WHERE s.channelId=c.id AND s.userId=?))
       AND (c.spaceId IS NULL OR EXISTS(SELECT 1 FROM spaceMembers sm WHERE sm.spaceId=c.spaceId AND sm.userId=?))
       ${after('p','channel')}`);
  }
  return db.all(sources.join(' UNION ALL ')+' ORDER BY createdAt DESC,messageId DESC,kind DESC LIMIT ?',...args,WINDOW+1);
}
export function search(db,userId,query){
  check(query instanceof URLSearchParams,'Неверные параметры');
  for(const name of ['q','scope','cursor','limit'])check(query.getAll(name).length<=1,'Повтор параметра поиска');
  const raw=query.get('q')??'';
  check(raw.length<=MAX_QUERY&&compact(raw).length>=2,'Введите запрос от 2 до 120 символов');
  const needle=fold(compact(raw)),scope=query.get('scope')||'all';
  check(['all','chats','channels'].includes(scope),'Неизвестный раздел поиска');
  const limitRaw=query.get('limit')||'20';
  check(/^\d{1,2}$/.test(limitRaw),'Неверный размер страницы');
  const limit=Number(limitRaw);
  check(limit>=1&&limit<=MAX_PAGE,'Неверный размер страницы');
  const key=binding(needle,scope),cursor=decodeCursor(query.get('cursor'),key);
  const rows=candidates(db,userId,scope,cursor);
  const items=[];let scanned=0,last=null;
  for(const row of rows.slice(0,WINDOW)){
    scanned++;last=row;
    const body=fold(compact(row.text)), attachment=fold(compact(row.attachmentName));
    if(body.includes(needle)||attachment.includes(needle)){
      items.push({roomId:row.roomId,messageId:row.messageId,kind:row.kind,
        roomTitle:hideUrls(compact(row.roomTitle)).slice(0,100),authorName:hideUrls(compact(row.authorName)).slice(0,80),
        createdAt:row.createdAt,
        snippet:body.includes(needle)?excerpt(row.text,needle):'Совпадение в имени вложения',
        attachmentName:attachment.includes(needle)?hideUrls(compact(row.attachmentName)).slice(0,180):''});
      if(items.length===limit)break;
    }
  }
  return {items,nextCursor:last&&rows.length>scanned?encodeCursor(last,key):null,scanned};
}
export function handle(db,userId,method,parts,query,body,session){
  check(method==='GET'&&parts.length===0,'Маршрут не найден',404);
  check(userId&&db.get('SELECT 1 FROM users WHERE id=? AND suspended=0',userId),'Нет доступа',403);
  return {data:search(db,userId,query)};
}
