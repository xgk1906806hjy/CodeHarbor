// Shared API, route and presentation helpers. Only escaped text enters HTML templates.
export const types = {
  blog: { route: 'blog', path: '/blogs', name: '博客', title: '技术博客', create: '写博客', icon: 'book', unit: '篇' },
  tool: { route: 'toolbox', path: '/tools', name: '工具', title: '开发工具箱', create: '提交工具', icon: 'tools', unit: '个' },
  requirement: { route: 'requirements', path: '/requirements', name: '需求', title: '需求广场', create: '发布需求', icon: 'users', unit: '条' }
};
export const statusNames = { draft: '草稿', pending: '待审核', published: '已发布', hidden: '已下架', rejected: '已驳回' };
export const stages = { open: '招募中', discussing: '沟通中', completed: '已完成', closed: '已关闭' };
export const session = { user: null, unread: 0 };
export const byId = id => document.getElementById(id);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
export const segment = id => encodeURIComponent(String(id)).replace(/'/g, '%27');
export const href = (type, id) => `#${types[type].route}/${segment(id)}`;
export const resource = (type, id) => `${types[type].path}/${segment(id)}`;
export const isOwner = user => Boolean(session.user && session.user.id === user.id);
export const isAdmin = () => session.user?.role === 'admin';
export const fieldValues = form => Object.fromEntries(new FormData(form));
export const terms = value => [...new Set(value.split(/[,，、\n]/).map(item => item.trim()).filter(Boolean))];

export function parseRoute(hash = location.hash) {
  const fragment = hash.slice(1) || 'home';
  const split = fragment.indexOf('?');
  const path = split < 0 ? fragment : fragment.slice(0, split);
  const query = new URLSearchParams(split < 0 ? '' : fragment.slice(split + 1));
  const [route, id, extra] = path.split('/');
  return { path, route, id, extra, query };
}

export function withQuery(path, values) {
  const query = new URLSearchParams(values);
  for (const [key, value] of [...query]) if (!value) query.delete(key);
  return query.size ? `${path}?${query}` : path;
}

export function replaceParams(updates) {
  const { path, query } = parseRoute();
  for (const [key, value] of Object.entries(updates)) query.set(key, value);
  return withQuery(`#${path}`, query);
}

export function navigate(hash) {
  if (hash === location.hash) reload();
  else location.hash = hash;
}

export function reload(preserveScroll = false) {
  document.dispatchEvent(new CustomEvent('community:refresh', { detail: { preserveScroll } }));
}

export function updateSession(user) {
  session.user = user;
  session.unread = 0;
  document.dispatchEvent(new Event('community:session'));
}

export function error(message, status) {
  return Object.assign(new Error(message), { status });
}

async function request(path, options) {
  const currentUser = session.user;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(`/api/v1${path}`, { credentials: 'same-origin', signal: controller.signal, ...options });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 401 && !path.startsWith('/auth/') && currentUser && session.user === currentUser) updateSession(null);
      throw error(payload?.message || '请求失败，请稍后重试', res.status);
    }
    if (!payload || !Object.hasOwn(payload, 'data')) throw error('服务器返回的数据不完整', 502);
    return payload.data;
  } catch (err) {
    if (err.status) throw err;
    throw error(controller.signal.aborted ? '请求超时，请稍后重试' : '暂时无法连接服务器，请检查网络后重试', 503);
  } finally {
    clearTimeout(timer);
  }
}

export const get = path => request(path, { method: 'GET' });

// Keep the key on the form so a retry after a dropped response cannot double publish.
const submissions = new WeakMap();
export async function write(path, data = {}, method = 'POST', form) {
  const binary = data instanceof File;
  const body = binary ? data : JSON.stringify(data);
  const headers = { 'Content-Type': binary ? data.type : 'application/json' };
  // Cookies can change in another tab after the current page was rendered.
  if (session.user && (!path.startsWith('/auth/') || path === '/auth/logout')) {
    headers['X-CodeHarbor-User'] = session.user.id;
  }
  if (form && method === 'POST') {
    const last = submissions.get(form);
    const key = last?.path === path && last.body === body ? last.key : crypto.randomUUID();
    headers['Idempotency-Key'] = key;
    submissions.set(form, { key, path, body });
  }
  const result = await request(path, { method, headers, body });
  if (form) submissions.delete(form);
  return result;
}

