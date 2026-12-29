const {
  fail, types, statuses, stages, requireUser, text, date, amount, choice, publicUser, authorFields, list
} = require('./common');
const { iconByUrl } = require('./ai-tools');
const { publicInfo } = require('./tool-info');

const contentFrom = 'contents c JOIN users u ON u.id = c.author_id';
const visible = "c.deleted_at IS NULL AND c.status = 'published' AND u.status = 'active'";
const publicReviews = `tool_reviews v JOIN users u ON u.id=v.author_id
  WHERE v.deleted_at IS NULL AND v.status='published' AND u.status='active'`;
const ratedTool = `c.type='tool' AND ${visible}`;
const contentFields = `c.*, ${authorFields},
  CASE WHEN ${ratedTool} THEN (SELECT AVG(v.rating) FROM ${publicReviews} AND v.content_id=c.id) END AS rating_average,
  CASE WHEN ${ratedTool} THEN (SELECT COUNT(*) FROM ${publicReviews} AND v.content_id=c.id) ELSE 0 END AS review_count,
  (SELECT COUNT(*) FROM visible_comments t WHERE t.content_id=c.id) AS comment_count,
  (SELECT COUNT(*) FROM requirement_responses r JOIN users a ON a.id=r.author_id AND a.status='active'
    WHERE r.content_id=c.id) AS response_count,
  (SELECT COUNT(*) FROM interactions i JOIN users a ON a.id=i.user_id AND a.status='active'
    WHERE action='likes' AND target_type=c.type AND target_id=c.id) AS like_count,
  (SELECT COUNT(*) FROM interactions i JOIN users a ON a.id=i.user_id AND a.status='active'
    WHERE action='favorites' AND target_type=c.type AND target_id=c.id) AS favorite_count,
  EXISTS(SELECT 1 FROM interactions WHERE user_id=? AND action='likes' AND target_type=c.type AND target_id=c.id) AS liked,
  EXISTS(SELECT 1 FROM interactions WHERE user_id=? AND action='favorites' AND target_type=c.type AND target_id=c.id) AS favorited,
  EXISTS(SELECT 1 FROM requirement_watches WHERE user_id=? AND content_id=c.id) AS watching,
  EXISTS(SELECT 1 FROM requirement_responses WHERE author_id=? AND content_id=c.id) AS responded`;

// Recommendations retain the original public field set. Only lists and detail need directory metadata.
const catalogFields = contentFields + `, CASE WHEN c.type='tool' THEN (
  SELECT json_object('status',l.status,'checkedAt',l.checked_at)
  FROM ai_link_checks l WHERE l.content_id=c.id AND l.url=c.url) END AS link_check`;

function viewerParams(user) {
  return Array(4).fill(user?.id ?? null);
}

function contentItem(row, user) {
  const item = {
    id: row.id, type: row.type, title: row.title, summary: row.summary, body: row.body,
    category: row.category, tags: JSON.parse(row.tags), author: publicUser(row), status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at, publishedAt: row.published_at,
    stats: {
      views: row.views, likes: row.like_count, favorites: row.favorite_count,
      comments: row.comment_count, responses: row.response_count
    },
    liked: !!row.liked, favorited: !!row.favorited
  };
  if (user && (row.author_id === user.id || user.role === 'admin')) item.moderationNote = row.moderation_note;
  if (row.type === 'blog') item.coverUrl = row.cover_url;
  if (row.type === 'tool') {
    item.stats.rating = row.rating_average;
    item.stats.reviews = row.review_count;
    Object.assign(item, { url: row.url, sourceUrl: row.source_url, platform: row.platform, language: row.language });
    if (Object.hasOwn(row, 'link_check')) Object.assign(item, publicInfo(row));
    if (iconByUrl.has(row.url)) item.iconUrl = iconByUrl.get(row.url);
  }
  if (row.type === 'requirement') {
    Object.assign(item, {
      budget: row.budget, budgetMax: row.budget_max, deadline: row.deadline, stage: row.stage,
      responded: !!row.responded, watching: !!row.watching
    });
  }
  return item;
}

