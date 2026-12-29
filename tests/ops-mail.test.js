const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { createServer: smtpServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { DatabaseSync } = require('node:sqlite');
const { createServer } = require('../server');
const { resetDelivery } = require('../src/mail');

const email = 'recipient@example.test';
const from = 'sender@example.test';

// 仅接收测试信封，解析一次性码后丢弃邮件内容。无转发、落盘和正文日志。
function inbox(codes) {
  return smtpServer(socket => {
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    let message;
    let recipient = false;
    socket.write('220 localhost\r\n');
    lines.on('line', line => {
      if (message) {
        if (line !== '.') return message.push(line);
        const start = message.indexOf('');
        const text = message.slice(start + 1).join('\n');
        const body = message.some(s => /^Content-Transfer-Encoding: base64$/i.test(s))
          ? Buffer.from(text, 'base64').toString('utf8') : text.replace(/=\n/g, '');
        codes.push(start > 0 && body.match(/\b[a-f0-9]{64}\b/)?.[0]);
        message = undefined;
        recipient = false;
      } else if (line === 'QUIT') {
        return socket.end('221 bye\r\n');
      } else if (line === 'RCPT TO:<' + email + '>') {
        recipient = true;
      } else if (line === 'DATA' && recipient) {
        message = [];
        return socket.write('354 send message\r\n');
      } else if (!/^(EHLO|HELO) /.test(line) && line !== 'MAIL FROM:<' + from + '>') {
        return socket.end('550 local test only\r\n');
      }
      socket.write('250 localhost\r\n');
    });
  });
}

function localDelivery(dataDir, port) {
  const { CODEHARBOR_SMTP_URL, CODEHARBOR_MAIL_FROM } = process.env;
  try {
    process.env.CODEHARBOR_SMTP_URL = 'smtp://127.0.0.1:' + port + '?connectionTimeout=3000&socketTimeout=5000';
    process.env.CODEHARBOR_MAIL_FROM = from;
    const delivery = resetDelivery(dataDir);
    assert.equal(typeof delivery, 'function');
    return delivery;
  } finally {
    for (const [key, value] of Object.entries({ CODEHARBOR_SMTP_URL, CODEHARBOR_MAIL_FROM })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('SMTP 回环投递，过期码、被替换码和已使用码均失效，旧密码与旧会话失效', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'codeharbor-smtp-'));
  const file = join(dataDir, 'codeharbor.sqlite');
  const codes = [];
  const smtp = inbox(codes);
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => smtp.close(resolve));
    rmSync(file + '-wal', { force: true });
    rmSync(file + '-shm', { force: true });
    rmSync(file, { force: true });
    rmdirSync(dataDir);
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  const deliverReset = localDelivery(dataDir, smtp.address().port);
  server = createServer({ dataDir, seed: false, deliverReset, origin: 'http://127.0.0.1' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/auth/';
  async function request(path, data, expected, cookie) {
    const response = await fetch(url + path, {
      method: data ? 'POST' : 'GET', headers: cookie ? { cookie } : { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(8000), redirect: 'error'
    });
    assert.equal(response.status, expected, path);
    const result = await response.text();
    assert.ok(!/[a-f0-9]{64}/.test(result), '接口返回内容不得包含重置码');
    return response.headers.get('set-cookie')?.split(';')[0];
  }
  async function receive() {
    const count = codes.length;
    await request('forgot-password', { email }, 200);
    assert.equal(codes.length, count + 1, '未收到预期邮件');
    assert.ok(codes.at(-1), '未在邮件正文找到有效格式的重置码');
    return codes.at(-1);
  }
  const old = randomUUID();
  const password = randomUUID();
  const session = await request('register', { username: 'mail-test', email, password: old }, 201);
  assert.ok(session);
  const expired = await receive();
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare('UPDATE resets SET expires_at=0').run().changes, 1);
  } finally {
    db.close();
  }
  await request('reset-password', { token: expired, password }, 400);
  const previous = await receive();
  const token = await receive();
  await request('reset-password', { token: previous, password }, 400);
  await request('reset-password', { token, password }, 200);
  await request('reset-password', { token, password: old }, 400);
  await request('me', undefined, 401, session);
  await request('login', { identifier: email, password: old }, 401);
  await request('login', { identifier: email, password }, 200);
});
