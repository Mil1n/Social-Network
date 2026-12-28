import { $, esc, icon, avatar, btn, action, preview, presence, time, date, when, media, sticker, setHtml, fileUrl } from './ui.js';

export const state = {
  tab:'chats', filter:'all', active:'', space:'', thread:[], details:false, typing:'',
  reply:null, file:null, search:'', connected:false, recording:false
};
export const person = id => state.people.find(p => p.id === id) || { id, displayName:'Пользователь' };
export const current = () => [...state.chats,...state.channels].find(c => c.id === state.active);
export const space = () => state.spaces.find(s => s.id === state.space);
export const normalized = value => String(value || '').trim().toLowerCase();
export const isChannel = item => !!item?.subscriberIds;
const mine = id => id === state.me.id;
const count = n => n ? `<span class="count">${n}</span>` : '';
const tabs = { chats:'Чаты',channels:'Каналы',contacts:'Люди',spaces:'Пространства' };
const empty = text => `<div class="blank">${esc(text)}</div>`;
const tabButton = (id,glyph) => btn('tab',glyph,tabs[id],id,'icon ' + (state.tab === id ? 'selected' : ''));

export function renderRail() {
  setHtml('rail',`
    <div class="logo" title="MIL1N Connect"><img src="/connect.svg" alt=""></div>
    ${tabButton('chats','message-circle')}${tabButton('channels','radio')}
    ${tabButton('contacts','users')}${tabButton('spaces','layers')}
    ${btn('saved','bookmark','Избранное')}
    ${btn('connect','layout-grid','MIL1N Connect','','icon connect-nav')}
    <div class="grow"></div>
    <div class="notice">${btn('notices','bell','Уведомления')}${count(state.notifications.filter(n => !n.read).length)}</div>
    ${btn('settings','settings','Настройки')}
    <button class="my-avatar" title="Мой профиль" data-a="profile" data-id="${state.me.id}">${avatar(state.me,'small')}</button>`);
}

function roomAvatar(c, size = '') {
  if (c.peer) return avatar(person(c.peer),size);
  return avatar(c, size, isChannel(c) ? 'radio' : c.type === 'saved' ? 'bookmark' : '');
}

function row(item, text, label, badge, type = 'room', image = roomAvatar(item)) {
  return `<button class="row ${item.id === state.active ? 'selected' : ''}" data-a="${type}" data-id="${item.id}">
    ${image}<span class="grow"><strong>${esc(item.title || item.displayName)}</strong><small>${esc(text)}</small></span>
    <span class="side"><small>${esc(label)}</small>${badge || ''}</span></button>`;
}

function chatRow(c) {
  const who = c.last?.authorId;
  const prefix = who && mine(who) ? 'Вы: ' : who && !c.peer ? person(who).displayName + ': ' : '';
  const pinned=state.connectFolders?.prefs?.some(p=>p.chatId===c.id&&p.pinned);
  return row(c,prefix + preview(c.last),when(c.last?.createdAt || c.createdAt),(pinned?'<span class="connect-chat-pin" title="Закреплён">'+icon('pin')+'</span>':'')+count(c.unreadCount));
}

function channelRow(c) {
  return row(c,c.description || 'Публикации',c.subscriberIds.length,icon(c.subscriberIds.includes(state.me.id) ? 'check' : 'radio'));
}

function stories() {
  const ids = [...new Set(state.stories.filter(s => s.expiresAt > Date.now()).map(s => s.authorId))];
  return `<div class="stories">
    <button data-a="new-story"><span class="avatar add">${icon('plus')}</span>История</button>
    ${ids.map(id => `<button data-a="story" data-id="${id}">${avatar(person(id),'ring')}
      <span>${mine(id) ? 'Моя' : esc(person(id).displayName.split(' ')[0])}</span></button>`).join('')}
  </div>`;
}
function people(query) {
  const contacts = state.contacts;
  const results = state.people.filter(p => !mine(p.id) && normalized(p.displayName + ' @' + p.username).includes(query));
  return results.map(p => {
    const contact = contacts.find(c => c.user.id === p.id);
    const status = contact?.status === 'accepted' ? 'Контакт' : contact ? 'Запрос' : '';
    return row(p,presence(p),status,icon('chevron-right'),'profile',avatar(p));
  }).join('') || empty('Пользователи не найдены');
}

