import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { init, handle, normalizeCreate } from '../src/connect-polls.js';
const query=new URLSearchParams();
function fixture(t) {
  const db=new Store(':memory:');db.load();init(db);init(db);
  t.after(()=>db.sql.close());
  for(const id of ['a','b','c','x'])db.run('INSERT INTO users(id,username,displayName,passwordHash,role,createdAt) VALUES(?,?,?,?,?,?)',id,id,id,'hash','user','2026-01-01');
  db.run("INSERT INTO chats(id,title,type,createdBy,createdAt) VALUES('g','Group','group','a','2026-01-01'),('direct','DM','direct','a','2026-01-01')");
  for(const id of ['a','b','c'])db.run("INSERT INTO members(chatId,userId) VALUES('g',?)",id);
  db.run("INSERT INTO members(chatId,userId) VALUES('direct','a')");
  db.run("INSERT INTO spaces(id,ownerId,title,color) VALUES('s','a','Space','#000000')");
  db.run("INSERT INTO spaceMembers VALUES('s','a'),('s','b')");
  db.run("INSERT INTO chats(id,title,type,createdBy,createdAt,spaceId) VALUES('sg','Space group','group','a','2026-01-01','s')");
  for(const id of ['a','b','c'])db.run("INSERT INTO members(chatId,userId) VALUES('sg',?)",id);
  function call(user,method,parts=[],body,chatId='g',page='1',session){
    const args=[db,user,method,parts,new URLSearchParams({chatId,page}),body,session];
    return method==='GET'?handle(...args):db.transaction(()=>handle(...args));
  }
  function create(user='a',chatId='g'){return call(user,'POST',[],{chatId,question:'Куда идём?',options:['Парк','Кино']});}
  return {db,call,create};
}
test('group poll one ballot per voter, change and withdraw, tally own choice only',t=>{
  const {call,create}=fixture(t);
  const created=create();
  const id=created.data.poll.id;
  assert.deepEqual(created.audience.sort(),['a','b','c']);
  assert.equal(created.data.poll.totalVotes,0);
  call('b','PATCH',[id,'vote'],{optionId:0});
  call('b','PATCH',[id,'vote'],{optionId:1});
  call('b','PATCH',[id,'vote'],{optionId:1});
  call('c','PATCH',[id,'vote'],{optionId:0});
  const p=call('a','GET').data.polls[0];
  assert.deepEqual(p.options.map(o=>o.count),[1,1]);
  assert.equal(p.ownChoice,null);
  assert.equal(p.totalVotes,2);
  assert.deepEqual(Object.keys(p).sort(),['id','chatId','question','createdAt','closedAt','canClose','ownChoice','totalVotes','options'].sort());
  assert.equal(call('b','GET').data.polls[0].ownChoice,1);
  call('b','PATCH',[id,'vote'],{optionId:null});
  assert.equal(call('a','GET').data.polls[0].totalVotes,1);
});
test('nonmember, suspended, direct chat and space cross-membership rejected; no existence oracle',t=>{
  const {db,call,create}=fixture(t);
  const id=create().data.poll.id;
  assert.throws(()=>call('x','GET'),{status:403});
  assert.throws(()=>call('x','PATCH',[id,'vote'],{optionId:0}),{status:404});
  assert.throws(()=>call('x','PATCH',['unknown','vote'],{optionId:0}),{status:404});
  assert.throws(()=>create('a','direct'),{status:403});
  assert.throws(()=>create('c','sg'),{status:403});
  const result=create('a','sg');
  const sid=result.data.poll.id;
  assert.deepEqual(result.audience.sort(),['a','b']);
  assert.throws(()=>call('c','GET',[],undefined,'sg'),{status:403});
  call('b','PATCH',[sid,'vote'],{optionId:1});
  db.run("DELETE FROM spaceMembers WHERE spaceId='s' AND userId='b'");
  assert.throws(()=>call('b','PATCH',[sid,'vote'],{optionId:0}),{status:404});
  assert.equal(call('a','GET',[],undefined,'sg').data.polls[0].totalVotes,0);
  db.run("UPDATE users SET suspended=1 WHERE id='c'");
  assert.throws(()=>call('c','GET'),{status:401});
  assert.deepEqual(call('a','PATCH',[id,'vote'],{optionId:1}).audience.sort(),['a','b']);
  db.run("DELETE FROM members WHERE chatId='g' AND userId='b'");
  assert.throws(()=>call('b','GET'),{status:403});
});
test('author or group owner closes; closure blocks vote/change/withdraw',t=>{
  const {call,create}=fixture(t);
  const p=create('b').data.poll;
  assert.equal(p.canClose,true);
  assert.equal(call('c','GET').data.polls[0].canClose,false);
  assert.throws(()=>call('c','PATCH',[p.id,'close'],{}),{status:403});
  call('c','PATCH',[p.id,'vote'],{optionId:1});
  const closed=call('a','PATCH',[p.id,'close'],{}).data.poll;
  assert.ok(closed.closedAt);
  assert.equal(closed.canClose,false);
  assert.throws(()=>call('c','PATCH',[p.id,'vote'],{optionId:null}),{status:409});
  assert.throws(()=>call('b','PATCH',[p.id,'vote'],{optionId:0}),{status:409});
});
test('strict bounded input and canonical duplicate options',t=>{
  const {call,create}=fixture(t);const id=create().data.poll.id;
  for(const options of [['x'],['x','X'],['Ａ','a'],['x',''],['x','x'.repeat(81)],Array(7).fill('x'),['x',4]]) {
    assert.throws(()=>normalizeCreate({chatId:'g',question:'Q',options}),{status:400});
  }
  for(const optionId of [-1,2,1.5,'1',true,{},undefined])
    assert.throws(()=>call('b','PATCH',[id,'vote'],{optionId}),{status:400});
  assert.throws(()=>normalizeCreate({chatId:'g',question:'Q'.repeat(181),options:['x','y']}),{status:400});
  assert.throws(()=>normalizeCreate({chatId:'g',question:'Q',options:['x','y'],authorId:'b'}),{status:400});
  assert.equal(call('a','GET').data.polls[0].totalVotes,0);
});
test('bounded poll count and paging, current session must remain valid',t=>{
  const {db,call,create}=fixture(t);
  for(let i=0;i<100;i++)create();
  assert.throws(()=>create(),{status:409});
  const first=call('a','GET').data;
  assert.equal(first.polls.length,20);
  assert.equal(first.hasMore,true);
  const last=call('a','GET',[],undefined,'g','5').data;
  assert.equal(last.polls.length,20);assert.equal(last.hasMore,false);
  assert.equal(new Set([...first.polls,...last.polls].map(p=>p.id)).size,40);
  assert.throws(()=>call('a','GET',[],undefined,'g','6'),{status:400});
  assert.throws(()=>call('a','GET',[],undefined,'g','1',{id:'revoked'}),{status:401});
  db.run('INSERT INTO sessions(id,userId,digest,expiresAt) VALUES(?,?,?,?)','session','a','fixture',Date.now()+10000);
  assert.equal(call('a','GET',[],undefined,'g','1',{id:'session'}).data.polls.length,20);
  db.run("DELETE FROM sessions WHERE id='session'");
  assert.throws(()=>call('a','GET',[],undefined,'g','1',{id:'session'}),{status:401});
});
