import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readJson, json } from './http-utils.mjs';

const loginHtml = readFileSync(new URL('../public/login.html', import.meta.url));
const loginScript = readFileSync(new URL('../public/login.js', import.meta.url));
const cookieName = '__Host-wb-access';
// 分享链接换来的 Cookie 单独命名：主人自己的登录 Cookie 优先，打开分享链接不会顶掉主人的登录。
const shareCookieName = '__Host-wb-share';
const shareScopeKeys = ['projectId', 'conversationId', 'nodeId', 'runtime', 'sessionId', 'entryId', 'title'];
const cookieFlags = 'Path=/; HttpOnly; Secure; SameSite=Lax';
const hopHeaders = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function copyHeaders(headers) {
  const excluded = new Set([...hopHeaders, ...String(headers.connection || '').toLowerCase().split(',').map(s => s.trim())]);
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !excluded.has(key)));
}

function cookie(req, name = cookieName) {
  const values = String(req.headers.cookie || '').split(';').map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  return values.length === 1 ? values[0].slice(name.length + 1) : '';
}

/** 对路径只接受单层规范编码；阻止网关和 Home 对同一路径解释不同。 */
function route(req) {
  if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw Object.assign(new Error('路径无效'), { status: 400 });
  const url = new URL(req.url, 'http://gateway.invalid');
  const decoded = decodeURIComponent(url.pathname);
  if (/[\\%\x00-\x1f\x7f]/.test(decoded) || decoded.startsWith('//')) throw Object.assign(new Error('路径编码无效'), { status: 400 });
  const canonical = new URL(decoded.split('/').map(encodeURIComponent).join('/'), 'http://gateway.invalid').pathname;
  return { pathname: decodeURIComponent(canonical), upstreamPath: canonical + url.search };
}

function workerOnly(pathname) {
  return ['/worker', '/api/agent', '/api/worker', '/api/settings/remote-access'].some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function loginPage(res, status) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(loginHtml);
}

