import {
  author, avatar, byId, date, empty, error, esc, external, get, href, isAdmin, isOwner, navigate, openForm,
  options, pageHeader, pagination, reload, segment, session, statusNames, terms, toast,
  types, updateSession, withQuery, write
} from './shared.js';
import { listResult, tags } from './browse.js';
import { imageField } from './media.js';
import { insights } from './insights.js';

const passwordField = register => `<label>密码
  <input id="auth-password" name="password" type="password" minlength="6" maxlength="128" autocomplete="${register ? 'new-password' : 'current-password'}" required placeholder="6 至 128 位字符">
</label>${register ? `<label>确认密码<input type="password" id="auth-confirm-password" name="confirmPassword" minlength="6" maxlength="128" autocomplete="new-password" required placeholder="再次输入密码"></label>` : ''}`;
const emailField = `<label>邮箱<input id="auth-email" type="email" name="email" maxlength="254" autocomplete="email" required placeholder="you@example.com"></label>`;
const authLink = (mode, text) => `<button class="plain" type="button" data-action="auth" data-auth-tab="${mode}">${text}</button>`;

function verifyPassword({ password, confirmPassword }) {
  if (password !== confirmPassword) throw new Error('两次输入的密码不一致');
}

export function authDialog(mode = 'login', note = '') {
  const register = mode === 'register';
  if (mode === 'forgot') {
    openForm({
      title: '找回密码', submit: '发送重置邮件',
      body: `<p>填写注册邮箱以获取一次性重置码。</p>${emailField}`,
      footer: `<div class="split">${authLink('login', '返回登录')}${authLink('reset', '已有重置码')}</div>`,
      onSubmit: async ({ email }) => {
        await write('/auth/forgot-password', { email: email.trim() });
        authDialog('reset', '若该邮箱已注册，请在邮件中查看重置码。');
      }
    });
    return;
  }
  if (mode === 'reset') {
    openForm({
      title: '重置密码', submit: '设置新密码',
      body: `<p>${esc(note || '请填写邮件中的重置码并设置新密码。')}</p>
        <label>重置码<input name="token" autocomplete="one-time-code" required maxlength="256"></label>${passwordField(true)}`,
      footer: authLink('forgot', '重新获取重置码'),
      onSubmit: async fields => {
        verifyPassword(fields);
        await write('/auth/reset-password', { token: fields.token.trim(), password: fields.password });
        authDialog('login', '密码已重置，请用新密码登录。');
      }
    });
    return;
  }
  const userFields = register
    ? `<label>用户名<input id="auth-username" name="username" autocomplete="username" minlength="2" maxlength="24" required placeholder="2 至 24 位中英文、数字、下划线或连字符"></label>${emailField}`
    : `<label>邮箱或用户名<input id="auth-identifier" name="identifier" autocomplete="username" maxlength="254" required placeholder="请输入邮箱或用户名"></label>`;
  const form = openForm({
    title: register ? '加入码境' : '登录码境', submit: register ? '创建账号' : '登录',
    body: `<div class="auth-tabs" data-mode="${mode}">${authLink('login', '登录')}${authLink('register', '注册')}</div>
      ${note ? `<p class="notice">${esc(note)}</p>` : ''}${userFields}${passwordField(register)}`,
    footer: register ? '<small>注册后请遵守社区规范，尊重原创与隐私。</small>' : authLink('forgot', '忘记密码？'),
    onSubmit: async fields => {
      if (register) verifyPassword(fields);
      const data = register
        ? { username: fields.username.trim(), email: fields.email.trim(), password: fields.password }
        : { identifier: fields.identifier.trim(), password: fields.password };
      const { user } = await write(register ? '/auth/register' : '/auth/login', data);
      updateSession(user);
      const pending = [...byId('main').querySelectorAll('form[data-owner]')]
        .find(form => form.dataset.owner === user.id && (form.dataset.dirty || form.elements.body?.value));
      if (pending) {
        pending.querySelector('.error-message').textContent = '';
        toast('登录已恢复，输入内容已保留，请重新提交');
        return;
      }
      toast(`${register ? '注册成功' : '登录成功'}，欢迎 ${user.nickname || user.username}`);
      reload(true);
    }
  });
  form.dataset.authForm = '';
  form.querySelector('[role="alert"]').dataset.authError = '';
}

export async function logout() {
  await write('/auth/logout');
  updateSession(null);
  toast('已退出登录');
  navigate('#home');
}

