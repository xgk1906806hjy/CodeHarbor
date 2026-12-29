import { empty, esc, get, href, options, pageHeader, pagination, replaceParams, withQuery } from './shared.js';

const articleMetrics = { views: '博客阅读', interactions: '互动合计', likes: '点赞', favorites: '收藏', comments: '评论' };
const platformMetrics = {
  registrations: '新增注册', authors: '活跃作者', published: '内容发布', blogs: '博客发布', tools: '工具发布',
  requirements: '需求发布', ...articleMetrics, visits: '工具访问', moderated: '审核操作', reports: '新增举报', resolved: '处理举报'
};
const number = value => value === null ? '未采集' : value.toLocaleString('zh-CN');
const change = values => esc(replaceParams(values));

function ranges(days) {
  return `<nav class="insight-period" aria-label="统计周期">${[7, 30].map(n =>
    `<a ${days === n ? 'aria-current="true"' : ''} href="${change({ days: n, page: '' })}">近 ${n} 天</a>`
  ).join('')}</nav>`;
}

function selectMetric(data, platform, metric, sort = false) {
  const optionsMap = platform ? platformMetrics : articleMetrics;
  return `<form class="inline" data-form="filter" data-route="${platform ? 'admin' : 'me'}">
    <input type="hidden" name="tab" value="insights">
    <input type="hidden" name="days" value="${data.days}">
    ${platform ? '' : sort ? `<input type="hidden" name="metric" value="${metric}">`
      : `<input type="hidden" name="sort" value="${data.sort}"><input type="hidden" name="page" value="${data.articles.page}">`}
    <label>${sort ? '按' : '指标'}
      <select name="${sort ? 'sort' : 'metric'}" aria-label="${sort ? '排名指标' : '趋势指标'}" data-auto-filter>
        ${options(optionsMap, sort ? data.sort : metric)}
      </select>
      ${sort ? '降序' : ''}
    </label>
  </form>`;
}

function trend(data, platform, metric) {
  const points = data.daily.map(row => ({ day: row.day, value: row[metric] }));
  const peak = Math.max(1, ...points.map(p => p.value || 0));
  const max = peak > 1 ? Math.ceil(peak / 2) * 2 : 1;
  const bars = points.map(({ day, value }, i) => {
    const side = i < points.length / 3 ? 'start' : i > points.length * 2 / 3 ? 'end' : '';
    return `<li class="${side} ${value === null ? 'missing' : ''}">
      <i style="height:${100 * value / max}%"></i><span>${day.slice(5)} · ${number(value)}</span>
    </li>`;
  }).join('');
  const label = platformMetrics[metric];
  const noData = platform ? !Object.values(data.summary).some(Boolean) : !data.summary.views && !data.summary.interactions;
  const partial = data.trafficStartedAt > data.from + 'T00:00:00.000Z';
  return `<section class="panel insight-trend">
    <div class="panel-head">
      <h2>${label}趋势 <small>本期${metric === 'authors' ? '去重' : '合计'} ${number(data.summary[metric])}</small></h2>
      ${selectMetric(data, platform, metric)}
    </div>
    <div class="insight-body">
      ${noData ? `<p class="hint">${platform ? '这段时间没有运营记录' : '这段时间暂无已记录的阅读和互动'}，可切换统计周期。</p>` : ''}
      <div class="insight-plot" aria-hidden="true">
        <div class="insight-scale"><span>${number(max)}</span><span>${max === 1 ? '' : number(max / 2)}</span><span>0</span></div>
        <ol class="insight-bars">${bars}</ol>
        <div class="insight-axis"><span>${data.from.slice(5)}</span><span>${points[Math.floor(points.length / 2)].day.slice(5)}</span><span>${data.to.slice(5)}</span></div>
      </div>
      ${partial ? `<p class="hint">流量历史不足。${platform ? '阅读和工具访问' : '阅读'}从 ${esc(data.trafficStartedAt.slice(0, 16).replace('T', ' '))} UTC 起按日记录，斜纹表示未采集的日期。</p>` : ''}
      <details><summary>查看每日${label}数值</summary><dl class="insight-days">
        ${points.map(p => `<div><dt>${p.day}</dt><dd>${number(p.value)}</dd></div>`).join('')}
      </dl></details>
    </div>
  </section>`;
}

