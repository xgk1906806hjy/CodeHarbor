import {
  author, date, empty, error, esc, get, href, isAdmin, openForm, options, pageHeader,
  pagination, reload, segment, statusNames, toast, withQuery, write
} from './shared.js';
import { insights } from './insights.js';
import { candidateRow } from './catalog.js';

const tabs = { contents: '内容审核', 'ai-candidates': 'AI 目录', reports: '举报处理', comments: '评论管理', reviews: '工具评价', users: '用户管理', logs: '操作日志', insights: '运营看板' };
const targets = { blog: '博客', tool: '工具', requirement: '需求', comment: '评论', review: '工具评价', aiCandidate: 'AI 目录', user: '用户', report: '举报' };
const actions = {
  approve: '审核通过', reject: '驳回', hide: '下架', restore: '恢复',
  disable: '停用账号', enable: '恢复账号', resolve: '处理举报', 'grant-admin': '授予管理员'
};
const statuses = {
  'ai-candidates': { pending: '待审核', approved: '已通过', rejected: '已驳回' },
  contents: { pending: '待审核', published: '已发布', hidden: '已下架', rejected: '已驳回' },
  reports: { open: '待处理', resolved: '已处理' },
  comments: { published: '已发布', hidden: '已下架' },
  reviews: { published: '已发布', hidden: '已下架' },
  users: { active: '正常', disabled: '已停用' }
};
const allStates = { ...statusNames, ...statuses.reports, ...statuses.users, approved: '已通过', user: '普通用户', admin: '管理员' };

function adminButton(type, id, action) {
  const danger = ['reject', 'hide', 'disable'].includes(action);
  return `<button class="btn small ${danger ? 'danger-text' : ''}" data-action="moderate"
    data-type="${type}" data-id="${esc(id)}" data-task="${action}">${actions[action]}</button>`;
}

export function moderationButtons(type, id, status) {
  if (status === 'pending') return adminButton(type, id, 'approve') + adminButton(type, id, 'reject');
  if (status === 'published') return adminButton(type, id, 'hide');
  if (status === 'hidden') return adminButton(type, id, 'restore');
  return '';
}

export function moderate(button) {
  if (!isAdmin()) throw error('仅管理员可执行此操作', 403);
  const { type, id, task } = button.dataset;
  const danger = ['hide', 'reject', 'disable'].includes(task);
  const note = type === 'user' ? (task === 'disable' ? '停用后该账号将无法登录，公开内容也将隐藏。' : '恢复后该账号可以登录，已发布的内容将重新可见。')
    : type === 'aiCandidate' ? '审核结果会写入日志。新工具通过后将以当前管理员身份发布，已有工具仅更新资费信息。'
    : type === 'report' ? '此操作会将举报标为已处理。如需下架内容或停用账号，请先执行对应操作。'
      : '审核结果会记录在操作日志中，并通知作者。';
  openForm({
    title: actions[task], submit: '确认' + actions[task], danger,
    body: `<p>${note}</p>
      <label>处理说明<textarea name="note" maxlength="500" rows="4" ${danger || type === 'report' ? 'required' : ''}
        placeholder="请说明处理依据"></textarea></label>`,
    footer: '<button class="btn" type="button" data-action="close-dialog">取消</button>',
    onSubmit: async ({ note }, form) => {
      if ((danger || type === 'report') && !note.trim()) throw new Error('请填写处理说明');
      if (type === 'user') {
        await write('/admin/users/' + segment(id), { status: task === 'disable' ? 'disabled' : 'active', note }, 'PATCH');
      } else if (type === 'report') {
        await write(`/admin/reports/${segment(id)}/resolve`, { note }, 'POST', form);
      } else {
        await write(`/admin/moderation/${segment(id)}/${task}`, { targetType: type, note }, 'POST', form);
      }
      toast('处理成功');
      reload(true);
    }
  });
}

function contentRow(item) {
  return `<div class="split row">
    <div>
      <div class="meta"><span class="badge ${item.status}">${statusNames[item.status]}</span>${targets[item.type]}${date(item.updatedAt, true)}</div>
      <h3><a href="${href(item.type, item.id)}">${esc(item.title)}</a></h3>
      ${author(item.author)}
      ${item.moderationNote ? `<p>${esc(item.moderationNote)}</p>` : ''}
    </div>
    <div class="actions">${moderationButtons(item.type, item.id, item.status)}</div>
  </div>`;
}

function reportRow(report) {
  const user = report.targetType === 'user';
  const link = user ? '#user/' + segment(report.targetId) : report.contentId && href(report.contentType, report.contentId);
  const target = link ? `<a href="${link}">${esc(report.targetTitle)}</a>` : '对象已不可见';
  return `<div class="row">
    <div class="meta"><span class="badge ${report.status}">${statuses.reports[report.status]}</span>
      举报${targets[report.targetType]}${date(report.createdAt, true)}</div>
    <h3>${report.targetRating ? `★ ${report.targetRating} 分 · ` : ''}${target}</h3><p class="user-text">举报原因 · ${esc(report.reason)}</p>
    ${report.status === 'open' ? `<div class="actions">
      ${user && report.targetTitle ? `<a class="btn small" href="#admin?tab=users&keyword=${segment(report.targetTitle)}">管理用户</a>` : ''}
      ${['comment', 'review'].includes(report.targetType) && link && report.targetStatus === 'published'
        ? adminButton(report.targetType, report.targetId, 'hide') : ''}
      ${adminButton('report', report.id, 'resolve')}</div>`
      : `<p class="notice">处理记录 · ${esc(report.note)} ${date(report.resolvedAt, true)}</p>`}
  </div>`;
}

