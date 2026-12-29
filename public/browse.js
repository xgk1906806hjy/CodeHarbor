import {
  author, date, empty, esc, get, href, icon, isOwner, options, pageHeader,
  pagination, replaceParams, imageURL, segment, session, stages, statusNames, types, withQuery
} from './shared.js';
import { rankingHint, ratingLabel } from './ratings.js';

export const byRoute = Object.fromEntries(Object.entries(types).map(([key, value]) => [value.route, key]));
const introductions = {
  blog: '工程实践、踩坑记录与技术见解。',
  tool: '找到适合你的开源项目、在线工具和开发资源。',
  requirement: '寻找协作者，或参与感兴趣的开发项目。'
};

export function publishButton(type, extra = '') {
  const { route, create } = types[type];
  return `<a href="#publish/${type}" id="${route}-publish" class="btn primary ${extra}">${icon('plus')}${create}</a>`;
}

export function tags(values) {
  return values.map(value => `<a class="tag" href="#search?tag=${segment(value)}">${esc(value)}</a>`).join('');
}

export function badges(item) {
  const state = item.status !== 'published' ? `<span class="badge ${item.status}">${statusNames[item.status]}</span>` : '';
  const stage = item.type === 'requirement' && item.status === 'published'
    ? `<span class="badge ${item.stage}">${stages[item.stage]}</span>` : '';
  return `<span class="badge ${item.type}">${esc(item.category || types[item.type].name)}</span>${state}${stage}`;
}

export function budget({ budget: min, budgetMax: max }) {
  if (!min) return '预算面议';
  const start = '¥ ' + min.toLocaleString('zh-CN');
  return max > min ? start + ' – ' + max.toLocaleString('zh-CN') : start;
}

export function watchButton(item) {
  if (item.type !== 'requirement' || item.status !== 'published') return '';
  return `<button class="btn small toggle" data-action="interact" data-kind="watch" data-id="${esc(item.id)}"
    aria-pressed="${item.watching}">${icon('bell')}<span>${item.watching ? '取消关注需求' : '关注需求'}</span></button>`;
}

export function managementLinks(item) {
  if (!isOwner(item.author)) return '';
  const editLink = item.status === 'hidden' ? '' :
    `<a href="#edit/${item.type}/${segment(item.id)}" class="btn small">编辑</a>`;
  return `${editLink}<button class="plain danger-text" data-action="delete-content" data-type="${item.type}" data-id="${esc(item.id)}">删除</button>`;
}

export function contentCard(item, manage = false, rank = 0) {
  const { type, title, id, summary, stats, updatedAt, platform, language, deadline } = item;
  const cover = type === 'blog' && imageURL(item.coverUrl);
  const route = href(type, id);
  const metadata = type === 'requirement'
    ? `<strong class="budget">${budget(item)}</strong><span>${stats.responses} 人响应</span>${deadline ? `<span>期望 ${esc(deadline)} 完成</span>` : ''}`
    : type === 'tool' ? `<span>${[platform, language].filter(Boolean).map(esc).join(' · ')}</span>` : '';
  return `<article class="content-card ${type}-card">
    <div>
      <div class="inline">${badges(item)}${metadata}${type === 'tool' && item.status === 'published' ? ratingLabel(item, rank) : ''}</div>
      <h3><a href="${route}">${esc(title)}</a></h3>
      ${summary ? `<p class="summary">${esc(summary)}</p>` : ''}
      ${item.tags.length ? `<div class="inline tags">${tags(item.tags)}</div>` : ''}
      ${manage && item.moderationNote ? `<p class="notice">审核意见 · ${esc(item.moderationNote)}</p>` : ''}
      <div class="meta">
        ${author(item.author)}${date(updatedAt)}
        <span class="metrics">
          ${type !== 'requirement' ? `<span>${stats.views} ${type === 'tool' ? '访问' : '浏览'}</span>` : ''}
          <span>${stats.likes} 赞</span><span>${stats.favorites} 收藏</span><span>${stats.comments} 评论</span>
        </span>
        ${manage ? `<div class="actions">${managementLinks(item)}</div>` : watchButton(item)}
      </div>
    </div>
    ${cover ? `<a class="cover" href="${route}" tabindex="-1" aria-hidden="true"><img src="${esc(cover.href)}" alt="" loading="lazy" /></a>` : ''}
  </article>`;
}