export function profileDialog() {
  const user = session.user;
  openForm({
    title: '编辑资料', submit: '保存资料',
    body: `<label>昵称<input name="nickname" value="${esc(user.nickname || user.username)}" maxlength="32" required></label>
      <label>个人简介<textarea name="bio" rows="3" maxlength="500" placeholder="介绍擅长的领域和正在做的事">${esc(user.bio)}</textarea></label>
      <label>技术栈<input name="skills" value="${esc(user.skills.join('，'))}" placeholder="用逗号分隔，最多 20 项"></label>
      ${imageField('avatar', user.avatar)}
      <label>个人网站<input name="website" type="url" maxlength="2048" value="${esc(user.website)}" placeholder="https://"></label>
      <p class="hint">保存后这些资料会显示在公开主页。外部链接请使用 HTTP 或 HTTPS。</p>`,
    onSubmit: async fields => {
      const skills = terms(fields.skills);
      if (skills.length > 20 || skills.some(value => value.length > 30)) throw new Error('技术栈最多 20 项，每项不超过 30 字');
      const data = { ...fields, skills, nickname: fields.nickname.trim() };
      if (!data.nickname) throw new Error('请输入昵称');
      const result = await write('/users/me', data, 'PATCH');
      updateSession(result.user);
      reload(true);
      toast('个人资料已保存');
    }
  });
}

export function followButton(user, following) {
  if (isOwner(user)) return '';
  return `<button class="btn small ${following ? '' : 'primary'}" data-action="follow" data-id="${esc(user.id)}"
    aria-pressed="${Boolean(following)}">${following ? '取消关注' : '关注作者'}</button>`;
}

function contributionSummary({ total, points, level, sources, badges }) {
  const names = { first: '首发', versatile: '三类作品齐全', recognized: '十次认可' };
  const next = [0, 10, 50, 100][level];
  const progress = next ? `<progress value="${points}" max="${next}" aria-label="升级进度"></progress>
    <small>距下一级还差 ${next - points} 分</small>` : '<small>已达最高等级</small>';
  return `<section class="contribution" aria-label="贡献统计">
    <div class="inline">
      <strong class="level">等级 ${level}</strong>
      <span><b>${points}</b> 积分</span>
      <span><b>${total}</b> 份公开贡献</span>
      ${progress}
    </div>
    <div class="inline medals" aria-label="勋章">
      ${badges.length ? badges.map(id => `<span class="medal">${esc(names[id])}</span>`).join('') : '<small>暂无勋章</small>'}
    </div>
    <details>
      <summary>积分明细与勋章规则</summary>
      <p>博客 ${sources.blogs} 分，工具 ${sources.tools} 分，需求 ${sources.requirements} 分，获赞 ${sources.likes} 分，获收藏 ${sources.favorites} 分。</p>
      <p>每篇公开博客和每款公开工具各计 10 分，每条公开需求计 5 分。其他用户对作品的有效点赞、收藏各计 1 分。自己互动、重复操作不加分。</p>
      <p>等级 1 至 4 的起点依次为 0、10、50、100 分。只计算当前公开作品和有效互动，撤回、下架和账号停用会影响积分。</p>
      <ul>
        <li>首发需有一份公开作品。</li>
        <li>三类作品齐全需各发布一篇博客、一款工具和一条需求。</li>
        <li>十次认可需累计获得至少 10 次有效点赞或收藏。</li>
      </ul>
    </details>
  </section>`;
}

function profileHeader({ user, stats, following, contribution }, privateView) {
  const controls = privateView
    ? `<button class="btn primary" data-action="profile">编辑资料</button>
      <a class="btn" href="#user/${segment(user.id)}">公开主页</a>
      ${isAdmin() ? '<a class="btn" href="#admin">管理后台</a>' : ''}
      <button class="plain" data-logout-submit data-action="logout">退出登录</button>`
    : isOwner(user)
      ? '<a class="btn" href="#me">管理我的内容</a>'
      : `${followButton(user, following)}<button class="plain" data-action="report" data-type="user" data-id="${esc(user.id)}">举报用户</button>`;
  return `<section class="profile panel">
    ${avatar(user)}
    <div class="profile-copy">
      <h1>${esc(user.nickname || user.username)}</h1>
      <div class="meta"><span>@${esc(user.username)}</span>${privateView ? `<span>${esc(session.user.email)}</span>` : ''}<span>${date(user.createdAt)} 加入</span></div>
      ${user.bio ? `<p class="user-text">${esc(user.bio)}</p>` : ''}
      <div class="inline tags">${tags(user.skills)}${external(user.website, '个人网站')}</div>
      <div class="meta">
        <span><b>${stats.blogs}</b> 博客</span><span><b>${stats.tools}</b> 工具</span><span><b>${stats.requirements}</b> 需求</span>
        <span><b data-followers>${stats.followers}</b> 粉丝</span><span><b>${stats.following}</b> 关注</span>
      </div>
      ${contributionSummary(contribution)}
    </div>
    <div class="actions">${controls}</div>
  </section>`;
}

