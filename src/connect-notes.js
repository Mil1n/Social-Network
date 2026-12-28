// Personal notes are an isolated account workspace, not messages or AI context.
import {randomUUID} from 'node:crypto';
import {check,now} from './auth.js';

export const MAX_NOTES=200,MAX_TITLE=120,MAX_BODY=20_000,MAX_TAGS=12,MAX_TAG=32;
const FIELDS=new Set(['title','body','tags','pinned']);
const NOTE_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const controls=/[\u0000-\u001f\u007f]/u;
const bodyControls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const plainObject=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const searchKey=s=>s.normalize('NFKC').toLowerCase();
const revisionValid=n=>Number.isSafeInteger(n)&&n>=1&&n<Number.MAX_SAFE_INTEGER;

export function init(db){
  db.sql.exec(`CREATE TABLE IF NOT EXISTS connect_notes (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS connect_notes_owner ON connect_notes(user_id,pinned,updated_at,id);`);
}
function titleValue(value){check(typeof value==='string'&&value.length<=MAX_TITLE&&!controls.test(value)&&value.trim(),'Введите название заметки (до 120 символов).');return value.trim();}
function bodyValue(value){check(typeof value==='string'&&value.length<=MAX_BODY&&!bodyControls.test(value),'Текст заметки должен быть не длиннее 20 000 символов.');return value;}
export function tagsValue(value){
  check(Array.isArray(value)&&value.length<=MAX_TAGS,'До 12 тегов.');const tags=[],seen=new Set();
  for(const entry of value){check(typeof entry==='string'&&entry.length<=MAX_TAG&&entry.trim()&&!controls.test(entry)&&!entry.includes(','),'Тег: 1–32 символа, без запятых.');const tag=entry.trim(),key=searchKey(tag);if(!seen.has(key)){seen.add(key);tags.push(tag);}}
  return tags;
}
function pinnedValue(value){check(typeof value==='boolean','Некорректный статус закрепления.');return value;}
function editable(input){
  const result={};for(const key of FIELDS)if(Object.hasOwn(input,key))result[key]=key==='title'?titleValue(input[key]):key==='body'?bodyValue(input[key]):key==='tags'?tagsValue(input[key]):pinnedValue(input[key]);return result;
}
function validateKeys(input,allowed){check(plainObject(input)&&Object.keys(input).every(k=>allowed.has(k)),'Некорректные поля заметки.');}
const summary=row=>({id:row.id,title:row.title,tags:JSON.parse(row.tags),pinned:!!row.pinned,revision:row.revision,createdAt:row.created_at,updatedAt:row.updated_at});
const dto=row=>({...summary(row),body:row.body});
function owned(db,userId,id){
  check(typeof id==='string'&&NOTE_ID.test(id),'Заметка не найдена',404);
  const row=db.get('SELECT id,title,body,tags,pinned,revision,created_at,updated_at FROM connect_notes WHERE user_id=? AND id=?',userId,id);
  check(row,'Заметка не найдена',404);return row;
}
function queryValue(query,allowSearch){
  check(query instanceof URLSearchParams,'Некорректный запрос.');
  for(const key of query.keys())check(allowSearch&&key==='q','Некорректные параметры запроса.');
  const values=query.getAll('q');check(values.length<=1,'Некорректный поисковый запрос.');const q=values[0]??'';
  check(q.length<=120&&!controls.test(q),'Поиск: до 120 символов.');return searchKey(q.trim());
}
export function handle(db,userId,method,parts,query,body,session){
  check(typeof userId==='string'&&userId.length>0&&(!session||session.userId===userId),'Нет доступа',403);
  check(Array.isArray(parts)&&parts.length<=1,'Заметка не найдена',404);
  const id=parts[0],root=parts.length===0;
  const q=queryValue(query,root&&method==='GET');
  if(method==='GET'&&root){
    // Search only this account's bounded notes, in Unicode (SQLite lower() is ASCII-only).
    const fields=q?'id,title,body,tags,pinned,revision,created_at,updated_at':'id,title,tags,pinned,revision,created_at,updated_at';
    const rows=db.all(`SELECT ${fields} FROM connect_notes WHERE user_id=? ORDER BY pinned DESC,updated_at DESC,id ASC LIMIT ?`,userId,MAX_NOTES);
    const items=rows.filter(row=>!q||searchKey([row.title,row.body,...JSON.parse(row.tags)].join('\n')).includes(q)).map(summary);
    return {data:{items,limit:MAX_NOTES}};
  }
  if(method==='GET'&&!root)return {data:{note:dto(owned(db,userId,id))}};
  if(method==='POST'&&root){
    validateKeys(body,FIELDS);const fields=editable(body);check(Object.hasOwn(fields,'title'),'Введите название заметки.');
    check(db.get('SELECT count(*) n FROM connect_notes WHERE user_id=?',userId).n<MAX_NOTES,'Лимит личных заметок достигнут.',409);
    const noteId=randomUUID(),at=now();
    db.run('INSERT INTO connect_notes(id,user_id,title,body,tags,pinned,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?)',noteId,userId,fields.title,fields.body??'',JSON.stringify(fields.tags??[]),Number(fields.pinned??false),at,at);
    return {data:{note:dto(owned(db,userId,noteId))},audience:[userId]};
  }
  if(method==='PATCH'&&!root){
    const current=owned(db,userId,id);validateKeys(body,new Set([...FIELDS,'revision']));check(revisionValid(body.revision),'Нужна актуальная версия заметки.');
    check(current.revision===body.revision,'Заметка изменилась на другом устройстве. Обновите её перед сохранением.',409);
    const patch=editable(body);check(Object.keys(patch).length>0,'Нет изменений.');
    const old=dto(current),next={...old,...patch};
    if(next.title===old.title&&next.body===old.body&&next.pinned===old.pinned&&JSON.stringify(next.tags)===JSON.stringify(old.tags))return {data:{note:old,changed:false},audience:[userId]};
    const changed=db.run('UPDATE connect_notes SET title=?,body=?,tags=?,pinned=?,revision=revision+1,updated_at=? WHERE user_id=? AND id=? AND revision=?',next.title,next.body,JSON.stringify(next.tags),Number(next.pinned),now(),userId,id,body.revision).changes;
    check(changed===1||changed===1n,'Заметка изменилась на другом устройстве. Обновите её перед сохранением.',409);
    return {data:{note:dto(owned(db,userId,id))},audience:[userId]};
  }
  if(method==='DELETE'&&!root){
    const current=owned(db,userId,id);validateKeys(body,new Set(['revision']));check(revisionValid(body.revision),'Нужна актуальная версия заметки.');
    check(current.revision===body.revision,'Заметка изменилась на другом устройстве. Обновите её перед удалением.',409);
    const deleted=db.run('DELETE FROM connect_notes WHERE user_id=? AND id=? AND revision=?',userId,id,body.revision).changes;
    check(deleted===1||deleted===1n,'Заметка изменилась. Обновите её перед удалением.',409);
    return {data:{ok:true},audience:[userId]};
  }
  check(false,'Маршрут личных заметок не найден',404);
}