function directory() {
  const q = normalized($('query').value);
  const match = c => normalized(c.title).includes(q);
  const allChats = state.chats.filter(match);
  const prefs = state.connectFolders?.prefs || [];
  const folderList = state.connectFolders?.folders || [];
  const pref = c => prefs.find(p=>p.chatId===c.id);
  const chats = allChats.filter(c=>state.tab==='spaces'||!pref(c)?.archived)
    .sort((a,b)=>Number(!!pref(b)?.pinned)-Number(!!pref(a)?.pinned));
  const channels = state.channels.filter(match);
  if (q) return chats.map(chatRow).join('') + channels.map(channelRow).join('') + '<h4>Люди</h4>' + people(q);
  if (state.tab === 'contacts') {
    const incoming = state.contacts.filter(c => c.status === 'pending' && mine(c.addresseeId));
    return incoming.map(c => `<div class="request"><strong>${esc(c.user.displayName)}</strong>
      <div>${btn('accept','check','Принять',c.id,'soft')}${btn('reject','x','Отклонить',c.id)}</div></div>`).join('') +
      '<h4>Мои контакты</h4>' + (state.contacts.filter(c => c.status === 'accepted').map(c =>
        row(c.user,presence(c.user),'',icon('message-circle'),'direct',avatar(c.user))).join('') || empty('Пока нет контактов')) +
      '<h4>Все пользователи</h4>' + people('');
  }
  if (state.tab === 'spaces') {
    if (space()) {
      const s = space();
      return `<div class="space" style="--tint:${s.color}">${btn('spaces','arrow-left','Все пространства')}
        <strong>${esc(s.title)}</strong><small>${s.memberIds.length} уч.</small>
        ${mine(s.ownerId) ? btn('invite-space','ticket','Пригласить',s.id) : ''}</div>
         ${action('space-board','calendar','Доска и события',s.id)}${action('connect','calendar-days','Календарь пространства','calendar')}<h4>Чаты</h4>${chats.filter(c => c.spaceId === s.id).map(chatRow).join('')}
        <h4>Каналы</h4>${channels.filter(c => c.spaceId === s.id).map(channelRow).join('') || empty('Нет каналов')}
        <h4>Участники</h4>${s.memberIds.map(id => row(person(id),presence(person(id)),'','','profile',avatar(person(id)))).join('')}`;
    }
    return action('join','ticket','Войти по коду') + (state.spaces.map(s =>
      row(s, 'Участников · ' + s.memberIds.length,'',icon('chevron-right'),'space',avatar(s))).join('') ||
      empty('Создайте пространство для своей команды или войдите по приглашению'));
  }
  if (state.tab === 'channels') return channels.map(channelRow).join('') || empty('Здесь будут ваши каналы');
  const filters = { all:'Все', unread:'Непрочитанные', groups:'Группы', archive:'Архив' };
  for (const f of folderList) filters['folder:'+f.id]=f.name;
  if (!Object.hasOwn(filters,state.filter)) state.filter='all';
  const filtered = (state.filter==='archive'?allChats.filter(c=>pref(c)?.archived):chats)
    .filter(c=>state.filter==='archive'||state.filter==='all'||(state.filter==='unread'?c.unreadCount:state.filter==='groups'?c.type==='group':pref(c)?.folderId===state.filter.slice(7)));
  return stories() + `<div class="filters">${Object.entries(filters).map(([k,label]) =>
    btn('filter','',label,k,k === state.filter ? 'pill selected' : 'pill')).join('')}</div>` +
    (filtered.map(chatRow).join('') || empty(state.filter === 'all' ? 'Начните разговор с помощью кнопки «+»' : 'Здесь пока пусто'));
}

export function renderDirectory() {
  setHtml('listHeading',`<div><h2>${tabs[state.tab]}</h2>${!state.connected ? '<small>Подключение…</small>' : ''}</div>
    <div class="connect-heading-actions">${btn('connect','layout-grid','MIL1N Connect')}${btn('new','plus','Создать','','icon primary')}</div>`);
  const pos = $('directory').querySelector('.stories')?.scrollLeft;
  setHtml('directory',directory());
  if (pos && $('directory').querySelector('.stories')) $('directory').querySelector('.stories').scrollLeft = pos;
}

