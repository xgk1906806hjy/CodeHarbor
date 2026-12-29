const fs = require('node:fs');
const path = require('node:path');
const { fail } = require('./community/common');

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml' };
const root = path.join(__dirname, '..');

function serveStatic(request, response, pathname) {
  const asset = pathname === '/' ? '/index.html' : pathname === '/designs/' ? '/designs/index.html' : pathname;
  const type = mime[path.extname(asset)];
  const vendor = asset === '/vendor/markdown-it.min.js';
  const allowed = vendor || ['/index.html', '/styles.css', '/app.js'].includes(asset) ||
    /^\/(?:designs|public)\/(?:[\w-]+\/)*[\w-]+\.(?:css|js|svg|html)$/.test(asset);
  if (!allowed || !type || !['GET', 'HEAD'].includes(request.method)) return response.writeHead(404).end('Not Found');
  const file = vendor ? require.resolve('markdown-it/browser') : path.join(root, asset);
  if (!asset.startsWith('/designs/')) {
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  }
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) return response.writeHead(404).end('Not Found');
    response.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Content-Length': stat.size, 'Cache-Control': 'no-cache' });
    if (request.method === 'HEAD') return response.end();
    fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
  });
}

function checkOrigin(request, origin) {
  if (request.headers['sec-fetch-site'] === 'cross-site' ||
      (request.headers.origin && request.headers.origin !== origin)) fail(403, '请从码境页面发起请求');
}

async function readBytes(request, limit, message = '请求内容太长') {
  if (Number(request.headers['content-length']) > limit) fail(413, message);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) fail(413, message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

async function readBody(request, route, origin) {
  if (request.method === 'GET') return {};
  if (!['POST', 'PATCH', 'DELETE'].includes(request.method)) fail(405, '请求方式不支持');
  checkOrigin(request, origin);
  const limit = route.startsWith('/auth/') ? 16384 : 512 * 1024;
  const size = Number(request.headers['content-length']);
  if (size > limit) fail(413, '请求内容太长');
  if (!request.headers['transfer-encoding'] && !size) return {};
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) fail(415, '请提交 JSON 格式的请求');
  const bytes = await readBytes(request, limit);
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); }
  catch { fail(400, '请求格式不正确'); }
  if (!data || Array.isArray(data) || typeof data !== 'object') fail(400, '请提交 JSON 对象');
  return data;
}

function send(response, status, data, message = 'ok') {
  const payload = { code: status < 400 ? 0 : status * 100 + 1, message, data };
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

function rateLimiter() {
  const limits = new Map();
  const thresholds = new Map([['/auth/register', 8], ['/auth/login', 12], ['/auth/forgot-password', 5],
    ['/auth/reset-password', 8], ['/reports', 12], ['/comments', 40], ['/reviews', 40], ['/media', 12]]);
  return {
    prune(now) {
      for (const [key, item] of limits) if (item.expires <= now) limits.delete(key);
    },
    check(request, response, route, user) {
      if (request.method === 'GET') return;
      const review = /^\/(?:tools\/[^/]+\/reviews|reviews\/[^/]+)$/.test(route);
      const scope = review ? '/reviews' : thresholds.has(route) ? route : 'writes';
      const key = scope + ':' + (!route.startsWith('/auth/') && user ? user.id : request.socket.remoteAddress);
      const now = Date.now();
      let item = limits.get(key);
      if (!item || item.expires <= now) {
        item = { expires: now + 60000, count: 0 };
        limits.set(key, item);
      }
      if (++item.count > (thresholds.get(scope) || 160)) {
        response.setHeader('Retry-After', Math.ceil((item.expires - now) / 1000));
        fail(429, '尝试次数过多，请稍后再试');
      }
    }
  };
}

module.exports = { serveStatic, readBody, checkOrigin, readBytes, send, rateLimiter };