export function listResult(data, { manage = false, blank = empty('暂时没有内容'), pageKey = 'page', ranked = false } = {}) {
  const first = (data.page - 1) * data.pageSize + 1;
  return `${data.items.length ? data.items.map((item, i) => contentCard(item, manage, ranked ? first + i : 0)).join('') : blank}
    ${pagination(data, pageKey)}`;
}

function homeSection(type, title, items) {
  const { icon: symbol, route, create } = types[type];
  const rows = items.map(item => {
    if (type === 'blog') return contentCard(item);
    const info = type === 'requirement'
      ? `<strong class="budget">${budget(item)}</strong> · ${item.stats.responses} 人响应`
      : `${esc(item.platform || item.category)} · ${item.stats.favorites} 人收藏`;
    return `<a class="compact-row" href="${href(type, item.id)}">
      ${type === 'tool' ? toolMark(item) : ''}
      <span><strong>${esc(item.title)}</strong><small>${info}</small></span>
    </a>`;
  }).join('');
  return `<section class="panel home-${type}">
    <div class="panel-head"><h2><span class="symbol ${type}">${icon(symbol)}</span>${title}</h2>
      <a href="#${route}" class="more">查看全部 ${icon('arrow')}</a></div>
    ${rows || empty(`暂无${types[type].name}`, '', `<a class="btn" href="#publish/${type}">${create}</a>`)}
  </section>`;
}

export function toolMark(item) {
  return item.iconUrl
    ? `<span class="app-icon brand-icon"><img src="${esc(item.iconUrl)}" width="32" height="32" alt=""></span>`
    : `<span class="app-icon" aria-hidden="true">${esc(Array.from(item.title)[0].toUpperCase())}</span>`;
}

function homeActivity(data, following) {
  const links = session.user ? `<div class="tabs">
    <a href="${esc(replaceParams({ feed: '' }))}" class="${following ? '' : 'selected'}">最新发布</a>
    <a href="${esc(replaceParams({ feed: 'following' }))}" class="${following ? 'selected' : ''}">关注动态</a>
  </div>` : '<a class="more" href="#search?sort=latest">更多动态</a>';
  const rows = data.items?.map(item => `<a class="activity" href="${href(item.type, item.id)}">
    <span class="badge ${item.type}">${types[item.type].name}</span>
    <strong>${esc(item.title)}</strong><small>${esc(item.author.nickname || item.author.username)}</small>
    ${date(item.publishedAt || item.createdAt, true)}</a>`).join('');
  const blank = data instanceof Error
    ? empty('动态加载失败', data.message, '<button class="btn" data-action="retry">重新加载</button>')
    : empty(following ? '暂时没有关注动态' : '还没有发布动态', following ? '关注感兴趣的作者，在这里查看他们的近况。' : '');
  return `<section class="panel">
    <div class="panel-head"><h2><span class="symbol blog">${icon('clock')}</span>每日资讯</h2>${links}</div>
    ${rows || blank}
    ${following && rows ? '<a class="bottom-link" href="#search?following=1&sort=latest">全部关注动态</a>' : ''}
  </section>`;
}

