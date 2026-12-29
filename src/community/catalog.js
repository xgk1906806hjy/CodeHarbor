const { randomUUID, createHash } = require('node:crypto');
const { choice, fail, link, list, text } = require('./common');
const { toolInfo } = require('./tool-info');
const { saveContent } = require('./content');

function existingTool(db, url) {
  // Include non-public matches to avoid re-creating a moderated or withdrawn tool.
  const rows = db.prepare(`SELECT c.id,c.url,c.title,c.tool_info,c.updated_at,
    (c.deleted_at IS NULL AND c.status='published' AND u.status='active'
      AND EXISTS(SELECT 1 FROM json_each(c.tags) WHERE value='AI' COLLATE NOCASE)) AS eligible
    FROM contents c JOIN users u ON u.id=c.author_id
    WHERE c.type='tool' AND rtrim(c.url,'/')=rtrim(?,'/') LIMIT 2`).all(url);
  if (!rows.length) return null;
  if (rows.length > 1 || !rows[0].eligible) return false;
  return rows[0];
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function proposedEntry(entry, current) {
  const before = current ? JSON.parse(current.tool_info) : {};
  const info = toolInfo({ ...before, ...entry });
  if (current) return { title: current.title, url: current.url, ...info };
  return {
    title: text(entry.title, '标题', 80, true),
    url: entry.url,
    category: text(entry.category, '分类', 32, true),
    summary: text(entry.summary, '简介', 300, true),
    ...info
  };
}

// Only the trusted maintenance command may propose additions. Web edits must identify a public AI tool.
function proposeTool({ db, user }, entry, apply, contentId) {
  if (apply && user?.role !== 'admin') fail(403, '仅管理员可以维护目录');
  const url = link(entry.url, '工具链接', true);
  const current = existingTool(db, url);
  if (current === false || (contentId && current?.id !== contentId) ||
      (current && entry.title && entry.title.trim() !== current.title)) return { status: 'conflict' };
  const proposed = proposedEntry({ ...entry, url }, current);
  if (current) {
    const previous = toolInfo(JSON.parse(current.tool_info));
    if (previous.verifiedOn > proposed.verifiedOn) return { status: 'conflict' };
    if (JSON.stringify(previous) === JSON.stringify(toolInfo(proposed))) return { status: 'unchanged' };
  }
  const fingerprint = hash([current?.id, proposed]);
  // An approved price can later become valid again. Only suppress a pending or rejected proposal.
  if (db.prepare("SELECT 1 FROM ai_candidates WHERE fingerprint=? AND status!='approved'").get(fingerprint)) {
    return { status: 'duplicate' };
  }
  if (db.prepare("SELECT 1 FROM ai_candidates WHERE status='pending' AND rtrim(url,'/')=rtrim(?,'/')").get(url)) {
    return { status: 'conflict' };
  }
  const status = current ? 'update' : 'new';
  if (!apply) return { status };
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO ai_candidates(id,url,content_id,revision,proposed,fingerprint,author_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id, proposed.url, current?.id ?? null, hash(current),
    JSON.stringify(proposed), fingerprint, user.id, now, now);
  return { id, status };
}

function candidates(ctx) {
  const { db, query, method, body } = ctx;
  if (method === 'POST') {
    const id = text(body.contentId, '工具', 128, true);
    const item = db.prepare("SELECT url FROM contents WHERE id=? AND type='tool' AND status='published' AND deleted_at IS NULL").get(id);
    if (!item) fail(404, '工具不存在或不可见');
    const entry = { url: item.url };
    for (const field of ['price', 'usageLimits', 'pricingUrl', 'verifiedOn']) {
      if (Object.hasOwn(body, field)) entry[field] = body[field];
    }
    const result = proposeTool(ctx, entry, true, id);
    if (!result.id) fail(409, '未发现新变更，或已有提案、资料冲突，请刷新查看');
    return { id: result.id, status: 'pending' };
  }
  if (method !== 'GET') return;
  const status = query.get('status');
  return list(db, query, {
    fields: 'id, url, content_id AS contentId, proposed, status, revision, created_at AS createdAt',
    from: 'ai_candidates' + (status ? ' WHERE status=?' : ''),
    params: status ? [choice(status, ['pending', 'approved', 'rejected'], '审核状态')] : [],
    order: 'created_at DESC, rowid DESC'
  }, row => {
    const current = existingTool(db, row.url);
    return {
      id: row.id, contentId: row.contentId, proposed: JSON.parse(row.proposed), createdAt: row.createdAt,
      status: row.status, stale: row.status === 'pending' && hash(current) !== row.revision,
      current: current && current.id === row.contentId ? toolInfo(JSON.parse(current.tool_info)) : null
    };
  });
}

function reviewTool(ctx, id, action) {
  const { db, user } = ctx;
  if (!['approve', 'reject'].includes(action)) fail(400, '仅可通过或驳回目录提案');
  const row = db.prepare('SELECT * FROM ai_candidates WHERE id=?').get(id);
  if (!row) fail(404, '目录提案不存在');
  if (row.status !== 'pending') fail(409, '提案已处理');
  let contentId = row.content_id;
  const now = new Date().toISOString();
  if (action === 'approve') {
    const current = existingTool(db, row.url);
    if (hash(current) !== row.revision) fail(409, '工具条目已改变，请驳回后重新核对');
    const proposed = JSON.parse(row.proposed);
    if (current) {
      db.prepare('UPDATE contents SET tool_info=?,updated_at=? WHERE id=?')
        .run(JSON.stringify(toolInfo(proposed)), now, contentId);
    } else {
      // Escape Markdown punctuation so a feed cannot supply embedded media or links.
      const body = proposed.summary.replace(/[\\`*_[\]{}()#+.!|<>~>-]/g, '\\$&');
      const item = saveContent({ db, user, body: { ...proposed, body, tags: ['AI'], publish: true } }, 'tool');
      contentId = item.id;
      db.prepare("UPDATE contents SET status='published',published_at=created_at WHERE id=?").run(contentId);
    }
  }
  const status = action === 'approve' ? 'approved' : 'rejected';
  db.prepare('UPDATE ai_candidates SET content_id=?, status=?, updated_at=? WHERE id=?').run(contentId, status, now, id);
  return { id, status, contentId };
}

module.exports = { existingTool, proposeTool, candidates, reviewTool };
