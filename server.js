const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('./src/database');
const { resetDelivery } = require('./src/mail');
const { handleAuth, sessionUser, revokeSessions, digest } = require('./src/auth');
const { handleCommunity } = require('./src/community');
const { visibleComment } = require('./src/community/comments');
const { visibleReview } = require('./src/community/reviews');
const { blogReview } = require('./src/community/blog-review');
const { transaction, fail } = require('./src/community/common');
const { serveStatic, readBody, checkOrigin, send, rateLimiter } = require('./src/http');
const { uploadMedia, serveMedia } = require('./src/media');

function community(ctx) {
  const { user, db, method, path: route, request, body } = ctx;
  const key = request.headers['idempotency-key'];
  if (!user || method !== 'POST' || !key ||
      !/^\/(?:blogs|tools|requirements|comments|reports|requirements\/[^/]+\/responses|tools\/[^/]+\/reviews)$/.test(route)) {
    return handleCommunity(ctx);
  }
  if (!/^[a-zA-Z0-9_.:-]{8,128}$/.test(key)) fail(400, '提交标识格式不正确');
  const fingerprint = digest(route + '\n' + JSON.stringify(body));
  return transaction(db, () => {
    const previous = db.prepare('SELECT * FROM request_keys WHERE user_id=? AND key=?').get(user.id, key);
    if (previous && previous.expires_at > Date.now()) {
      if (previous.fingerprint !== fingerprint) fail(409, '请勿重复使用相同标识提交不同的内容');
      const result = JSON.parse(previous.result);
      if (route === '/comments') visibleComment(db, result.id);
      if (route.endsWith('/reviews')) visibleReview(db, result.id);
      return result;
    }
    const data = handleCommunity(ctx);
    if (data !== undefined) {
      db.prepare('INSERT OR REPLACE INTO request_keys VALUES(?,?,?,?,?)')
        .run(user.id, key, fingerprint, JSON.stringify(data), Date.now() + 86400000);
    }
    return data;
  });
}

function createServer(options = {}) {
  const dataDir = path.resolve(options.dataDir || process.env.CODEHARBOR_DATA_DIR || path.join(__dirname, '.runtime'));
  const publicOrigin = options.origin || process.env.CODEHARBOR_ORIGIN;
  const origin = publicOrigin ? new URL(publicOrigin).origin : null;
  const secure = Boolean(origin?.startsWith('https://'));
  const reviewBlog = blogReview(options.blogReviewTerms ?? process.env.CODEHARBOR_BLOG_REVIEW_TERMS);
  const deliverReset = options.deliverReset || resetDelivery(dataDir);
  const db = openDatabase(dataDir, options.seed ?? false);
  const limits = rateLimiter();
  const prune = () => {
    const now = Date.now();
    limits.prune(now);
    for (const table of ['sessions', 'resets', 'request_keys']) {
      db.prepare('DELETE FROM ' + table + ' WHERE expires_at<=?').run(now);
    }
  };
  const timer = setInterval(prune, 60000);
  timer.unref();

  const server = http.createServer(async (request, response) => {
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    try {
      const url = new URL(request.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) return serveStatic(request, response, url.pathname);
      if (!url.pathname.startsWith('/api/v1/')) fail(404, '接口不存在');
      const route = url.pathname.slice('/api/v1'.length);
      const method = request.method;
      const expectedOrigin = origin || 'http://' + request.headers.host;
      const upload = method === 'POST' && route === '/media';
      if (upload) checkOrigin(request, expectedOrigin);
      const body = upload ? undefined : await readBody(request, route, expectedOrigin);
      const user = sessionUser(db, request);
      if (method === 'GET' && route.startsWith('/media/')) return serveMedia(db, user, url.pathname, response);
      const expectedUser = request.headers['x-codeharbor-user'];
      if (method !== 'GET' && expectedUser) {
        if (!user) fail(401, '登录已失效，请重新登录');
        if (user.id !== expectedUser) fail(409, '登录账号已切换，请刷新后再操作');
      }
      limits.check(request, response, route, user);
      const ctx = {
        db, method, path: route, query: url.searchParams, body, user, request, response, origin: expectedOrigin,
        secure, deliverReset, reviewBlog, adminEmail: options.adminEmail, revokeSessions: id => revokeSessions(db, id)
      };
      if (upload) {
        const image = await uploadMedia(ctx, () => sessionUser(db, request));
        return send(response, 201, image);
      }
      const auth = route.startsWith('/auth/') || (route === '/users/me' && method === 'PATCH');
      const data = auth ? await handleAuth(ctx) : community(ctx);
      if (data === undefined) fail(404, '接口不存在');
      const created = method === 'POST' && /^\/(?:auth\/register|blogs|tools|requirements|reports|comments|requirements\/[^/]+\/responses|tools\/[^/]+\/reviews)$/.test(route);
      send(response, created ? 201 : 200, data);
    } catch (error) {
      request.resume();
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
      if (status === 500) console.error('请求失败', requestId, error.code || error.name);
      if (!response.headersSent) send(response, status, null, status === 500 ? '服务器暂时无法处理请求' : error.message);
    }
  });
  server.on('close', () => { clearInterval(timer); db.close(); });
  return server;
}

if (require.main === module) {
  const port = Number(process.env.CODEHARBOR_PORT || 4173);
  const demo = process.argv.includes('--demo');
  if (demo && process.env.NODE_ENV === 'production') throw new Error('生产环境不得启用演示模式');
  const seed = demo || process.env.CODEHARBOR_SEED === '1';
  const dataDir = demo ? path.join(__dirname, '.runtime/demo') : undefined;
  const deliverReset = demo ? resetDelivery(dataDir, true) : undefined;
  const server = createServer({ seed, dataDir, deliverReset });
  server.listen(port, '127.0.0.1', () => {
    console.log('码境已启动 http://127.0.0.1:' + server.address().port);
  });
}

module.exports = { createServer };
