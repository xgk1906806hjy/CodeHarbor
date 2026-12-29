#!/usr/bin/env node
const { once } = require('node:events');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('../server');

const concurrency = 8;
const durationMs = 5000;
const limits = { maxErrors: 0, maxP95Ms: 250, minRequestsPerSecond: 40 };

function stats(samples) {
  const values = samples.map(sample => sample.ms).sort((a, b) => a - b);
  const percentile = p => values[Math.ceil(values.length * p) - 1];
  return {
    requests: samples.length, errors: samples.filter(sample => !sample.ok).length,
    p50Ms: percentile(0.50), p95Ms: percentile(0.95)
  };
}

function report(samples, elapsedMs) {
  const groups = Object.groupBy(samples, sample => sample.route);
  const routes = Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, stats(group)]));
  const all = stats(samples);
  const requestsPerSecond = all.requests * 1000 / elapsedMs;
  const passed = all.errors <= limits.maxErrors && requestsPerSecond >= limits.minRequestsPerSecond &&
    Object.values(routes).every(item => item.p95Ms <= limits.maxP95Ms);
  return {
    passed, concurrency, durationMs, elapsedMs, limits, ...all, requestsPerSecond,
    errorRate: all.errors / all.requests, routes
  };
}

function scenarios(blogId) {
  const list = type => data => data.items.length > 0 && data.items.every(item => item.type === type);
  return [
    ['page', '/', html => html.includes('id="main"') && html.includes('CodeHarbor')],
    ['home', '/api/v1/home', data => data.blogs.length && data.tools.length && data.requirements.length],
    ['blogs', '/api/v1/blogs?pageSize=10&sort=hot', list('blog')],
    ['detail', '/api/v1/blogs/' + encodeURIComponent(blogId), data => data.id === blogId && data.body],
    ['tools', '/api/v1/tools?tag=AI&pageSize=15', data =>
      list('tool')(data) && data.items.every(item => item.tags.includes('AI'))],
    ['requirements', '/api/v1/requirements?stage=open&minBudget=1000', data =>
      list('requirement')(data) && data.items.every(item => item.stage === 'open')],
    ['search', '/api/v1/search?keyword=SQLite', data => data.items.some(item => item.title === 'SQLite')],
    ['categories', '/api/v1/categories?type=tool&tag=AI', data => data.items.length > 0]
  ];
}

async function read(origin, path) {
  const response = await fetch(origin + path, { signal: AbortSignal.timeout(3000), redirect: 'error' });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('请求失败，HTTP ' + response.status);
  }
  if (path === '/') return response.text();
  const result = await response.json();
  if (result.code !== 0) throw new Error('业务接口返回错误');
  return result.data;
}

async function measure(origin) {
  const { blogs } = await read(origin, '/api/v1/home');
  const cases = scenarios(blogs[0].id);
  for (const [route, path, check] of cases) {
    if (!check(await read(origin, path))) throw new Error('预热校验失败 ' + route);
  }
  const samples = [];
  let cursor = 0;
  const start = performance.now();
  async function worker() {
    while (performance.now() - start < durationMs) {
      const [route, path, check] = cases[cursor++ % cases.length];
      const from = performance.now();
      let ok;
      try {
        ok = Boolean(check(await read(origin, path)));
      } catch {
        ok = false;
      }
      samples.push({ route, ok, ms: performance.now() - from });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return report(samples, performance.now() - start);
}

async function run() {
  if (process.argv.length !== 2) throw new Error('本机负载验证不接受外部地址或参数');
  const dataDir = mkdtempSync(join(tmpdir(), 'codeharbor-load-'));
  let server;
  try {
    server = createServer({
      dataDir, seed: true, origin: 'http://127.0.0.1', deliverReset: () => { throw new Error('禁止外发邮件'); }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const result = await measure('http://127.0.0.1:' + server.address().port);
    console.log(JSON.stringify(result, (_, value) => typeof value === 'number' ? +value.toFixed(4) : value, 2));
    if (!result.passed) process.exitCode = 1;
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    const db = join(dataDir, 'codeharbor.sqlite');
    rmSync(db + '-wal', { force: true });
    rmSync(db + '-shm', { force: true });
    rmSync(db, { force: true });
    rmdirSync(dataDir);
  }
}

if (require.main === module) run().catch(error => {
  console.error('本机负载验证未完成。' + error.message, error.cause?.code || '');
  process.exitCode = 1;
});

module.exports = { report };
