/** Personal Privacy Center. Existing account settings/session methods only. */
import { check } from './auth.js';

const FIELDS = Object.freeze(['visibility', 'activity', 'messages']);
const MODES = new Set(['all', 'contacts', 'none']);
const PRESETS = Object.freeze({
  contacts: Object.freeze({ visibility: 'contacts', activity: 'contacts', messages: 'contacts' }),
  strict: Object.freeze({ visibility: 'none', activity: 'none', messages: 'none' }),
});
const MAX_SESSIONS = 50;
const MAX_BLOCKS = 100;
const SESSION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

/** The original account tables suffice; no migrations or automatic changes. */
export function init(db) {}

function exactObject(value, fields) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function validateSettings(value) {
  check(exactObject(value, FIELDS) && FIELDS.every(key => MODES.has(value[key])),
    'Укажите только допустимые настройки приватности', 400);
  return Object.fromEntries(FIELDS.map(key => [key, value[key]]));
}

function sameSettings(a, b) {
  return FIELDS.every(key => a[key] === b[key]);
}

function authenticateOwn(db, userId, session) {
  check(typeof userId === 'string' && userId && session?.userId === userId && typeof session.id === 'string',
    'Требуется вход', 401);
  // Bind even direct callers to an active session of this account.
  check(db.get(`SELECT 1 FROM sessions s JOIN users u ON u.id=s.userId
    WHERE s.id=? AND s.userId=? AND s.expiresAt>? AND u.suspended=0`, session.id, userId, Date.now()),
    'Сеанс завершён', 401);
}

function ownProfile(db, userId) {
  // Select only the three privacy fields and a boolean expression for 2FA;
  // never select or return passwordHash, OTP/recovery values, or other profile data.
  const row = db.get(`SELECT json_valid(profile) AS valid,
    CASE WHEN json_valid(profile) THEN json_extract(profile,'$.visibility') END AS visibility,
    CASE WHEN json_valid(profile) THEN json_extract(profile,'$.activity') END AS activity,
    CASE WHEN json_valid(profile) THEN json_extract(profile,'$.messages') END AS messages,
    CASE WHEN otpSecret IS NOT NULL AND length(otpSecret)>0 THEN 1 ELSE 0 END AS twoFactor
    FROM users WHERE id=? AND suspended=0`, userId);
  check(row, 'Требуется вход', 401);
  check(row.valid, 'Настройки повреждены', 409);
  const settings = Object.fromEntries(FIELDS.map(key => [key, row[key] ?? 'all']));
  check(FIELDS.every(key => MODES.has(settings[key])), 'Настройки повреждены', 409);
  return { settings, twoFactor: !!row.twoFactor };
}

function snapshot(db, userId, session) {
  const profile = ownProfile(db, userId);
  const allSessions = db.sessions(session);
  // Preserve the current device in the bounded list, regardless of creation order.
  const current = allSessions.filter(item => item.id === session.id);
  const others = allSessions.filter(item => item.id !== session.id);
  const sessions = [...current, ...others].slice(0, MAX_SESSIONS).map(item => ({
    id: item.id,
    createdAt: item.createdAt,
    expiresAt: item.expiresAt,
    current: item.id === session.id,
  }));
  const blockCount = db.get('SELECT count(*) AS count FROM blocks WHERE userId=?', userId)?.count || 0;
  // The original privacy dialog displays basic names for outgoing blocks.
  const blocked = db.all(`SELECT b.targetId AS id,u.displayName FROM blocks b
    JOIN users u ON u.id=b.targetId WHERE b.userId=?
    ORDER BY u.displayName,b.targetId LIMIT ?`, userId, MAX_BLOCKS)
    .map(row => ({ id: row.id, displayName: String(row.displayName || '').slice(0, 60) }));
  return {
    ...profile,
    sessionCount: allSessions.length,
    sessions,
    sessionsMore: allSessions.length > MAX_SESSIONS,
    blockedCount: blockCount,
    blocked,
    blockedMore: blockCount > MAX_BLOCKS,
    // These are product limitations, not a certificate/device-security scan.
    security: { endToEndEncryption: false, backupsMayContainStoredContent: true },
  };
}

function applySettings(db, userId, session, expected, settings) {
  const previous = validateSettings(expected);
  const next = validateSettings(settings);
  const current = ownProfile(db, userId).settings;
  check(sameSettings(current, previous), 'Настройки уже изменились. Обновите список и повторите.', 409);
  const changed = !sameSettings(current, next);
  if (changed) db.updateProfile(userId, next);
  return {
    data: { ...snapshot(db, userId, session), changed },
    audience: [userId],
  };
}

/** Keep all mutations inside the caller's existing transaction and own-account audience. */
export function handle(db, userId, method, parts, query, body, session) {
  authenticateOwn(db, userId, session);
  const route = Array.isArray(parts) ? parts.filter(part => part !== '') : [];
  body = body ?? {};
  check(!query || !query.size, 'Лишние параметры', 400);

  if (method === 'GET' && route.length === 0) {
    return { data: snapshot(db, userId, session), audience: [userId] };
  }
  if (method === 'POST' && route.length === 1 && route[0] === 'presets') {
    check(exactObject(body, ['preset', 'expected', 'confirm']) && body.confirm === true &&
      typeof body.preset === 'string' && Object.hasOwn(PRESETS, body.preset),
    'Выберите допустимый режим и подтвердите изменение', 400);
    return applySettings(db, userId, session, body.expected, PRESETS[body.preset]);
  }
  if (method === 'POST' && route.length === 1 && route[0] === 'restore') {
    check(exactObject(body, ['settings', 'expected', 'confirm']) && body.confirm === true,
      'Подтвердите восстановление настроек', 400);
    return applySettings(db, userId, session, body.expected, body.settings);
  }
  if (method === 'POST' && route.length === 3 && route[0] === 'sessions' && route[2] === 'revoke') {
    const target = route[1];
    check(typeof target === 'string' && SESSION_ID.test(target) &&
      exactObject(body, ['sessionId', 'confirm']) && body.confirm === true && body.sessionId === target,
    'Подтвердите завершение выбранного сеанса', 400);
    check(target !== session.id, 'Текущий сеанс нельзя завершить здесь', 403);
    check(db.get('SELECT 1 FROM sessions WHERE id=? AND userId=? AND expiresAt>?', target, userId, Date.now()),
      'Сеанс не найден', 404);
    db.revoke(userId, target);
    check(!db.get('SELECT 1 FROM sessions WHERE id=? AND userId=?', target, userId),
      'Не удалось завершить сеанс', 409);
    return { data: { ...snapshot(db, userId, session), changed: true }, audience: [userId] };
  }
  check(false, 'Нет такого маршрута', 404);
}
