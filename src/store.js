import { randomUUID } from 'node:crypto';
import { Database } from './database.js';
import { auth, check, code, day, digest, now, required } from './auth.js';
import { messaging } from './messaging.js';
import { media } from './media.js';

const modes = ['all', 'contacts', 'none'];
const palette = value => /^#[0-9a-f]{6}$/i.test(value) ? value : '#5c52dd';

export class Store extends Database {
  online = new Set();
  pendingOtp = new Map();

  allowed(viewer, target, rule) {
    if (viewer === target) return true;
    if (this.blocked(viewer, target)) return false;
    if (!rule || rule === 'all') return true;
    return rule === 'contacts' && this.contact(viewer, target)?.status === 'accepted';
  }

  blocked(a, b) {
    return !!this.get('SELECT 1 FROM blocks WHERE (userId=? AND targetId=?) OR (userId=? AND targetId=?)', a,b,b,a);
  }

  contact(a, b) {
    return this.get(`SELECT * FROM contacts WHERE (requesterId=? AND addresseeId=?)
      OR (requesterId=? AND addresseeId=?)`, a,b,b,a);
  }

  canWrite(from, to) {
    const row = this.get('SELECT profile FROM users WHERE id=? AND suspended=0', to);
    return row && this.allowed(from, to, JSON.parse(row.profile).messages);
  }

  person(viewer, id) {
    const u = this.get('SELECT * FROM users WHERE id=?', id);
    if (!u) return;
    const p = JSON.parse(u.profile);
    const own = viewer === id;
    const visible = this.allowed(viewer, id, p.visibility);
    const active = this.allowed(viewer, id, p.activity);
    const result = {
      id, username: u.username, displayName: u.displayName, role: u.role,
      canWrite: !!this.canWrite(viewer,id), visible
    };
    if (visible) {
      const badges = [];
      if (u.role === 'admin') badges.push('Основатель');
      if (this.get('SELECT 1 FROM messages WHERE authorId=? AND deletedAt IS NULL LIMIT 1', id)) badges.push('Первое слово');
      if (this.get('SELECT 1 FROM posts WHERE authorId=? LIMIT 1', id)) badges.push('Автор');
      if (this.get('SELECT 1 FROM spaces WHERE ownerId=?', id)) badges.push('Организатор');
      Object.assign(result, {
        bio: p.bio || '', avatar: p.avatar, cover: p.cover, music: p.music,
        color: p.color, layout: p.layout, mood: p.moodUntil > Date.now() ? p.mood : '',
        badges, createdAt: u.createdAt
      });
    }
    if (active) Object.assign(result, { online: this.online.has(id), lastSeen: u.lastSeen });
    if (own) Object.assign(result, {
      twoFactor: !!u.otpSecret, visibility: p.visibility || 'all',
      activity: p.activity || 'all', messages: p.messages || 'all'
    });
    return result;
  }

  searchUsers(q = '', viewer) {
    const query = q.toLowerCase();
    return this.all('SELECT id,username,displayName FROM users WHERE suspended=0')
      .filter(u => (u.username + ' ' + u.displayName).toLowerCase().includes(query))
      .map(u => this.person(viewer, u.id));
  }

