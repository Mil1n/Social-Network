import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { init,handle } from '../src/connect-search.js';

const stamp='2026-01-01T10:00:00.000Z';
function fixture(){
  const db=new Store(':memory:');db.load();init(db);
  for(const id of ['alice','bob','charlie'])db.run('INSERT INTO users(id,username,displayName,passwordHash,role,createdAt) VALUES(?,?,?,?,?,?)',id,id,id,'fixture','user',stamp);
  const chat=(id,members,space=null,type='group')=>{
    db.run('INSERT INTO chats(id,title,type,createdBy,createdAt,spaceId) VALUES(?,?,?,?,?,?)',id,id,type,members[0],stamp,space);
    for(const member of members)db.run('INSERT INTO members(chatId,userId) VALUES(?,?)',id,member);
  };
  const msg=(id,chatId,text,options={})=>db.run('INSERT INTO messages(id,chatId,authorId,text,attachmentUrl,fileId,createdAt,deletedAt) VALUES(?,?,?,?,?,?,?,?)',id,chatId,options.author||'bob',text,'https://opaque.invalid/private',options.file||null,options.date||stamp,options.deleted||null);
  const channel=(id,owner,space=null,subs=[])=>{
    db.run('INSERT INTO channels(id,title,description,ownerId,createdAt,spaceId) VALUES(?,?,?,?,?,?)',id,id,'',owner,stamp,space);
    for(const sub of subs)db.run('INSERT INTO subscribers VALUES(?,?)',id,sub);
  };
  const post=(id,channelId,text,file=null)=>db.run('INSERT INTO posts VALUES(?,?,?,?,?,?,?)',id,channelId,'bob',text,'https://opaque.invalid/private',file,stamp);
  db.run('INSERT INTO spaces VALUES(?,?,?,?)','private','bob','private','#ffffff');
  db.run('INSERT INTO spaceMembers VALUES(?,?)','private','bob');
  return {db,chat,msg,channel,post,query:(q,extra={})=>handle(db,'alice','GET',[],new URLSearchParams({q,...extra}),{},{}).data};
}

test('Cyrillic, files by name, private rooms and deleted messages',()=>{
 const f=fixture();f.chat('allowed',['alice','bob']);f.chat('foreign',['bob','charlie']);f.chat('stale-space',['alice','bob'],'private');
 f.msg('a','allowed','Начало ПРОЕКТ, текст https://secret.invalid/a');
 f.msg('b','foreign','ПРОЕКТ чужой');f.msg('c','stale-space','ПРОЕКТ закрытого пространства');f.msg('d','allowed','ПРОЕКТ удалён',{deleted:stamp});
 f.db.run('INSERT INTO files VALUES(?,?,?,?,?,?)','file','bob','Проект.docx','application/octet-stream',1,Buffer.from('secret-file-content'));
 f.msg('e','allowed','Документ',{file:'file'});
 const result=f.query('проект');
 assert.deepEqual(result.items.map(x=>x.messageId),['e','a']);
 assert.equal(result.items[0].attachmentName,'Проект.docx');assert.match(result.items[1].snippet,/ПРОЕКТ/);
 assert.ok(!JSON.stringify(result).includes('secret.invalid'));
 assert.ok(!JSON.stringify(result).includes('opaque.invalid'));assert.ok(!JSON.stringify(result).includes('secret-file-content'));
 assert.equal(result.items[0].roomId,'allowed');
 f.db.sql.close();
});
test('channels own/subscribed only and require current space membership',()=>{
 const f=fixture();
 f.channel('own','alice');f.channel('subscribed','bob',null,['alice']);f.channel('public','bob');f.channel('private-channel','bob','private',['alice']);
 for(const [id,c] of [['a','own'],['b','subscribed'],['c','public'],['d','private-channel']])f.post(id,c,'Обновление');
 assert.deepEqual(f.query('обновление').items.map(x=>x.messageId),['b','a']);
 assert.deepEqual(f.query('обновление',{scope:'chats'}).items,[]);
 f.db.run('INSERT INTO spaceMembers VALUES(?,?)','private','alice');
 assert.deepEqual(f.query('обновление',{scope:'channels'}).items.map(x=>x.messageId),['d','b','a']);
 f.db.run('DELETE FROM subscribers WHERE userId=? AND channelId=?','alice','subscribed');
 assert.deepEqual(f.query('обновление').items.map(x=>x.messageId),['d','a']);
 f.db.sql.close();
});
test('blocked direct history remains consistent with existing messages API; no receipt mutation',()=>{
 const f=fixture();f.chat('direct',['alice','bob'],null,'direct');f.msg('direct-msg','direct','Старые сообщения');
 f.db.run('INSERT INTO blocks VALUES(?,?)','alice','bob');
 assert.equal(f.db.messages('alice','direct').length,1);
 assert.equal(f.query('сообщения').items[0].roomTitle,'bob');
 assert.deepEqual({...f.db.get('SELECT seen,delivered FROM members WHERE userId=?','alice')},{seen:0,delivered:0});
 f.db.sql.close();
});
test('keyset handles tied timestamp across chats/posts, changing query rejected',()=>{
 const f=fixture();f.chat('chat',['alice','bob']);f.channel('channel','alice');
 f.msg('same','chat','поиск');f.post('same','channel','поиск');f.msg('older','chat','поиск',{date:'2025-01-01T10:00:00.000Z'});
 const a=f.query('поиск',{limit:'1'});assert.equal(a.items[0].kind,'chat');
 assert.throws(()=>f.query('другой',{cursor:a.nextCursor}));
 const b=f.query('Поиск',{cursor:a.nextCursor,limit:'1'});assert.equal(b.items[0].kind,'channel');
 const c=f.query('поиск',{cursor:b.nextCursor,limit:'1'});assert.equal(c.items[0].messageId,'older');assert.equal(c.nextCursor,null);
 f.db.sql.close();
});
test('bounded candidate windows may continue after zero hits, validation',()=>{
 const f=fixture();f.chat('room',['alice','bob']);
 f.db.transaction(()=>{for(let i=0;i<1001;i++)f.msg('msg-'+String(i).padStart(4,'0'),'room',i===0?'редкое совпадение':'нет')});
 const first=f.query('редкое');assert.equal(first.scanned,1000);assert.equal(first.items.length,0);assert.ok(first.nextCursor);
 assert.equal(f.query('редкое',{cursor:first.nextCursor}).items[0].messageId,'msg-0000');
 for(const [q,extra] of [['x',{}],['x'.repeat(121),{}],['abc',{limit:'51'}],['abc',{cursor:'invalid'}],['abc',{scope:'private'}]])assert.throws(()=>f.query(q,extra));
 assert.throws(()=>handle(f.db,'missing','GET',[],new URLSearchParams({q:'abc'}),{},{}));
 f.db.sql.close();
});
