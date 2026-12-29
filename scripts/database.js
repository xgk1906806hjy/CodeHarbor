#!/usr/bin/env node
const { backup, DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');

function tables(db, version) {
  const required = ['users', 'sessions', 'resets', 'request_keys', 'contents', 'comments',
    'interactions', 'requirement_responses', 'notifications', 'reports', 'moderation_logs'];
  if (version >= 2) required.push('media', 'content_media', 'requirement_watches');
  if (version === 3) {
    required.push('comment_mentions', 'tool_reviews', 'insight_tracking', 'content_daily_views', 'ai_candidates', 'ai_link_checks');
  }
  // FTS5 的 virtual 与 shadow 表由下方 integrity-check 核验，不参与普通表的 rowid 对比。
  const names = db.prepare(`SELECT name FROM pragma_table_list
    WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name`).all().map(row => row.name);
  if (![1, 2, 3].includes(version) || required.some(name => !names.includes(name))) {
    throw new Error('数据库版本或表结构与码境不匹配');
  }
  return names;
}

function verify(source, snapshot, version, names) {
  if (snapshot.prepare('PRAGMA user_version').get().user_version !== version ||
      snapshot.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      snapshot.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('数据库版本、完整性或外键校验失败');
  }
  // FTS5 外部内容索引需要单独核对正文。仅在临时副本上执行检查指令。
  try {
    snapshot.exec("INSERT INTO content_search(content_search,rank) VALUES('integrity-check',1)");
  } catch (cause) {
    throw new Error('全文索引与正文校验失败', { cause });
  }
  const rows = Object.create(null);
  let mediaBytes = 0;
  for (const name of names) {
    const sql = 'SELECT * FROM "' + name.replaceAll('"', '""') + '" ORDER BY rowid';
    const copy = snapshot.prepare(sql).iterate();
    rows[name] = 0;
    try {
      for (const record of source.prepare(sql).iterate()) {
        if (!isDeepStrictEqual(record, copy.next().value)) throw new Error('业务数据与备份不一致');
        if (name === 'media') {
          if (createHash('sha256').update(record.data).digest('hex') !== record.digest) {
            throw new Error('媒体内容摘要校验失败');
          }
          mediaBytes += record.data.byteLength;
        }
        rows[name]++;
      }
      if (!copy.next().done) throw new Error('副本包含额外记录');
    } finally {
      copy.return();
    }
  }
  return { version, rows, mediaBytes };
}

async function transfer(action, input, output) {
  if (!['backup', 'restore'].includes(action) || !input?.trim() || !output?.trim()) {
    throw new Error('用法 node scripts/database.js backup 源库文件 新备份文件，或 restore 备份文件 新目录');
  }
  const start = performance.now();
  const dest = resolve(output);
  const restore = action === 'restore';
  function checkDestination() {
    if (/-(wal|shm|journal)$/i.test(dest)) throw new Error('禁止写入 SQLite 辅助文件路径');
    if (existsSync(dest) || (!restore && ['-wal', '-shm', '-journal'].some(suffix => existsSync(dest + suffix)))) {
      throw new Error('目标或其 SQLite 辅助文件已存在，拒绝覆盖');
    }
  }
  checkDestination();

  const source = new DatabaseSync(resolve(input), { readOnly: true });
  let temp;
  let summary;
  try {
    // 读事务固定同一时点，后续写入不会改变本次逐行校验所看到的数据。
    source.exec('PRAGMA busy_timeout=5000; BEGIN');
    const version = source.prepare('PRAGMA user_version').get().user_version;
    const names = tables(source, version);
    temp = mkdtempSync(join(dirname(dest), '.harbor-snapshot-'));
    const staged = join(temp, 'snapshot.sqlite');
    writeFileSync(staged, '', { mode: 0o600, flag: 'wx' });
    await backup(source, staged, { rate: 256 });
    const snapshot = new DatabaseSync(staged);
    try {
      // 归档只需一个文件。服务打开恢复库时会重新启用 WAL。
      if (snapshot.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete') {
        throw new Error('未能生成独立数据库文件');
      }
      summary = verify(source, snapshot, version, names);
    } finally {
      snapshot.close();
    }
    checkDestination();
    if (restore) mkdirSync(dest, { mode: 0o700 });
    // 同盘硬链接只会创建新路径。即使目标在校验期间被占用也不会覆盖。
    linkSync(staged, restore ? join(dest, 'codeharbor.sqlite') : dest);
  } finally {
    source.close();
    if (temp) {
      const file = join(temp, 'snapshot.sqlite');
      rmSync(file + '-journal', { force: true });
      rmSync(file + '-wal', { force: true });
      rmSync(file + '-shm', { force: true });
      rmSync(file, { force: true });
      rmdirSync(temp);
    }
  }
  return { action, ...summary, elapsedMs: Math.round(performance.now() - start) };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  transfer(...(args.length === 3 ? args : [])).then(result => {
    console.log(JSON.stringify(result, null, 2));
  }).catch(error => {
    console.error('操作未完成。' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { transfer };
