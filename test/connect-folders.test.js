import test from 'node:test';
import assert from 'node:assert/strict';
import { Database } from '../src/database.js';
import { init,snapshot,handle } from '../src/connect-folders.js';
function fixture(t){
  const db=new Database(':memory:');db.load();init(db);init(db);
  t.after(()=>db.sql.close());
  for(const id of ['alice','bob','eve']){
    db.run('INSERT INTO users(id,username,displayName,passwordHash,role,createdAt) VALUES(?,?,?,?,?,?)',id,id,id,'fixture','user','2026-01-01');
  }
  db.run("INSERT INTO spaces(id,ownerId,title,color) VALUES('space','alice','Fixture','#000')");
  db.run("INSERT INTO spaceMembers VALUES('space','alice')");
  for(const [id,space] of [['shared',null],['secret',null],['spacechat','space']]){
    db.run('INSERT INTO chats(id,title,type,createdBy,createdAt,spaceId) VALUES(?,?,?,?,?,?)',id,id,'group','alice','2026-01-01',space);
  }
  for(const [id,user] of [['shared','alice'],['shared','bob'],['secret','bob'],['spacechat','alice'],['spacechat','bob']]){
    db.run('INSERT INTO members(chatId,userId,delivered,seen) VALUES(?,?,12,7)',id,user);
  }
  const call=(user,method,parts=[],body=undefined)=>method==='GET'?handle(db,user,method,parts,new URLSearchParams(),body):db.transaction(()=>handle(db,user,method,parts,new URLSearchParams(),body));
  const folder=(user,name)=>call(user,'POST',['folder'],{name}).data.folders.find(f=>f.name===name).id;
  return {db,call,folder};
}
test('private folders and chat metadata remain isolated; no unread mutation',t=>{
  const {db,call,folder}=fixture(t);
  const a=folder('alice','Работа'),b=folder('bob','Работа');
  const before=db.all('SELECT * FROM members ORDER BY chatId,userId');
  const changed=call('alice','PATCH',['chat','shared'],{folderId:a,pinned:true});
  assert.deepEqual(changed.audience,['alice']);
  assert.deepEqual(changed.data.prefs,[{chatId:'shared',folderId:a,pinned:true,archived:false}]);
  assert.deepEqual(snapshot(db,'bob').prefs,[]);
  assert.equal(snapshot(db,'bob').folders[0].id,b);
  assert.throws(()=>call('alice','PATCH',['chat','shared'],{folderId:b}),e=>e.status===404);
  assert.throws(()=>call('alice','PATCH',['folder',b],{name:'stolen'}),e=>e.status===404);
  assert.throws(()=>call('alice','PATCH',['chat','secret'],{archived:true}),e=>e.status===403);
  assert.deepEqual(db.all('SELECT * FROM members ORDER BY chatId,userId'),before);
  assert.equal(db.get('SELECT pinnedId FROM chats WHERE id=?','shared').pinnedId,null);
});
test('archive clears pin, pin restores, folder preserved and reset clears row',t=>{
  const {db,call,folder}=fixture(t);const id=folder('alice','Личное');
  call('alice','PATCH',['chat','shared'],{folderId:id,pinned:true});
  let p=call('alice','PATCH',['chat','shared'],{archived:true}).data.prefs[0];
  assert.deepEqual(p,{chatId:'shared',folderId:id,pinned:false,archived:true});
  p=call('alice','PATCH',['chat','shared'],{pinned:true}).data.prefs[0];
  assert.equal(p.archived,false);assert.equal(p.pinned,true);
  assert.throws(()=>call('alice','PATCH',['chat','shared'],{pinned:true,archived:true}),e=>e.status===400);
  assert.deepEqual(call('alice','PATCH',['chat','shared'],{folderId:null,pinned:false,archived:false}).data.prefs,[]);
  assert.equal(db.get('SELECT count(*) n FROM connectChatPrefs').n,0);
});
test('folder deletion blocks active assigned chats, only personal metadata affected',t=>{
  const {db,call,folder}=fixture(t);const id=folder('alice','Team');
  call('alice','PATCH',['chat','shared'],{folderId:id});
  assert.throws(()=>call('alice','DELETE',['folder',id],{}),e=>e.status===409);
  call('alice','PATCH',['chat','shared'],{folderId:null});
  assert.deepEqual(call('alice','DELETE',['folder',id],{}).data.folders,[]);
  assert.equal(db.get('SELECT count(*) n FROM chats').n,3);
  assert.equal(db.get('SELECT count(*) n FROM members').n,5);
});
test('space and chat membership checked on write and snapshot',t=>{
  const {db,call,folder}=fixture(t);const id=folder('alice','Space');
  call('alice','PATCH',['chat','spacechat'],{folderId:id,archived:true});
  assert.throws(()=>call('bob','PATCH',['chat','spacechat'],{pinned:true}),e=>e.status===403);
  db.run("DELETE FROM spaceMembers WHERE userId='alice' AND spaceId='space'");
  assert.deepEqual(snapshot(db,'alice').prefs,[]);
  assert.throws(()=>call('alice','PATCH',['chat','spacechat'],{pinned:true}),e=>e.status===403);
  assert.deepEqual(call('alice','DELETE',['folder',id],{}).data.folders,[]);
  db.run("INSERT INTO spaceMembers VALUES('space','alice')");
  assert.deepEqual(snapshot(db,'alice').prefs,[{chatId:'spacechat',folderId:null,pinned:false,archived:true}]);
  db.run("DELETE FROM members WHERE userId='alice' AND chatId='spacechat'");
  assert.equal(db.get('SELECT count(*) n FROM connectChatPrefs').n,0);
});
test('strict types, duplicate names, folder bound',t=>{
  const {call,folder}=fixture(t);const id=folder('alice','Работа');
  assert.throws(()=>folder('alice','РАБОТА'),e=>e.status===409);
  assert.throws(()=>call('alice','PATCH',['folder',id],{name:42}),e=>e.status===400);
  assert.throws(()=>call('alice','PATCH',['chat','shared'],{archived:'true'}),e=>e.status===400);
  assert.throws(()=>call('alice','PATCH',['chat','shared'],{folderId:{}}),e=>e.status===400);
  assert.throws(()=>call('alice','PATCH',['chat','shared'],{seen:100}),e=>e.status===400);
  assert.throws(()=>call('alice','POST',['folder'],{name:'\x00'}),e=>e.status===400);
  for(let i=1;i<40;i++)folder('alice','Folder '+i);
  assert.throws(()=>folder('alice','Overflow'),e=>e.status===409);
  assert.ok(folder('bob','Separate'));
});
test('preference cap applies per account and existing rows remain editable',t=>{
  const {db,call}=fixture(t);
  db.transaction(()=>{
    for(let i=0;i<1000;i++){
      const id='fixture-'+i;
      db.run('INSERT INTO chats(id,title,type,createdBy,createdAt) VALUES(?,?,?,?,?)',id,id,'group','alice','2026-01-01');
      db.run('INSERT INTO members(chatId,userId) VALUES(?,?)',id,'alice');
      db.run('INSERT INTO connectChatPrefs(userId,chatId,pinned) VALUES(?,?,1)','alice',id);
    }
  });
  assert.equal(snapshot(db,'alice').prefs.length,1000);
  assert.throws(()=>call('alice','PATCH',['chat','shared'],{pinned:true}),e=>e.status===409);
  assert.equal(call('alice','PATCH',['chat','fixture-0'],{pinned:false}).data.prefs.length,999);
  assert.equal(call('alice','PATCH',['chat','shared'],{pinned:true}).data.prefs.length,1000);
  assert.equal(call('bob','PATCH',['chat','shared'],{pinned:true}).data.prefs.length,1);
});
