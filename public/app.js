import { $, esc, icons, btn, action, field, modal, close, toast, date, time, fileUrl, api, upload } from './ui.js';
import { state, current, space, person, isChannel, profile, renderRail, renderDirectory, renderConversation, renderContext } from './views.js';
import * as dialogs from './dialogs.js';
import { conversationText } from './export.js';
import { mountConnect, disposeConnect, updateConnect } from './connect-hub.js';

let socket, retry, typingTimer, refreshTimer;
let version = 0;
let recording;
const drafts = new Map();
const delivered = new Map();
const narrow = matchMedia('(max-width: 760px)');
const dark = matchMedia('(prefers-color-scheme: dark)');

function theme() {
  const { theme, accent, wall } = localStorage;
  document.body.classList.toggle('dark',theme === 'dark' || theme === 'auto' && dark.matches);
  document.body.dataset.accent = accent || 'violet';
  document.body.dataset.wall = wall || 'mist';
}
function render(scroll) {
  renderRail();
  renderDirectory();
  renderConversation(scroll);
  icons();
}

function fail(error) {
  if (error.status === 401 && !$('app').hidden && error.path !== 'two-factor') {
    socket?.close();
    clearTimeout(retry);
    clearTimeout(refreshTimer);
    clearTimeout(typingTimer);
    version++;
    disposeConnect(); close();
    drafts.clear();
    delivered.clear();
    resetComposer();
    state.active = state.space = state.search = state.typing = '';
    $('query').value = '';
    state.details = false;
    state.tab = 'chats';
    dialogs.auth();
  }
  toast(error.message || 'Ошибка соединения');
}

async function acknowledge() {
  for (const chat of state.chats) {
    if (!chat.last || chat.type === 'saved') continue;
    const seq = chat.last.seq;
    const read = chat.id === state.active && !document.hidden && !state.search &&
      state.thread.at(-1)?.seq === seq && !$('modal').open &&
      $('feed').scrollHeight - $('feed').clientHeight - $('feed').scrollTop <= 120;
    const last = delivered.get(chat.id);
    if (last?.seq === seq && (last.read || !read)) continue;
    delivered.set(chat.id,{seq,read});
    try { await api('chats/' + chat.id + '/receipt',{seq,read}); }
    catch (e) { delivered.delete(chat.id); throw e; }
  }
}

async function sync(scroll = false) {
  const ticket = ++version;
  const data = await api('state');
  if (ticket !== version) return;
  Object.assign(state,data);
  const c = current();
  const thread = c ? await api(isChannel(c) ? 'channels/'+c.id+'/posts' : 'chats/'+c.id+'/messages') : [];
  if (ticket !== version || c?.id !== current()?.id) return;
  state.thread = thread;
  $('auth').hidden = true;
  $('app').hidden = false;
  render(scroll);
  updateConnect();
  acknowledge().catch(fail);
}

function refresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => sync().catch(fail),80);
}

function connect() {
  clearTimeout(retry);
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/live');
  socket = ws;
  ws.onopen = () => {
    state.connected = true;
    refresh();
  };
  ws.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.type !== 'typing') return refresh();
    if (event.chatId !== state.active) return;
    state.typing = person(event.userId).displayName + ' печатает…';
    renderConversation();
    icons();
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      state.typing = '';
      renderConversation();
      icons();
    },3000);
  };
  ws.onclose = e => {
    if (socket !== ws || $('app').hidden) return;
    state.connected = false;
    renderDirectory();
    icons();
    if (e.code === 4001) return fail({status:401, message:'Сеанс завершён'});
    retry = setTimeout(connect,2500);
  };
}

async function start() {
  await sync();
  connect();
}
async function change(path,data = {},method) {
  const result = await api(path,data,method);
  close();
  await sync();
  return result;
}
function resetComposer() {
  cancelRecording();
  state.file = state.reply = null;
  $('file').value = '';
  $('draft').value = '';
  $('draft').style.height = '';
  renderContext();
}

async function openRoom(id) {
  close();
  if (state.active !== id) {
    if (state.active) drafts.set(state.active, $('draft').value);
    resetComposer();
    state.active = id;
    state.thread = [];
    state.typing = state.search = '';
    if (!id) state.details = false;
    $('draft').value = drafts.get(id) || '';
    if (narrow.matches) state.details = false;
    renderConversation();
  }
  await sync(true);
  if (!narrow.matches) $('draft').focus();
}

