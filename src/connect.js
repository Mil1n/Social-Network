import { check } from './auth.js';
import * as polls from './connect-polls.js';
import * as folders from './connect-folders.js';
import * as search from './connect-search.js';
import * as notes from './connect-notes.js';
import * as calendar from './connect-calendar.js';
import * as privacy from './connect-privacy.js';

const modules = {polls,folders,search,notes,calendar,privacy};
export function initConnect(db) {
  // All additions are idempotent and preserve the original tables/identity.
  for(const module of Object.values(modules)) module.init?.(db);
}
export function connectState(db,userId){
  return folders.snapshot(db,userId);
}
export function dispatchConnect(db,userId,method,path,query,body,session) {
  const [name,...parts]=path.split('/');
  check(Object.hasOwn(modules,name)&&!parts.some(part=>!part),'Нет такого раздела Connect',404);
  check(['GET','POST','PATCH','DELETE','PUT'].includes(method),'Метод не поддерживается',405);
  const result=modules[name].handle(db,userId,method,parts,query,body,session);
  check(result&&Object.hasOwn(result,'data'),'Некорректный ответ Connect',500);
  // No unscoped broadcasts. Unless the module explicitly identifies current
  // group members, only the requester's other live devices are invalidated.
  return {data:result.data,audience:Array.isArray(result.audience)?[...new Set(result.audience.filter(id=>typeof id==='string'))]:[userId]};
}
