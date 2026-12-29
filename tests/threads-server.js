const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { createServer } = require('../server');

async function withServer(run) {
  const runtime = join(__dirname, '..', '.runtime');
  mkdirSync(runtime, { recursive: true });
  const dataDir = mkdtempSync(join(runtime, 'threads-test-'));
  const server = createServer({ dataDir, adminEmail: 'moderator@example.test' });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await run('http://127.0.0.1:' + server.address().port);
  } finally {
    await new Promise(resolve => server.close(resolve));
    const file = join(dataDir, 'codeharbor.sqlite');
    rmSync(file, { force: true });
    rmSync(file + '-wal', { force: true });
    rmSync(file + '-shm', { force: true });
    rmdirSync(dataDir);
  }
}

module.exports = { withServer };
