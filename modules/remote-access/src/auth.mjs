import path from 'node:path';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { ensurePrivateDirectory, readPrivateJson, writePrivateJson } from './private-json.mjs';

const derive = promisify(scrypt);
const lifetime = 15 * 24 * 60 * 60 * 1000;
// 分享链接最长 15 天，从创建时算，不续期；有效分享数有上限，避免无限增长。
export const SHARE_MAX_MS = lifetime;
const maxShares = 200;
const shareToken = /^[A-Za-z0-9_-]{43}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

function checkState(value) {
  if (!value || value.version !== 1 || !value.sessions || Array.isArray(value.sessions) || typeof value.sessions !== 'object') throw new Error('认证状态文件格式错误');
  if (value.password !== null && (!/^[a-f0-9]{32}$/.test(value.password?.salt) || !/^[a-f0-9]{128}$/.test(value.password?.hash))) throw new Error('密码校验状态损坏');
  for (const [id, entry] of Object.entries(value.sessions)) {
    if (!/^[a-f0-9]{64}$/.test(id) || !Number.isSafeInteger(entry?.expiresAt)) throw new Error('登录状态损坏');
  }
  for (const kind of ['shares', 'pages']) {
    if (value[kind] !== undefined && (!value[kind] || Array.isArray(value[kind]) || typeof value[kind] !== 'object')) throw new Error('分享状态损坏');
    for (const [id, entry] of Object.entries(value[kind] || {})) {
      if (!/^[a-f0-9]{16}$/.test(id) || !shareToken.test(entry?.token) || !Number.isSafeInteger(entry?.expiresAt) || !['ro', 'rw'].includes(entry?.mode) || !entry?.scope || typeof entry.scope !== 'object') throw new Error('分享状态损坏');
    }
  }
  return value;
}

