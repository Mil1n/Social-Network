import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Store } from '../src/store.js';
import { createApp } from '../src/server.js';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function user(db,name){
  const created=await db.register({username:name,password:'fixture-only-passphrase',displayName:name});
  const login=await db.login({username:name,password:'fixture-only-passphrase'},'fixture-user-agent');
  return {...created,token:login.token};
}
async function request(root,token,path,method='GET',body){
  const response=await fetch(root+'/api/'+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
}
async function ok(root,token,path,method='GET',body){
  const result=await request(root,token,path,method,body);
  assert.ok(result.status>=200&&result.status<300,JSON.stringify(result));return result.data;
}

test('Connect endpoints isolate private data and send room-scoped WebSocket invalidations',async t=>{
  const db=new Store(':memory:');db.load();
  const a=await user(db,'fixturealice'),b=await user(db,'fixturebob'),x=await user(db,'fixtureout');
  const second=await db.login({username:a.username,password:'fixture-only-passphrase'},'second-fixture-device');
  const chat=db.createChat(a.id,{title:'Private fixture room',memberIds:[b.id]});
  const message=db.sendMessage(a.id,chat.id,{text:'СИНТЕТИЧЕСКАЯ ФРАЗА'});
  const space=db.createSpace(a.id,{title:'Fixture space',color:'#123456'});
  db.addSpaceItem(a.id,space.id,{kind:'event',title:'Fixture event',due:'2030-01-15',detail:'not exported'});
  const server=createApp(db);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const root='http://127.0.0.1:'+server.address().port;
  const sockets=[];
  t.after(async()=>{
    await Promise.all(sockets.map(socket=>{if(socket.readyState===WebSocket.CLOSED)return Promise.resolve();const ended=once(socket,'close');socket.terminate();return ended;}));
    await new Promise(resolve=>server.close(resolve));
    for(let i=0;i<20&&db.online.size;i++)await delay(25);
    await delay(50);db.sql.close();
  });
  const listen=async token=>{
    const ws=new WebSocket(root.replace('http','ws')+'/live',{headers:{Authorization:'Bearer '+token}});
    sockets.push(ws);
    const events=[];ws.on('message',raw=>events.push(JSON.parse(raw.toString())));
    await once(ws,'open');return events;
  };
  const ae=await listen(a.token),be=await listen(b.token),xe=await listen(x.token),secondEvents=await listen(second.token);
  await delay(80);
  const reset=()=>{ae.length=be.length=xe.length=secondEvents.length=0;};
  reset();
  assert.equal((await request(root,null,'connect/notes')).status,401);
  const {poll}=await ok(root,a.token,'connect/polls','POST',{chatId:chat.id,question:'Fixture poll?',options:['A','B']});
  await delay(80);
  assert.ok(be.some(e=>e.type==='update'));assert.ok(ae.some(e=>e.type==='update'));assert.equal(xe.filter(e=>e.type==='update').length,0);
  assert.equal((await request(root,x.token,'connect/polls?chatId='+chat.id)).status,403);
  const voted=await ok(root,b.token,'connect/polls/'+poll.id+'/vote','PATCH',{optionId:1});
  assert.equal(voted.poll.totalVotes,1);assert.equal(voted.poll.ownChoice,1);
  assert.equal((await ok(root,a.token,'connect/polls?chatId='+chat.id)).polls[0].ownChoice,null);
  assert.equal((await request(root,x.token,'connect/polls/'+poll.id+'/vote','PATCH',{optionId:0})).status,404);
  await delay(80);reset();
  const {folders}=await ok(root,a.token,'connect/folders/folder','POST',{name:'Fixture folder'});
  await ok(root,a.token,'connect/folders/chat/'+chat.id,'PATCH',{folderId:folders[0].id,pinned:true});
  await delay(80);
  assert.ok(secondEvents.some(e=>e.type==='update'));assert.equal(be.filter(e=>e.type==='update').length,0);assert.equal(xe.filter(e=>e.type==='update').length,0);
  assert.equal((await ok(root,second.token,'state')).connectFolders.prefs[0].folderId,folders[0].id);
  assert.deepEqual((await ok(root,b.token,'state')).connectFolders.prefs,[]);
  assert.equal((await request(root,b.token,'connect/folders/chat/'+chat.id,'PATCH',{folderId:folders[0].id})).status,404);
  const note=(await ok(root,a.token,'connect/notes','POST',{title:'Fixture private note',body:'Private fixture body',tags:['fixture'],pinned:true})).note;
  assert.equal((await ok(root,second.token,'connect/notes/'+note.id)).note.body,'Private fixture body');
  assert.equal((await request(root,b.token,'connect/notes/'+note.id)).status,404);
  await ok(root,second.token,'connect/notes/'+note.id,'PATCH',{revision:note.revision,body:'Updated fixture'});
  assert.equal((await request(root,a.token,'connect/notes/'+note.id,'PATCH',{revision:note.revision,body:'stale'})).status,409);
  const search=await ok(root,b.token,'connect/search?q='+encodeURIComponent('синтетическая фраза'));
  assert.ok(search.items.some(i=>i.messageId===message.id&&i.roomId===chat.id));
  assert.deepEqual((await ok(root,x.token,'connect/search?q='+encodeURIComponent('синтетическая фраза'))).items,[]);
  const calendar=await ok(root,a.token,'connect/calendar?spaceId='+space.id+'&month=2030-01');
  assert.equal(calendar.items[0].title,'Fixture event');assert.ok(!JSON.stringify(calendar).includes('not exported'));
  assert.equal((await request(root,x.token,'connect/calendar?spaceId='+space.id+'&month=2030-01')).status,403);
  const privacy=await ok(root,a.token,'connect/privacy');assert.ok(privacy.sessions.length>=2);
  assert.ok(!JSON.stringify(privacy).includes(a.token));
  const otherSession=privacy.sessions.find(s=>!s.current);
  await ok(root,a.token,'connect/privacy/sessions/'+otherSession.id+'/revoke','POST',{sessionId:otherSession.id,confirm:true});
  assert.equal((await request(root,second.token,'connect/notes')).status,401);
});

test('additive Connect schema preserves previous account, messages, receipts and session',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'connect-migration-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'fixture.sqlite');
  let db=new Store(file);db.load();
  const a=await user(db,'migrationfixture'),b=await user(db,'migrationpeer');
  const chat=db.createChat(a.id,{title:'Old chat',memberIds:[b.id]});
  const m=db.sendMessage(a.id,chat.id,{text:'Previous message'});
  db.receipt(b.id,chat.id,{seq:m.seq,read:true});
  const before=db.get('SELECT * FROM members WHERE userId=? AND chatId=?',b.id,chat.id);
  for(const name of ['connectPollVotes','connectPolls','connectChatPrefs','connectFolders','connect_notes'])
    db.sql.exec('DROP TABLE IF EXISTS '+name);
  db.sql.close();
  db=new Store(file);db.load();
  try{
    assert.equal(db.session(a.token)?.userId,a.id);
    assert.equal(db.messages(a.id,chat.id)[0].text,'Previous message');
    assert.deepEqual(db.get('SELECT * FROM members WHERE userId=? AND chatId=?',b.id,chat.id),before);
    assert.equal(db.get('SELECT count(*) n FROM connect_notes').n,0);
    assert.equal(db.get('SELECT count(*) n FROM connectPolls').n,0);
  }finally{db.sql.close();}
});
