import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Database} from '../src/database.js';
import {init,handle,MAX_NOTES,MAX_BODY,MAX_TITLE,MAX_TAGS} from '../src/connect-notes.js';
import {exportNote} from '../public/connect-notes.js';
function fixture(t){const db=new Database(':memory:');db.load();init(db);init(db);for(const id of ['alice','bob'])db.run('INSERT INTO users(id,username,displayName,passwordHash,role,createdAt) VALUES(?,?,?,?,?,?)',id,'fixture_'+id,id,'fixture-placeholder','user','2026-01-01T00:00:00Z');t.after(()=>db.sql.close());
 const call=(user,method,parts=[],body={},query='')=>{const run=()=>handle(db,user,method,parts,new URLSearchParams(query),body,{userId:user});return method==='GET'?run():db.transaction(run);};return {db,call};}
const status=n=>error=>error.status===n;
test('personal notes CRUD scoped to owner; list metadata only, Unicode search and pin',t=>{
 const {db,call}=fixture(t);const created=call('alice','POST',[],{title:'План',body:'ТЕКСТ для проверки',tags:['Работа','работа','Идея'],pinned:false});assert.deepEqual(created.audience,['alice']);const a=created.data.note;assert.deepEqual(a.tags,['Работа','Идея']);assert.equal(a.revision,1);const b=call('alice','POST',[],{title:'Закреплённая',body:'Иной текст',pinned:true}).data.note;const foreign=call('bob','POST',[],{title:'Чужая',body:'ТЕКСТ для проверки'}).data.note;
 const list=call('alice','GET').data.items;assert.deepEqual(list.map(n=>n.id),[b.id,a.id]);assert.ok(list.every(n=>!Object.hasOwn(n,'body')&&!Object.hasOwn(n,'user_id')));assert.deepEqual(call('alice','GET',[],{},'q='+encodeURIComponent('текст для Проверки')).data.items.map(n=>n.id),[a.id]);assert.deepEqual(call('alice','GET',[],{},'q='+encodeURIComponent('работа')).data.items.map(n=>n.id),[a.id]);assert.equal(call('alice','GET',[a.id]).data.note.body,'ТЕКСТ для проверки');assert.equal(call('bob','GET').data.items.length,1);
 for(const [method,body] of [['GET',{}],['PATCH',{title:'No',revision:1}],['DELETE',{revision:1}]])assert.throws(()=>call('alice',method,[foreign.id],body),status(404));assert.equal(db.get('SELECT count(*) n FROM chats').n,0);assert.equal(db.get('SELECT count(*) n FROM messages').n,0);assert.equal(db.get('SELECT count(*) n FROM notifications').n,0);
});
test('revision CAS rejects stale edits/deletes and preserves current note; owner-only audience',t=>{
 const {call}=fixture(t);let n=call('alice','POST',[],{title:'Original',body:'a'}).data.note;const update=call('alice','PATCH',[n.id],{revision:1,body:'b',pinned:true});assert.deepEqual(update.audience,['alice']);assert.equal(update.data.note.revision,2);assert.equal(update.data.note.title,'Original');assert.throws(()=>call('alice','PATCH',[n.id],{revision:1,body:'c'}),status(409));assert.throws(()=>call('alice','DELETE',[n.id],{revision:1}),status(409));assert.equal(call('alice','GET',[n.id]).data.note.body,'b');assert.throws(()=>call('alice','PATCH',[n.id],{body:'no revision'}),status(400));const same=call('alice','PATCH',[n.id],{revision:2,body:'b'});assert.equal(same.data.changed,false);assert.equal(same.data.note.revision,2);
 const result=call('alice','DELETE',[n.id],{revision:2});assert.deepEqual(result.audience,['alice']);assert.equal(result.data.ok,true);assert.throws(()=>call('alice','GET',[n.id]),status(404));
});
test('bounded count, input validation, strict query and no client owner injection',t=>{
 const {db,call}=fixture(t);for(const body of [{title:''},{title:'x'.repeat(MAX_TITLE+1)},{title:'a',body:'x'.repeat(MAX_BODY+1)},{title:'a',tags:Array(MAX_TAGS+1).fill('x')},{title:'a',tags:['x,y']},{title:'a',pinned:'true'},{title:'a',user_id:'bob'},{title:'a',body:'x\0y'}])assert.throws(()=>call('alice','POST',[],body),status(400));
 for(const query of ['q=a&q=b','owner=bob','q='+('x'.repeat(121))])assert.throws(()=>call('alice','GET',[],{},query),status(400));assert.throws(()=>handle(db,'alice','GET',[],new URLSearchParams(),{}, {userId:'bob'}),status(403));
 for(let i=0;i<MAX_NOTES;i++)call('alice','POST',[],{title:'Fixture '+i});assert.equal(call('alice','GET').data.items.length,MAX_NOTES);assert.throws(()=>call('alice','POST',[],{title:'Too many'}),status(409));assert.equal(call('bob','POST',[],{title:'Independent'}).data.note.title,'Independent');
});
test('selected-note export whitelists metadata, never exports account/session fields; text only in TXT/MD',t=>{
 const {call}=fixture(t);const n=call('alice','POST',[],{title:'Synthetic title',body:'Synthetic body',tags:['demo']}).data.note;const external={...n,passwordHash:'fixture-not-exported',session:'fixture-not-exported',user_id:'fixture-not-exported'};
 const text=exportNote(external,'txt'),md=exportNote(external,'md'),meta=exportNote(external,'json');assert.match(text.text,/Synthetic body/);assert.match(md.text,/^# Synthetic title/);assert.doesNotMatch(meta.text,/Synthetic body/);for(const f of [text,md,meta])assert.doesNotMatch(f.text,/fixture-not-exported/);assert.deepEqual(Object.keys(JSON.parse(meta.text)).sort(),['createdAt','id','pinned','revision','tags','title','updatedAt']);assert.throws(()=>exportNote(external,'unknown'));
});