export function profile(p) {
  const cover = p.cover ? `<img alt="" src="${fileUrl(p.cover)}">` : '';
  const music = p.music ? `<h4>Любимый трек</h4><audio controls preload="none" src="${fileUrl(p.music)}"></audio>` : '';
  const bio = p.bio ? `<h4>О себе</h4><p>${esc(p.bio)}</p>` : '';
  const relationship = state.contacts.find(c => c.user.id === p.id);
  const blocked = state.blocked.includes(p.id);
  return `<div class="profile" style="--tint:${p.color || '#685cea'}">
    <div class="cover">${cover}</div>${avatar(p,'big')}
    <h2>${esc(p.displayName)}</h2><small>@${esc(p.username)}</small>
    ${p.mood ? `<p class="mood">${esc(p.mood)}</p>` : ''}
    <div class="buttons">${mine(p.id) ? btn('edit-profile','pencil','Изменить профиль','','soft') :
      (p.canWrite ? btn('direct','message-circle','Написать',p.id,'soft') : '') +
      (!blocked && !relationship ? btn('add','user-plus','В контакты',p.id,'soft') : '')}</div>
    ${relationship?.status === 'pending' ? '<small>Запрос в контакты отправлен</small>' : ''}
    </div>
    ${!p.visible ? empty('Профиль закрыт') : ''}
    ${p.layout === 'music' ? music + bio : bio + music}
    ${p.badges?.length ? '<h4>Достижения</h4><div class="badges">' +
      p.badges.map(b => `<span>${icon('award')}${esc(b)}</span>`).join('') + '</div>' : ''}
    ${!mine(p.id) ? '<hr>' + action('block',blocked ? 'unlock' : 'ban',blocked ? 'Разблокировать' : 'Заблокировать',p.id) +
      action('report','flag','Пожаловаться','user/' + p.id,'danger') : ''}`;
}

function renderDetails(c) {
  $('details').hidden = !state.details || !c;
  if ($('details').hidden) return;
  const channel = isChannel(c);
  const ids = c.memberIds || c.subscriberIds;
  const files = state.thread.filter(m => m.file);
  const details = c.peer ? profile(person(c.peer)) :
    `<div class="profile">${roomAvatar(c,'big')}<h2>${esc(c.title)}</h2>
      <p>${esc(c.description)}</p></div>
      ${channel && !ids.includes(state.me.id) ? action('subscribe','plus','Подписаться',c.id) : ''}
      ${!c.spaceId && c.type === 'group' && mine(c.createdBy) ? action('invite-chat','ticket','Код приглашения',c.id) : ''}
      ${c.spaceId ? action('space','layers','Перейти в пространство',c.spaceId) : ''}
      <h4>${channel ? 'Подписчики' : 'Участники'} · ${ids.length}</h4>
      ${ids.map(id => row(person(id),presence(person(id)),'','','profile',avatar(person(id),'small'))).join('')}`;
  setHtml('details',`<header><h3>${c.peer ? 'Профиль' : 'Информация'}</h3>${btn('details','x','Закрыть')}</header>
    ${details}${files.length ? '<h4>Вложения · ' + files.length + '</h4>' +
      files.slice().reverse().map(m => `<a class="action" download="${esc(m.file.name)}" href="${fileUrl(m.fileId)}">
        ${icon('paperclip')}${esc(m.file.name)}</a>`).join('') : ''}`);
}

function quote(m) {
  return m ? `<button class="quote" data-a="jump" data-id="${m.id}">
    <strong>${esc(person(m.authorId).displayName)}</strong><span>${esc(preview(m))}</span></button>` : '';
}

function bubble(m, c, lookup) {
  const author = person(m.authorId);
  const self = mine(m.authorId);
  const channel = isChannel(c);
  const group = !self && !c.peer && !channel;
  const status = m.readCount ? 'Прочитано · ' + m.readCount : m.deliveredCount ? 'Доставлено · ' + m.deliveredCount : 'Отправлено';
  const ticks = self && !channel && c.type !== 'saved' ? `<span class="${m.readCount ? 'seen' : ''}" title="${status}">
    ${icon(m.deliveredCount ? 'check-check' : 'check')}</span>` : '';
  const reactions = Object.entries(m.reactions || {}).filter(([,ids]) => ids.length).map(([emoji,ids]) =>
    btn('react','',emoji + ' ' + ids.length,m.id + '/' + emoji,ids.includes(state.me.id) ? 'reaction selected' : 'reaction')).join('');
  return `<article id="m-${m.id}" class="line ${self && !channel ? 'out' : ''} ${channel ? 'post' : ''}">
    ${group ? `<button data-a="profile" data-id="${m.authorId}">${avatar(author,'tiny')}</button>` : ''}
    <div class="bubble ${m.deletedAt ? 'deleted' : ''} ${m.sticker ? 'art' : ''}" data-message="${m.id}">
      ${group ? `<strong class="name">${esc(author.displayName)}</strong>` : ''}
      ${m.forwarded ? `<small>Переслано от ${esc(m.forwarded)}</small>` : ''}
      ${quote(lookup.get(m.replyToId))}
      ${media(m.file)}${m.sticker ? sticker(m.sticker) : ''}
      ${m.attachmentUrl ? `<a href="${esc(m.attachmentUrl)}" rel="noopener noreferrer" target="_blank">Вложение ↗</a>` : ''}
      ${m.text ? `<span class="body">${esc(m.text)}</span>` : ''}
      <span class="meta">${m.editedAt ? 'изм. ' : ''}${time(m.createdAt)}${ticks}</span>
      ${reactions ? '<div class="reactions">' + reactions + '</div>' : ''}
    </div>
    ${m.deletedAt ? '' : btn('message','ellipsis','Действия',m.id,'icon menu')}
  </article>`;
}

