import {
  empty, esc, external, get, href, icon, pagination, session, withQuery
} from './shared.js';
import { toolMark } from './browse.js';
import { rankingHint, ratingLabel } from './ratings.js';
import { infoSummary } from './catalog.js';

function aiCard(item, rank) {
  const { id, title, category, tags, summary, favorited, url } = item;
  const keywords = tags.filter(tag => tag.toUpperCase() !== 'AI').slice(0, 2);
  return `<article class="ai-card panel">
    <div class="ai-top">
      <a class="ai-name" href="${href('tool', id)}" aria-label="${esc(title)}" title="查看工具详情">
        ${toolMark(item)}
        <div><h2>${esc(title)}</h2><small>${esc(keywords.join(' · ') || item.platform)}</small></div>
      </a>
      <button class="icon-button ai-bookmark" data-action="interact" data-kind="favorites" data-type="tool"
        data-id="${esc(id)}" aria-pressed="${favorited}" aria-label="收藏 ${esc(title)}" title="收藏或取消收藏">${icon('bookmark')}</button>
    </div>
    <p class="summary">${esc(summary)}</p>
    ${ratingLabel(item, rank)}
    ${infoSummary(item)}
    <div class="split">
      <span class="ai-kind" data-category="${esc(category)}">${esc(category)}</span>
      ${external(url, '', `data-visit="${esc(id)}" title="在新窗口访问 ${esc(title)}"`)}
    </div>
  </article>`;
}

function aiHeader(keyword, category, saved, ranked) {
  return `<section class="ai-hero">
    <h1>AI 工具集合</h1>
    <p>写代码、查资料、做设计，按用途找工具。</p>
    <form class="ai-search" data-form="filter" data-route="ai-tools" role="search" aria-label="在 AI 工具中搜索">
      ${icon('search')}
      <input name="keyword" type="search" maxlength="100" value="${esc(keyword)}" placeholder="搜索工具名称或用途" aria-label="搜索 AI 工具">
      ${category ? `<input type="hidden" name="category" value="${esc(category)}">` : ''}
      ${saved ? '<input type="hidden" name="saved" value="1">' : ''}
      ${ranked ? '<input type="hidden" name="sort" value="rating">' : ''}
      <button class="btn primary" type="submit">搜索</button>
    </form>
  </section>`;
}

export async function aiTools({ query }) {
  const keyword = query.get('keyword') || '';
  const category = query.get('category') || '';
  const saved = query.get('saved') === '1' ? '1' : '';
  const sort = query.get('sort') === 'rating' ? 'rating' : '';
  const filters = { keyword, category, saved, sort };
  const params = { type: 'tool', tag: 'AI', keyword, category, sort, page: query.get('page') || 1, pageSize: 15 };
  const [data, categories] = await Promise.all([
    get(withQuery(saved ? '/users/me/favorites' : '/tools', params)),
    get('/categories?type=tool&tag=AI&pageSize=100')
  ]);
  const change = updates => esc(withQuery('#ai-tools', { ...filters, ...updates }));
  const choices = [...new Set(['', ...categories.items, category])];
  const links = choices.map(value => {
    const active = value === category;
    return `<a href="${change({ category: value })}" ${active ? 'aria-current="page"' : ''}>
      ${esc(value || '全部')}${active ? `<small>${data.total}</small>` : ''}</a>`;
  }).join('');
  const savedLink = session.user ? `<a class="btn small" href="${change({ saved: saved ? '' : '1' })}"
    ${saved ? 'aria-current="page"' : ''}>${icon('bookmark')}只看收藏</a>` : '';
  const submit = `<a class="btn small" href="#publish/tool?tag=AI">${icon('plus')}提交工具</a>`;
  const reset = '<a class="plain" href="#ai-tools">清空筛选</a>';
  const ranking = `<a class="btn small" href="${change({ sort: sort ? '' : 'rating' })}">${icon('star')}${sort ? '退出评分榜' : '评分榜'}</a>`;
  const blank = sort ? empty('暂无上榜工具', '当前范围还没有公开评价。', reset)
    : keyword || category || params.page > 1 ? empty('没有匹配的 AI 工具', '试试其他关键词或分类。', reset)
    : saved ? empty('还没有收藏 AI 工具', '点击工具卡片上的书签，常用工具就会出现在这里。', '<a class="btn" href="#ai-tools">浏览全部</a>')
      : empty('还没有 AI 工具', '提交带 AI 标签的工具，审核通过后即可在这里看到。', submit);
  const first = (data.page - 1) * data.pageSize + 1;
  return `${aiHeader(keyword, category, saved, sort)}
    <div class="split ai-controls">
      <nav class="ai-filters" aria-label="AI 工具分类">${links}</nav>
      <div class="actions">${keyword ? reset : ''}${ranking}${savedLink}${submit}</div>
    </div>
    ${sort ? rankingHint : ''}
    ${data.items.length ? `<div class="ai-grid" ${saved ? 'data-saved-only' : ''}>${data.items.map((item, i) => aiCard(item, sort ? first + i : 0)).join('')}</div>` : `<section class="panel">${blank}</section>`}
    ${pagination(data)}`;
}