export function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="/designs/icons.svg#i-${name}"></use></svg>`;
}

export function date(value, withTime = false) {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const day = d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return `<time datetime="${esc(value)}">${day}${withTime ? ' ' + time : ''}</time>`;
}

export function safeURL(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Invalid links are displayed as text only. */ }
  return null;
}

export function imageURL(value) {
  if (/^\/api\/v1\/media\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webp$/.test(value)) {
    return new URL(value, location.origin);
  }
  return safeURL(value);
}

export function external(value, label, attrs = '') {
  const url = safeURL(value);
  if (!url) return '';
  return `<a class="external" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer nofollow ugc" ${attrs}>
    ${esc(label)} <span>${esc(url.host)}</span>${icon('arrow')}</a>`;
}

export function avatar(user) {
  const name = user.nickname || user.username;
  const image = imageURL(user.avatar);
  return `<span class="avatar" aria-hidden="true">${esc(Array.from(name)[0]?.toUpperCase())}
    ${image ? `<img src="${esc(image.href)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ''}</span>`;
}

export function author(user) {
  return `<a class="author" href="#user/${segment(user.id)}">${avatar(user)}<span>${esc(user.nickname || user.username)}</span></a>`;
}

export function options(items, selected) {
  return Object.entries(items).map(([value, label]) =>
    `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`
  ).join('');
}

export function pageHeader(title, desc, actions = '') {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${desc ? `<p>${esc(desc)}</p>` : ''}</div>
    ${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;
}

export function empty(title, desc = '', actions = '') {
  return `<div class="state"><div>${icon('grid')}<h3>${esc(title)}</h3>
    ${desc ? `<p>${esc(desc)}</p>` : ''}<div class="actions">${actions}</div></div></div>`;
}

export function pagination({ page, pageSize, total }, key = 'page', params = {}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1 && page === 1) return '';
  const link = (n, title) => `<a class="btn" href="${esc(replaceParams({ ...params, [key]: n }))}">${title}</a>`;
  return `<nav class="pagination" aria-label="分页">
    ${page > 1 ? link(Math.min(page - 1, pages), '上一页') : '<button class="btn" disabled>上一页</button>'}
    <span>${page} / ${pages} 页 · 共 ${total} 条</span>
    ${page < pages ? link(page + 1, '下一页') : '<button class="btn" disabled>下一页</button>'}
  </nav>`;
}

export function toast(message) {
  byId('toast').textContent = message;
  byId('toast').classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => byId('toast').classList.remove('show'), 2800);
}

export function openForm({ title, submit, body = '', footer = '', danger = false, onSubmit }) {
  const modal = byId('modal');
  byId('modal-content').innerHTML = `<h2 id="modal-title">${esc(title)}</h2>
    <form data-form="dialog" class="stack">
      ${body}
      <p class="error-message" role="alert"></p>
      <button class="btn ${danger ? 'danger' : 'primary'} modal-submit" type="submit">${esc(submit)}</button>
      ${footer}
    </form>`;
  const form = modal.querySelector('form');
  form.submitAction = onSubmit;
  if (!modal.open) modal.showModal();
  (form.querySelector('[autofocus]') || form.querySelector('input, textarea, button[type=submit]')).focus();
  return form;
}

export async function submitDialog(form) {
  await form.submitAction(fieldValues(form), form);
  if (form.isConnected) byId('modal').close();
}

export function confirmAction(title, message, onSubmit) {
  openForm({
    title, body: `<p>${esc(message)}</p>`, danger: true,
    submit: '确认' + title, footer: '<button class="btn" type="button" data-action="close-dialog">取消</button>',
    onSubmit
  });
}
