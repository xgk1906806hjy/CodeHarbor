const { randomUUID } = require('node:crypto');
const { fail, requireUser, stages, text, choice, date, amount, link, notify, list, authorFields, publicUser } = require('./common');
const { readContent, published, contentList, visible, contentFrom } = require('./queries');
const { imageLink, bindContentMedia } = require('../media');
const defaultReview = require('./blog-review').blogReview();
const { toolInfo } = require('./tool-info');

function tags(value) {
  if (!Array.isArray(value) || value.length > 10) fail(400, '最多添加 10 个标签');
  const names = value.map(item => text(item, '标签', 24, true));
  return JSON.stringify([...new Set(names)]);
}

function nextStatus(type, publish, current) {
  if (publish !== undefined && typeof publish !== 'boolean') fail(400, '发布参数无效');
  if (current?.status === 'hidden') fail(409, '已下架内容需先由管理员恢复');
  if (publish === false || (!current && !publish)) return 'draft';
  if (publish || (type === 'tool' && current.status === 'published')) return type === 'tool' ? 'pending' : 'published';
  return current.status;
}

function nextStage(stage, current, status) {
  const old = current?.stage ?? 'open';
  if (stage === undefined || stage === old) return old;
  choice(stage, stages, '需求状态');
  if (!current || current.status !== 'published' || status !== 'published') fail(409, '只能调整已发布需求的进度');
  if (old === 'completed' || old === 'closed' || stage === 'open') fail(409, '不能回退需求进度');
  return stage;
}

function fields(type, body, current, status) {
  const input = { ...current, ...body };
  const submitting = status === 'pending' || status === 'published';
  const description = text(input.body, '正文', 50000, submitting);
  const summary = text(input.summary, '简介', 300) || description.slice(0, 130).replace(/\s+/g, ' ');
  const values = {
    title: text(input.title, '标题', 80, true),
    summary, body: description, category: text(input.category, '分类', 32, submitting),
    tags: tags(input.tags === undefined ? [] : input.tags), status
  };
  if (type === 'tool') {
    values.url = link(input.url, '工具链接', submitting);
    values.source_url = link(input.sourceUrl, '源码链接');
    values.platform = text(input.platform, '平台', 64);
    values.language = text(input.language, '语言', 64);
    const changed = current && current.url !== values.url;
    values.tool_info = JSON.stringify(toolInfo(changed ? body : input));
  }
  if (type === 'requirement') {
    values.budget = amount(input.budget === undefined ? 0 : input.budget);
    // A legacy client sending only budget sets a fixed price. Unrelated edits retain the range.
    const max = body.budget === undefined ? input.budgetMax : body.budgetMax;
    values.budget_max = amount(max === undefined ? values.budget : max);
    if (values.budget > values.budget_max) fail(400, '最低预算不能高于最高预算');
    if (!values.budget && values.budget_max) fail(400, '面议不能设置最高预算，请填写最低预算');
    values.deadline = date(input.deadline === undefined ? '' : input.deadline, '截止');
    values.stage = nextStage(body.stage, current, status);
  }
  return values;
}

function notifyWatchers(db, id, values, now) {
  const label = { discussing: '沟通中', completed: '已完成', closed: '已关闭' }[values.stage];
  const message = '你关注的需求《' + values.title + '》状态已更新为“' + label + '”';
  db.prepare(`INSERT INTO notifications (id,user_id,target_type,target_id,message,created_at,kind)
    SELECT lower(hex(randomblob(16))),w.user_id,'requirement',c.id,?,?,'requirement-stage'
    FROM ${contentFrom} JOIN requirement_watches w ON w.content_id=c.id
    JOIN users watcher ON w.user_id=watcher.id AND watcher.status='active'
    WHERE c.id=? AND ${visible}`).run(message, now, id);
}

function saveContent(ctx, type, current) {
  const { db, body, user, reviewBlog = defaultReview } = ctx;
  const authorId = requireUser(user);
  const proposed = nextStatus(type, body.publish, current);
  if (type === 'requirement' && current && body.stage === current.stage && Object.keys(body).length === 1) return current;
  const values = fields(type, body, current, proposed);
  if (type === 'blog') {
    const cover = Object.hasOwn(body, 'coverUrl') ? body.coverUrl : current?.coverUrl;
    values.cover_url = imageLink(ctx, 'cover', cover, '封面');
    // Inspect the merged, validated article, including partial updates and draft publication.
    if (proposed === 'published' || proposed === 'pending') {
      values.moderation_note = reviewBlog(values);
      if (values.moderation_note) values.status = 'pending';
    }
  }
  const status = values.status;
  const now = new Date().toISOString();
  const id = current?.id ?? randomUUID();
  values.updated_at = now;
  if (!current || status !== current.status) values.moderation_note ??= '';
  if (status === 'published' && current?.status !== 'published') values.published_at = now;
  if (current) {
    // Column names originate exclusively from fields() above.
    const changes = Object.keys(values).map(column => column + '=?').join(', ');
    db.prepare('UPDATE contents SET ' + changes + ' WHERE id=? AND author_id=?').run(...Object.values(values), id, authorId);
    if (type === 'requirement' && current.stage !== values.stage) notifyWatchers(db, id, values, now);
  } else {
    Object.assign(values, { id, author_id: authorId, type, created_at: now });
    const columns = Object.keys(values);
    db.prepare('INSERT INTO contents (' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')')
      .run(...Object.values(values));
  }
  bindContentMedia(ctx, id, values);
  return readContent(db, type, id, user);
}