export function renderContext() {
  const { reply, file, recording } = state;
  setHtml('context', (reply ? quote(reply) : '') +
    (recording ? '<span class="danger">● Идёт запись. Нажмите на микрофон для остановки</span>' : '') +
    (file ? `<span>${icon('paperclip')} ${esc(file.name)}</span>` : '') +
    (reply || file || recording ? btn('cancel','x','Отменить') : ''));
  $('mic').classList.toggle('recording',recording);
}

export function renderConversation(scroll = false) {
  const c = current();
  const channel = isChannel(c);
  $('app').classList.toggle('open',!!c);
  $('app').classList.toggle('expanded',!!c && state.details);
  $('editor').hidden = !c || (channel && !mine(c.ownerId)) || (c?.peer && !person(c.peer).canWrite);
  renderDetails(c);
  const feed = $('feed');
  if (!c) {
    setHtml('header','');
    setHtml('tools','');
    setHtml('feed',`<div class="start"><div class="logo"><img src="/connect.svg" alt=""></div>
      <h1>Привет, ${esc(state.me.displayName)}!</h1><p>Выберите чат или начните новый разговор.</p>
      ${btn('tab','users','Найти собеседника','contacts','primary')}
      ${btn('join','ticket','Войти по коду','','soft')}</div>`);
    return;
  }
  $('send').querySelector('[data-a=stickers]').hidden = channel;
  $('draft').placeholder = channel ? 'Новая публикация…' : 'Написать сообщение…';
  $('draft').maxLength = channel ? 8000 : 4000;
  const info = c.peer ? presence(person(c.peer)) : channel ? 'Подписчики · ' + c.subscriberIds.length :
    c.type === 'saved' ? 'Заметки для себя' : 'Участники · ' + c.memberIds.length;
  setHtml('header',`${btn('back','chevron-left','Назад','','icon back')}
    <button class="who" data-a="details">${roomAvatar(c,'medium')}
      <span><strong>${esc(c.title)}</strong><small id="status">${esc(state.typing || info)}</small></span></button>
    ${channel && !c.subscriberIds.includes(state.me.id) ? btn('subscribe','plus','Подписаться',c.id,'soft') : ''}
    ${btn('search','search','Поиск в переписке')}${btn('export-chat','download','Скачать переписку')}${btn('details','panel-right','Подробнее')}`);
  const lookup = new Map(state.thread.map(m => [m.id,m]));
  const pin = lookup.get(c.pinnedId);
  setHtml('tools', (c.type === 'group' ? '<div class="connect-community-tools">'+btn('connect','list-checks','Опросы','polls','pill')+'</div>' : '') + (pin ? `<div class="pinned">${icon('pin')}${quote(pin)}</div>` : '') +
    (state.search ? `<div class="pinned">Поиск «${esc(state.search)}»${btn('clear-search','x','Сбросить')}</div>` : ''));
  const list = state.thread.filter(m => normalized(m.text + ' ' + (m.file?.name || '')).includes(normalized(state.search)));
  let prev;
  const markup = list.map(m => {
    const d = date(m.createdAt);
    const sep = prev === d ? '' : `<div class="date">${d}</div>`;
    prev = d;
    return sep + bubble(m,c,lookup);
  }).join('');
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 110;
  const pos = feed.scrollTop;
  const html = markup || empty(state.search ? 'Ничего не найдено' : channel ? 'Публикаций пока нет' : 'Напишите первое сообщение');
  if (feed.source !== html) {
    // Keep an active media player alive when a receipt or a new message arrives.
    const players = new Map([...feed.querySelectorAll('audio,video')].map(el => [el.closest('article').id,el]));
    setHtml('feed',html);
    for (const [id,player] of players) {
      const replacement = $(id)?.querySelector('audio,video');
      if (replacement && replacement.src === player.src) {
        const playing = !player.paused;
        replacement.replaceWith(player);
        if (playing) player.play().catch(() => {});
      }
    }
    feed.scrollTop = scroll || atBottom ? feed.scrollHeight : pos;
    if (scroll || atBottom) {
      for (const img of feed.querySelectorAll('img')) {
        img.onload = () => {
          if (feed.scrollHeight - feed.clientHeight - feed.scrollTop - img.height < 100) {
            feed.scrollTop = feed.scrollHeight;
          }
        };
      }
    }
  }
  renderContext();
}
