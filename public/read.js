import {
  author, confirmAction, date, empty, error, esc, external, get, href, icon, isAdmin,
  isOwner, navigate, openForm, pagination, parseRoute, reload, replaceParams, resource, imageURL, segment,
  session, stages, toast, types, withQuery, write
} from './shared.js';
import { badges, budget, byRoute, managementLinks, tags, watchButton } from './browse.js';
import { followButton } from './account.js';
import { renderMarkdown } from './markdown.js';
import { moderationButtons } from './admin.js';

const attrs = (type, id) => `data-type="${type}" data-id="${esc(id)}"`;
const reportButton = (type, id) =>
  `<button class="plain" data-action="report" ${attrs(type, id)}>举报</button>`;

function toggleLabel(action, active, count) {
  const like = action === 'likes';
  const label = like ? (active ? '已点赞' : '点赞') : (active ? '已收藏' : '收藏');
  return `${icon(like ? 'star' : 'bookmark')}${label} ${count}`;
}

function toggleButton(action, type, id, active, count) {
  return `<button class="btn small toggle" data-action="interact" data-kind="${action}" ${attrs(type, id)}
    aria-pressed="${active}">${toggleLabel(action, active, count)}</button>`;
}

function actions(item) {
  const { type, id, stats, liked, favorited } = item;
  const isPublic = item.status === 'published';
  return `<div class="actions reading-actions">
    ${isPublic ? toggleButton('likes', type, id, liked, stats.likes) +
      toggleButton('favorites', type, id, favorited, stats.favorites) : ''}
    ${isPublic && !isOwner(item.author) ? reportButton(type, id) : ''}
    ${managementLinks(item)}
    ${isAdmin() ? moderationButtons(type, id, item.status) : ''}
  </div>`;
}

function authorPanel(item, info) {
  return `<section class="panel author-info">
    <div class="split">${author(item.author)}${followButton(item.author, info?.following)}</div>
    ${item.author.bio ? `<p class="user-text">${esc(item.author.bio)}</p>` : ''}
    ${info ? `<div class="meta"><span><b data-followers>${info.stats.followers}</b> 粉丝</span>
      <span><b>${info.stats.blogs + info.stats.tools + info.stats.requirements}</b> 公开作品</span></div>` : ''}
  </section>`;
}

function toolDetails(item) {
  const visit = item.status === 'published' ? `data-visit="${esc(item.id)}"` : '';
  return `<section class="context-box">
    <div class="inline">
      ${item.platform ? `<span>平台 · ${esc(item.platform)}</span>` : ''}
      ${item.language ? `<span>语言 · ${esc(item.language)}</span>` : ''}
    </div>
    <div class="actions">${external(item.url, '打开工具', visit)}${external(item.sourceUrl, '查看源码')}</div>
  </section>`;
}

function requirementDetails(item) {
  const own = isOwner(item.author);
  const { stage } = item;
  const transitions = stage === 'open' ? ['discussing', 'completed', 'closed']
    : stage === 'discussing' ? ['completed', 'closed'] : [];
  const controls = own
    ? transitions.map(next => `<button class="btn small" data-action="stage" data-id="${esc(item.id)}" data-next="${next}">${next === 'closed' ? '关闭需求' : '标记为' + stages[next]}</button>`).join('')
    : `<button class="btn primary" data-action="respond" data-id="${esc(item.id)}" ${item.responded || stage !== 'open' ? 'disabled' : ''}>
      ${item.responded ? '已响应' : stage === 'open' ? '我有兴趣' : '已停止招募'}</button>`;
  return `<section class="context-box">
    <div class="inline">
      <strong class="budget">${budget(item)}</strong>
      ${item.deadline ? `<span>期望完成时间 · ${esc(item.deadline)}</span>` : ''}
      <span>${item.stats.responses} 人响应</span>
    </div>
    ${item.status === 'published' ? `<div class="actions">${controls}${watchButton(item)}</div>` : ''}
    <p class="hint">平台仅提供信息撮合，不代收款项或提供担保。请核实对方身份，谨慎分享联系方式。</p>
  </section>`;
}

function relatedList(item, result) {
  const rows = result?.items.filter(entry => entry.id !== item.id).slice(0, 4);
  if (!rows?.length) return '';
  return `<section class="panel side-panel">
    <h2>${item.type === 'blog' ? '相关文章' : '更多' + types[item.type].name}</h2>
    ${rows.map(entry => `<a href="${href(entry.type, entry.id)}">${esc(entry.title)}</a>`).join('')}
  </section>`;
}

