import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { secretMatches } from './request-context.mjs';

const assets = new Map([
  ['/admin', ['text/html', 'index.html']],
  ['/admin/', ['text/html', 'index.html']],
  ['/admin/assets/console.css', ['text/css', 'console.css']],
  ['/admin/assets/console.js', ['application/javascript', 'console.js']]
].map(([route, [type, filename]]) => [route, { type, body: readFileSync(new URL('./admin/' + filename, import.meta.url)) }]));
const hash = value => createHash('sha256').update(value).digest('hex');
const sessionLifetime = 60 * 60 * 1000;
const reject = (message, status) => Object.assign(new Error(message), { status });

export function registerAdmin(app, { adminToken, accessTokens, devices, serviceInfo, tokenAuthEnabled = true, legacyTokenEnabled, now = () => Date.now() }) {
  if (adminToken && adminToken.length < 32) throw Error('DEVRELAY_ADMIN_TOKEN must contain at least 32 characters.');
  const sessions = new Map();
  const attempts = new Map();
  const configured = Boolean(adminToken && (accessTokens || devices));
  const cookieName = 'devrelay_admin';
  const cookie = req => (req.get('cookie') ?? '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const session = req => {
    const value = cookie(req);
    if (!value || value.length > 100) return undefined;
    const key = hash(value);
    const record = sessions.get(key);
    if (record?.expiresAt > now()) return record;
    sessions.delete(key);
    return undefined;
  };
  const prune = () => {
    for (const [key, value] of sessions) if (value.expiresAt <= now()) sessions.delete(key);
    for (const [key, value] of attempts) if (value.until <= now()) attempts.delete(key);
  };
  const cookieHeader = (req, value, maxAge) => cookieName + '=' + value + '; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (req.secure ? '; Secure' : '');
  const route = (fn, { authenticated = true, mutation = false } = {}) => async (req, res) => {
    try {
      if (!configured) throw reject('管理功能未配置，请由服务器维护人员设置独立的管理员凭据。', 503);
      if (mutation) {
        const origin = req.get('origin');
        if (req.get('x-devrelay-console') !== '1' || !origin || origin !== new URL(req.protocol + '://' + req.get('host')).origin) throw reject('请求来源无效，请刷新管理页面。', 403);
      }
      if (authenticated && !session(req)) throw reject('登录已过期，请重新登录。', 401);
      await fn(req, res);
    } catch (error) {
      res.status(error.status ?? 500).json({ error: error.status ? error.message : '操作失败，请检查服务状态后重试。' });
    }
  };

  app.use('/admin', (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'", 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  app.get('/', (_req, res) => res.redirect('/admin'));
  for (const [url, asset] of assets) app.get(url, (_req, res) => res.type(asset.type).send(asset.body));
  app.get('/admin/api/session', (req, res) => {
    prune();
    const record = session(req);
    res.json({ configured, authenticated: Boolean(record), expiresAt: record ? new Date(record.expiresAt).toISOString() : null });
  });
  app.post('/admin/api/login', route((req, res) => {
    prune();
    const ip = req.socket.remoteAddress ?? 'unknown';
    const failure = attempts.get(ip);
    if (failure?.count >= 5 || (!failure && attempts.size >= 1000)) throw reject('尝试次数过多，请一分钟后重试。', 429);
    if (typeof req.body?.token !== 'string' || !secretMatches(adminToken, req.body.token)) {
      attempts.set(ip, { count: (failure?.count ?? 0) + 1, until: failure?.until ?? now() + 60_000 });
      throw reject('管理员凭据无效。', 401);
    }
    attempts.delete(ip);
    if (sessions.size >= 500) throw reject('当前登录会话过多，请稍后重试。', 429);
    const secret = randomBytes(32).toString('base64url');
    const expiresAt = now() + sessionLifetime;
    sessions.set(hash(secret), { expiresAt });
    res.set('Set-Cookie', cookieHeader(req, secret, sessionLifetime / 1000));
    res.json({ authenticated: true, expiresAt: new Date(expiresAt).toISOString() });
  }, { authenticated: false, mutation: true }));
  app.post('/admin/api/logout', route((req, res) => {
    const value = cookie(req);
    if (value) sessions.delete(hash(value));
    res.set('Set-Cookie', cookieHeader(req, '', 0));
    res.json({ authenticated: false });
  }, { mutation: true }));
  app.get('/admin/api/overview', route(async (_req, res) => {
    res.json({ service: serviceInfo, legacyTokenEnabled: tokenAuthEnabled && Boolean(legacyTokenEnabled), tokenAuthEnabled, tokens: accessTokens ? await accessTokens.list() : [], devices: devices ? await devices.list() : [], deviceAuthentication: Boolean(devices) });
  }));
  app.patch('/admin/api/devices/:id', route(async (req, res) => {
    if (!devices) throw reject('设备认证尚未配置。', 503);
    res.json({ device: await devices.update(req.params.id, req.body ?? {}) });
  }, { mutation: true }));
  app.post('/admin/api/tokens', route(async (req, res) => {
    if (!tokenAuthEnabled) throw reject('Token 兼容认证已关闭，请使用设备白名单。', 409);
    res.status(201).json(await accessTokens.create(req.body ?? {}));
  }, { mutation: true }));
  app.patch('/admin/api/tokens/:id', route(async (req, res) => {
    res.json({ token: await accessTokens.update(req.params.id, req.body ?? {}) });
  }, { mutation: true }));
  app.delete('/admin/api/tokens/:id', route(async (req, res) => {
    res.json({ token: await accessTokens.revoke(req.params.id) });
  }, { mutation: true }));
}