function tab(id) {
  close();
  state.tab = id;
  state.space = '';
  $('query').value = '';
  if (narrow.matches && state.active) {
    drafts.set(state.active, $('draft').value);
    resetComposer();
    state.active = '';
    state.details = false;
  }
  render();
}

function cancelRecording() {
  if (!recording) return;
  recording.onstop = null;
  if (recording.state !== 'inactive') recording.stop();
  recording.stream.getTracks().forEach(t => t.stop());
  recording = null;
  state.recording = false;
}
async function voice() {
  if (recording) {
    if (recording.state === 'recording') recording.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error('Для записи нужен HTTPS или localhost и поддержка MediaRecorder');
  const id = state.active;
  const stream = await navigator.mediaDevices.getUserMedia({ audio:true });
  if (id !== state.active || recording) return stream.getTracks().forEach(t => t.stop());
  try {
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      recording = null;
      state.recording = false;
      const mime = rec.mimeType.split(';')[0];
      const ext = mime === 'audio/mp4' ? 'm4a' : mime === 'audio/ogg' ? 'ogg' : 'webm';
      state.file = new File(chunks,'Голосовое.'+ext,{ type:mime });
      renderContext();
      icons();
    };
    rec.start();
    recording = rec;
    state.recording = true;
    renderContext();
    icons();
    setTimeout(() => { if (rec.state === 'recording') rec.stop(); },180000);
  } catch (e) {
    stream.getTracks().forEach(t => t.stop());
    throw e;
  }
}

async function send(sticker) {
  const c = current();
  const text = $('draft').value.trim();
  if (!c || state.recording || !(state.file || text || sticker)) return;
  if (text.length > (isChannel(c) ? 8000 : 4000)) throw Error('Сократите сообщение');
  const file = state.file;
  const replyToId = state.reply?.id;
  const fileId = file ? await upload(file) : undefined;
  await api(isChannel(c) ? 'channels/'+c.id+'/posts' : 'chats/'+c.id+'/messages',{ text, fileId, sticker, replyToId });
  if (state.active === c.id) {
    if ($('draft').value.trim() === text) $('draft').value = '';
    if (state.file === file) state.file = null;
    if (state.reply?.id === replyToId) state.reply = null;
    state.search = '';
    $('draft').style.height = '';
    $('draft').focus();
  } else if (drafts.get(c.id)?.trim() === text) drafts.delete(c.id);
  await sync(true);
}