function comments(item, result) {
  if (!result) return '';
  if (result instanceof Error) return empty('评论加载失败', result.message, '<button class="btn" data-action="retry">重试</button>');
  const rows = result.items.map(comment => `<article class="comment">
    <div class="meta">${author(comment.author)}${date(comment.createdAt, true)}</div>
    <p class="user-text">${esc(comment.body)}</p>
    <div class="actions">
      ${toggleButton('likes', 'comment', comment.id, comment.liked, comment.likes)}
      ${isOwner(comment.author)
        ? `<button class="plain danger-text" data-action="delete-comment" data-id="${esc(comment.id)}">删除评论</button>`
        : reportButton('comment', comment.id)}
      ${isAdmin() ? moderationButtons('comment', comment.id, 'published') : ''}
    </div>
  </article>`).join('');
  const form = session.user ? `<form data-form="comment" data-owner="${esc(session.user.id)}" ${attrs(item.type, item.id)}>
      <textarea name="body" aria-label="评论内容" placeholder="分享看法或补充使用经验…" maxlength="2000" rows="3" required></textarea>
      <p class="error-message" role="alert"></p>
      <button class="btn primary" type="submit">发表评论</button>
    </form>` : '<button class="btn" data-action="auth">登录后发表评论</button>';
  return `<section class="panel discussion" id="comments">
    <h2>${item.type === 'tool' ? '使用评价与评论' : '评论'} · ${result.total}</h2>
    ${form}${rows || '<p class="hint">还没有评论，欢迎分享你的想法。</p>'}
    ${pagination(result, 'comments')}
  </section>`;
}

function responses(result) {
  if (!result) return '';
  if (result instanceof Error) return empty('响应加载失败', result.message, '<button class="btn" data-action="retry">重试</button>');
  const rows = result.items.map(response => `<article class="comment">
    <div class="meta">${author(response.author)}${date(response.createdAt, true)}</div>
    <p class="user-text">${esc(response.body)}</p>
  </article>`).join('');
  return `<section class="panel discussion" id="responses">
    <h2>收到的响应 · ${result.total}</h2>
    ${rows || '<p class="hint">暂时没有人响应。</p>'}${pagination(result, 'responses')}
  </section>`;
}

export async function read({ route, id, query }) {
  const type = byRoute[route];
  const item = await get(resource(type, id));
  const isPublic = item.status === 'published';
  const showResponses = type === 'requirement' && isOwner(item.author) && item.status !== 'draft';
  const [profile, discussion, interest, related] = await Promise.all([
    get('/users/' + segment(item.author.id)).catch(() => null),
    isPublic && get(withQuery('/comments', { targetType: type, targetId: id, page: query.get('comments') || 1, pageSize: 10 })).catch(err => err),
    showResponses && get(withQuery(`${resource(type, id)}/responses`, { page: query.get('responses') || 1, pageSize: 10 })).catch(err => err),
    type === 'blog' ? { items: item.relatedBlogs || [] }
      : get(types[type].path + '?sort=hot&pageSize=5').catch(() => null)
  ]);
  const cover = imageURL(item.coverUrl);
  const { body, toc } = renderMarkdown(item.body);
  const views = item.type === 'requirement' ? '' : `<span>${item.stats.views} ${type === 'tool' ? '次访问' : '次阅读'}</span>`;
  const notice = item.moderationNote ? `<p class="notice">审核意见 · ${esc(item.moderationNote)}</p>` : '';
  const collection = type === 'tool' && item.tags.some(tag => tag.toUpperCase() === 'AI')
    ? '<a href="#ai-tools">AI 工具集合</a> / ' : '';
  return `<div class="breadcrumb"><a href="#home">首页</a> / <a href="#${route}">${types[type].title}</a> / ${collection}详情</div>
    <div class="reading-grid">
      <div class="column">
        <article class="panel reading">
          <div class="inline">${badges(item)}</div>
          <h1>${esc(item.title)}</h1>
          <div class="meta">${author(item.author)}<span>${date(item.updatedAt, true)} 更新</span>${views}</div>
          ${notice}
          ${cover ? `<img class="hero-cover" alt="" src="${esc(cover.href)}">` : ''}
          ${type === 'tool' ? toolDetails(item) : type === 'requirement' ? requirementDetails(item) : ''}
          <div class="markdown">${body || '<p>尚未填写正文。</p>'}</div>
          <div class="inline tags">${tags(item.tags)}</div>
          ${actions(item)}
        </article>
        ${responses(interest)}${comments(item, discussion)}
      </div>
      <aside class="column">
        ${authorPanel(item, profile)}
        ${toc ? `<section class="panel side-panel toc"><h2>目录</h2>${toc}</section>` : ''}
        ${relatedList(item, related)}
      </aside>
    </div>`;
}