function ownerContent({ db, user }, type, id) {
  requireUser(user);
  const current = readContent(db, type, id, user);
  if (current.author.id !== user.id) fail(403, '只有作者可以管理此内容');
  return current;
}

function responses(ctx, id) {
  const { db, user, method, query, body } = ctx;
  const userId = requireUser(user);
  if (method === 'GET') {
    ownerContent(ctx, 'requirement', id);
    return list(db, query, {
      fields: 'r.id, r.body, r.created_at, ' + authorFields,
      from: "requirement_responses r JOIN users u ON u.id=r.author_id WHERE u.status='active' AND r.content_id=?",
      params: [id], order: 'r.created_at DESC, r.rowid DESC'
    }, row => ({ id: row.id, author: publicUser(row), body: row.body, createdAt: row.created_at }));
  }
  const item = published(db, 'requirement', id);
  if (item.author_id === userId) fail(403, '不能响应自己发布的需求');
  if (item.stage !== 'open') fail(409, '该需求已停止招募');
  const message = text(body.body, '响应说明', 2000, true);
  const responseId = randomUUID();
  const createdAt = new Date().toISOString();
  const result = db.prepare(`INSERT INTO requirement_responses (id,content_id,author_id,body,created_at)
    VALUES (?,?,?,?,?) ON CONFLICT(content_id,author_id) DO NOTHING`).run(responseId, id, userId, message, createdAt);
  if (!result.changes) fail(409, '你已响应过该需求');
  notify(db, item.author_id, user, 'requirement', id, user.username + ' 响应了你的需求《' + item.title + '》');
  return { id: responseId, body: message, createdAt };
}

function relatedBlogs(ctx, item) {
  const rows = ctx.db.prepare(`
    SELECT id, title, type FROM (
      SELECT c.id, c.title, c.type, c.category,
        COALESCE(c.published_at, c.created_at) AS published_time, c.search_id,
        (SELECT COUNT(DISTINCT candidate.value COLLATE NOCASE)
          FROM json_each(c.tags) candidate
          WHERE EXISTS (
            SELECT 1 FROM json_each(?) current_tag
            WHERE current_tag.value = candidate.value COLLATE NOCASE
          )) AS shared_tags
      FROM ${contentFrom}
      WHERE ${visible} AND c.type = 'blog' AND c.id != ?
    )
    WHERE shared_tags > 0 OR (? != '' AND category = ? COLLATE NOCASE)
    ORDER BY shared_tags DESC, published_time DESC, search_id DESC
    LIMIT 4
  `).all(JSON.stringify(item.tags), item.id, item.category, item.category);
  const candidates = rows.length ? rows : contentList({
    db: ctx.db, user: null, query: new URLSearchParams({ sort: 'hot', pageSize: '5' })
  }, 'blog').items.filter(entry => entry.id !== item.id).slice(0, 4);
  return candidates.map(({ id, title, type }) => ({ id, title, type }));
}

function handleContent(ctx, resource, id, action) {
  const { db, user, method } = ctx;
  const type = { blogs: 'blog', tools: 'tool', requirements: 'requirement' }[resource];
  if (!id) {
    if (method === 'GET') return contentList(ctx, type);
    if (method === 'POST') return saveContent(ctx, type);
    return;
  }
  if (type === 'requirement' && action === 'responses' && ['GET', 'POST'].includes(method)) return responses(ctx, id);
  if (type === 'tool' && action === 'visit' && method === 'POST') {
    const tool = published(db, type, id);
    db.prepare('UPDATE contents SET views=views+1 WHERE id=?').run(id);
    return { url: tool.url, views: tool.views + 1 };
  }
  if (!action && method === 'GET') {
    const item = readContent(db, type, id, user);
    if (type === 'blog' && item.status === 'published' && item.author.id !== user?.id) {
      db.prepare('UPDATE contents SET views=views+1 WHERE id=?').run(id);
      item.stats.views++;
    }
    if (type === 'blog') item.relatedBlogs = relatedBlogs(ctx, item);
    return item;
  }
  if (!action && method === 'PATCH') return saveContent(ctx, type, ownerContent(ctx, type, id));
  if (!action && method === 'DELETE') {
    ownerContent(ctx, type, id);
    const now = new Date().toISOString();
    db.prepare('UPDATE contents SET deleted_at=?, updated_at=? WHERE id=?').run(now, now, id);
    return { ok: true };
  }
  if (action === 'publish' && method === 'POST') {
    const current = ownerContent(ctx, type, id);
    if (current.status === 'published' || current.status === 'pending') return current;
    return saveContent({ ...ctx, body: { publish: true } }, type, current);
  }
  if (type === 'requirement' && action === 'close' && method === 'POST') {
    return saveContent({ ...ctx, body: { stage: 'closed' } }, type, ownerContent(ctx, type, id));
  }
}

module.exports = { handleContent, saveContent };
