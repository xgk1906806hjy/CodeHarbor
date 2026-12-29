const { lstatSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { aiTools } = require('../../src/community/ai-tools');
const { existingTool, proposeTool } = require('../../src/community/catalog');
const { transaction } = require('../../src/community/common');
const { endpoint, fetchApproved, inspectLink, maxBytes } = require('./catalog-http');

function readList(raw) {
  let items;
  try { items = JSON.parse(raw.replace(/^\uFEFF/, '')); }
  catch { throw new Error('请提供有效的 JSON 数组'); }
  if (!Array.isArray(items) || items.length > 100) throw new Error('每轮只接受 0 至 100 条记录');
  return items;
}

function localList(file) {
  try {
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size <= maxBytes) return readList(readFileSync(file, 'utf8'));
  } catch { /* do not echo paths or file contents */ }
  throw new Error('清单须为不超过 256 KiB、最多 100 项的本地 JSON 数组');
}

async function discover(source, approved, transport) {
  if (!source) return [];
  if (source === 'builtin') return aiTools;
  if (!/^https?:/i.test(source)) return localList(source);
  return readList(await fetchApproved(source, 'GET', approved, transport));
}

function normalize(entries) {
  const tools = new Map();
  for (const row of entries) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        Object.values(row).some(v => typeof v !== 'string') ||
        Object.keys(row).some(key => !['title', 'url', 'category', 'summary', 'price', 'usageLimits', 'pricingUrl', 'verifiedOn'].includes(key))) {
      throw new Error('目录条目含未支持的字段或类型');
    }
    const url = endpoint(row.url);
    const key = url.replace(/\/+$/, '');
    const entry = { ...row, url };
    if (entry.pricingUrl) entry.pricingUrl = endpoint(entry.pricingUrl);
    if (tools.has(key) && !isDeepStrictEqual(tools.get(key), entry)) {
      throw new Error('同一工具出现多份不同资料，请核对后重试');
    }
    tools.set(key, entry);
  }
  return Array.from(tools.values());
}

function operator(db, opts) {
  if (!opts.apply) return null;
  const user = db.prepare("SELECT id,role FROM users WHERE username=? AND role='admin' AND status='active'").get(opts.operator);
  if (!user) throw new Error('写入要求本机数据库权限并指定已启用的管理员');
  return user;
}

async function maintain(db, opts, check, transport) {
  operator(db, opts);
  const approved = new Set(opts['allow-urls'] ? localList(opts['allow-urls']).map(endpoint) : []);
  const input = await discover(opts.source, approved, transport);
  const entries = opts.source === 'builtin' ? input : normalize(input);
  const checks = [];
  if (opts['check-links']) {
    const urls = opts['allow-urls'] ? approved : new Set(aiTools.map(tool => endpoint(tool.url)));
    for (const url of urls) {
      check();
      const item = existingTool(db, url);
      if (!item || item.url !== url) continue;
      const status = await inspectLink(url, urls, transport);
      checks.push({ id: item.id, url, status, checkedAt: new Date().toISOString() });
    }
  }

  // No transaction spans a network call. Recheck privileges and live visibility before persisting the batch.
  function finish() {
    check();
    const ctx = { db, user: operator(db, opts) };
    const changes = entries.map(entry => {
      const { status } = proposeTool(ctx, entry, !!opts.apply);
      return { url: entry.url, status };
    });
    for (const item of checks) {
      const current = existingTool(db, item.url);
      if (!current || current.id !== item.id || current.url !== item.url) {
        item.status = 'conflict';
        continue;
      }
      if (opts.apply) {
        db.prepare(`INSERT INTO ai_link_checks(content_id,url,status,checked_at) VALUES(?,?,?,?)
          ON CONFLICT(content_id) DO UPDATE SET url=excluded.url,status=excluded.status,checked_at=excluded.checked_at`)
          .run(item.id, item.url, item.status, item.checkedAt);
      }
    }
    return { mode: opts.apply ? 'apply' : 'preview', changes, checks };
  }
  return opts.apply ? transaction(db, finish) : finish();
}

async function maintainCatalog(opts, check = () => {}, transport) {
  const path = join(opts['data-dir'], 'codeharbor.sqlite');
  if (!lstatSync(path).isFile()) throw new Error('请选择已初始化的数据库目录');
  const db = new DatabaseSync(path, { readOnly: !opts.apply });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    if (db.prepare('PRAGMA user_version').get().user_version !== 3) {
      throw new Error('请先使用对应版本服务升级数据库');
    }
    return await maintain(db, opts, check, transport);
  } finally {
    db.close();
  }
}

module.exports = { maintainCatalog };
