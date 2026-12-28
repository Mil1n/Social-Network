import { $, esc, icon, avatar, btn, action, field, modal, stickers, sticker, media, date, time, api, icons } from './ui.js';
import { current, space, state, person, isChannel } from './views.js';

export function auth(register = false) {
  $('app').hidden = true;
  $('auth').hidden = false;
  $('authBox').innerHTML = `
    <h1>${register ? 'Создать аккаунт' : 'С возвращением!'}</h1>
    <p>${register ? 'Настроить профиль можно после входа.' : 'Войдите, чтобы продолжить общение.'}</p>
    <form class="stack" id="${register ? 'register' : 'login'}">
      ${register ? field('displayName','Ваше имя','','placeholder="Имя и фамилия" maxlength="60"') : ''}
      ${field('username','Логин','','autocomplete="username" placeholder="username" required pattern="[a-zA-Z0-9_]{3,24}"')}
      ${field('password','Пароль','','type="password" minlength="8" maxlength="512" placeholder="Минимум 8 символов" required autocomplete="' + (register ? 'new' : 'current') + '-password"')}
      ${register ? field('invite','Код приглашения','','placeholder="Если требуется"') :
        '<details id="otp"><summary>Есть двухфакторная защита?</summary>' +
        field('otp','Код или резервный ключ','','autocomplete="one-time-code"') + '</details>'}
      <button class="primary">${register ? 'Зарегистрироваться' : 'Войти'}${icon('arrow-right')}</button>
      ${btn(register ? 'login' : 'register','',register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт','','soft')}
    </form>`;
  icons();
}

export function newMenu() {
  const local = state.tab === 'spaces' && space();
  const canCreate = !local || local.ownerId === state.me.id;
  modal(local ? local.title : 'Создать',
    (!local ? action('tab','message-circle','Личный диалог','contacts') : '') +
    (canCreate ? action('new-group','users','Групповой чат') + action('new-channel','radio','Канал') : '') +
    action('new-space','layers','Пространство') + action('new-story','circle-plus','Историю') +
    '<hr>' + action('join','ticket','Войти по коду'));
}

export function createDialog(kind) {
  const local = state.tab === 'spaces' && space();
  const titles = { group:'Новый чат', channel:'Новый канал', space:'Новое пространство' };
  const contacts = state.contacts.filter(c => c.status === 'accepted' && c.user.canWrite);
  let extra = '';
  if (kind === 'space') extra = field('color','Цвет пространства','#6456e5','type="color"');
  if (kind === 'channel') extra = field('description','Описание','','maxlength="200"');
  if (kind === 'group') extra = local ? '<small>Чат доступен всем участникам пространства</small>' :
    '<div class="stack"><b>Добавить из контактов</b>' + contacts.map(({user}) =>
      `<label class="choice"><input name="member" type="checkbox" value="${user.id}">${avatar(user,'tiny')}${esc(user.displayName)}</label>`).join('') +
      '<small>Можно оставить комнату закрытой и пригласить участников по коду из меню чата.</small></div>';
  modal(titles[kind],field('title','Название','','required maxlength="80"') + extra,'create-' + kind,'Создать');
}

export function settings() {
  modal('Настройки',
    action('edit-profile','user-round','Редактировать профиль') +
    action('appearance','palette','Внешний вид') +
    action('privacy','lock','Приватность и блокировки') +
    action('connect','shield-check','Центр приватности','privacy') +
    action('sessions','monitor-smartphone','Активные сеансы') +
    action('two-factor','shield-check','Двухфакторный вход' + (state.me.twoFactor ? ' · вкл.' : '')) +
    (state.me.role === 'admin' ? action('admin','shield','Управление сетью') : '') +
    '<hr>' + action('logout','log-out','Выйти','','danger'));
}

export function editProfile() {
  const p = state.me;
  const file = (name,label,accept) => field(name,label,'',`type="file" accept="${accept}"`) +
    (p[name] ? `<label class="choice"><input name="remove-${name}" type="checkbox">Убрать</label>` : '');
  modal('Мой профиль',
    field('displayName','Имя',p.displayName,'required maxlength="60"') +
    `<label>О себе<textarea name="bio" maxlength="240">${esc(p.bio)}</textarea></label>` +
    field('mood','Настроение на 24 часа',p.mood,'placeholder="🌊 На волне" maxlength="60"') +
    file('avatar','Аватар','image/*') + file('cover','Обложка','image/*') +
    file('music','Любимый трек','audio/*') +
    field('color','Цвет профиля',p.color || '#6456e5','type="color"') +
    `<label>Порядок блоков<select name="layout"><option value="bio">Сначала описание</option>
      <option value="music" ${p.layout === 'music' ? 'selected' : ''}>Сначала музыка</option></select></label>`,'edit-profile');
}

