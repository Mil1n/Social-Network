import { WebSocket, WebSocketServer } from 'ws';
import { now } from './auth.js';

export function realtime(server, store, authenticate, sameOrigin) {
  const hub = new WebSocketServer({ noServer: true, maxPayload: 2048 });

  // Transmit invalidations only. Each client refetches its own authorized view.
  function publish(event = { type: 'update' }, audience = null) {
    for (const ws of hub.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (!authenticate(ws.request)) {
        ws.close(4001, 'Session ended');
        continue;
      }
      if (!audience || audience.includes(ws.userId)) ws.send(JSON.stringify(event));
    }
  }

  server.on('upgrade', (req, socket, head) => {
    const session = authenticate(req);
    if (!session || !sameOrigin(req) || req.url !== '/live') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    hub.handleUpgrade(req,socket,head,ws => {
      const id = session.userId;
      ws.userId = id;
      ws.request = req;
      ws.alive = true;
      ws.on('pong', () => { ws.alive = true; });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        if ([...hub.clients].some(other => other.userId === id)) return;
        store.online.delete(id);
        store.run('UPDATE users SET lastSeen=? WHERE id=?', now(),id);
        publish({ type: 'presence' }, viewers(id));
      });
      if (!store.online.has(id)) {
        store.online.add(id);
        publish({ type: 'presence' }, viewers(id));
      }
      ws.on('message', data => {
        if (!authenticate(req)) return ws.close(4001);
        if (Date.now() - (ws.lastTyping || 0) < 800) return;
        ws.lastTyping = Date.now();
        try {
          const { type, chatId } = JSON.parse(data);
          if (type !== 'typing') return;
          const chat = store.chat(id,chatId);
          if (chat.peer && !store.canWrite(id,chat.peer)) return;
          const recipients = chat.memberIds.filter(other => other !== id && store.person(other,id).online);
          publish({ type, chatId, userId: id }, recipients);
        } catch { /* Invalid events never reach other members. */ }
      });
    });
  });
  function viewers(id) {
    return [...store.online].filter(other => store.person(other,id).online !== undefined);
  }
  const timer = setInterval(() => {
    for (const ws of hub.clients) {
      if (!ws.alive || !authenticate(ws.request)) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, 30000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return publish;
}