  updateProfile(id, patch) {
    const p = JSON.parse(this.get('SELECT profile FROM users WHERE id=?', id).profile);
    for (const key of ['visibility','activity','messages']) {
      if (key in patch) {
        check(modes.includes(patch[key]), 'Неверная настройка приватности');
        p[key] = patch[key];
      }
    }
    for (const key of ['avatar','cover','music']) {
      if (key in patch) {
        if (patch[key]) this.ownFile(id, patch[key], key === 'music' ? /^audio\// : /^image\//);
        p[key] = patch[key] || '';
      }
    }
    if ('bio' in patch) p.bio = String(patch.bio).slice(0, 240);
    if ('mood' in patch && (p.mood !== patch.mood || p.moodUntil <= Date.now())) {
      p.mood = String(patch.mood).slice(0,60);
      p.moodUntil = Date.now() + day;
    }
    if ('color' in patch) p.color = palette(patch.color);
    if ('layout' in patch) p.layout = patch.layout === 'music' ? 'music' : 'bio';
    this.run('UPDATE users SET displayName=coalesce(?,displayName),profile=? WHERE id=?',
      'displayName' in patch ? required(patch.displayName, 60) : null, JSON.stringify(p), id);
    return this.person(id,id);
  }

  block(id, targetId, blocked) {
    check(id !== targetId && this.get('SELECT 1 FROM users WHERE id=?', targetId), 'Пользователь не найден');
    if (blocked) {
      this.run('INSERT OR IGNORE INTO blocks VALUES(?,?)', id, targetId);
      const contact = this.contact(id,targetId);
      if (contact) this.run('DELETE FROM contacts WHERE id=?', contact.id);
    } else this.run('DELETE FROM blocks WHERE userId=? AND targetId=?', id, targetId);
    return { ok: true };
  }

  requestContact(id, target) {
    check(target !== id && this.get('SELECT 1 FROM users WHERE id=? AND suspended=0', target)
      && !this.blocked(id,target), 'Запрос недоступен');
    const old = this.contact(id,target);
    if (old && old.status !== 'rejected') return old;
    if (old) this.run('DELETE FROM contacts WHERE id=?', old.id);
    this.run('INSERT INTO contacts VALUES(?,?,?,?,?)', randomUUID(), id, target, 'pending', now());
    this.notify(target, 'contact', 'Новый запрос в контакты');
    return this.contact(id,target);
  }

  respondContact(id, contactId, status) {
    const c = this.get("SELECT * FROM contacts WHERE id=? AND addresseeId=? AND status='pending'", contactId, id);
    check(c && ['accepted','rejected'].includes(status), 'Запрос не найден');
    this.run('UPDATE contacts SET status=? WHERE id=?', status, contactId);
    this.notify(c.requesterId, 'contact', status === 'accepted' ? 'Запрос в контакты принят' : 'Запрос отклонён');
    return { ...c, status };
  }

  contacts(id) {
    return this.all("SELECT * FROM contacts WHERE (requesterId=? OR addresseeId=?) AND status!='rejected'", id,id)
      .map(c => ({ ...c, user: this.person(id, c.requesterId === id ? c.addresseeId : c.requesterId) }));
  }

  createSpace(userId, { title, color }) {
    const id = randomUUID();
    this.run('INSERT INTO spaces VALUES(?,?,?,?)', id, userId, required(title), palette(color));
    this.run('INSERT INTO spaceMembers VALUES(?,?)', id,userId);
    this.createChat(userId, { title: 'Общий чат', spaceId: id });
    return this.get('SELECT * FROM spaces WHERE id=?', id);
  }

  spaces(id) {
    return this.all('SELECT * FROM spaces WHERE id IN (SELECT spaceId FROM spaceMembers WHERE userId=?)', id)
      .map(s => ({ ...s, memberIds: this.spaceMembers(s.id) }));
  }

  spaceMembers(id) {
    return this.all('SELECT userId FROM spaceMembers WHERE spaceId=?', id).map(row => row.userId);
  }

  requireSpaceMember(userId, spaceId) {
    check(this.get('SELECT 1 FROM spaceMembers WHERE spaceId=? AND userId=?',spaceId,userId), 'Пространство недоступно',403);
    return this.get('SELECT * FROM spaces WHERE id=?',spaceId);
  }
  spaceBoard(userId,spaceId) {
    const space=this.requireSpaceMember(userId,spaceId);
    return this.all('SELECT * FROM spaceItems WHERE spaceId=? ORDER BY completed,due,createdAt DESC',spaceId).map(row=>({
      ...row,completed:!!row.completed,canDelete:row.authorId===userId||space.ownerId===userId,
      attending:!!this.get('SELECT 1 FROM spaceRsvps WHERE itemId=? AND userId=?',row.id,userId),
      attendeeCount:this.get('SELECT count(*) n FROM spaceRsvps WHERE itemId=?',row.id).n
    }));
  }
  addSpaceItem(userId,spaceId,{kind,title,detail='',due=''}) {
    this.requireSpaceMember(userId,spaceId);
    check(['task','event'].includes(kind),'Выберите тип');
    check(typeof detail==='string'&&detail.length<=500,'Описание до 500 символов');
    check(typeof due==='string'&&(!due||(/^\d{4}-\d{2}-\d{2}$/.test(due)&&!isNaN(Date.parse(due))&&new Date(due).toISOString().slice(0,10)===due)),'Некорректная дата');
    check(kind!=='event'||due,'Укажите дату события');
    check(this.get('SELECT count(*) n FROM spaceItems WHERE spaceId=?',spaceId).n<300,'Доска заполнена',409);
    const id=randomUUID();
    this.run('INSERT INTO spaceItems(id,spaceId,authorId,kind,title,detail,due,createdAt) VALUES(?,?,?,?,?,?,?,?)',id,spaceId,userId,kind,required(title,100),detail.trim(),due,now());
    return {id};
  }
  updateSpaceItem(userId,spaceId,{itemId,operation}) {
    const space=this.requireSpaceMember(userId,spaceId);
    const row=this.get('SELECT * FROM spaceItems WHERE id=? AND spaceId=?',itemId,spaceId);
    check(row,'Запись не найдена',404);
    if(operation==='delete'){
      check(row.authorId===userId||space.ownerId===userId,'Удалить может автор или владелец',403);
      this.run('DELETE FROM spaceItems WHERE id=?',itemId);
    }else if(operation==='toggle-task'){
      check(row.kind==='task','Это не задача');
      this.run('UPDATE spaceItems SET completed=1-completed WHERE id=?',itemId);
    }else if(operation==='toggle-rsvp'){
      check(row.kind==='event','Это не событие');
      const existing=this.get('SELECT 1 FROM spaceRsvps WHERE itemId=? AND userId=?',itemId,userId);
      if(existing)this.run('DELETE FROM spaceRsvps WHERE itemId=? AND userId=?',itemId,userId);
      else this.run('INSERT INTO spaceRsvps VALUES(?,?)',itemId,userId);
    }else check(false,'Неизвестное действие');
    return {ok:true};
  }

  makeInvite(id, { kind, targetId, hours = 24 }) {
    if (kind === 'register') this.requireAdmin(id);
    else if (kind === 'chat') check(this.get("SELECT 1 FROM chats WHERE id=? AND createdBy=? AND type='group' AND spaceId IS NULL", targetId, id));
    else check(kind === 'space' && this.get('SELECT 1 FROM spaces WHERE id=? AND ownerId=?', targetId, id));
    check(Number.isInteger(hours) && hours >= 1 && hours <= 168, 'Срок от 1 до 168 часов');
    const invite = code();
    const expiresAt = Date.now() + hours * 3600000;
    this.run('INSERT INTO invites VALUES(?,?,?,?,?)', digest(invite), id, kind, targetId || null, expiresAt);
    return { invite, expiresAt };
  }

  consumeInvite(invite, expected) {
    const hash = digest(String(invite || '').trim());
    const row = this.get('SELECT * FROM invites WHERE digest=? AND expiresAt>?', hash, Date.now());
    check(row && (expected ? row.kind === expected : row.kind !== 'register'), 'Нужен действующий код приглашения');
    this.run('DELETE FROM invites WHERE digest=?', hash);
    return row;
  }

  join(id, invite) {
    return this.transaction(() => {
      const { kind, targetId, ownerId } = this.consumeInvite(invite);
      check(!this.blocked(id,ownerId));
      if (kind === 'chat') this.run('INSERT OR IGNORE INTO members(chatId,userId) VALUES(?,?)', targetId,id);
      else {
        this.run('INSERT OR IGNORE INTO spaceMembers VALUES(?,?)', targetId,id);
        this.run('INSERT OR IGNORE INTO members(chatId,userId) SELECT id,? FROM chats WHERE spaceId=?', id,targetId);
      }
      return { kind, targetId };
    });
  }

  report(userId, type, target, reason) {
    check(['message','post','user'].includes(type), 'Неверный тип жалобы');
    if (type === 'message') this.message(userId, target);
    if (type === 'post') {
      const post = this.get('SELECT channelId FROM posts WHERE id=?', target);
      check(post && this.channel(userId,post.channelId));
    }
    if (type === 'user') check(this.get('SELECT 1 FROM users WHERE id=?', target));
    const id = randomUUID();
    this.run('INSERT INTO reports VALUES(?,?,?,?,?,?,?)', id,userId,type,target,required(reason,500),'open',now());
    this.audit(userId,'Жалоба');
    return this.get('SELECT * FROM reports WHERE id=?', id);
  }

  requireAdmin(id) {
    check(this.get("SELECT 1 FROM users WHERE id=? AND role='admin' AND suspended=0", id), 'Только для администратора', 403);
  }

  admin(id) {
    this.requireAdmin(id);
    const reports = this.all('SELECT * FROM reports ORDER BY createdAt DESC').map(r => {
      const content = r.targetType === 'message' ? this.get('SELECT text,authorId FROM messages WHERE id=?', r.targetId)
        : r.targetType === 'post' ? this.get('SELECT text,authorId FROM posts WHERE id=?', r.targetId) : null;
      return { ...r, ...content };
    });
    return {
      users: this.all('SELECT id,username,displayName,role,suspended FROM users'),
      reports, auditLogs: this.all('SELECT * FROM auditLogs ORDER BY rowid DESC LIMIT 50'),
      inviteOnly: this.inviteOnly(), forced: process.env.INVITE_ONLY === '1'
    };
  }

  moderate(id, { action, targetId, value }) {
    this.requireAdmin(id);
    if (action === 'registration') {
      this.run("INSERT OR REPLACE INTO settings VALUES ('inviteOnly',?)", value ? '1' : '0');
    } else if (action === 'resolve') {
      check(this.run("UPDATE reports SET status='resolved' WHERE id=?", targetId).changes);
    } else {
      check(action === 'suspend' && this.run("UPDATE users SET suspended=? WHERE id=? AND role!='admin'", Number(!!value), targetId).changes);
      if (value) this.run('DELETE FROM sessions WHERE userId=?', targetId);
    }
    this.audit(id, { registration: 'Изменены правила регистрации', resolve: 'Жалоба закрыта',
      suspend: value ? 'Аккаунт заблокирован' : 'Доступ восстановлен' }[action]);
    return this.admin(id);
  }

  audit(userId, action) {
    this.run('INSERT INTO auditLogs VALUES(?,?,?,?)', randomUUID(), userId, action, now());
  }

  notify(id, type, text) {
    this.run('INSERT INTO notifications VALUES(?,?,?,?,?,0)', randomUUID(),id,type,text,now());
  }

  notifications(id) {
    return this.all('SELECT * FROM notifications WHERE userId=? ORDER BY rowid DESC LIMIT 50',id);
  }

  state(id) {
    return {
      me: this.person(id,id), people: this.searchUsers('', id), contacts: this.contacts(id),
      blocked: this.all('SELECT targetId FROM blocks WHERE userId=?', id).map(r => r.targetId),
      spaces: this.spaces(id), chats: this.chats(id), channels: this.channels(id),
      stories: this.stories(id), notifications: this.notifications(id)
    };
  }

  cleanup() {
    this.run('DELETE FROM sessions WHERE expiresAt<=?', Date.now());
    this.run('DELETE FROM invites WHERE expiresAt<=?', Date.now());
    this.run('DELETE FROM stories WHERE expiresAt<=?', Date.now());
    this.run(`DELETE FROM files WHERE createdAt<? AND NOT EXISTS(SELECT 1 FROM messages WHERE fileId=files.id)
      AND NOT EXISTS(SELECT 1 FROM posts WHERE fileId=files.id) AND NOT EXISTS(SELECT 1 FROM stories WHERE fileId=files.id)
      AND NOT EXISTS(SELECT 1 FROM users WHERE instr(profile,files.id)>0)`, Date.now()-day);
    for (const [id, entry] of this.pendingOtp) if (entry.until <= Date.now()) this.pendingOtp.delete(id);
  }
}

Object.assign(Store.prototype, auth, messaging, media);