export function privacy() {
  const select = (name,label) => `<label>${label}<select name="${name}">${[['all','Все'],['contacts','Мои контакты'],['none','Никто']]
    .map(([v,text]) => `<option value="${v}" ${state.me[name] === v ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
  modal('Приватность',
    select('messages','Кто может писать лично') + select('visibility','Кто видит профиль и истории') +
    select('activity','Кто видит активность') +
    '<small>Имя и логин остаются видимыми. Блокировки действуют в личных чатах. В общих группах сообщения видны участникам.</small>' +
    (state.blocked.length ? '<h4>Заблокированы</h4>' + state.blocked.map(id =>
      action('block','unlock','Разблокировать · ' + person(id).displayName,id)).join('') : ''),'privacy');
}

export function appearance() {
  const opts = (list,key) => list.map(([value,label]) =>
    `<option value="${value}" ${localStorage[key] === value ? 'selected' : ''}>${label}</option>`).join('');
  modal('Внешний вид',`
    <label>Тема<select name="theme">${opts([['light','Светлая'],['dark','Тёмная'],['auto','Системная']],'theme')}</select></label>
    <label>Акцент<select name="accent">${opts([['violet','Ирис'],['blue','Океан'],['green','Хвоя'],['rose','Малина']],'accent')}</select></label>
    <label>Фон переписки<select name="wall">${opts([['mist','Туман'],['dots','Точки'],['plain','Однотонный']],'wall')}</select></label>`,'appearance');
}

export async function sessions() {
  const list = await api('sessions');
  modal('Активные сеансы',list.map(s => `<section class="block">
    <strong>${s.current ? 'Это устройство' : 'Сеанс'} · ${date(s.createdAt)} ${time(s.createdAt)}</strong>
    <small>${esc(s.agent)}</small>${s.current ? '' : action('revoke','log-out','Завершить',s.id,'danger')}</section>`).join(''));
}

export function twoFactor() {
  const password = field('password','Пароль','','type="password" required autocomplete="current-password"');
  modal('Двухфакторный вход',password + (state.me.twoFactor ?
    field('otp','Новый код из приложения','','required autocomplete="one-time-code"') :
    '<small>Подготовьте приложение-аутентификатор с поддержкой TOTP. После настройки другие сеансы завершатся.</small>'),
  state.me.twoFactor ? 'disable-otp' : 'setup-otp',state.me.twoFactor ? 'Отключить' : 'Получить ключ');
}

export function messageActions(id) {
  const c = current();
  const m = state.thread.find(row => row.id === id);
  if (!m || m.deletedAt) return;
  const own = m.authorId === state.me.id;
  const pin = c.type !== 'group' || c.createdBy === state.me.id;
  if (isChannel(c)) {
    return modal('Публикация',action('report','flag','Пожаловаться','post/' + id,'danger'));
  }
  modal('Сообщение',`<div class="emojis">${['👍','❤️','😂','🔥','👀','😮','💯','😢'].map(e =>
    btn('react','',e,id + '/' + e,'emoji')).join('')}</div>` +
    action('reply','reply','Ответить',id) + action('forward','forward','Переслать',id) +
    action('save-message','bookmark','В избранное',id) +
    (pin ? action('pin','pin',c.pinnedId === id ? 'Открепить' : 'Закрепить',id) : '') +
    (own ? action('edit','pencil','Изменить',id) + action('delete','trash-2','Удалить',id,'danger')
      : action('report','flag','Пожаловаться','message/' + id,'danger')));
}

export function stickerPicker() {
  modal('Стикеры и GIF',`<div class="stickers">${Object.keys(stickers).map(key =>
    `<button data-a="sticker" data-id="${key}">${sticker(key)}</button>`).join('')}</div>` +
    action('gif','image','Отправить GIF с устройства'));
}
export function story(id, index = 0) {
  const stories = state.stories.filter(s => s.authorId === id && s.expiresAt > Date.now());
  const s = stories[index];
  if (!s) return $('modal').close();
  modal(person(id).displayName,`<div class="story">${media(s.file)}<p>${esc(s.text)}</p>
    <small>${index + 1} / ${stories.length} · До ${date(s.expiresAt).toLowerCase()} ${time(s.expiresAt)}</small>
    ${stories[index+1] ? btn('story','arrow-right','Дальше',id+'/'+(index+1),'primary') : ''}</div>`);
  const image = $('modal').querySelector('.photo');
  if (image) image.removeAttribute('data-a');
}

export async function admin(data) {
  const info = data || await api('admin');
  const name = id => esc(info.users.find(u => u.id === id)?.displayName || 'Пользователь');
  modal('Управление сетью',
    '<h4>Регистрация</h4>' +
    (info.forced ? '<p>По приглашениям · задано на сервере</p>' :
      action('registration',info.inviteOnly ? 'lock' : 'unlock',info.inviteOnly ? 'Открыть регистрацию всем' : 'Только по приглашениям',info.inviteOnly ? '0' : '1')) +
    action('invite-register','ticket','Создать приглашение') +
    '<hr><h4>Жалобы</h4>' + (info.reports.map(r =>
      `<div class="block"><strong>${name(r.reporterId)} → ${name(r.authorId || r.targetId)}</strong>
        <p>${esc(r.reason)}</p><small>${esc(r.text)}</small>
        ${r.status === 'open' ? action('resolve','check','Рассмотрено',r.id) : 'Закрыта'}</div>`).join('') || '<p>Жалоб нет</p>') +
    '<hr><h4>Участники</h4>' + info.users.map(u =>
      `<div class="request"><div>${name(u.id)}<small>@${esc(u.username)}</small></div>
        ${u.role === 'admin' ? icon('shield') : btn('suspend',u.suspended ? 'unlock' : 'ban',
          u.suspended ? 'Вернуть доступ' : 'Приостановить доступ',u.id + '/' + Number(!u.suspended))}</div>`).join('') +
    '<hr><h4>Журнал</h4>' + info.auditLogs.map(a =>
      `<div class="block">${esc(a.action)}<small>${name(a.userId)} · ${date(a.createdAt)} ${time(a.createdAt)}</small></div>`).join(''));
}
