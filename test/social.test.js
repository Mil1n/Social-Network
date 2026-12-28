import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TOTP, Secret } from 'otpauth';
import WebSocket from 'ws';
import { Store } from '../src/store.js';
import { createApp } from '../src/server.js';
import { digest } from '../src/auth.js';

const password = 'test-password';
const creds = username => ({ username,password });

async function setup(t, names = ['alice','bob','charlie']) {
  const db = new Store(':memory:');
  db.load();
  t.after(() => db.sql.close());
  const ids = [];
  for (const username of names) ids.push((await db.register(creds(username))).id);
  return { db, ids };
}

test('migrates JSON once, upgrades password at login, persists reads and makes restorable backups', async t => {
  const dir = mkdtempSync(join(tmpdir(),'sphere-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,'old.json');
  const createdAt = new Date().toISOString();
  const legacy = JSON.stringify({
    users: ['alice','bob'].map(id => ({
      id, username:id, displayName:id, passwordHash:digest(password), role:'user',createdAt
    })),
    sessions:[{userId:'alice',token:'old'}],
    chats:[{id:'room',title:'Friends',memberIds:['alice','bob'],createdBy:'bob',createdAt}],
    messages:[{id:'old',chatId:'room',authorId:'bob',text:'Hi',createdAt}]
  });
  writeFileSync(file,legacy);
  const db = new Store(file);
  db.load();
  assert.equal(db.userByToken('old'),undefined);
  await db.login(creds('alice'));
  assert.match(db.get("SELECT passwordHash FROM users WHERE id='alice'").passwordHash,/^argon2id-v1/);
  const [m] = db.messages('alice','room');
  db.receipt('alice','room',{seq:m.seq,read:true});
  await db.snapshot();
  await db.snapshot();
  const dirName = db.file + '.backups';
  assert.equal(readdirSync(dirName).length,1);
  const copy = new DatabaseSync(join(dirName,readdirSync(dirName)[0]),{readOnly:true});
  assert.equal(copy.prepare('SELECT text FROM messages').get().text,'Hi');
  copy.close();
  db.sql.close();
  const reopened = new Store(file);
  reopened.load();
  assert.equal(reopened.chats('alice')[0].unreadCount,0);
  assert.equal(reopened.messages('bob','room')[0].readCount,1);
  assert.equal(readFileSync(file,'utf8'),legacy);
  reopened.sql.close();
});

test('direct chats, scoped media, profile and activity privacy, blocks and contact-only messages', async t => {
  const { db, ids:[a,b,c] } = await setup(t);
  const photo = db.upload(a,Buffer.from('GIF89atest'),'hello.gif','image/gif');
  db.online.add(a);
  db.updateProfile(a,{bio:'hello',avatar:photo.id,visibility:'contacts',activity:'none',messages:'contacts'});
  assert.equal(db.person(b,a).bio,undefined);
  assert.throws(() => db.directChat(b,a));
  assert.throws(() => db.download(b,photo.id));
  const contact = db.requestContact(b,a);
  db.respondContact(a,contact.id,'accepted');
  assert.equal(db.person(b,a).bio,'hello');
  assert.equal(db.person(b,a).online,undefined);
  assert.equal(db.download(b,photo.id).mime,'image/gif');
  const chat = db.directChat(b,a);
  assert.equal(db.chats(a)[0].title,'bob');
  assert.throws(() => db.directChat(c,a));
  const attachment = db.upload(a,Buffer.from('data'),'note.txt','image/png');
  const m = db.sendMessage(a,chat.id,{fileId:attachment.id});
  assert.equal(db.download(b,attachment.id).mime,'application/octet-stream');
  assert.throws(() => db.download(c,attachment.id));
  assert.throws(() => db.sendMessage(b,chat.id,{fileId:attachment.id}));
  assert.throws(() => db.reactToMessage(c,m.id,{emoji:'🔥'}));
  db.block(a,b,true);
  assert.throws(() => db.sendMessage(b,chat.id,{text:'closed'}));
  assert.throws(() => db.download(b,photo.id));
  assert.equal(db.contacts(a).length,0);
});

test('only members can reply, forward, pin and read, with delivery separate from read', async t => {
  const {db,ids:[a,b,c]} = await setup(t);
  const chat = db.createChat(a,{title:'Club',memberIds:[b]});
  const m = db.sendMessage(a,chat.id,{text:'hey'});
  const saved = db.saved(b);
  assert.equal(db.saved(b).id,saved.id);
  assert.throws(() => db.messages(c,chat.id));
  assert.throws(() => db.sendMessage(c,db.saved(c).id,{forwardId:m.id}));
  assert.throws(() => db.sendMessage(b,saved.id,{text:'test',replyToId:m.id}));
  assert.equal(db.sendMessage(b,saved.id,{forwardId:m.id}).text,'hey');
  assert.throws(() => db.pin(b,m.id));
  db.pin(a,m.id);
  assert.equal(db.chat(b,chat.id).pinnedId,m.id);
  db.receipt(b,chat.id,{seq:m.seq,read:false});
  assert.equal(db.messages(a,chat.id)[0].deliveredCount,1);
  assert.equal(db.messages(a,chat.id)[0].readCount,0);
  db.receipt(b,chat.id,{seq:m.seq,read:true});
  assert.equal(db.messages(a,chat.id)[0].readCount,1);
  db.deleteMessage(a,m.id);
  assert.equal(db.chat(b,chat.id).pinnedId,null);
  assert.equal(db.messages(b,saved.id)[0].text,'hey');
});

test('spaces isolate channels and rooms, codes are single use and expire, stories last 24h',async t => {
  const {db,ids:[a,b,c]} = await setup(t);
  const s = db.createSpace(a,{title:'Club',color:'#2277dd'});
  const channel = db.createChannel(a,{title:'News',spaceId:s.id});
  db.createPost(a,channel.id,{text:'club'});
  const room = db.createChat(a,{title:'Private'});
  const expired = db.makeInvite(a,{kind:'chat',targetId:room.id});
  db.run('UPDATE invites SET expiresAt=0');
  assert.throws(() => db.join(b,expired.invite));
  db.join(b,db.makeInvite(a,{kind:'chat',targetId:room.id}).invite);
  assert.throws(() => db.makeInvite(b,{kind:'chat',targetId:room.id}));
  assert.throws(() => db.posts(channel.id,b));
  const { invite } = db.makeInvite(a,{kind:'space',targetId:s.id});
  db.join(b,invite);
  assert.throws(() => db.join(c,invite));
  assert.equal(db.chats(b).length,2);
  assert.equal(db.posts(channel.id,b)[0].text,'club');
  assert.deepEqual(db.channels(c),[]);
  assert.throws(() => db.createChat(b,{title:'Other',spaceId:s.id}));
  const fileId = db.upload(a,Buffer.from('GIF89atest'),'hi.gif','image/gif').id;
  db.addStory(a,{fileId,text:'hi'});
  const [story] = db.stories(b);
  assert.ok(Math.abs(story.expiresAt-Date.now()-86400000) < 5000);
  db.run('UPDATE stories SET expiresAt=0');
  assert.deepEqual(db.stories(b),[]);
  assert.throws(() => db.download(b,fileId));
});

test('registration policy, moderation, revocation, TOTP and recovery work across sessions',async t => {
  const {db,ids:[a]} = await setup(t,['alice']);
  db.moderate(a,{action:'registration',value:true});
  await assert.rejects(db.register(creds('bob')));
  const {invite} = db.makeInvite(a,{kind:'register'});
  const b = (await db.register({...creds('bob'),invite})).id;
  await assert.rejects(db.register({...creds('charlie'),invite}));
  const old = await db.login(creds('bob'));
  const session = db.session((await db.login(creds('bob'))).token);
  assert.equal(db.sessions(session).length,2);
  const {secret} = await db.twoFactor(session,{action:'setup',password});
  const otp = new TOTP({ secret:Secret.fromBase32(secret) });
  const {recovery} = await db.twoFactor(session,{action:'enable',otp:otp.generate(),password});
  assert.equal(db.session(old.token),undefined);
  await assert.rejects(db.login(creds('bob')),/2FA/);
  const valid = otp.generate({ timestamp:Date.now()+30000 });
  const second = await db.login({...creds('bob'),otp:valid});
  await assert.rejects(db.login({...creds('bob'),otp:valid}));
  db.revoke(b,session.id);
  assert.equal(db.sessions(db.session(second.token)).length,1);
  await db.login({...creds('bob'),otp:recovery});
  assert.equal(db.person(b,b).twoFactor,false);
  assert.equal(db.session(second.token),undefined);
  assert.throws(() => db.admin(b));
  const report = db.report(a,'user',b,'spam');
  db.moderate(a,{action:'resolve',targetId:report.id});
  assert.equal(db.admin(a).reports[0].status,'resolved');
  db.moderate(a,{action:'suspend',targetId:b,value:true});
  assert.equal(db.session(second.token),undefined);
  await assert.rejects(db.login(creds('bob')));
});

test('browser API, protected media ranges, WebSocket events and logout', {timeout:10000}, async t => {
  const {db,ids:[a,b]} = await setup(t,['alice','bob']);
  const server = createApp(db);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(root+'/api/login',{
    method:'POST',headers:{origin:root},body:JSON.stringify(creds('alice'))
  });
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly; SameSite=Strict/);
  assert.equal((await response.json()).token,undefined);
  const headers = {cookie:cookie.split(';')[0],origin:root};
  const socket = new WebSocket(root.replace('http','ws')+'/live',{headers});
  t.after(() => { socket.terminate(); server.close(); });
  await once(socket,'open');
  const message = new Promise(resolve => socket.on('message', raw => {
    const event = JSON.parse(raw);
    if (event.type === 'update') resolve(event);
  }));
  const r = await fetch(root+'/api/direct-chats',{method:'POST',headers,body:JSON.stringify({targetUserId:b})});
  const chat = await r.json();
  assert.equal(chat.peer,b);
  assert.deepEqual(await message,{type:'update',chat:chat.id});
  const upload = await fetch(root+'/api/files?name=test.txt',{method:'POST',headers,body:'012345'});
  const file = await upload.json();
  const partial = await fetch(root+'/api/files/'+file.id,{headers:{...headers,range:'bytes=2-4'}});
  assert.equal(partial.status,206);
  assert.equal(await partial.text(),'234');
  assert.equal((await fetch(root+'/api/me',{headers:{...headers,origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(root+'/api/chats',{method:'POST',headers,body:'{'})).status,400);
  const closed = once(socket,'close');
  await fetch(root+'/api/logout',{method:'POST',headers});
  assert.equal((await closed)[0],4001);
  assert.equal((await fetch(root+'/api/me',{headers})).status,401);
  assert.equal(db.online.has(a),false);
});

test('private space board enforces membership and author/owner deletion, supports tasks and events',async t=>{
  const {db,ids:[a,b,c]}=await setup(t);
  const space=db.createSpace(a,{title:'Private'});
  const code=db.makeInvite(a,{kind:'space',targetId:space.id}).invite;db.join(b,code);
  const task=db.addSpaceItem(b,space.id,{kind:'task',title:'Review'});
  const event=db.addSpaceItem(a,space.id,{kind:'event',title:'Meet',due:'2027-01-10'});
  assert.equal(db.spaceBoard(b,space.id).length,2);
  assert.throws(()=>db.spaceBoard(c,space.id));assert.throws(()=>db.addSpaceItem(c,space.id,{kind:'task',title:'No'}));
  assert.throws(()=>db.updateSpaceItem(b,space.id,{itemId:event.id,operation:'delete'}));
  db.updateSpaceItem(a,space.id,{itemId:task.id,operation:'toggle-task'});
  db.updateSpaceItem(b,space.id,{itemId:event.id,operation:'toggle-rsvp'});
  assert.equal(db.spaceBoard(a,space.id).find(x=>x.id===task.id).completed,true);
  assert.equal(db.spaceBoard(b,space.id).find(x=>x.id===event.id).attending,true);
  assert.equal(db.spaceBoard(a,space.id).find(x=>x.id===event.id).attendeeCount,1);
  db.updateSpaceItem(a,space.id,{itemId:task.id,operation:'delete'});assert.equal(db.spaceBoard(b,space.id).length,1);
});