export async function home({ query }) {
  const following = Boolean(session.user && query.get('feed') === 'following');
  const personalized = Boolean(session.user && query.get('personalized') !== '0');
  const [data, activity] = await Promise.all([
    get(personalized ? '/home' : '/home?personalized=0'),
    get('/search?pageSize=5&sort=latest' + (following ? '&following=1' : '')).catch(err => err)
  ]);
  const { stats, blogs, tools, requirements } = data;
  return `<section class="hero">
      <div class="hero-copy">
        <div class="eyebrow">CODEHARBOR <span></span> 开发者社区</div>
        <h1>让每一次分享，<wbr>连接下一次协作</h1>
        <p>读技术博客，发现好工具，和开发者一起实现想法。</p>
        <div class="actions">
          <a class="btn" id="hero-publish" href="#publish/blog">${icon('plus')}写博客</a>
          <a class="btn" href="#publish/tool">提交工具</a>
          <a class="btn" href="#publish/requirement">发布需求</a>
        </div>
      </div>
    </section>
    <div class="stats panel">
      <span>社区开发者<strong>${stats.users.toLocaleString('zh-CN')}</strong></span>
      <a href="#blog">技术博客<strong>${stats.blogs.toLocaleString('zh-CN')}</strong></a>
      <a href="#toolbox">开发工具<strong>${stats.tools.toLocaleString('zh-CN')}</strong></a>
      <a href="#requirements?stage=open">开放需求<strong>${stats.requirements.toLocaleString('zh-CN')}</strong></a>
    </div>
    ${session.user ? `<div class="split recommendation-mode">
      <span>${personalized ? '根据你的关注、点赞和收藏推荐' : '根据时效、内容完整度和社区互动推荐'}</span>
      <a class="more" href="${esc(replaceParams({ personalized: personalized ? '0' : '' }))}">${personalized ? '切换到社区推荐' : '切换到个性化推荐'}</a>
    </div>` : ''}
    <div class="home-grid">
      ${homeSection('blog', '推荐博客', blogs)}
      <div class="column">${homeSection('tool', '热门工具', tools)}${homeSection('requirement', '最新需求', requirements)}</div>
    </div>
    ${homeActivity(activity, following)}`;
}

const sortNames = { relevance: '综合排序', latest: '最新发布', updated: '最近更新', hot: '热度最高', favorites: '收藏最多' };
const contentKinds = { '': '全部类型', blog: '博客', tool: '工具', requirement: '需求' };

function listFilters({ route, query }, selectedType, categories, popularTags) {
  const global = route === 'search';
  const sorts = route === 'toolbox' ? { ...sortNames, rating: '评分榜' } : sortNames;
  const selected = key => esc(query.get(key));
  const field = (key, label, attrs = '') => `<label>${label}<input name="${key}" value="${selected(key)}" ${attrs}></label>`;
  const suggestions = values => values.map(value => `<option value="${esc(value)}"></option>`).join('');
  const active = ['category', 'tag', 'platform', 'language', 'minBudget', 'maxBudget', 'stage', 'from', 'to', 'following'].filter(key => query.get(key));
  const criteria = [
    field('category', selectedType === 'tool' ? '工具类型' : '分类', 'list="categories" maxlength="32" placeholder="全部分类"'),
    field('tag', selectedType === 'requirement' ? '技术栈' : '标签', 'list="popular-tags" maxlength="24" placeholder="任何标签"'),
    field('from', '发布开始日期', 'type="date"'),
    field('to', '发布结束日期', 'type="date"')
  ];
  if (selectedType === 'tool') criteria.push(
    field('platform', '平台', 'maxlength="64" placeholder="如 macOS"'),
    field('language', '语言', 'maxlength="64" placeholder="如 TypeScript"')
  );
  if (selectedType === 'requirement') criteria.push(
    `<label>需求状态<select name="stage">${options({ '': '全部状态', ...stages }, query.get('stage'))}</select></label>`,
    field('minBudget', '最低预算（元）', 'type="number" min="0" max="1000000000"'),
    field('maxBudget', '最高预算（元）', 'type="number" min="0" max="1000000000"')
  );
  if (session.user) criteria.push(`<label>作者范围<select name="following">
    <option value="">所有人</option><option value="1"${query.get('following') === '1' ? ' selected' : ''}>我关注的</option>
  </select></label>`);
  return `<form data-form="filter" class="filters" data-route="${route}">
    <div class="search-row">
      <input name="keyword" type="search" aria-label="关键词" maxlength="100" placeholder="输入关键词" value="${selected('keyword')}">
      ${global ? `<select name="type" aria-label="内容类型" data-auto-filter>${options(contentKinds, selectedType)}</select>` : ''}
      <select name="sort" aria-label="排序方式" data-auto-filter>${options(sorts, query.get('sort') || (global ? 'relevance' : 'latest'))}</select>
      <button class="btn primary" type="submit">${icon('search')}搜索</button>
    </div>
    <details ${active.length ? 'open' : ''}>
      <summary>${icon('filter')}筛选条件${active.length ? `（${active.length}）` : ''}${icon('chevron')}</summary>
      <div class="filter-grid">${criteria.join('')}</div>
      ${selectedType === 'requirement' ? '<p class="hint">预算区间有交集即可匹配，面议按 0 元筛选。</p>' : ''}
      <div class="actions"><button class="btn" type="submit">应用筛选</button>
        <a class="plain" href="#${route}">清空条件</a></div>
    </details>
    <datalist id="categories">${suggestions(categories)}</datalist>
    <datalist id="popular-tags">${suggestions(popularTags)}</datalist>
    <p class="error-message" role="alert"></p>
  </form>`;
}

