import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { check, sessionDays } from './auth.js';
import { maxUpload } from './media.js';
import { realtime } from './realtime.js';
import { connectState, dispatchConnect } from './connect.js';

const assets = {
  '/': 'public/index.html',
  '/sphere.svg': 'public/sphere.svg',
  '/connect.svg': 'public/connect.svg',
  '/icons.js': 'node_modules/lucide/dist/umd/lucide.min.js',
  '/latin.woff2': 'node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2',
  '/cyrillic.woff2': 'node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2'
};
const types = { '.svg':'image/svg+xml', '.html':'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2' };

function token(req) {
  return req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ||
    req.headers.cookie?.match(/(?:^|;\s*)sn=([\w-]+)/)?.[1];
}
function sameOrigin(req) {
  if (!req.headers.origin) return req.headers['sec-fetch-site'] !== 'cross-site';
  return ['https://','http://'].some(scheme => req.headers.origin === scheme + req.headers.host);
}
function cookie(req, value) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  return 'sn=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
    (value ? sessionDays * 86400 : 0) + (secure ? '; Secure' : '');
}
function json(res, code, data) {
  res.writeHead(code, { 'content-type':'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
async function body(req, binary) {
  const chunks = [];
  let size = 0;
  const max = binary ? maxUpload : 65536;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= max, 'Слишком большой запрос', 413);
    chunks.push(chunk);
  }
  if (binary) return Buffer.concat(chunks);
  if (!size) return {};
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString()); }
  catch { check(false, 'Неверный формат JSON'); }
  check(data && typeof data === 'object' && !Array.isArray(data), 'Нужен объект');
  return data;
}

function download(req,res,file) {
  const bytes = Buffer.from(file.data);
  const headers = {
    'content-type': file.mime, 'accept-ranges':'bytes',
    'content-disposition': (file.mime === 'application/octet-stream' ? 'attachment' : 'inline') +
      "; filename*=UTF-8''" + encodeURIComponent(file.name)
  };
  const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  let start = 0, end = bytes.length - 1;
  if (range) {
    start = Number(range[1]);
    if (range[2]) end = Math.min(end,Number(range[2]));
    check(start <= end, 'Нет такого диапазона', 416);
    headers['content-range'] = 'bytes ' + start + '-' + end + '/' + bytes.length;
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'content-length': end - start + 1 });
  res.end(bytes.subarray(start,end+1));
}

function routes(db, session, path, query, b) {
  const id = session.userId;
  const [, resource, key, sub] = path.split('/');
  const table = {
    'GET/me': () => db.person(id,id),
    'GET/state': () => ({...db.state(id),connectFolders:connectState(db,id)}),
    'PATCH/profile': () => db.updateProfile(id,b),
    'GET/users': () => db.searchUsers(query.get('q') || '',id),
    'GET/contacts': () => db.contacts(id),
    'POST/contacts': () => db.requestContact(id,b.targetUserId),
    'PATCH/contacts/:id': () => db.respondContact(id,key,b.status),
    'POST/blocks': () => db.block(id,b.targetUserId,b.blocked),
    'GET/chats': () => db.chats(id),
    'POST/chats': () => db.createChat(id,b),
    'POST/direct-chats': () => db.directChat(id,b.targetUserId),
    'POST/saved': () => db.saved(id),
    'GET/chats/:id/messages': () => db.messages(id,key),
    'POST/chats/:id/messages': () => db.sendMessage(id,key,b),
    'POST/chats/:id/receipt': () => db.receipt(id,key,b),
    'PATCH/messages/:id': () => db.editMessage(id,key,b),
    'DELETE/messages/:id': () => db.deleteMessage(id,key),
    'POST/messages/:id/reactions': () => db.reactToMessage(id,key,b),
    'POST/messages/:id/pin': () => db.pin(id,key),
    'GET/channels': () => db.channels(id),
    'POST/channels': () => db.createChannel(id,b),
    'POST/channels/:id/subscribe': () => db.subscribe(id,key),
    'GET/channels/:id/posts': () => db.posts(key,id),
    'POST/channels/:id/posts': () => db.createPost(id,key,b),
    'POST/spaces': () => db.createSpace(id,b),
    'GET/spaces/:id/board': () => db.spaceBoard(id,key),
    'POST/spaces/:id/board': () => db.addSpaceItem(id,key,b),
    'PATCH/spaces/:id/board': () => db.updateSpaceItem(id,key,b),
    'POST/invites': () => db.makeInvite(id,b),
    'POST/join': () => db.join(id,b.invite),
    'POST/stories': () => db.addStory(id,b),
    'GET/stories': () => db.stories(id),
    'GET/sessions': () => db.sessions(session),
    'DELETE/sessions/:id': () => db.revoke(id,key),
    'POST/two-factor': () => db.twoFactor(session,b),
    'POST/reports': () => db.report(id,b.targetType,b.targetId,b.reason),
    'GET/notifications': () => db.notifications(id),
    'POST/notifications/read': () => {
      db.run('UPDATE notifications SET read=1 WHERE userId=?',id);
      return { ok: true };
    },
    'GET/admin': () => db.admin(id),
    'POST/admin': () => db.moderate(id,b)
  };
  const route = path.replace(/^(\w+\/\w+)\/[a-f0-9-]{36}(?=\/|$)/, '$1/:id');
  check(Object.hasOwn(table,route), 'Нет такого маршрута', 404);
  return { resource, key, sub, result: table[route]() };
}

