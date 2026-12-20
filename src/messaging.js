import { randomUUID } from 'node:crypto';
import { check, now, required } from './auth.js';

const reactions = ['👍','❤️','😂','🔥','👀','😮','💯','😢'];
function safeLink(url) {
  if (!url) return '';
  check(typeof url === 'string' && url.length <= 2048 && URL.canParse(url) &&
    ['https:','http:'].includes(new URL(url).protocol), 'Нужна ссылка HTTP или HTTPS');
  return url;
}

export const messaging = {
  createChat(userId, { title, memberIds = [], spaceId = null }, type = 'group') {
    check(Array.isArray(memberIds), 'Выберите участников');
    if (spaceId) {
      check(this.get('SELECT 1 FROM spaces WHERE id=? AND ownerId=?', spaceId, userId));
      memberIds = this.spaceMembers(spaceId);
    }
    const ids = [...new Set([userId, ...memberIds])];
    if (!spaceId) for (const id of ids) check(this.canWrite(userId,id), 'Участник недоступен');
    const chatId = randomUUID();
    this.run('INSERT INTO chats(id,title,type,createdBy,createdAt,spaceId) VALUES(?,?,?,?,?,?)',
      chatId, required(title), type, userId, now(),spaceId);
    for (const id of ids) this.run('INSERT INTO members(chatId,userId) VALUES(?,?)',chatId,id);
    return this.chat(userId,chatId);
  },

  directChat(userId, target) {
    check(target !== userId && this.canWrite(userId,target), 'Личные сообщения закрыты');
    const existing = this.get(`SELECT c.id FROM chats c JOIN members a ON a.chatId=c.id
      JOIN members b ON b.chatId=c.id WHERE c.type='direct' AND a.userId=? AND b.userId=?`, userId,target);
    return existing ? this.chat(userId,existing.id)
      : this.createChat(userId, { title: 'Диалог', memberIds: [target] }, 'direct');
  },

  saved(id) {
    const old = this.get("SELECT id FROM chats WHERE type='saved' AND createdBy=?", id);
    return old ? this.chat(id,old.id) : this.createChat(id,{ title: 'Избранное' },'saved');
  },

  chat(id, chatId) {
    const chat = this.get(`SELECT c.* FROM chats c JOIN members m ON m.chatId=c.id
      WHERE c.id=? AND m.userId=?`, chatId,id);
    check(chat, 'Чат не найден', 403);
    chat.memberIds = this.all('SELECT userId FROM members WHERE chatId=?',chatId).map(m => m.userId);
    if (chat.type === 'direct') {
      chat.peer = chat.memberIds.find(member => member !== id);
      chat.title = this.get('SELECT displayName FROM users WHERE id=?',chat.peer).displayName;
    }
    return chat;
  },

  chats(id) {
    return this.all('SELECT chatId,seen FROM members WHERE userId=?',id).map(({chatId,seen}) => {
      const chat = this.chat(id,chatId);
      chat.last = this.get('SELECT seq,text,createdAt,authorId,fileId,sticker FROM messages WHERE chatId=? ORDER BY seq DESC LIMIT 1',chatId);
      chat.unreadCount = this.get(`SELECT count(*) n FROM messages WHERE chatId=? AND seq>?
        AND authorId<>? AND deletedAt IS NULL`,chatId,seen,id).n;
      return chat;
    }).sort((a,b) => (b.last?.createdAt || b.createdAt).localeCompare(a.last?.createdAt || a.createdAt));
  },

  message(id, messageId) {
    const m = this.get('SELECT m.* FROM messages m JOIN members b ON b.chatId=m.chatId WHERE m.id=? AND b.userId=?',messageId,id);
    check(m && !m.deletedAt, 'Сообщение недоступно', 403);
    return m;
  },

  sendMessage(id, chatId, input) {
    const chat = this.chat(id,chatId);
    if (chat.peer) check(this.canWrite(id,chat.peer), 'Личные сообщения закрыты', 403);
    const { forwardId, replyToId = '' } = input;
    if (replyToId) check(this.message(id,replyToId).chatId === chatId, 'Ответ из другого чата');
    const source = forwardId && this.message(id,forwardId);
    const { text, attachmentUrl, fileId, sticker } = source || input;
    const body = String(text || '').trim().slice(0,4000);
    if (!source && fileId) this.ownFile(id,fileId);
    if (sticker) check(['heart','fire','star','sun','cat','moon'].includes(sticker), 'Нет такого стикера');
    check(body || attachmentUrl || fileId || sticker, 'Пустое сообщение');
    const forwarded = source ? this.get('SELECT displayName FROM users WHERE id=?', source.authorId).displayName : null;
    const messageId = randomUUID();
    this.run(`INSERT INTO messages(id,chatId,authorId,text,attachmentUrl,fileId,replyToId,createdAt,forwarded,sticker)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,messageId,chatId,id,body,safeLink(attachmentUrl),fileId || null,replyToId,now(),forwarded,sticker || null);
    const sender = this.get('SELECT displayName FROM users WHERE id=?',id).displayName;
    for (const member of chat.memberIds) {
      if (member !== id && !this.blocked(id,member)) this.notify(member,'message',
        (chat.peer ? sender : chat.title) + ' · ' + (body.slice(0,80) || (sticker ? 'Стикер' : 'Вложение')));
    }
    return this.formatMessage(this.message(id,messageId));
  },

  formatMessage(m) {
    m.reactions = JSON.parse(m.reactions);
    if (m.attachmentUrl && !/^https?:\/\//i.test(m.attachmentUrl)) m.attachmentUrl = '';
    return this.withFile(m);
  },

  messages(id, chatId) {
    const chat = this.chat(id,chatId);
    const members = this.all('SELECT userId,seen,delivered FROM members WHERE chatId=?',chatId);
    return this.all('SELECT * FROM messages WHERE chatId=? ORDER BY seq',chatId).map(row => {
      const m = this.formatMessage(row);
      if (m.authorId === id && chat.type !== 'saved') {
        const others = members.filter(u => u.userId !== id);
        m.readCount = others.filter(u => u.seen >= m.seq).length;
        m.deliveredCount = others.filter(u => u.delivered >= m.seq).length;
      }
      return m;
    });
  },

  receipt(id, chatId, { seq, read }) {
    this.chat(id,chatId);
    check(Number.isSafeInteger(seq) && this.get('SELECT 1 FROM messages WHERE chatId=? AND seq=?',chatId,seq));
    const seen = read === true ? seq : 0;
    const { changes } = this.run(`UPDATE members SET delivered=max(delivered,?), seen=max(seen,?)
      WHERE chatId=? AND userId=? AND (delivered<? OR seen<?)`,seq,seen,chatId,id,seq,seen);
    return { changed: !!changes };
  },

  editMessage(id, messageId, { text }) {
    const m = this.message(id,messageId);
    check(m.authorId === id);
    this.run('UPDATE messages SET text=?,editedAt=? WHERE id=?',required(text,4000),now(),messageId);
    return this.formatMessage(this.message(id,messageId));
  },

  deleteMessage(id, messageId) {
    const m = this.message(id,messageId);
    check(m.authorId === id);
    this.run(`UPDATE messages SET text='Сообщение удалено',deletedAt=?,fileId=NULL,
      attachmentUrl='',reactions='{}',sticker=NULL,forwarded=NULL,replyToId='' WHERE id=?`,now(),messageId);
    this.run('UPDATE chats SET pinnedId=NULL WHERE pinnedId=?',messageId);
    return { ok: true, chatId: m.chatId };
  },

  reactToMessage(id, messageId, { emoji }) {
    const m = this.message(id,messageId);
    const chat = this.chat(id,m.chatId);
    check(reactions.includes(emoji) && (!chat.peer || this.canWrite(id,chat.peer)));
    const values = JSON.parse(m.reactions);
    const old = values[emoji] || [];
    values[emoji] = old.includes(id) ? old.filter(x => x !== id) : [...old,id];
    this.run('UPDATE messages SET reactions=? WHERE id=?',JSON.stringify(values),messageId);
    return this.formatMessage(this.message(id,messageId));
  },

  pin(id, messageId) {
    const m = this.message(id,messageId);
    const chat = this.chat(id,m.chatId);
    check(chat.type === 'group' ? chat.createdBy === id : !chat.peer || this.canWrite(id,chat.peer),
      'Закреплять может создатель чата');
    this.run('UPDATE chats SET pinnedId=? WHERE id=?',chat.pinnedId === messageId ? null : messageId,m.chatId);
    return { chatId: m.chatId };
  },

  createChannel(id, { title, description, spaceId = null }) {
    if (spaceId) check(this.get('SELECT 1 FROM spaces WHERE id=? AND ownerId=?',spaceId,id));
    const key = randomUUID();
    this.run('INSERT INTO channels VALUES(?,?,?,?,?,?)', key,required(title),String(description || '').slice(0,200),id,now(),spaceId);
    return this.subscribe(id,key);
  },

  channel(id, key) {
    const c = this.get('SELECT * FROM channels WHERE id=?',key);
    check(c && (!c.spaceId || this.spaceMembers(c.spaceId).includes(id)), 'Канал недоступен', 403);
    c.subscriberIds = this.all('SELECT userId FROM subscribers WHERE channelId=?',key).map(r => r.userId);
    return c;
  },

  channels(id) {
    return this.all(`SELECT id FROM channels WHERE spaceId IS NULL OR spaceId IN
      (SELECT spaceId FROM spaceMembers WHERE userId=?) ORDER BY rowid DESC`,id).map(c => this.channel(id,c.id));
  },

  subscribe(id, key) {
    this.channel(id,key);
    this.run('INSERT OR IGNORE INTO subscribers VALUES(?,?)',key,id);
    return this.channel(id,key);
  },

  createPost(id, key, { text, attachmentUrl, fileId }) {
    const ch = this.channel(id,key);
    check(ch.ownerId === id);
    const body = String(text || '').trim().slice(0,8000);
    if (fileId) this.ownFile(id,fileId);
    check(body || attachmentUrl || fileId, 'Пустая публикация');
    const post = randomUUID();
    this.run('INSERT INTO posts VALUES(?,?,?,?,?,?,?)', post,key,id,body,safeLink(attachmentUrl),fileId || null,now());
    for (const subscriber of ch.subscriberIds) {
      if (subscriber !== id && !this.blocked(id,subscriber)) this.notify(subscriber,'post',ch.title + ' · ' + body.slice(0,80));
    }
    return this.withFile(this.get('SELECT * FROM posts WHERE id=?',post));
  },

  posts(key, viewer = null) {
    this.channel(viewer,key);
    return this.all('SELECT * FROM posts WHERE channelId=? ORDER BY rowid',key).map(p => {
      if (!/^https?:\/\//i.test(p.attachmentUrl)) p.attachmentUrl = '';
      return this.withFile(p);
    });
  }
};