export async function browse(context) {
  const { route, query } = context;
  const type = byRoute[route];
  const selectedType = type || query.get('type') || '';
  const title = type ? types[type].title : '全站搜索';
  const desc = type ? introductions[type] : '搜索社区里的文章、工具和需求。';
  const params = new URLSearchParams();
  const allowed = ['keyword', 'category', 'tag', 'from', 'to', 'sort', 'page', 'following'];
  if (!type) allowed.push('type');
  if (selectedType === 'tool') allowed.push('platform', 'language');
  if (selectedType === 'requirement') allowed.push('minBudget', 'maxBudget', 'stage');
  for (const key of allowed) if (query.get(key)) params.set(key, query.get(key));
  params.set('pageSize', 10);
  if (!params.has('sort')) params.set('sort', type ? 'latest' : 'relevance');
  const facet = { pageSize: 100, type: selectedType };
  const [data, categories, popularTags] = await Promise.all([
    get(withQuery(type ? types[type].path : '/search', params)),
    get(withQuery('/categories', facet)).catch(() => ({ items: [] })),
    get(withQuery('/tags', facet)).catch(() => ({ items: [] }))
  ]);
  const publish = Object.hasOwn(types, selectedType) ? selectedType : 'blog';
  const noData = empty('没有匹配的内容', '请尝试更短的关键词，或调整筛选条件。',
    `<a class="btn" href="#${route}">重置搜索</a><a class="btn primary" href="#publish/${publish}">${types[publish].create}</a>`);
  const collection = type === 'tool' ? `<a class="btn collection-link" href="#ai-tools">${icon('sparkles')}AI 工具集合</a>` : '';
  const ranked = type === 'tool' && query.get('sort') === 'rating';
  const ranking = type === 'tool' ? `<a class="btn" href="${esc(replaceParams({ sort: ranked ? '' : 'rating', page: '' }))}">${icon('star')}${ranked ? '退出评分榜' : '评分榜'}</a>` : '';
  const blank = ranked ? empty('暂无上榜工具', '当前范围还没有公开评价。', '<a class="btn" href="#toolbox">浏览全部工具</a>') : noData;
  return `${pageHeader(title, desc, type ? ranking + collection + publishButton(type) : '')}
    <section class="panel">
      ${listFilters(context, selectedType, categories.items, popularTags.items)}
      ${ranked ? rankingHint : ''}
      <div class="result-info"><span>共 ${data.total} 条结果</span>
        ${query.size ? `<a href="#${route}">重置</a>` : ''}
        ${query.get('page') > 1 ? `<a href="${esc(replaceParams({ page: 1 }))}">回到第一页</a>` : ''}
      </div>
      <div id="feed">${listResult(data, { blank, ranked })}</div>
    </section>`;
}
