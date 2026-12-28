export const $ = id => document.getElementById(id);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const icon = name => `<i data-lucide="${name}"></i>`;
export function icons() {
  lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
  document.querySelectorAll('svg[data-lucide]').forEach(svg => svg.removeAttribute('data-lucide'));
}
export function btn(action, glyph, label, id = '', cls = 'icon') {
  return `<button type="button" data-a="${action}" data-id="${esc(id)}" class="${cls}"
    title="${esc(label)}" aria-label="${esc(label)}">${glyph ? icon(glyph) : ''}${cls.split(' ').includes('icon') ? '' : esc(label)}</button>`;
}
export const action = (name, glyph, label, id, cls = '') => btn(name, glyph, label, id, 'action ' + cls);
export const field = (name,label,value='',attrs='') =>
  `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
export const time = stamp => new Date(stamp).toLocaleTimeString('ru', { hour:'2-digit', minute:'2-digit' });
export function date(stamp) {
  const d = new Date(stamp);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate()-1);
  if (d.toDateString() === today.toDateString()) return 'Сегодня';
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера';
  return d.toLocaleDateString('ru', { day:'numeric', month:'short',year:d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}
export const when = stamp => date(stamp) === 'Сегодня' ? time(stamp) : date(stamp);
export const fileUrl = id => '/api/files/' + encodeURIComponent(id);

const colors = ['#596deb','#dd6982','#16a68a','#8e66dc','#e48745','#3687c4'];
export function avatar(item, cls = '', glyph = '') {
  const name = item?.displayName || item?.title || 'MIL1N Connect';
  const initials = name.trim().split(/\s+/).slice(0,2).map(n => Array.from(n)[0]).join('').toUpperCase();
  const color = /^#[a-f0-9]{6}$/i.test(item?.color) ? item.color : colors[name.charCodeAt(0) % colors.length];
  const inner = item?.avatar ? `<img alt="" src="${fileUrl(item.avatar)}">` : glyph ? icon(glyph) : esc(initials);
  return `<span class="avatar ${cls}" style="--tint:${color}">${inner}${item?.online ? '<b></b>' : ''}</span>`;
}

export const setHtml = (id, html) => {
  const el = $(id);
  if (el.source !== html) {
    el.innerHTML = html;
    el.source = html;
  }
};
export function modal(title, content, form, submit = 'Сохранить') {
  const el = $('modal');
  el.innerHTML = `<header><h2 id="modalTitle">${esc(title)}</h2>${btn('close','x','Закрыть')}</header>
    ${form ? `<form id="${form}" class="stack">${content}<button class="primary">${submit}</button></form>` : content}`;
  if (!el.open) el.showModal();
  icons();
  el.scrollTop = 0;
}
const notice = $("toast");
let toastTimer;
export function toast(message) {
  const element = $('modal').open ? $('modal') : document.body;
  element.append(notice);
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { notice.hidden = true; },3800);
}
export function close() {
  $('modal').close();
}

export const stickers = {
  star: ['⭐','Супер!'], cat: ['😻','Люблю'], fire: ['🔥','Огонь!'],
  moon: ['🌙','Спокойной!'], sun: ['🌞','Привет!'], heart: ['💜','Обнимаю']
};
export function sticker(key) {
  const [emoji, label] = stickers[key];
  return `<span class="sticker">${emoji}<b>${label}</b></span>`;
}
export function media(file) {
  if (!file) return '';
  const src = fileUrl(file.id);
  if (file.mime.startsWith('image/')) return `<button class="photo" data-a="photo" data-id="${esc(file.id)}">
    <img alt="${esc(file.name)}" src="${src}"></button>`;
  if (file.mime.startsWith('audio/')) return `<audio controls preload="metadata" src="${src}"></audio>`;
  if (file.mime.startsWith('video/')) return `<video controls playsinline preload="metadata" src="${src}"></video>`;
  return `<a href="${src}" download="${esc(file.name)}">${icon('file-down')}${esc(file.name)}</a>`;
}
export const presence = user => user?.online ? 'В сети' : user?.lastSeen
  ? 'Был(а) в сети · ' + date(user.lastSeen).toLowerCase() + ' в ' + time(user.lastSeen) : '@' + (user?.username || '');
export const preview = m => m?.text || stickers[m?.sticker]?.[1] || (m ? 'Вложение' : 'Пока нет сообщений');

export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch('/api/' + path, {
    method,
    headers: body instanceof Blob ? {} : { 'Content-Type':'application/json' },
    body: body instanceof Blob ? body : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error),{status:response.status, path});
  return result;
}
export async function upload(file) {
  if (file.size > 12 * 1024 * 1024) throw Error('Размер файла не должен превышать 12 МБ');
  return (await api('files?name=' + encodeURIComponent(file.name),file)).id;
}