async function showSpaceBoard(id) {
  const room=state.spaces.find(s=>s.id===id);
  if(!room)throw Error('Пространство недоступно');
  const items=await api('spaces/'+id+'/board');
  const cards=items.map(item=>'<div class="block"><strong>'+esc(item.title)+'</strong><small> · '+(item.kind==='task'?(item.completed?'Готово':'Задача'):'Событие')+' · '+esc(item.due||'Без срока')+'</small><p>'+esc(item.detail)+'</p>'+
    action('space-board-toggle',item.kind==='task'?'check':'calendar',item.kind==='task'?(item.completed?'Вернуть в работу':'Готово'):(item.attending?'Не пойду':'Участвую')+' ('+item.attendeeCount+')',id+'/'+item.id+'/'+(item.kind==='task'?'toggle-task':'toggle-rsvp'))+
    (item.canDelete?action('space-board-delete','trash','Удалить',id+'/'+item.id):'')+'</div>').join('');
  modal('Доска · '+room.title,action('space-board','refresh-cw','Обновить',id)+(cards||'<p>Пока нет записей.</p>')+
    '<form id="space-board-create" class="stack"><input type="hidden" name="spaceId" value="'+esc(id)+'"><label>Тип<select name="kind"><option value="task">Задача</option><option value="event">Событие</option></select></label>'+
    field('title','Название','','required maxlength="100"')+field('due','Срок / дата','','type="date"')+field('detail','Описание','','maxlength="500"')+'<button class="primary">Добавить</button></form>');
}
async function onAction(a,id) {
  const [key, extra] = id.split('/');
  const message = state.thread.find(m => m.id === id);
  switch (a) {
    case 'connect': {
      modal('MIL1N Connect','<div id="connect-hub"></div>');
      const userId=state.me.id;
      const ctx={
        state, current, userId, toast, close,
        el(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;},
        async api(path,data,method){
          if(state.me?.id!==userId||$('app').hidden)throw Error('Сеанс завершён');
          try { const result=await api(path,data,method);if(state.me?.id!==userId||$('app').hidden)throw Error('Сеанс завершён');return result; }
          catch(error){if(error.status===401)fail(error);throw error;}
        },
        refresh:()=>sync(),
        async openRoom(roomId,messageId){
          if(state.me?.id!==userId||$('app').hidden)return;
          const room=[...state.chats,...state.channels].find(c=>c.id===roomId);
          if(!room){toast('Комната недоступна');return;}
          disposeConnect();close();
          state.tab=isChannel(room)?'channels':'chats';state.space='';
          try {
            await openRoom(roomId);
            if(messageId){
              const until=Date.now()+2000;
              while(state.active===roomId&&Date.now()<until){
                const message=document.getElementById('m-'+messageId);
                if(message){message.scrollIntoView({block:'center'});break;}
                await new Promise(resolve=>setTimeout(resolve,70));
              }
              if(state.active===roomId&&!document.getElementById('m-'+messageId))toast('Сообщение недоступно');
            }
          }catch(error){fail(error);}
        }
      };
      mountConnect($('connect-hub'),ctx,id||'polls');
      return;
    }
    case 'login': return dialogs.auth();
    case 'register': return dialogs.auth(true);
    case 'logout': await api('logout',{}); location.reload(); return;
    case 'close': return close();
    case 'tab': return tab(id);
    case 'back': return openRoom('');
    case 'details': state.details = !state.details; return render();
    case 'filter': state.filter = id; return render();
    case 'new': return dialogs.newMenu();
    case 'new-group': case 'new-channel': case 'new-space': return dialogs.createDialog(a.slice(4));
    case 'room': return openRoom(id);
    case 'direct': {
      const room = await api('direct-chats',{targetUserId:id});
      tab('chats');
      return openRoom(room.id);
    }
    case 'saved': tab('chats'); return openRoom((await api('saved',{})).id);
    case 'space': tab('spaces'); state.space = id; return render();
    case 'spaces': return tab('spaces');
    case 'space-board': return showSpaceBoard(id);
    case 'space-board-toggle': {
      const [spaceId,itemId,operation]=id.split('/');
      await api('spaces/'+spaceId+'/board',{itemId,operation},'PATCH');
      return showSpaceBoard(spaceId);
    }
    case 'space-board-delete': {
      if(!confirm('Удалить запись?'))return;
      const [spaceId,itemId]=id.split('/');
      await api('spaces/'+spaceId+'/board',{itemId,operation:'delete'},'PATCH');
      return showSpaceBoard(spaceId);
    }
    case 'settings': return dialogs.settings();
    case 'profile': return modal('Профиль',profile(person(id)));
    case 'edit-profile': return dialogs.editProfile();
    case 'privacy': return dialogs.privacy();
    case 'appearance': return dialogs.appearance();
    case 'sessions': return dialogs.sessions();
    case 'revoke': await api('sessions/'+id,{},'DELETE'); return dialogs.sessions();
    case 'two-factor': return dialogs.twoFactor();
    case 'admin': return dialogs.admin();
    case 'registration': return dialogs.admin(await api('admin',{action:a,value:id === '1'}));
    case 'resolve': return dialogs.admin(await api('admin',{action:a,targetId:id}));
    case 'suspend': return modal(extra === '1' ? 'Приостановить доступ?' : 'Вернуть доступ?',
      `<input type="hidden" name="targetId" value="${key}"><input type="hidden" name="value" value="${extra}">`,'suspend','Подтвердить');
    case 'invite-chat': case 'invite-space': case 'invite-register':
      return modal('Одноразовый код',
        `<input type="hidden" name="kind" value="${a.slice(7)}"><input type="hidden" name="targetId" value="${id}">` +
        field('hours','Срок в часах','24','required type="number" min="1" max="168"'),'invite','Создать код');
    case 'join': return modal('Войти по коду',field('invite','Код комнаты или пространства','','required'),'join','Войти');
    case 'add': await change('contacts',{targetUserId:id}); return toast('Запрос отправлен');
    case 'accept': case 'reject': return change('contacts/'+id,{status:a === 'accept' ? 'accepted' : 'rejected'},'PATCH');
    case 'block': return change('blocks',{targetUserId:id,blocked:!state.blocked.includes(id)});
    case 'subscribe': return change('channels/'+id+'/subscribe');
    case 'notices':
      modal('Уведомления',state.notifications.map(n => `<div class="block">${esc(n.text)}
        <small>${date(n.createdAt)} · ${time(n.createdAt)}</small></div>`).join('') || '<p>Здесь пока тихо</p>');
      await api('notifications/read',{}); return sync();
    case 'attach': case 'gif':
      close();
      $('file').accept = a === 'gif' ? 'image/gif' : '';
      return $('file').click();
    case 'voice': return voice();
    case 'stickers': return dialogs.stickerPicker();
    case 'sticker': close(); return send(id);
    case 'photo': return modal('Фотография',`<img class="large-photo" src="${fileUrl(id)}" alt="">
      <a class="action" download href="${fileUrl(id)}">Скачать</a>`);
    case 'new-story': return modal('История на 24 часа',
      field('file','Фото или короткое видео','','type="file" accept="image/*,video/*" required') +
      field('text','Подпись','','maxlength="160"') + '<small>До 12 МБ. Видимость как у профиля.</small>','story','Опубликовать');
    case 'story': return dialogs.story(key,Number(extra || 0));
    case 'search': return modal('Поиск в переписке',field('q','Текст сообщения или имя файла',state.search,'autofocus'),'search','Найти');
    case 'export-chat': {
      const room = current();
      if (!room || !confirm('Скачать текст открытой переписки? Файл останется на вашем устройстве.')) return;
      const text = conversationText(room.title,state.thread,id => person(id).displayName);
      const url = URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = (room.title.replace(/[^\p{L}\p{N} _-]/gu,'_').slice(0,80) || 'conversation') + '.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url),1000);
      return toast('Переписка сохранена');
    }
    case 'clear-search': state.search = ''; return render(true);
    case 'jump':
      state.search = '';
      render();
      $('m-'+id)?.scrollIntoView({block:'center',behavior:'smooth'});
      $('m-'+id)?.animate([{opacity:0.3},{opacity:1}],600);
      return;
    case 'message': return dialogs.messageActions(id);
    case 'react': return change('messages/'+key+'/reactions',{emoji:extra});
    case 'cancel': cancelRecording(); state.file = state.reply = null; renderContext(); return icons();
    case 'reply': close(); state.reply = message; renderContext(); icons(); return $('draft').focus();
    case 'pin': return change('messages/'+id+'/pin');
    case 'report': return modal('Жалоба',`<input type="hidden" name="targetType" value="${key}">
      <input type="hidden" name="targetId" value="${extra}">` + field('reason','Причина','','required maxlength="500"'),'report','Отправить');
    case 'delete': return modal('Удалить сообщение?',`<input type="hidden" name="id" value="${id}">`,'delete','Удалить');
    case 'edit': return modal('Изменить сообщение',`<input type="hidden" name="id" value="${id}">
      <textarea name="text" required maxlength="4000">${esc(message.text)}</textarea>`,'edit');
    case 'forward': return modal('Переслать',state.chats.map(c => action('to','forward',c.title,id+'/'+c.id)).join(''));
    case 'save-message': case 'to': {
      const target = extra || (await api('saved',{})).id;
      await change('chats/'+target+'/messages',{forwardId:key});
      return toast(extra ? 'Сообщение переслано' : 'Добавлено в избранное');
    }
  }
}