export function createApp(store) {
  const limits = new Map();
  const connectLimits = new Map();
  function throttle(ip) {
    const t = Date.now();
    const bucket = limits.get(ip);
    if (!bucket || bucket.until < t) {
      for (const [k,v] of limits) if (v.until < t) limits.delete(k);
      limits.set(ip, { count: 1, until: t + 60000 });
    } else check(++bucket.count <= 30, 'Слишком много попыток. Подождите минуту', 429);
  }
  async function api(req,res,url) {
    const path = url.pathname.slice(4);
    if (path === '/health') return json(res,200,{status:'ok'});
    check(sameOrigin(req), 'Источник запроса запрещён', 403);
    const route = req.method + path;
    if (['POST/login','POST/register','POST/two-factor'].includes(route)) throttle(req.socket.remoteAddress);
    if (route === 'GET/session') return json(res,200,{ signedIn: !!store.session(token(req)) });
    if (route === 'POST/register') {
      const user = await store.register(await body(req));
      publish();
      return json(res,201,user);
    }
    if (route === 'POST/login') {
      const login = await store.login(await body(req), req.headers['user-agent']);
      res.setHeader('Set-Cookie',cookie(req,login.token));
      publish({type:'update'},[login.user.id]);
      return json(res,200,req.headers.origin ? { user: login.user } : login);
    }
    if (route === 'POST/logout') {
      const session = store.session(token(req));
      res.setHeader('Set-Cookie',cookie(req,''));
      if (session) {
        store.logout(token(req));
        publish({ type:'update' },[session.userId]);
      }
      return json(res,200,{ok:true});
    }
    const session = store.session(token(req));
    check(session, 'Требуется вход', 401);
    const id = session.userId;
    if (route === 'POST/files') {
      const data = await body(req,true);
      check(store.session(token(req)), 'Сеанс завершён', 401);
      return json(res,201,store.upload(id,data,url.searchParams.get('name') || 'Файл',req.headers['content-type'] || ''));
    }
    if (/^GET\/files\/[a-f0-9-]{36}$/.test(route)) return download(req,res,store.download(id,path.split('/')[2]));
    const b = await body(req);
    check(store.session(token(req)), 'Сеанс завершён', 401);
    if (path.startsWith('/connect/')) {
      const now=Date.now(), bucket=connectLimits.get(id);
      if(!bucket||bucket.until<now){
        for(const [key,value] of connectLimits)if(value.until<now)connectLimits.delete(key);
        connectLimits.set(id,{count:1,until:now+60000});
      }else check(++bucket.count<=180,'Слишком много запросов Connect. Подождите минуту',429);
      const currentSession = store.session(token(req));
      check(currentSession && currentSession.userId === id,'Сеанс завершён',401);
      const executeConnect = () => dispatchConnect(store,id,req.method,path.slice('/connect/'.length),url.searchParams,b,currentSession);
      const result = req.method === 'GET' ? executeConnect() : store.transaction(executeConnect);
      if(req.method !== 'GET' && result.data?.changed !== false) publish({type:'update'},result.audience);
      return json(res,200,result.data);
    }
    const execute = () => routes(store,session,route,url.searchParams,b);
    // Keep multi-row mutations atomic. Join has its own transaction and 2FA awaits password verification.
    const wrap = req.method !== 'GET' && !['POST/join','POST/two-factor'].includes(route);
    const { resource, key, sub, result } = wrap ? store.transaction(execute) : execute();
    const data = await result;
    if (req.method !== 'GET' && data.changed !== false && resource !== 'invites') {
      let audience = null;
      let chat = null;
      if (resource === 'chats' || resource === 'messages' || resource === 'direct-chats') {
        chat = data.chatId || key || data.id;
        audience = store.chat(id,chat).memberIds;
      } else if (['notifications','sessions','two-factor','saved','reports'].includes(resource)) audience = [id];
      else if (resource === 'contacts') audience = [data.addresseeId,data.requesterId];
      else if (resource === 'spaces' && sub === 'board') audience = store.spaceMembers(key);
      else if (resource === 'channels') {
        const channel = store.channel(id,data.channelId || data.id);
        if (channel.spaceId) audience = store.spaceMembers(channel.spaceId);
      }
      publish({ type: sub === 'receipt' ? 'receipt' : 'update', chat },audience);
    }
    const created = req.method === 'POST' && ['chats','channels','direct-chats','contacts','stories','spaces','reports'].includes(resource);
    json(res,created ? 201 : 200,data);
  }

  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const url = new URL(req.url,'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req,res,url);
      const file = assets[url.pathname] || (/^\/[a-z-]+\.(js|css)$/.test(url.pathname) && 'public' + url.pathname);
      check(file, 'Нет страницы', 404);
      const data = await readFile(new URL('../' + file,import.meta.url));
      res.writeHead(200,{ 'content-type':types[extname(file)] });
      res.end(data);
    } catch (e) {
      if (e.code === 'ENOENT') return json(res,404,{error:'Нет страницы'});
      if (!e.status) console.error(e);
      if (!res.headersSent) json(res,e.status || 500,{error:e.status ? e.message : 'Ошибка сервера'});
    }
  });
  const publish = realtime(server,store,req => store.session(token(req)),sameOrigin);
  return server;
}

const main = process.argv[1] === fileURLToPath(import.meta.url);
if (main) process.umask(0o077);
const store = new Store(main ? process.env.DB_FILE || 'data/db.json' : ':memory:');
store.load();
export const server = createApp(store);

if (main) {
  const maintain = () => {
    store.cleanup();
    if (store.get('SELECT 1 FROM users LIMIT 1')) store.snapshot().catch(e => console.error('Ошибка резервного копирования',e));
  };
  maintain();
  setInterval(maintain,3600000).unref();
  const flag = process.argv.indexOf('--host');
  const host = (flag !== -1 && process.argv[flag+1]) || process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3000);
  server.listen(port,host,() => console.log('MIL1N Connect · http://' + (host === '0.0.0.0' ? 'localhost' : host) + ':' + port));
}
