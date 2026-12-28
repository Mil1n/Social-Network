import { check } from './auth.js';

export function monthBounds(month) {
  check(typeof month === 'string' && /^(?:[1-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(month) && month !== '9999-12', 'Месяц в формате ГГГГ-ММ');
  const [year, m] = month.split('-').map(Number);
  return {start: `${month}-01`, end: `${String(year + (m === 12 ? 1 : 0)).padStart(4,'0')}-${String(m === 12 ? 1 : m+1).padStart(2,'0')}-01`};
}
const validDay = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
export function init() {} // Existing spaceItemsSpace index; no extra copies.
export function handle(db,userId,method,parts,query,_body,_session) {
  check(userId,'Войдите в аккаунт',401);
  check(method === 'GET' && parts.length === 0,'Неизвестный метод календаря',405);
  const spaceId = query.get('spaceId');
  check(typeof spaceId === 'string' && spaceId.length > 0 && spaceId.length <= 100 && query.getAll('spaceId').length === 1 && query.getAll('month').length === 1,'Выберите пространство и месяц');
  const month=query.get('month');
  const {start,end}=monthBounds(month);
  check(db.get('SELECT 1 FROM spaces s JOIN spaceMembers m ON m.spaceId=s.id WHERE s.id=? AND m.userId=?',spaceId,userId),'Пространство недоступно',403);
  const rows=db.all(`SELECT i.id,i.kind,i.title,i.due,i.completed,
    EXISTS(SELECT 1 FROM spaceRsvps r WHERE r.itemId=i.id AND r.userId=?) AS attending
    FROM spaceItems i WHERE i.spaceId=? AND i.due>=? AND i.due<?
    AND EXISTS(SELECT 1 FROM spaceMembers m WHERE m.spaceId=i.spaceId AND m.userId=?)
    ORDER BY i.due,i.kind,i.id LIMIT 301`,userId,spaceId,start,end,userId);
  check(rows.length <= 300,'Слишком много записей в месяце',409);
  const undatedCount=db.get(`SELECT count(*) n FROM spaceItems i WHERE i.spaceId=? AND i.kind='task' AND i.due='' AND EXISTS(SELECT 1 FROM spaceMembers m WHERE m.spaceId=i.spaceId AND m.userId=?)`,spaceId,userId).n;
  return {data:{spaceId,month,items: rows.filter(r=>validDay(r.due)).map(r=>({id:r.id,kind:r.kind,title:r.title,due:r.due,completed:r.kind==='task'&&!!r.completed,attending:r.kind==='event'&&!!r.attending})),undatedCount}};
}