function accountTabs(tab) {
  const sections = { contents: '我的内容', insights: '博主数据', favorites: '我的收藏', responses: '我的响应', watching: '关注的需求', following: '我的关注' };
  return `<nav class="tabs" aria-label="个人中心">${Object.entries(sections).map(([key, label]) =>
    `<a href="#me?tab=${key}" class="${tab === key ? 'selected' : ''}">${label}</a>`
  ).join('')}</nav>`;
}

function contentFilters(query, privateView, path) {
  const categories = { '': '全部内容', blog: '博客', tool: '工具', requirement: '需求' };
  return `<form class="inline" data-form="filter" data-route="${esc(path)}">
    <select name="type" aria-label="内容类型" data-auto-filter>${options(categories, query.get('type'))}</select>
    ${privateView ? `<select name="status" aria-label="内容状态" data-auto-filter>${options({ '': '全部状态', ...statusNames }, query.get('status'))}</select>` : ''}
  </form>`;
}

export async function profile({ route, id, path, query }) {
  const privateView = route === 'me';
  if (query.get('tab') === 'insights') {
    if (!privateView || query.has('authorId') || query.has('userId')) throw error('仅可查看本人的博客数据', 403);
    return insights(query, false, accountTabs('insights'));
  }
  const userId = privateView ? session.user.id : id;
  const tab = privateView ? query.get('tab') || 'contents' : 'contents';
  const parts = ['following', 'favorites', 'responses', 'watching'];
  const params = { page: query.get('page') || 1, pageSize: 10 };
  let url = '/search';
  if (parts.includes(tab)) {
    url = '/users/me/' + tab;
  } else {
    if (privateView) Object.assign(params, { mine: '1', status: query.get('status') || '' });
    else params.authorId = userId;
    params.type = query.get('type') || '';
    params.sort = 'updated';
  }
  const [info, data] = await Promise.all([get('/users/' + segment(userId)), get(withQuery(url, params))]);
  const following = tab === 'following' && data.items.length ? data.items.map(user =>
    `<div class="split row">${author(user)}${followButton(user, true)}</div>`
  ).join('') : empty('还没有关注其他开发者');
  const blank = tab === 'watching'
    ? empty('还没有关注的需求', '关注感兴趣的需求，状态变化时会收到站内通知。', '<a class="btn" href="#requirements">浏览需求广场</a>')
    : undefined;
  return `${profileHeader(info, privateView)}
    <section class="panel">
      <div class="panel-head">
        ${privateView ? accountTabs(tab) : '<h2>公开作品</h2>'}
        ${!parts.includes(tab) ? contentFilters(query, privateView, path) : ''}
      </div>
      ${tab === 'following' ? following + pagination(data) : listResult(data, { manage: tab === 'contents' && privateView, blank })}
    </section>`;
}

export function notificationTarget(item) {
  if (item.targetType === 'user') return `#user/${segment(item.targetId)}`;
  if (Object.hasOwn(types, item.targetType)) {
    const target = href(item.targetType, item.targetId);
    return item.commentId ? withQuery(target, { comment: item.commentId }) : target;
  }
  return '#me';
}

export function showUnread(unread) {
  session.unread = unread;
  const badge = byId('unread');
  if (badge) {
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? '99+' : String(unread);
  }
}

export async function notifications({ query }) {
  const unread = query.get('unread') === '1';
  const data = await get(withQuery('/notifications', { unread: unread ? '1' : '', page: query.get('page') || '1' }));
  showUnread(data.unread);
  const messages = data.items.map(item => `<div class="split row ${item.read ? '' : 'unread'}">
    <a href="${notificationTarget(item)}" data-action="open-notification" data-read="${item.read}" data-id="${esc(item.id)}">
      <strong>${esc(item.message)}</strong><small>${date(item.createdAt, true)}</small>
    </a>
    ${item.read ? '<small>已读</small>' : `<button class="plain" data-action="read" data-id="${esc(item.id)}">标为已读</button>`}
  </div>`).join('');
  return `${pageHeader('站内通知', `${data.unread} 条未读消息`,
    '<button class="btn" data-action="read-all"' + (data.unread ? '' : ' disabled') + '>全部已读</button>')}
    <section class="panel">
      <div class="panel-head"><nav class="tabs">
        <a href="#notifications" class="${unread ? '' : 'selected'}">全部通知</a>
        <a href="#notifications?unread=1" class="${unread ? 'selected' : ''}">未读</a>
      </nav></div>
      ${messages || empty('暂时没有通知')}${pagination(data)}
    </section>`;
}

export async function markRead(button) {
  if (button.dataset.read !== 'true') {
    await write(button.dataset.id ? `/notifications/${segment(button.dataset.id)}/read` : '/notifications/read-all');
    showUnread(button.dataset.id ? Math.max(0, session.unread - 1) : 0);
  }
  if (button.hash) navigate(button.hash);
  else reload(true);
}
