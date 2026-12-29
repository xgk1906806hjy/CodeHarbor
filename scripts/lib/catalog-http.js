const { lookup } = require('node:dns').promises;
const { BlockList, isIP } = require('node:net');
const { request } = require('node:https');

const maxBytes = 256 * 1024;
const denied = new BlockList();
for (const cidr of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24',
  '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3']) {
  const [ip, bits] = cidr.split('/');
  denied.addSubnet(ip, Number(bits));
}

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[^/?#\\@\s]+(?:\/[^?#\\\s]*)?$/i.test(value) ||
      !URL.canParse(value)) throw new Error('仅接受无凭据、参数或片段的 HTTPS 地址');
  const url = new URL(value);
  if (url.port || isIP(url.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) {
    throw new Error('仅允许 HTTPS 标准端口和完整公共域名');
  }
  return url.href;
}

function receive(url, method, address, signal) {
  return new Promise((resolve, reject) => {
    // Keep TLS name verification on the original host. Do not resolve again, reuse sockets or follow Location.
    const req = request(url, {
      method, signal, agent: false, family: 4, autoSelectFamily: false, rejectUnauthorized: true,
      lookup: (_host, _options, done) => done(null, address, 4),
      headers: { 'User-Agent': 'CodeHarbor-Catalog/1.0', Accept: method === 'GET' ? 'application/json' : '*/*' }
    }, res => {
      const status = res.statusCode;
      if (method === 'HEAD') {
        res.destroy();
        return resolve(status);
      }
      const abort = () => {
        reject(new Error('来源响应无效或超过 256 KiB'));
        res.destroy();
      };
      if (status !== 200 || Number(res.headers['content-length']) > maxBytes ||
          !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(res.headers['content-type'] || '')) return abort();
      const parts = [];
      let bytes = 0;
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > maxBytes) return abort();
        parts.push(chunk);
      });
      res.once('error', reject);
      res.once('aborted', abort);
      res.once('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    });
    req.once('error', reject);
    req.end();
  });
}

async function fetchApproved(value, method, allowed, { resolve = lookup, send = receive, timeout = 5000 } = {}) {
  const url = endpoint(value);
  if (!allowed.has(url) || !['GET', 'HEAD'].includes(method)) throw new Error('不在本次授权清单中');
  const controller = new AbortController();
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('目录访问超时'), { code: 'ETIMEDOUT' }));
      controller.abort();
    }, timeout);
  });
  try {
    const answers = await Promise.race([resolve(new URL(url).hostname, { family: 4, all: true }), limit]);
    if (!answers.length || answers.some(ip => isIP(ip.address) !== 4 || denied.check(ip.address))) {
      throw new Error('拒绝非公开地址');
    }
    return await Promise.race([send(url, method, answers[0].address, controller.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function inspectLink(url, allowed, transport) {
  try {
    const code = await fetchApproved(url, 'HEAD', allowed, transport);
    if (code >= 200 && code < 300) return 'available';
    if (code >= 300 && code < 400) return 'redirect';
    if (code === 404 || code === 410) return 'missing';
    if ([401, 403, 405, 429].includes(code)) return 'restricted';
    return 'error';
  } catch (error) {
    return error.code === 'ETIMEDOUT' ? 'timeout' : 'error';
  }
}

module.exports = { endpoint, fetchApproved, inspectLink, maxBytes };
