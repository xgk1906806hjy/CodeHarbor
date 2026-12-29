const { choice, fail, pageOptions, requireUser } = require('./common');
const { contentFrom, visible } = require('./queries');

const sorts = ['views', 'interactions', 'likes', 'favorites', 'comments'];
const adminFields = ['visits', 'registrations', 'authors', 'published', 'blogs', 'tools', 'requirements',
  'moderated', 'reports', 'resolved'];

// Both the trend and the ranking use the same public scope and effective interactions.
// Revoking a like or hiding a comment removes it from its original UTC day.
function activity(scope) {
  return `WITH scope AS (${scope}), events(content_id,day,metric,n) AS (
    SELECT c.id,v.day,CASE WHEN c.type='tool' THEN 'visits' ELSE 'views' END,v.views
      FROM scope c JOIN content_daily_views v ON v.content_id=c.id
      WHERE v.day>=:start AND v.day<:end
    UNION ALL
    SELECT c.id,substr(i.created_at,1,10),i.action,1
      FROM scope c JOIN interactions i ON i.target_type=c.type AND i.target_id=c.id
      JOIN users a ON a.id=i.user_id AND a.status='active'
      WHERE i.action IN ('likes','favorites') AND i.created_at>=:start AND i.created_at<:end
    UNION ALL
    SELECT c.id,substr(m.created_at,1,10),'comments',1
      FROM scope c JOIN visible_comments m ON m.content_id=c.id
      WHERE m.created_at>=:start AND m.created_at<:end
  )`;
}

function period({ db, query }, fields) {
  const seen = new Set();
  for (const key of query.keys()) {
    if (!fields.includes(key) || seen.has(key)) fail(400, '统计参数无效');
    seen.add(key);
  }
  const days = Number(choice(query.get('days') ?? '7', ['7', '30'], '统计周期'));
  const now = Date.now();
  const date = offset => new Date(now + offset * 86400000).toISOString().slice(0, 10);
  const trafficStartedAt = db.prepare('SELECT started_at FROM insight_tracking WHERE id=1').get().started_at;
  const range = { days, from: date(1 - days), to: date(0), trafficStartedAt };
  return { range, params: { start: range.from, end: date(1) } };
}

function trend(db, period, events, params, platform) {
  const fields = platform ? [...sorts, ...adminFields] : sorts;
  const summary = Object.fromEntries(fields.map(key => [key, 0]));
  const start = Date.parse(period.from);
  const dates = new Map();
  for (let i = 0; i < period.days; i++) {
    const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
    const row = { day, ...summary };
    // Pre-upgrade traffic has no dates. Do not distribute it across this interval.
    if (day < period.trafficStartedAt.slice(0, 10)) {
      row.views = null;
      if (platform) row.visits = null;
    }
    dates.set(day, row);
  }
  const counts = db.prepare(events + ' SELECT day,metric,sum(n) AS total FROM events GROUP BY day,metric').all(params);
  for (const { day, metric, total } of counts) dates.get(day)[metric] = total;
  if (platform) {
    const merge = sql => {
      for (const row of db.prepare(sql).all(params)) Object.assign(dates.get(row.day), row);
    };
    merge(`SELECT substr(c.published_at,1,10) AS day, count(*) AS published,
      count(DISTINCT c.author_id) AS authors, sum(c.type='blog') AS blogs, sum(c.type='tool') AS tools,
      sum(c.type='requirement') AS requirements FROM ${contentFrom}
      WHERE ${visible} AND c.published_at>=:start AND c.published_at<:end GROUP BY day`);
    merge(`SELECT substr(created_at,1,10) AS day, count(*) AS registrations FROM users
      WHERE id!='harbor-editor' AND created_at>=:start AND created_at<:end GROUP BY day`);
    merge(`SELECT substr(created_at,1,10) AS day, count(*) AS moderated FROM moderation_logs
      WHERE action IN ('approve','reject','hide','restore') AND created_at>=:start AND created_at<:end GROUP BY day`);
    merge(`SELECT substr(created_at,1,10) AS day, count(*) AS reports FROM reports
      WHERE created_at>=:start AND created_at<:end GROUP BY day`);
    merge(`SELECT substr(resolved_at,1,10) AS day, count(*) AS resolved FROM reports
      WHERE resolved_at>=:start AND resolved_at<:end GROUP BY day`);
  }
  for (const row of dates.values()) {
    row.interactions = row.likes + row.favorites + row.comments;
    for (const field of fields) summary[field] += row[field] ?? 0;
  }
  if (platform) {
    summary.authors = db.prepare(`SELECT count(DISTINCT c.author_id) AS n FROM ${contentFrom}
      WHERE ${visible} AND c.published_at>=:start AND c.published_at<:end`).get(params).n;
  }
  return { ...period, summary, daily: [...dates.values()] };
}

function blogInsights(ctx) {
  const { db, query, user } = ctx;
  const owner = requireUser(user);
  if (query.has('authorId') || query.has('userId')) fail(403, '仅可查看本人的博客数据');
  const { range, params } = period(ctx, ['days', 'sort', 'page', 'pageSize']);
  params.owner = owner;
  const sort = choice(query.get('sort') ?? 'views', sorts, '排名指标');
  const { page, pageSize } = pageOptions(query);
  const from = `${contentFrom} WHERE ${visible} AND c.type='blog' AND c.author_id=:owner`;
  const totals = db.prepare(`SELECT count(*) AS articles,coalesce(sum(c.views),0) AS views FROM ${from}`).get({ owner });
  const events = activity(`SELECT c.id,c.type,c.title,c.published_at,c.search_id FROM ${from}`);
  const items = db.prepare(`${events}
    SELECT c.id,c.title,c.published_at AS publishedAt,
      coalesce(sum(e.n) FILTER(WHERE e.metric='views'),0) AS views,
      count(*) FILTER(WHERE e.metric='likes') AS likes,
      count(*) FILTER(WHERE e.metric='favorites') AS favorites,
      count(*) FILTER(WHERE e.metric='comments') AS comments,
      count(*) FILTER(WHERE e.metric IN ('likes','favorites','comments')) AS interactions
    FROM scope c LEFT JOIN events e ON e.content_id=c.id GROUP BY c.id
    ORDER BY ${sort} DESC,c.published_at DESC,c.search_id DESC LIMIT :limit OFFSET :offset`)
    .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize });
  return {
    ...trend(db, range, events, params, false), totals, sort,
    articles: { items, page, pageSize, total: totals.articles }
  };
}

// The admin dispatcher checks both session and role before calling this function.
function adminInsights(ctx) {
  const { db } = ctx;
  const { range, params } = period(ctx, ['days']);
  const events = activity(`SELECT c.id,c.type FROM ${contentFrom} WHERE ${visible}`);
  const queue = db.prepare(`SELECT
    (SELECT count(*) FROM contents WHERE deleted_at IS NULL AND status='pending') AS pending,
    (SELECT count(*) FROM ai_candidates WHERE status='pending') AS catalog,
    (SELECT count(*) FROM reports WHERE status='open') AS reports`).get();
  return { ...trend(db, range, events, params, true), queue: { ...queue } };
}

module.exports = { blogInsights, adminInsights };