function ranking(data, metric) {
  const { items, page, pageSize } = data.articles;
  return `<section class="panel">
    <div class="panel-head"><h2>文章排名</h2>${selectMetric(data, false, metric, true)}</div>
    <ol class="insight-rank">${items.map((item, i) => `<li>
      <div><b>${(page - 1) * pageSize + i + 1}</b><a href="${href('blog', item.id)}">${esc(item.title)}</a></div>
      <dl>${Object.entries(articleMetrics).map(([key, label]) =>
        `<div${data.sort === key ? ' class="selected"' : ''}><dt>${label}</dt><dd>${number(item[key])}</dd></div>`
      ).join('')}</dl>
    </li>`).join('')}</ol>
    ${!items.length ? empty('本页没有文章', '', `<a class="btn" href="${change({ page: 1 })}">返回第一页</a>`) : ''}
    ${pagination(data.articles)}
  </section>`;
}

function breakdown(summary) {
  const rows = [
    ['发布', 'blogs', 'tools', 'requirements'], ['流量', 'views', 'visits'],
    ['互动', 'likes', 'favorites', 'comments'], ['治理', 'moderated', 'reports', 'resolved']
  ];
  return `<section class="panel">
    <div class="panel-head"><h2>运营明细</h2><small>选择指标查看趋势</small></div>
    ${rows.map(([name, ...keys]) => `<div class="insight-breakdown"><strong>${name}</strong>${keys.map(key =>
      `<a href="${change({ metric: key })}">${platformMetrics[key]} <b>${number(summary[key])}</b></a>`
    ).join('')}</div>`).join('')}
  </section>`;
}

export async function insights(query, platform, tabs) {
  const params = { days: query.get('days') || '7' };
  if (!platform) Object.assign(params, { page: query.get('page') || 1, pageSize: 10, sort: query.get('sort') || 'views' });
  const data = await get(withQuery(platform ? '/admin/insights' : '/users/me/insights', params));
  const labels = platform ? platformMetrics : articleMetrics;
  const metric = Object.hasOwn(labels, query.get('metric')) ? query.get('metric') : platform ? 'registrations' : 'views';
  const title = platform ? '运营数据看板' : '博主数据中心';
  const subtitle = platform ? '查看社区增长和运营情况。待办数量不随统计周期变化。'
    : `当前公开 ${number(data.totals.articles)} 篇博客，累计阅读 ${number(data.totals.views)} 次。`;
  const actions = platform
    ? `<a class="btn" href="#admin?tab=contents&status=pending">待审核 ${number(data.queue.pending)}</a>
       ${data.queue.catalog ? `<a class="btn" href="#admin?tab=ai-candidates&status=pending">目录待审 ${number(data.queue.catalog)}</a>` : ''}
       <a class="btn" href="#admin?tab=reports&status=open">待处理举报 ${number(data.queue.reports)}</a>`
    : '<a class="btn primary" href="#publish/blog">写博客</a>';
  const header = `${pageHeader(title, subtitle, actions)}
    <section class="panel"><div class="panel-head">${tabs}${ranges(data.days)}</div>`;
  if (!platform && !data.totals.articles) {
    return `${header}${empty('还没有公开博客', '发布第一篇博客后，可在这里查看阅读与互动。')}</section>`;
  }
  const cards = platform ? ['registrations', 'authors', 'published', 'interactions'] : ['views', 'likes', 'favorites', 'comments'];
  return `${header}
    <div class="insight-cards">${cards.map(key =>
      `<a href="${change({ metric: key })}" ${metric === key ? 'aria-current="true"' : ''}>${labels[key]}
        <strong>${number(data.summary[key])}</strong></a>`
    ).join('')}</div>
    <div class="insight-note hint">${data.from} 至 ${data.to} · 按 UTC 自然日统计，今天截至当前时间。</div>
    </section>
    ${trend(data, platform, metric)}
    ${platform ? breakdown(data.summary) : ranking(data, metric)}
    <div class="hint insight-note">
      ${platform ? '新增注册不含演示作者。内容按当前公开作品的发布时间统计，期内发布过作品的作者去重计为活跃作者。工具访问按打开链接次数计算。审核操作含通过、驳回、下架和恢复。新增与处理举报分别按提交日和处理日统计。' : ''}
      博客阅读按非作者打开公开详情的次数计算。互动合计为本期创建且当前有效的内容点赞、收藏和评论。作品撤回、互动取消或账号停用会影响统计。
    </div>`;
}