async function submit(form) {
  const data = new FormData(form);
  const b = Object.fromEntries(data);
  switch (form.id) {
    case 'send': return send();
    case 'login': case 'register':
      if (form.id === 'register') await api('register',b);
      try { await api('login',{username:b.username,password:b.password,otp:b.otp}); }
      catch (e) {
        if ($('otp') && e.message.includes('2FA')) $('otp').open = true;
        throw e;
      }
      form.reset();
      return start();
    case 'create-group': case 'create-channel': {
      const channel = form.id === 'create-channel';
      b.memberIds = data.getAll('member');
      if (state.tab === 'spaces' && space()) b.spaceId = space().id;
      const c = await api(channel ? 'channels' : 'chats',b);
      if (!b.spaceId) tab(channel ? 'channels' : 'chats');
      return openRoom(c.id);
    }
    case 'space-board-create':
      await api('spaces/'+b.spaceId+'/board',{kind:b.kind,title:b.title,due:b.due,detail:b.detail});
      return showSpaceBoard(b.spaceId);
    case 'create-space':
      state.space = (await change('spaces',b)).id;
      state.tab = 'spaces';
      return render();
    case 'edit-profile':
      for (const name of ['avatar','cover','music']) {
        const file = b[name];
        if (file.size) b[name] = await upload(file);
        else if (b['remove-'+name]) b[name] = '';
        else delete b[name];
      }
      await change('profile',b,'PATCH');
      return toast('Профиль обновлён');
    case 'privacy': return change('profile',b,'PATCH');
    case 'appearance':
      for (const name of ['theme','accent','wall']) localStorage[name] = b[name];
      theme(); close(); return;
    case 'story': return change('stories',{text:b.text,fileId:await upload(b.file)});
    case 'search': close(); state.search = b.q.trim(); return render();
    case 'delete': return change('messages/'+b.id,{},'DELETE');
    case 'edit': return change('messages/'+b.id,{text:b.text},'PATCH');
    case 'report': await change('reports',b); return toast('Жалоба отправлена');
    case 'suspend': return dialogs.admin(await api('admin',{action:'suspend',targetId:b.targetId,value:b.value === '1'}));
    case 'invite': {
      const result = await api('invites',{...b,hours:Number(b.hours)});
      return modal('Поделитесь кодом',field('key','Действует до ' + date(result.expiresAt).toLowerCase() + ' ' + time(result.expiresAt),
        result.invite,'readonly') + '<p>' + (b.kind === 'register' ? 'Введите код при регистрации.' : 'Нажмите «+» → «Войти по коду».') + '</p>');
    }
    case 'join': {
      const joined = await change('join',b);
      if (joined.kind === 'chat') { tab('chats'); return openRoom(joined.targetId); }
      tab('spaces'); state.space = joined.targetId; return render();
    }
    case 'setup-otp': {
      const { secret } = await api('two-factor',{action:'setup',password:b.password});
      return modal('Подтвердить 2FA',field('key','Ключ TOTP для приложения',secret,'readonly') +
        '<small>Добавьте ключ вручную и введите текущий шестизначный код.</small>' +
        field('otp','Код','','required inputmode="numeric"') +
        field('password','Повторите пароль','','type="password" required'),'enable-otp','Включить');
    }
    case 'enable-otp': case 'disable-otp': {
      const { recovery } = await change('two-factor',{action:form.id.split('-')[0],otp:b.otp,password:b.password});
      if (recovery) modal('Сохраните резервный ключ',field('key','Ключ для восстановления',recovery,'readonly') +
        '<p>Храните отдельно. Введите вместо кода при утере устройства. Одноразовый ключ отключает 2FA.</p>');
      else toast('Двухфакторный вход отключён');
    }
  }
}