function userRow(item) {
  return `<div class="split row">
    <div>
      <div class="meta">${author(item)}<span>@${esc(item.username)}</span>
        <span class="badge ${item.status}">${statuses.users[item.status]}</span></div>
      <small>${date(item.createdAt)} 加入</small>
    </div>
    ${item.role === 'admin' ? '<strong>管理员</strong>' : adminButton('user', item.id, item.status === 'active' ? 'disable' : 'enable')}
  </div>`;
}

function feedbackRow(item) {
  return `<div class="row">
    <div class="meta">${author(item.author)}${date(item.createdAt, true)}
      ${item.rating ? `<strong class="review-score">★ ${item.rating} 分</strong>` : ''}
      <span class="badge ${item.status}">${statuses.comments[item.status]}</span></div>
    <p class="user-text">${esc(item.body)}</p>
    <div class="actions">
      <a href="${href(item.targetType, item.targetId)}">查看原文</a>
      ${moderationButtons(item.rating ? 'review' : 'comment', item.id, item.status)}
    </div>
  </div>`;
}

function logRow(item) {
  return `<div class="row">
    <div class="meta"><strong>${actions[item.action]}</strong>
      <span>${allStates[item.beforeStatus]} → ${allStates[item.afterStatus]}</span>${date(item.createdAt, true)}</div>
    <p>${targets[item.targetType]} · ${esc(item.targetId)}</p>
    <small>操作人 · ${item.actorId === 'local-operator' ? '本机运维' : esc(item.actorId)}</small>
    ${item.note ? `<p class="user-text">${esc(item.note)}</p>` : ''}
  </div>`;
}

function adminFilters(tab, query) {
  if (tab === 'logs') return '';
  const search = ['contents', 'users'].includes(tab);
  const types = { '': '全部类型', blog: '博客', tool: '工具', requirement: '需求' };
  return `<form class="inline admin-filters" data-form="filter" data-route="admin">
    <input type="hidden" name="tab" value="${tab}">
    ${tab === 'contents' ? `<select name="type" data-auto-filter aria-label="类型">${options(types, query.get('type'))}</select>` : ''}
    <select name="status" data-auto-filter aria-label="状态">${options({ '': '全部状态', ...statuses[tab] }, query.get('status'))}</select>
    ${search ? `<input type="search" name="keyword" aria-label="关键词" placeholder="搜索${tab === 'users' ? '用户' : '内容'}" maxlength="120" value="${esc(query.get('keyword'))}">
      <button class="btn small">查询</button>` : ''}
  </form>`;
}

export async function admin({ query }) {
  if (!isAdmin()) throw error('仅管理员可以访问该页面', 403);
  const tab = query.get('tab') || 'contents';
  if (!Object.hasOwn(tabs, tab)) throw error('管理页面不存在', 404);
  const navigation = `<nav class="tabs" aria-label="后台管理">${Object.entries(tabs).map(([key, label]) =>
    `<a href="#admin?tab=${key}" class="${key === tab ? 'selected' : ''}">${label}</a>`
  ).join('')}</nav>`;
  if (tab === 'insights') return insights(query, true, navigation);
  const params = new URLSearchParams(query);
  params.delete('tab');
  params.set('pageSize', '12');
  const [data, pending, reports, users, comments] = await Promise.all([
    get(withQuery('/admin/' + tab, params)),
    get('/admin/contents?status=pending&pageSize=1'),
    get('/admin/reports?status=open&pageSize=1'),
    get('/admin/users?pageSize=1'),
    get('/admin/comments?pageSize=1')
  ]);
  const rows = { contents: contentRow, reports: reportRow, users: userRow, comments: feedbackRow, reviews: feedbackRow, logs: logRow };
  rows['ai-candidates'] = item => candidateRow(item, adminButton, statuses['ai-candidates']);
  return `${pageHeader('管理后台', '处理社区内容、举报和用户状态。审核操作会写入日志。')}
    <div class="stats panel">
      <a href="#admin?tab=contents&status=pending">待审核<strong>${pending.total}</strong></a>
      <a href="#admin?tab=reports&status=open">待处理举报<strong>${reports.total}</strong></a>
      <a href="#admin?tab=users">用户<strong>${users.total}</strong></a>
      <a href="#admin?tab=comments">评论<strong>${comments.total}</strong></a>
    </div>
    <section class="panel">
      <div class="panel-head">
        ${navigation}
        <small>共 ${data.total} 条</small>
      </div>
      ${adminFilters(tab, query)}
      ${data.items.map(rows[tab]).join('') || empty('当前没有记录')}
      ${pagination(data)}
    </section>`;
}