export async function interact(button) {
  const { kind, id, type } = button.dataset;
  const active = button.getAttribute('aria-pressed') !== 'true';
  if (kind === 'watch') {
    const result = await write(resource('requirement', id) + '/watch', { active });
    if (!button.isConnected) return;
    button.setAttribute('aria-pressed', result.active);
    button.querySelector('span').textContent = result.active ? '取消关注需求' : '关注需求';
    toast(result.active ? '已添加到关注的需求' : '已取消关注需求');
    const { route, query } = parseRoute();
    if (route === 'me' && query.get('tab') === 'watching' && !result.active) {
      const page = Number(query.get('page') || 1);
      if (page > 1 && document.querySelectorAll('.requirement-card').length === 1) navigate(replaceParams({ page: page - 1 }));
      else reload(true);
    }
    return;
  }
  const result = await write(`/interactions/${kind}`, { targetType: type, targetId: id, active });
  button.setAttribute('aria-pressed', result.active);
  if (button.classList.contains('ai-bookmark')) {
    if (!result.active && button.closest('[data-saved-only]')) reload(true);
    else toast(result.active ? '已添加到我的收藏' : '已取消收藏');
    return;
  }
  button.innerHTML = toggleLabel(kind, result.active, result.count);
}

export async function follow(button) {
  const active = button.getAttribute('aria-pressed') !== 'true';
  const result = await write('/interactions/follows', { targetId: button.dataset.id, active });
  if (button.closest('.row')) {
    reload(true);
    return;
  }
  button.setAttribute('aria-pressed', result.active);
  button.classList.toggle('primary', !result.active);
  button.textContent = result.active ? '取消关注' : '关注作者';
  const total = document.querySelector('[data-followers]');
  if (total) total.textContent = result.count;
}

export function report(button) {
  const { type, id } = button.dataset;
  openForm({
    title: '提交举报', submit: '提交举报',
    body: '<label>举报原因<textarea name="reason" rows="4" required maxlength="500" placeholder="请描述违规情况和相关依据"></textarea></label>',
    onSubmit: async ({ reason }, form) => {
      await write('/reports', { targetType: type, targetId: id, reason }, 'POST', form);
      toast('举报已提交，管理员将进行核查');
    }
  });
}

export function respond(button) {
  openForm({
    title: '响应需求', submit: '提交响应',
    body: `<label>响应说明<textarea required name="body" rows="5" maxlength="2000" placeholder="介绍经验、可投入时间和初步思路"></textarea></label>
      <p class="hint">仅需求发布者可见，每个需求只能响应一次。</p>`,
    onSubmit: async ({ body }, form) => {
      await write(`${resource('requirement', button.dataset.id)}/responses`, { body }, 'POST', form);
      toast('响应已提交');
      reload(true);
    }
  });
}

export function changeStage(button) {
  const { id, next } = button.dataset;
  const title = next === 'closed' ? '关闭需求' : '标记为' + stages[next];
  confirmAction(title, '更改后无法退回上一状态，也不再接收新的响应。', async () => {
    const path = resource('requirement', id);
    if (next === 'closed') await write(path + '/close');
    else await write(path, { stage: next }, 'PATCH');
    toast('需求状态已更新');
    reload(true);
  });
}

export async function postComment(form) {
  const { id, type } = form.dataset;
  const body = form.elements.body.value.trim();
  if (!body) throw error('请输入评论内容', 400);
  await write('/comments', { targetType: type, targetId: id, body }, 'POST', form);
  toast('评论已发布');
  navigate(replaceParams({ comments: 1 }));
}

export function deleteComment(button) {
  confirmAction('删除评论', '删除后此评论将不再显示。', async () => {
    await write('/comments/' + segment(button.dataset.id), {}, 'DELETE');
    toast('评论已删除');
    reload(true);
  });
}

export function deleteContent(button) {
  const { id, type } = button.dataset;
  confirmAction('删除' + types[type].name, '删除后公开列表、收藏和个人主页都将不再显示这条内容。', async () => {
    await write(resource(type, id), {}, 'DELETE');
    toast('已删除');
    navigate('#me');
  });
}