document.addEventListener('click',event => {
  const button = event.target.closest('[data-a]');
  if (!button) return;
  onAction(button.dataset.a,button.dataset.id || '').catch(fail);
});
document.addEventListener('submit',event => {
  event.preventDefault();
  const form = event.target;
  if (form.closest('#connect-hub')) return;
  if (form.dataset.busy) return;
  form.dataset.busy = '1';
  submit(form).catch(fail).finally(() => { delete form.dataset.busy; });
});
$('file').onchange = () => {
  state.file = $('file').files[0];
  $('file').value = '';
  renderContext();
  icons();
};
$('draft').oninput = () => {
  const el = $('draft');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight,140) + 'px';
  if (!isChannel(current()) && socket?.readyState === 1) socket.send(JSON.stringify({type:'typing',chatId:state.active}));
};
$('draft').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !narrow.matches) {
    event.preventDefault();
    $('send').requestSubmit();
  }
};
$('feed').oncontextmenu = event => {
  const bubble = event.target.closest('[data-message]');
  if (bubble && !getSelection().toString()) {
    event.preventDefault();
    dialogs.messageActions(bubble.dataset.message);
  }
};
$('query').oninput = () => { renderDirectory(); icons(); };
$('modal').addEventListener('close',() => {
  if (!$('modal').open) { disposeConnect(); $('modal').replaceChildren(); }
  if (state.me && !$('app').hidden) acknowledge().catch(fail);
});
$('modal').onclick = e => {
  if (e.target !== $('modal')) return;
  const r = e.target.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
};
$('feed').onscroll = () => { if (state.me && !$('app').hidden) acknowledge().catch(fail); };
document.onvisibilitychange = () => { if (!document.hidden && !$('app').hidden) refresh(); };
dark.onchange = theme;
theme();
localStorage.removeItem('token');
api('session').then(result => result.signedIn ? start() : dialogs.auth()).catch(e => { dialogs.auth(); if (e.status !== 401) fail(e); });
setInterval(() => { if (!$('app').hidden && !document.hidden) refresh(); },60000);