function readContent(db, type, id, user) {
  const row = db.prepare(`SELECT ${catalogFields}, u.status AS author_status FROM ${contentFrom}
    WHERE c.id=? AND c.type=? AND c.deleted_at IS NULL`).get(...viewerParams(user), id, type);
  const isPublic = row?.status === 'published' && row.author_status === 'active';
  const authorized = row && user && (row.author_id === user.id || (user.role === 'admin' && row.status !== 'draft'));
  if (!isPublic && !authorized) fail(404, '内容不存在或已不可见');
  return contentItem(row, user);
}

// Interactions must not inherit privileged detail access for authors or moderators.
function published(db, type, id) {
  const row = db.prepare(`SELECT c.* FROM ${contentFrom} WHERE ${visible} AND c.id=? AND c.type=?`).get(id, type);
  if (!row) fail(404, '内容不存在或已不可见');
  return row;
}

function keywordClause(keyword, params) {
  const byTag = ' OR EXISTS(SELECT 1 FROM json_each(c.tags) WHERE instr(lower(value),lower(?)))';
  const byAuthor = " OR c.author_id IN (SELECT id FROM users WHERE instr(lower(username),lower(?)) OR instr(lower(nickname),lower(?)))";
  // Trigrams need at least three code points. Short tags such as JS and Go use literal substring matching.
  if ([...keyword].length < 3) {
    params.push(keyword, keyword, keyword, keyword);
    return '(instr(lower(c.title || char(0) || c.summary || char(0) || c.body || char(0) || c.category || char(0) || c.platform || char(0) || c.language),lower(?))' +
      byTag + byAuthor + ')';
  }
  // JSON separators and escapes must never make a phrase match across tags.
  const decodeTags = /["\\\t\n\r]/.test(keyword);
  const phrase = '"' + keyword.replaceAll('"', '""') + '"';
  params.push(decodeTags ? '-tags : ' + phrase : phrase);
  if (decodeTags) params.push(keyword);
  params.push(keyword, keyword);
  return '(c.search_id IN (SELECT rowid FROM content_search WHERE content_search MATCH ?)' +
    (decodeTags ? byTag : '') + byAuthor + ')';
}

function contentList({ db, user, query }, type, scope = 'public') {
  const clauses = [];
  const params = [];
  const filter = (sql, value) => {
    clauses.push(sql);
    params.push(value);
  };
  let order = 'COALESCE(c.published_at, c.created_at) DESC';
  let source = contentFrom;
  if (scope === 'admin') {
    if (user?.role !== 'admin') fail(403, '仅管理员可访问');
    clauses.push("c.deleted_at IS NULL AND c.status != 'draft'");
    order = 'c.updated_at DESC';
  } else if (scope === 'public' && query.get('mine') === '1') {
    clauses.push('c.deleted_at IS NULL');
    filter('c.author_id=?', requireUser(user));
    order = 'c.updated_at DESC';
  } else {
    clauses.push(visible);
  }
  if (scope === 'favorites') {
    source += " JOIN interactions i ON i.target_id=c.id AND i.target_type=c.type AND i.action='favorites'";
    filter('i.user_id=?', requireUser(user));
    order = 'i.created_at DESC';
  } else if (scope === 'responses') {
    source += ' JOIN requirement_responses r ON r.content_id=c.id';
    filter('r.author_id=?', requireUser(user));
    order = 'r.created_at DESC';
  } else if (scope === 'watching') {
    source += " JOIN requirement_watches w ON w.content_id=c.id AND c.type='requirement'";
    filter('w.user_id=?', requireUser(user));
    order = 'w.created_at DESC, w.rowid DESC';
  }
  if (query.get('following') === '1') {
    filter("c.author_id IN (SELECT target_id FROM interactions WHERE user_id=? AND action='follows')", requireUser(user));
  }

  if (type) filter('c.type=?', type);
  if (query.get('type')) filter('c.type=?', choice(query.get('type'), types, '内容类型'));
  if (query.get('status')) filter('c.status=?', choice(query.get('status'), statuses, '内容状态'));
  if (query.get('authorId')) filter('c.author_id=?', text(query.get('authorId'), '作者', 128));
  if (query.get('category')) filter('c.category=? COLLATE NOCASE', text(query.get('category'), '分类', 32));
  if (query.get('tag')) {
    filter('EXISTS(SELECT 1 FROM json_each(c.tags) WHERE value=? COLLATE NOCASE)', text(query.get('tag'), '标签', 24));
  }
  for (const key of ['platform', 'language']) {
    if (query.get(key)) filter('instr(lower(c.' + key + '),lower(?))', text(query.get(key), '平台或语言', 64));
  }
  if (query.get('stage')) {
    filter("c.type='requirement' AND c.stage=?", choice(query.get('stage'), stages, '需求状态'));
  }
  const budget = key => {
    const value = query.get(key);
    if (value && !/^\d+$/.test(value)) fail(400, '预算格式错误');
    return value ? amount(Number(value)) : null;
  };
  const min = budget('minBudget');
  const max = budget('maxBudget');
  if (min !== null && max !== null && min > max) fail(400, '最低预算不能高于最高预算');
  if (min !== null) filter("c.type='requirement' AND c.budget_max>=?", min);
  if (max !== null) filter("c.type='requirement' AND c.budget<=?", max);
  const from = date(query.get('from') || '', '起始');
  const to = date(query.get('to') || '', '结束');
  if (from && to && from > to) fail(400, '起始日期不能晚于结束日期');
  if (from) filter('COALESCE(c.published_at,c.created_at)>=?', from);
  if (to) filter('COALESCE(c.published_at,c.created_at)<=?', to + 'T23:59:59.999Z');

  const keyword = text(query.get('keyword') || '', '关键词', 120);
  if (keyword) clauses.push(keywordClause(keyword, params));
  const sorts = ['relevance', 'latest', 'updated', 'hot', 'favorites'];
  if ((type || query.get('type')) === 'tool') sorts.push('rating');
  const sort = choice(query.get('sort') || 'relevance', sorts, '排序方式');
  const orderParams = [];
  if (sort === 'updated') order = 'c.updated_at DESC';
  if (sort === 'latest') order = 'COALESCE(c.published_at,c.created_at) DESC';
  if (sort === 'favorites') order = 'favorite_count DESC,' + order;
  if (sort === 'rating') {
    clauses.push(ratedTool, `EXISTS(SELECT 1 FROM ${publicReviews} AND v.content_id=c.id)`);
    order = 'rating_average DESC, review_count DESC, c.published_at DESC';
  }
  const discover = !type && scope === 'public' && query.get('mine') !== '1' && !keyword && sort === 'relevance';
  if (sort === 'hot' || discover) {
    order = '(like_count * 3 + favorite_count * 4 + comment_count * 2 + response_count * 3 + min(c.views,200) / 10) DESC,' + order;
  }
  if (sort === 'relevance' && keyword) {
    order = '(instr(lower(c.title),lower(?))>0) DESC,' + order;
    orderParams.push(keyword);
  }
  return list(db, query, {
    fields: catalogFields, fieldParams: viewerParams(user), from: source + ' WHERE ' + clauses.join(' AND '),
    params, order: order + ',c.search_id DESC', orderParams
  }, row => contentItem(row, user));
}

// Recompute from currently public content so that hiding an article also removes its influence.
function interests(db, user) {
  const history = db.prepare(`SELECT c.category, c.tags FROM ${contentFrom}
    JOIN interactions i ON i.target_type=c.type AND i.target_id=c.id
    WHERE ${visible} AND c.type IN ('blog','tool') AND i.user_id=? AND i.action IN ('likes','favorites')
    GROUP BY c.id ORDER BY max(i.created_at) DESC, c.search_id DESC LIMIT 50`).all(user.id);
  const distinct = values => JSON.stringify([...new Set(values.filter(Boolean))]);
  return [user.id, distinct(history.map(row => row.category)), distinct(history.flatMap(row => JSON.parse(row.tags)))];
}

function home({ db, user, query }) {
  const personalized = choice(query.get('personalized') ?? '1', ['0', '1'], '个性化选项');
  const profile = user && personalized === '1' ? interests(db, user) : [];
  const affinity = profile.length ? `
    + 6 * EXISTS(SELECT 1 FROM interactions f WHERE f.user_id=? AND f.action='follows'
      AND f.target_type='user' AND f.target_id=c.author_id)
    + 2 * (c.category COLLATE NOCASE IN (SELECT value FROM json_each(?)))
    + 3 * EXISTS(SELECT 1 FROM json_each(c.tags) WHERE value COLLATE NOCASE IN (SELECT value FROM json_each(?)))` : '';
  // Bound popularity and completeness bonuses. For equal signals a week-old post scores half as much.
  const published = 'COALESCE(c.published_at,c.created_at)';
  const now = Date.now();
  const recent = new Date(now - 7 * 86400000).toISOString();
  const order = `(8.0 + min(24, like_count*3 + favorite_count*4 + comment_count*2 + min(c.views,150)/30.0)
    + 2 * EXISTS(SELECT 1 FROM interactions i JOIN users a ON a.id=i.user_id AND a.status='active'
      WHERE i.target_type=c.type AND i.target_id=c.id AND i.action IN ('likes','favorites') AND i.created_at>=?)
    + min(length(c.body),400)/200.0 + (length(trim(c.summary))>0) + min(json_array_length(c.tags),2)*0.5
    ${affinity}) / (1 + max(0, julianday(?) - julianday(${published})) / 7.0) DESC,
    ${published} DESC, c.search_id DESC`;
  const recommend = type => list(db, new URLSearchParams({ pageSize: 4 }), {
    fields: contentFields, fieldParams: viewerParams(user), from: `${contentFrom} WHERE ${visible} AND c.type=?`,
    params: [type], order, orderParams: [recent, ...profile, new Date(now).toISOString()]
  }, row => contentItem(row, null)); // Keep viewer flags, omit even the viewer's own moderation notes.
  const blogs = recommend('blog');
  const tools = recommend('tool');
  const requirements = contentList({
    db, user, query: new URLSearchParams({ pageSize: 4, sort: 'latest', stage: 'open' })
  }, 'requirement');
  const users = db.prepare("SELECT COUNT(*) AS total FROM users WHERE status='active'").get().total;
  return {
    blogs: blogs.items, tools: tools.items, requirements: requirements.items,
    stats: { users, blogs: blogs.total, tools: tools.total, requirements: requirements.total }
  };
}

function facets({ db, query }, isTags) {
  const field = isTags ? 'tag.value' : 'c.category';
  const source = contentFrom + (isTags ? ' JOIN json_each(c.tags) tag' : '');
  const type = query.get('type');
  const tag = !isTags && query.get('tag');
  const params = [];
  if (type) params.push(choice(type, types, '内容类型'));
  if (tag) params.push(text(tag, '标签', 24));
  return list(db, query, {
    fields: 'name', order: 'uses DESC, name COLLATE NOCASE',
    from: `(SELECT ${field} name, COUNT(*) uses FROM ${source}
      WHERE ${visible} AND ${field}!='' ${type ? 'AND c.type=?' : ''}
      ${tag ? 'AND EXISTS(SELECT 1 FROM json_each(c.tags) WHERE value=? COLLATE NOCASE)' : ''}
      GROUP BY ${field} COLLATE NOCASE)`,
    params
  }, row => row.name);
}

module.exports = { visible, publicReviews, contentFrom, readContent, published, contentList, home, facets };