/** 分享失效或主人电脑离线时给访客看的一句话，不暴露内部信息。 */
function notice(res, status, title, detail) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><div style="font:15px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;text-align:center;padding:72px 20px;color:#68736d"><strong style="display:block;color:#17201b;font-size:17px;margin-bottom:6px">${title}</strong>${detail}</div>`);
}
const shareEnded = res => notice(res, 410, '这个分享已过期或已被撤销', '请联系分享给你的人重新发一个链接。');
/** 分享页的唯一地址：网关据此把访客固定在这一个群聊或会话上，页面只按这个地址进入分享模式。 */
function shareLocation(share) {
  const params = new URLSearchParams({ share: share.scope.kind === 'native' ? 'native' : 'group', mode: share.mode });
  for (const key of shareScopeKeys) if (typeof share.scope[key] === 'string' && share.scope[key]) params.set(key, share.scope[key]);
  return `/?${params}`;
}

/** 公网只进入该监听器；本机设置在另一个从不转发的监听器中。 */
export function createGateway({ config, auth, readHomeToken }) {
  const active = new Map();
  function revoke(id) {
    for (const [key, connections] of active) if (id === null || key === id) for (const close of [...connections]) close();
  }
  auth.events.on('revoke', revoke);

  /** 把已经核对过身份的请求转给 Home：换上 Home 的凭证，去掉浏览器带来的身份信息；登录或分享失效时断开。 */
  async function forward(req, res, { home, session, guest = false, page = false, api = false, upstreamPath }) {
    let upstream, deadline, finished = false;
    const connections = active.get(session.id) || new Set();
    const close = () => {
      finished = true; upstream?.destroy();
      if (!res.headersSent) json(res, 401, { error: '登录已失效，请重新登录' });
      else if (String(res.getHeader('content-type')).includes('text/event-stream')) res.end();
      else res.destroy();
    };
    connections.add(close); active.set(session.id, connections);
    const expiry = setTimeout(close, Math.max(0, session.expiresAt - Date.now())); expiry.unref();
    function cleanup() {
      finished = true; clearTimeout(expiry); clearTimeout(deadline);
      connections.delete(close); if (!connections.size) active.delete(session.id);
      upstream?.destroy();
    }
    res.once('close', cleanup);
    req.once('aborted', close);
    let homeToken;
    try { homeToken = await readHomeToken(); }
    catch { return json(res, 503, { error: 'Mac 尚未配置 Home 访问凭证' }); }
    if (finished || res.destroyed) return;
    if (typeof homeToken !== 'string' || !homeToken.trim() || /[\r\n]/.test(homeToken)) return json(res, 503, { error: 'Home 访问凭证不可用' });

    const headers = copyHeaders(req.headers);
    for (const key of Object.keys(headers)) if (key === 'cookie' || key === 'authorization' || key === 'forwarded' || key.startsWith('x-forwarded-') || key === 'x-real-ip' || key === 'x-workbench-guest') delete headers[key];
    headers.host = home.host;
    headers.authorization = `Bearer ${homeToken.trim()}`;
    if (req.headers.origin && !page) headers.origin = home.origin;
    // 请求体要么按原来的边界转发，要么不转发：没有边界的内容会被 Home 当成下一条请求，等于绕过这里的全部检查。
    // 边界只看解析后的请求，不受 Connection 里点名的字段影响。
    const readOnly = ['GET', 'HEAD'].includes(req.method);
    delete headers['content-length']; delete headers['transfer-encoding'];
    if (!readOnly && req.headers['transfer-encoding']) headers['transfer-encoding'] = 'chunked';
    else if (!readOnly) headers['content-length'] = req.headers['content-length'] || '0';
    // Home keeps share-link guests away from the assistant, which holds the highest rights on every device.
    if (guest) headers['x-workbench-guest'] = '1';
    if (page) for (const key of Object.keys(headers)) if (key === 'origin' || key === 'referer' || key.startsWith('sec-')) delete headers[key];
    upstream = http.request({ protocol: home.protocol, hostname: home.hostname.replace(/^\[|\]$/g, ''), port: home.port || 80, method: req.method, path: upstreamPath, headers }, response => {
      clearTimeout(deadline);
      if (finished) { response.destroy(); return; }
      const responseHeaders = copyHeaders(response.headers);
      delete responseHeaders['set-cookie'];
      if (api) responseHeaders['cache-control'] = 'no-store';
      responseHeaders['x-content-type-options'] = 'nosniff';
      responseHeaders['referrer-policy'] = 'no-referrer';
      for (const [name, value] of Object.entries(responseHeaders)) if (value !== undefined) res.setHeader(name, value);
      res.writeHead(response.statusCode || 502);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    // 上传结束后才计算响应等待预算，不能用总时长限制误伤大文件上传。
    upstream.once('finish', () => { deadline = setTimeout(() => upstream.destroy(), 120000); deadline.unref(); });
    upstream.on('error', () => {
      if (finished || res.destroyed) return;
      if (res.headersSent) res.destroy();
      else if (req.method === 'GET' && String(req.headers.accept).includes('text/html')) notice(res, 502, '主人的电脑暂时离线', '恢复连接后刷新页面即可继续。');
      else json(res, 502, { error: 'Mac Home 暂时无法访问，请稍后刷新；本次写请求不会自动重发' });
    });
    if (readOnly) { req.resume(); upstream.end(); } else req.pipe(upstream);
  }

  const server = http.createServer(async (req, res) => {
    try {
      // Node 只保留前 1000 个请求头，超出的会被悄悄丢掉，访客标记和内容长度都可能因此丢失；正常浏览器只有几十个。
      if (req.rawHeaders.length > 400) { res.shouldKeepAlive = false; return json(res, 431, { error: '请求头过多' }); }
      const publicOrigin = new URL(config.publicOrigin), home = new URL(config.homeUrl);
      // 别的网站上点开的链接是跨站的顶层导航（GET），要放行，分享链接正是这样被打开的；跨站的其他读取和所有写请求仍拒绝。
      const navigation = ['GET', 'HEAD'].includes(req.method) && req.headers['sec-fetch-mode'] === 'navigate';
      const refuse = () => json(res, 403, { error: '访问来源不匹配' });
      if (req.headers.host !== publicOrigin.host) return refuse();
      // 单页分享：链接里的令牌就是凭据，页面和它引用的文件都在这个地址下读取，不种 Cookie，也不借用主人的登录。
      // 页面在沙箱里没有自己的来源，它的读取请求一律算跨站，所以要在来源检查之前处理。
      const pageLink = ['GET', 'HEAD'].includes(req.method) && route(req).pathname.match(/^\/s\/([A-Za-z0-9_-]{43})(?:\/(.*))?$/);
      if (pageLink) {
        const [, token, file] = pageLink, shared = await auth.verifyPage(token);
        if (shared && file) return await forward(req, res, { home, session: shared, guest: true, page: true, upstreamPath: `/api/page-links/${encodeURIComponent(shared.share.scope.page)}/${file.split('/').map(encodeURIComponent).join('/')}` });
        if (shared) { res.writeHead(302, { location: `/s/${token}/${encodeURIComponent(shared.share.scope.file)}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); return res.end(); }
        if (file !== undefined) return shareEnded(res);
      }
      if ((req.headers.origin && req.headers.origin !== publicOrigin.origin) || (req.headers['sec-fetch-site'] === 'cross-site' && !navigation)) return refuse();
      if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return json(res, 405, { error: '请求方式不支持' });
      if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== publicOrigin.origin) return json(res, 403, { error: '写请求必须来自本站' });
      const { pathname, upstreamPath } = route(req);
      if (workerOnly(pathname)) return json(res, 403, { error: '该接口不向浏览器开放' });

      if (pathname === '/_access/login.js' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return res.end(loginScript);
      }
      if (['/_access', '/_access/', '/_access/login'].includes(pathname) && req.method === 'GET') return loginPage(res, 200);
      if (pathname === '/_access/login' && req.method === 'POST') {
        const body = await readJson(req);
        const login = await auth.login(body.password);
        if (!login) return json(res, 401, { error: auth.configured() ? '密码不正确' : '请先在 Mac 上设置访问密码' });
        return json(res, 200, { ok: true, expiresAt: login.expiresAt }, { 'set-cookie': `${cookieName}=${login.token}; Max-Age=1296000; ${cookieFlags}` });
      }

      // 分享链接：链接本身就是凭据，换成分享 Cookie 后跳到只显示这一个群聊或会话的页面。
      const link = pathname.match(/^\/s\/([A-Za-z0-9_-]{43})$/);
      if (link && ['GET', 'HEAD'].includes(req.method)) {
        const shared = await auth.verifyShare(link[1]);
        if (!shared) return shareEnded(res);
        // 主人自己点开分享链接时仍是主人：不种分享 Cookie，直接回到普通页面（预览分享效果请用无痕窗口）。
        if (await auth.verify(cookie(req))) { res.writeHead(302, { location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); return res.end(); }
        const maxAge = Math.max(1, Math.floor((shared.expiresAt - Date.now()) / 1000));
        res.writeHead(302, { location: shareLocation(shared.share), 'set-cookie': `${shareCookieName}=${link[1]}; Max-Age=${maxAge}; ${cookieFlags}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
        return res.end();
      }

      const token = cookie(req);
      const owner = await auth.verify(token);
      const shareToken = owner ? '' : cookie(req, shareCookieName);
      const shared = shareToken ? await auth.verifyShare(shareToken) : null;
      const session = owner || shared;
      if (!session) {
        if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || String(req.headers.accept).includes('text/html'))) return shareToken ? shareEnded(res) : loginPage(res, 401);
        return json(res, 401, { error: shareToken ? '这个分享已过期或已被撤销' : '登录已失效，请刷新页面重新登录' });
      }
      if (pathname === '/_access/session' && req.method === 'GET') return json(res, 200, { loggedIn: true, expiresAt: session.expiresAt, ...(shared ? { share: shared.share } : {}) });
      if (shared && pathname === '/_access/logout' && req.method === 'POST') return json(res, 200, { ok: true }, { 'set-cookie': `${shareCookieName}=; Max-Age=0; ${cookieFlags}` });
      // 打开页面时校正地址：访客总是落在自己那条分享的地址上（书签、主屏图标打开的 / 也一样），主人则不进入分享模式。
      if (req.method === 'GET' && pathname === '/' && String(req.headers.accept).includes('text/html')) {
        const query = new URL(req.url, 'http://gateway.invalid').search, wanted = shared ? shareLocation(shared.share) : null;
        // 两边都按查询参数规范化后再比，编码写法不同不会造成反复跳转。
        if (wanted && new URLSearchParams(query).toString() !== new URLSearchParams(wanted.slice(2)).toString()) { res.writeHead(302, { location: wanted, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); return res.end(); }
        if (!shared && new URLSearchParams(query).has('share')) { res.writeHead(302, { location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); return res.end(); }
      }
      // 分享链接只归主人管：访客页面不显示分享 tab，这里也不放行，访客既看不到别的链接，也不能再生成新链接。
      if (shared && (pathname === '/api/shares' || pathname.startsWith('/api/shares/'))) return json(res, 403, { error: '访客不能管理分享链接' });
      // Phone notifications are the owner's: a guest neither reads their settings or phone token nor counts as watching a chat.
      if (shared && (pathname === '/api/notifications' || pathname.startsWith('/api/notifications/'))) return json(res, 403, { error: '访客不能使用通知设置' });
      // The AI overview names every session on every device, far beyond the one chat a link shares.
      if (shared && pathname === '/api/ai-overview') return json(res, 403, { error: '访客不能查看 AI 总览' });
      // The order of the owner's lists names every group chat and session.
      if (shared && pathname === '/api/list-orders') return json(res, 403, { error: '访客不能调整列表顺序' });
      // 只读分享只放行读取；页面另外藏起输入框，这里保证真的发不出去。
      if (shared?.share.mode === 'ro' && !['GET', 'HEAD'].includes(req.method)) return json(res, 403, { error: '这个分享是只读的' });
      if (pathname === '/_access/logout' && req.method === 'POST') {
        await auth.logout(token);
        return json(res, 200, { ok: true }, { 'set-cookie': `${cookieName}=; Max-Age=0; ${cookieFlags}` });
      }
      if (pathname === '/_access' || pathname.startsWith('/_access/')) return json(res, 404, { error: '访问入口不存在' });

      return await forward(req, res, { home, session, guest: Boolean(shared), upstreamPath, api: pathname.startsWith('/api/') || pathname.startsWith('/media/') });
    } catch (error) {
      const status = [400, 413, 429].includes(error.status) ? error.status : error instanceof URIError ? 400 : 500;
      if (status === 413) res.shouldKeepAlive = false;
      json(res, status, { error: status === 429 ? '登录尝试过于频繁，请稍后再试' : status === 400 ? '请求格式错误' : status === 413 ? '请求内容过大' : '访问服务暂时无法处理请求' }, status === 429 ? { 'retry-after': '60' } : {});
    }
  });
  server.requestTimeout = 0;
  server.on('upgrade', (req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
  server.once('close', () => { auth.events.off('revoke', revoke); revoke(null); });
  return server;
}
