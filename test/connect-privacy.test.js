/** Privacy Center tests: synthetic in-memory accounts and loopback sessions only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { Store } from '../src/store.js';
import { createApp } from '../src/server.js';
import { digest } from '../src/auth.js';
import { handle } from '../src/connect-privacy.js';

const ALL = { visibility: 'all', activity: 'all', messages: 'all' };
const CONTACTS = { visibility: 'contacts', activity: 'contacts', messages: 'contacts' };
const STRICT = { visibility: 'none', activity: 'none', messages: 'none' };

function setup(t, cleanup = true) {
  const db = new Store(':memory:');
  db.load();
  if (cleanup) t.after(() => db.sql.close());
  const users = ['alice', 'bob', 'charlie'].map((name, i) => {
    const id = randomUUID();
    db.run(`INSERT INTO users(id,username,displayName,passwordHash,role,createdAt,profile,otpSecret,recoveryHash)
      VALUES(?,?,?,?,?,?,?,?,?)`, id, name, i === 1 ? '<b>Bob</b>' : name, 'synthetic-password-hash-' + name,
      'user', new Date().toISOString(), JSON.stringify({ ...ALL, bio: 'private-bio-' + name }),
      i === 0 ? 'synthetic-otp-secret' : null, i === 0 ? 'synthetic-recovery-hash' : null);
    return id;
  });
  const session = (userId, token, expired = false) => {
    const id = randomUUID();
    db.run('INSERT INTO sessions VALUES(?,?,?,?,?,?)', id, userId, digest(token), 'raw-agent-' + token,
      new Date().toISOString(), Date.now() + (expired ? -1000 : 3600_000));
    return { id, userId, token };
  };
  const [a, b, c] = users;
  const first = session(a, 'synthetic-device-A');
  const second = session(a, 'synthetic-device-B');
  const old = session(a, 'synthetic-expired', true);
  const foreign = session(b, 'synthetic-foreign-device');
  const call = (method, parts, body = {}, active = first, userId = active.userId, query = new URLSearchParams()) =>
    handle(db, userId, method, parts, query, body, active);
  return { db, a, b, c, first, second, old, foreign, session, call };
}

test('personal snapshot exposes no secret fields or incoming block list', t => {
  const { db, a, b, c, first, second, old, foreign, call } = setup(t);
  db.run('INSERT INTO blocks VALUES(?,?)', a, b);
  db.run('INSERT INTO blocks VALUES(?,?)', c, a);
  const result = call('GET', []);
  assert.deepEqual(result.audience, [a]);
  assert.deepEqual(result.data.settings, ALL);
  assert.equal(result.data.twoFactor, true);
  assert.equal(result.data.sessionCount, 2);
  assert.deepEqual(new Set(result.data.sessions.map(s => s.id)), new Set([first.id, second.id]));
  assert.equal(result.data.sessions[0].current, true);
  assert.deepEqual(result.data.blocked, [{ id: b, displayName: '<b>Bob</b>' }]);
  assert.equal(result.data.blockedCount, 1);
  const serialized = JSON.stringify(result);
  for (const absent of ['synthetic-password-hash', 'synthetic-otp-secret', 'synthetic-recovery-hash', 'synthetic-device-A',
      'raw-agent', 'passwordHash', 'otpSecret', 'recoveryHash', 'digest', 'private-bio', foreign.id, old.id, c]) {
    assert.ok(!serialized.includes(absent), absent);
  }
  assert.equal(result.data.security.endToEndEncryption, false);
});

test('direct calls cannot choose another account or expired/missing session', t => {
  const { a, b, first, old, call } = setup(t);
  assert.throws(() => call('GET', [], {}, first, b), e => e.status === 401);
  assert.throws(() => call('GET', [], {}, old, a), e => e.status === 401);
  assert.throws(() => call('GET', [], {}, { userId: a, id: randomUUID() }, a), e => e.status === 401);
  assert.throws(() => call('GET', [], {}, first, a, new URLSearchParams({userId:b})), e => e.status === 400);
});

test('presets only change exact own privacy fields, and actual rules apply', t => {
  const { db, a, b, c, call } = setup(t);
  const contact = db.requestContact(b, a);
  db.respondContact(a, contact.id, 'accepted');
  let result = call('POST', ['presets'], { preset: 'contacts', expected: ALL, confirm: true });
  assert.equal(result.data.changed, true);
  assert.deepEqual(result.data.settings, CONTACTS);
  assert.deepEqual(result.audience, [a]);
  assert.equal(db.person(b,a).visible, true);
  assert.equal(db.person(c,a).visible, false);
  assert.equal(!!db.canWrite(b,a), true);
  assert.equal(!!db.canWrite(c,a), false);
  result = call('POST', ['presets'], { preset: 'strict', expected: CONTACTS, confirm: true });
  assert.deepEqual(result.data.settings, STRICT);
  assert.equal(db.person(b,a).visible, false);
  assert.equal(!!db.canWrite(b,a), false);
  assert.deepEqual(call('GET', [], {}, {userId:b,id:db.get('SELECT id FROM sessions WHERE userId=?',b).id}).data.settings, ALL);
  const row = db.get('SELECT profile,otpSecret,displayName FROM users WHERE id=?',a);
  assert.equal(JSON.parse(row.profile).bio, 'private-bio-alice');
  assert.equal(row.otpSecret, 'synthetic-otp-secret');
  assert.equal(row.displayName, 'alice');
});

test('two devices use compare-and-confirm; stale preset denied and explicit restore works', t => {
  const { first, second, call } = setup(t);
  const previous = call('GET', [], {}, first).data.settings;
  call('POST', ['presets'], {preset:'contacts',expected:previous,confirm:true}, first);
  assert.deepEqual(call('GET', [], {}, second).data.settings, CONTACTS);
  assert.throws(() => call('POST',['presets'],{preset:'strict',expected:previous,confirm:true},second), e => e.status === 409);
  assert.deepEqual(call('GET', [], {}, first).data.settings, CONTACTS);
  const restore = call('POST',['restore'],{settings:previous,expected:CONTACTS,confirm:true}, second);
  assert.deepEqual(restore.data.settings, ALL);
  assert.deepEqual(call('GET', [], {}, first).data.settings, ALL);
});

test('confirmation and exact fields protect against extra fields and invalid modes', t => {
  const { call } = setup(t);
  for (const body of [
    {preset:'strict',expected:ALL,confirm:false},
    {preset:'strict',expected:ALL,confirm:true,displayName:'x'},
    {preset:'__proto__',expected:ALL,confirm:true},
    {preset:'contacts',expected:{...ALL,userId:'another'},confirm:true},
    {preset:'contacts',expected:{...ALL,messages:'unexpected'},confirm:true},
  ]) assert.throws(() => call('POST',['presets'],body), e => e.status === 400);
  assert.throws(() => call('POST',['restore'],{settings:{...ALL,password:'secret'},expected:ALL,confirm:true}), e => e.status === 400);
  assert.deepEqual(call('GET',[]).data.settings,ALL);
});

test('only an explicitly selected other active own session can be revoked', t => {
  const { db, a, first, second, old, foreign, call } = setup(t);
  const revoke = (target, confirm = true, bodyId = target) =>
    call('POST', ['sessions',target,'revoke'], {sessionId:bodyId,confirm});
  assert.throws(() => revoke(first.id), e => e.status === 403);
  assert.throws(() => revoke(foreign.id), e => e.status === 404);
  assert.throws(() => revoke(old.id), e => e.status === 404);
  assert.throws(() => revoke(second.id,false), e => e.status === 400);
  assert.throws(() => revoke(second.id,true,first.id), e => e.status === 400);
  assert.ok(db.session(second.token));
  const result = revoke(second.id);
  assert.deepEqual(result.audience, [a]);
  assert.equal(result.data.sessionCount, 1);
  assert.equal(db.session(second.token), undefined);
  assert.ok(db.session(first.token));
  assert.ok(db.session(foreign.token));
  assert.throws(() => call('GET', [], {}, second), e => e.status === 401);
});

test('bounded session view always includes current session', t => {
  const { a, session, first, call } = setup(t);
  for (let i=0; i<55; i++) session(a,'synthetic-extra-'+i);
  const result = call('GET', [], {}, first).data;
  assert.equal(result.sessionCount, 57);
  assert.equal(result.sessions.length, 50);
  assert.equal(result.sessionsMore, true);
  assert.equal(result.sessions[0].id, first.id);
});

test('integrated two-device HTTP and websocket invalidation on personal revoke', async t => {
  const { db, first, second, foreign } = setup(t, false);
  const server = createApp(db);
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await new Promise(resolve => server.close(resolve));
    db.sql.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (device, path = '', body) => {
    const response = await fetch(origin + '/api/connect/privacy' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + device.token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status:response.status, data:await response.json() };
  };
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/live', {
    headers: { Authorization:'Bearer ' + second.token },
  });
  sockets.push(ws);
  await once(ws,'open');
  assert.equal((await request(second)).status,200);
  const changed = await request(first,'/presets',{preset:'contacts',expected:ALL,confirm:true});
  assert.equal(changed.status,200);
  assert.deepEqual((await request(second)).data.settings,CONTACTS);
  const finished = once(ws,'close');
  const confirmed = await request(first,'/sessions/'+second.id+'/revoke',{sessionId:second.id,confirm:true});
  assert.equal(confirmed.status,200);
  assert.equal((await finished)[0],4001);
  assert.equal((await request(second)).status,401);
  assert.equal((await request(first)).status,200);
  assert.equal((await request(foreign)).status,200);
});