/** 密码及登录状态在 Mac 单进程内串行更新，读取不反复落盘。 */
export async function createAuthStore({ stateDir, now = Date.now }) {
  await ensurePrivateDirectory(stateDir);
  const file = path.join(stateDir, 'auth.json');
  let state = checkState(await readPrivateJson(file) ?? { version: 1, password: null, sessions: {} });
  let queue = Promise.resolve(), pending = 0, attempts = [];
  const events = new EventEmitter();

  async function persist(next) {
    await writePrivateJson(file, next);
    state = next;
  }

  function serialize(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }

  async function verifyIn(kind, token) {
    await queue;
    if (typeof token !== 'string' || !shareToken.test(token)) return null;
    for (const [id, entry] of Object.entries(state[kind] || {})) {
      if (entry.token.length === token.length && timingSafeEqual(Buffer.from(entry.token), Buffer.from(token)))
        return entry.expiresAt > now() ? { id: `share:${id}`, expiresAt: entry.expiresAt, share: { id, mode: entry.mode, scope: entry.scope, expiresAt: entry.expiresAt } } : null;
    }
    return null;
  }

  return {
    events,
    configured: () => state.password !== null,
    /** 密码变更在持久化成功后撤销旧会话，不向调用方返回校验值。 */
    async setPassword(password) {
      if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 1024) throw new Error('密码长度须为 12 个字符以上，且不超过 1024 字节');
      return serialize(async () => {
        const salt = randomBytes(16).toString('hex');
        const hash = (await derive(password, salt, 64)).toString('hex');
        // 改密码是一次全面重置：登录和分享链接一起失效。
        await persist({ version: 1, password: { salt, hash }, sessions: {}, shares: {}, pages: {} });
        events.emit('revoke', null);
      });
    },
    /** 校验有全局预算和并发上限，避免公网请求占满密码计算队列。 */
    async login(password) {
      attempts = attempts.filter(at => at > now() - 60000);
      if (attempts.length >= 20 || pending >= 4) {
        const error = new Error('登录尝试过于频繁，请稍后再试'); error.status = 429; throw error;
      }
      attempts.push(now()); pending++;
      try {
        return await serialize(async () => {
          if (!state.password || typeof password !== 'string' || Buffer.byteLength(password) > 1024) return null;
          const candidate = await derive(password, state.password.salt, 64);
          if (!timingSafeEqual(candidate, Buffer.from(state.password.hash, 'hex'))) return null;
          const token = randomBytes(32).toString('base64url'), expiresAt = now() + lifetime;
          const sessions = Object.fromEntries(Object.entries(state.sessions).filter(([, entry]) => entry.expiresAt > now()));
          if (Object.keys(sessions).length >= 100) {
            const error = new Error('有效登录过多，请先退出不用的设备'); error.status = 429; throw error;
          }
          sessions[digest(token)] = { expiresAt };
          await persist({ ...state, sessions });
          return { token, expiresAt };
        });
      } finally { pending--; }
    },
    /** 固定过期时间，只读验证不会滑动续期或产生磁盘写入。 */
    async verify(token) {
      await queue;
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const id = digest(token), entry = state.sessions[id];
      return entry && entry.expiresAt > now() ? { id, expiresAt: entry.expiresAt } : null;
    },
    /** 分享会话：链接本身就是凭据（不需要密码），带范围、权限和固定到期时间；网关以 share:<编号> 跟踪它的连接。 */
    verifyShare: token => verifyIn('shares', token),
    /** 单页分享单独存放：它的令牌只能打开那一页，换成 Cookie 或换回旧版网关都不算登录。 */
    verifyPage: token => verifyIn('pages', token),
    /** 有效的分享（已过期的不列出），令牌一并返回，方便随时再复制链接。 */
    listShares() {
      return Object.entries(state.shares || {}).filter(([, entry]) => entry.expiresAt > now())
        .map(([id, entry]) => ({ id, token: entry.token, mode: entry.mode, scope: entry.scope, createdAt: entry.createdAt, expiresAt: entry.expiresAt }))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    async createShare({ scope, mode, ttlMs }) {
      if (!['ro', 'rw'].includes(mode) || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > SHARE_MAX_MS) throw Object.assign(new Error('分享参数无效'), { status: 400 });
      if (!scope || typeof scope !== 'object' || Array.isArray(scope) || JSON.stringify(scope).length > 2048) throw Object.assign(new Error('分享范围无效'), { status: 400 });
      return serialize(async () => {
        const kind = scope.kind === 'page' ? 'pages' : 'shares';
        const shares = Object.fromEntries(Object.entries(state[kind] || {}).filter(([, entry]) => entry.expiresAt > now()));
        if (Object.keys(shares).length >= maxShares) throw Object.assign(new Error('有效分享过多，请先让不用的链接失效'), { status: 429 });
        const id = randomBytes(8).toString('hex'), token = randomBytes(32).toString('base64url'), createdAt = now();
        shares[id] = { token, mode, scope, createdAt, expiresAt: createdAt + ttlMs };
        await persist({ ...state, [kind]: shares });
        return { id, token, mode, scope, createdAt, expiresAt: createdAt + ttlMs };
      });
    },
    /** 让链接立即失效，并通知网关断开用这个链接打开的页面。 */
    async revokeShare(id) {
      if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id)) return false;
      return serialize(async () => {
        const kind = ['shares', 'pages'].find(name => state[name]?.[id]);
        if (!kind) return false;
        const shares = { ...state[kind] }; delete shares[id];
        await persist({ ...state, [kind]: shares });
        events.emit('revoke', `share:${id}`);
        return true;
      });
    },
    /** 注销只处理当前凭证，通知网关关闭相关长连接。 */
    async logout(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
      return serialize(async () => {
        const id = digest(token);
        if (!state.sessions[id]) return;
        const sessions = { ...state.sessions }; delete sessions[id];
        await persist({ ...state, sessions });
        events.emit('revoke', id);
      });
    },
  };
}
