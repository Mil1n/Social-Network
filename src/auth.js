import { argon2, randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Secret, TOTP } from 'otpauth';

export const now = () => new Date().toISOString();
export const day = 86_400_000;
export const sessionDays = 30;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const code = () => randomBytes(24).toString('base64url');

export function check(ok, message = 'Нет доступа', status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

export function required(value, max = 80) {
  const text = String(value || '').trim();
  check(text && text.length <= max, 'Введите от 1 до ' + max + ' символов');
  return text;
}

const derive = promisify(argon2);
async function passwordHash(password, salt = randomBytes(16)) {
  const hash = await derive('argon2id', {
    message: Buffer.from(password), nonce: salt, memory: 65536, passes: 3, parallelism: 1, tagLength: 32
  });
  return ['argon2id-v1', salt.toString('hex'), hash.toString('hex')].join('$');
}

async function verify(user, password) {
  check(typeof password === 'string' && password.length <= 512, 'Введите пароль');
  const stored = user?.passwordHash || '';
  const legacy = /^[a-f0-9]{64}$/.test(stored);
  const salt = stored.split('$')[1];
  const attempt = legacy ? digest(password) : await passwordHash(password, salt ? Buffer.from(salt,'hex') : undefined);
  check(stored.length === attempt.length && timingSafeEqual(Buffer.from(attempt), Buffer.from(stored)) &&
    !user.suspended, 'Неверное имя или пароль', 401);
  if (legacy) return passwordHash(password);
}

function counter(secret, token) {
  const otp = new TOTP({ secret: Secret.fromBase32(secret) });
  const timestamp = Date.now();
  const delta = otp.validate({ token: String(token || ''), timestamp, window: 1 });
  check(delta !== null, 'Неверный код подтверждения', 401);
  return Math.floor(timestamp / 30000) + delta;
}

export const auth = {
  inviteOnly() {
    return process.env.INVITE_ONLY === '1' || this.get("SELECT value FROM settings WHERE key='inviteOnly'")?.value === '1';
  },

  async register({ username, password, displayName, invite }) {
    username = String(username || '').trim().toLowerCase();
    check(/^[a-z0-9_]{3,24}$/.test(username), 'Логин от 3 до 24 символов, латиница, цифры и _');
    check(typeof password === 'string' && password.length >= 8 && password.length <= 512, 'Пароль от 8 до 512 символов');
    const hash = await passwordHash(password);
    return this.transaction(() => {
      const first = !this.get('SELECT 1 FROM users LIMIT 1');
      if (!first && (this.inviteOnly() || invite)) this.consumeInvite(invite, 'register');
      check(!this.get('SELECT id FROM users WHERE username=?', username), 'Логин уже занят');
      const id = randomUUID();
      this.run(`INSERT INTO users(id,username,displayName,passwordHash,role,createdAt)
        VALUES(?,?,?,?,?,?)`, id, username, String(displayName || '').trim().slice(0,60) || username,
        hash, first ? 'admin' : 'user', now());
      this.audit(id, 'Регистрация');
      return this.person(id, id);
    });
  },

  async login({ username, password, otp }, agent = '') {
    const name = String(username || '').trim().toLowerCase();
    const previous = this.get('SELECT * FROM users WHERE username=?', name);
    const upgraded = await verify(previous, password);
    const user = this.get('SELECT * FROM users WHERE id=?', previous.id);
    check(!user.suspended, 'Доступ приостановлен', 403);
    if (user.otpSecret) {
      check(otp, 'Введите код 2FA', 401);
      if (user.recoveryHash && digest(String(otp)) === user.recoveryHash) {
        this.run('UPDATE users SET otpSecret=NULL, recoveryHash=NULL, otpCounter=NULL WHERE id=?', user.id);
        this.run('DELETE FROM sessions WHERE userId=?', user.id);
        this.audit(user.id, 'Восстановление доступа по резервному коду');
      } else {
        const step = counter(user.otpSecret, otp);
        check(step > (user.otpCounter || 0), 'Используйте следующий код 2FA', 401);
        this.run('UPDATE users SET otpCounter=? WHERE id=?', step, user.id);
      }
    }
    if (upgraded) this.run('UPDATE users SET passwordHash=? WHERE id=?', upgraded, user.id);
    const token = code();
    this.run('INSERT INTO sessions VALUES(?,?,?,?,?,?)', randomUUID(), user.id, digest(token),
      agent.slice(0,160), now(), Date.now() + sessionDays * day);
    return { token, user: this.person(user.id, user.id) };
  },

  session(token) {
    if (!token || typeof token !== 'string') return;
    return this.get(`SELECT s.id,s.userId,u.role FROM sessions s JOIN users u ON u.id=s.userId
      WHERE s.digest=? AND s.expiresAt>? AND u.suspended=0`, digest(token), Date.now());
  },

  userByToken(token) {
    const id = this.session(token)?.userId;
    if (id) return this.person(id,id);
  },

  sessions({ userId, id }) {
    return this.all(`SELECT id,agent,createdAt,expiresAt,id=? AS current FROM sessions
      WHERE userId=? AND expiresAt>? ORDER BY createdAt DESC`, id, userId, Date.now());
  },

  logout(token) {
    this.run('DELETE FROM sessions WHERE digest=?', digest(token));
    return { ok: true };
  },

  revoke(userId, id) {
    this.run('DELETE FROM sessions WHERE userId=? AND id=?', userId, id);
    return { ok: true };
  },

  async twoFactor({ userId, id }, { action, password, otp }) {
    const user = this.get('SELECT * FROM users WHERE id=?', userId);
    await verify(user, password);
    check(this.get('SELECT id FROM sessions WHERE id=? AND userId=? AND expiresAt>?', id, userId, Date.now()),
      'Сеанс завершён', 401);
    const enabled = this.get('SELECT otpSecret FROM users WHERE id=?', userId).otpSecret;
    check(enabled === user.otpSecret, 'Настройки изменились, откройте их ещё раз');
    if (action === 'setup' && !enabled) {
      const secret = new Secret({ size: 20 }).base32;
      this.pendingOtp.set(id, { secret, until: Date.now() + 600000 });
      return { secret };
    }
    let recovery;
    if (action === 'enable' && !enabled) {
      const pending = this.pendingOtp.get(id);
      check(pending?.until > Date.now(), 'Начните настройку заново');
      const step = counter(pending.secret, otp);
      recovery = randomBytes(12).toString('hex');
      this.run('UPDATE users SET otpSecret=?, otpCounter=?, recoveryHash=? WHERE id=?',
        pending.secret, step, digest(recovery), userId);
    } else {
      check(action === 'disable' && enabled, 'Некорректное действие');
      const step = counter(enabled, otp);
      check(step > (user.otpCounter || 0), 'Используйте следующий код 2FA');
      this.run('UPDATE users SET otpSecret=NULL,otpCounter=NULL,recoveryHash=NULL WHERE id=?', userId);
    }
    this.pendingOtp.delete(id);
    this.run('DELETE FROM sessions WHERE userId=? AND id<>?', userId, id);
    this.audit(userId, recovery ? 'Включена 2FA' : 'Отключена 2FA');
    return { ok: true, recovery };
  }
};
