import {
  avatar, byId, empty, error, esc, fieldValues, get, icon, isAdmin, navigate,
  parseRoute, reload, segment, session, submitDialog, toast, updateSession, withQuery, write
} from './public/shared.js';
import { browse, byRoute, home } from './public/browse.js';
import { aiTools } from './public/ai.js';
import {
  authDialog, logout, markRead, notifications, profile, profileDialog, showUnread
} from './public/account.js';
import { chooseType, editor, editorInput, insertFormatting, submitEditor } from './public/editor.js';
import {
  changeStage, deleteContent, follow, interact, read, readComments, report, respond
} from './public/read.js';
import { deleteComment, isCommentNavigation, postComment, replaceDiscussion, reply } from './public/comments.js';
import { admin, moderate } from './public/admin.js';
import { maintainTool } from './public/catalog.js';
import { removeImage, updatePreview, uploadImage } from './public/media.js';
import { submitReview, withdrawReview } from './public/ratings.js';

const main = byId('main');
const modal = byId('modal');
const search = byId('search');
const searchInput = byId('search-input');
const protectedPages = new Set(['publish', 'edit', 'me', 'notifications', 'admin']);
let currentHash = location.hash;
let renderId = 0;

function navigation() {
  const { route, query } = parseRoute();
  const link = (path, name, symbol) => {
    const [page, suffix] = path.split('?');
    const selected = route === page && (!suffix
      ? page !== 'me' || !query.has('tab') || query.get('tab') === 'contents'
      : query.get('tab') === suffix.split('=')[1]);
    return `<a class="nav-link" data-route="${page}" href="#${path}" ${selected ? 'aria-current="page"' : ''}>
      ${icon(symbol)}<span>${name}</span></a>`;
  };
  byId('navigation').innerHTML = `<div class="nav-group">
      <p>社区</p>${link('home', '首页', 'home')}${link('blog', '技术博客', 'book')}
      ${link('toolbox', '工具箱', 'tools')}${link('ai-tools', 'AI 工具', 'sparkles')}
      ${link('requirements', '需求广场', 'users')}
    </div>
    <div class="nav-group personal">
      <p>我的空间</p>
      ${link('me', '我的内容', 'grid')}
      ${link('me?tab=favorites', '我的收藏', 'bookmark')}
      ${link('me?tab=responses', '我的响应', 'message')}
      ${link('me?tab=watching', '关注的需求', 'clock')}
      ${link('me?tab=following', '我的关注', 'star')}
      ${link('notifications', '站内通知', 'bell')}
    </div>
    ${isAdmin() ? `<div class="nav-group personal"><p>社区运营</p>${link('admin', '管理后台', 'terminal')}</div>` : ''}`;
}

function header() {
  const user = session.user;
  byId('header-actions').innerHTML = `<button class="icon-button" id="search-toggle" data-action="open-search" aria-label="打开搜索">${icon('search')}</button>
    ${user ? `<a href="#notifications" class="icon-button bell" aria-label="站内通知">${icon('bell')}<b id="unread" hidden></b></a>` : ''}
    <button class="btn primary" id="publish-button" data-action="publish">${icon('plus')}发布</button>
    ${user ? `<a id="profile-button" href="#me" title="个人中心" aria-label="个人中心">${avatar(user)}<span>${esc(user.nickname || user.username)}</span></a>`
      : '<button class="btn" id="login-button" data-action="auth">登录</button>'}`;
  showUnread(session.unread);
  navigation();
}

async function refreshUnread() {
  const user = session.user;
  if (!user) return;
  try {
    const { unread } = await get('/notifications?pageSize=1');
    if (session.user === user) showUnread(unread);
  } catch { /* The notifications page exposes a retry without blocking navigation. */ }
}

function view(context) {
  const { route, id, extra, path } = context;
  if (!/^[\w-]+(?:\/[\w-]+){0,2}$/.test(path)) throw error('找不到此页面', 404);
  if (route === 'publish' || route === 'edit') return editor(context);
  if (!extra && Object.hasOwn(byRoute, route)) return id ? read(context) : browse(context);
  if (route === 'user' && id && !extra) return profile(context);
  if (!id) {
    if (route === 'home') return home(context);
    if (route === 'ai-tools') return aiTools(context);
    if (route === 'search') return browse(context);
    if (route === 'me') return profile(context);
    if (route === 'notifications') return notifications(context);
    if (route === 'admin') return admin(context);
  }
  throw error('找不到此页面', 404);
}

function showError(err) {
  const auth = err.status === 401;
  const title = { 401: '请先登录', 403: '无权访问', 404: '页面未找到' }[err.status] || '加载失败';
  const action = auth ? '<button class="btn primary" data-action="auth">登录或注册</button>'
    : [403, 404].includes(err.status) ? '' : '<button class="btn primary" data-action="retry">重试</button>';
  main.innerHTML = `<section class="panel">${empty(title, err.message, action + '<a class="btn" href="#home">返回首页</a>')}</section>`;
  document.title = title + ' · 码境';
  if (auth) authDialog('login', err.message);
}

async function render(preserveScroll = false, retryComments = false) {
  const context = parseRoute();
  const serial = ++renderId;
  const previousPosition = window.scrollY;
  const previousQuery = new URLSearchParams(currentHash.split('?')[1]);
  const section = byId('comments');
  const commentsOnly = section && ((retryComments && currentHash === location.hash) ||
    isCommentNavigation(parseRoute(currentHash), context));
  currentHash = location.hash;
  search.classList.remove('expanded');
  searchInput.value = context.route === 'ai-tools' ? '' : context.query.get('keyword') || '';
  navigation();
  main.setAttribute('aria-busy', 'true');
  if (commentsOnly) {
    section.inert = true;
    section.setAttribute('aria-busy', 'true');
  } else main.innerHTML = '<p class="state loading" role="status">正在加载…</p>';
  try {
    if (protectedPages.has(context.route)) {
      // Another tab may have switched the cookie since this page last rendered.
      const { user } = await get('/auth/me');
      if (serial !== renderId) return;
      updateSession(user);
    }
    const markup = commentsOnly ? await readComments(context, true) : await view(context);
    if (serial !== renderId) return;
    if (commentsOnly) replaceDiscussion(section, markup);
    else main.innerHTML = markup;
    const title = context.route === 'home' ? '开发者社区' : main.querySelector('h1')?.textContent;
    document.title = (title || '开发者社区') + ' · 码境 CodeHarbor';
    if (!preserveScroll) main.focus({ preventScroll: true });
    const areas = ['reviews', 'responses', 'thread', 'comment', 'comments', 'replies'].filter(key => context.query.has(key));
    const target = areas.find(key => context.query.get(key) !== previousQuery.get(key)) || areas[0];
    const focusArea = target === 'reviews' || target === 'responses' ? byId(target)
      : target && (main.querySelector('[data-comment-focus]') || byId('comments'));
    if (focusArea && !preserveScroll) focusArea.scrollIntoView();
    else window.scrollTo(0, preserveScroll ? previousPosition : 0);
    if (context.route !== 'notifications') refreshUnread();
  } catch (err) {
    if (serial === renderId) {
      if (err.status === 401) updateSession(null);
      showError(err);
    }
  } finally {
    if (serial === renderId) main.removeAttribute('aria-busy');
  }
}

function dirty() {
  return byId('editor')?.dataset.dirty === 'true';
}

window.addEventListener('hashchange', () => {
  if (dirty() && !window.confirm('编辑内容尚未保存，确定离开吗？')) {
    history.replaceState(null, '', currentHash);
    return;
  }
  modal.close();
  render();
});
window.addEventListener('beforeunload', event => {
  if (dirty()) {
    event.preventDefault();
    event.returnValue = true;
  }
});
document.addEventListener('community:refresh', event => render(event.detail.preserveScroll));
document.addEventListener('community:session', header);

function applyFilters(form) {
  const fields = fieldValues(form);
  if (fields.minBudget && fields.maxBudget && Number(fields.minBudget) > Number(fields.maxBudget)) {
    throw new Error('最低预算不能高于最高预算');
  }
  if (fields.from && fields.to && fields.from > fields.to) throw new Error('起始日期不能晚于结束日期');
  if (fields.keyword) fields.keyword = fields.keyword.trim();
  navigate(withQuery('#' + form.dataset.route, fields));
}

function openSearch() {
  search.classList.add('expanded');
  searchInput.focus();
  searchInput.select();
}

const submitHandlers = {
  search: () => navigate(withQuery('#search', { keyword: searchInput.value.trim() })),
  filter: applyFilters,
  dialog: submitDialog,
  editor: submitEditor,
  review: submitReview,
  comment: postComment
};

const clickHandlers = {
  auth: button => authDialog(button.dataset.authTab),
  publish: chooseType,
  profile: profileDialog,
  logout,
  'close-dialog': () => modal.close(),
  'open-search': openSearch,
  'close-search': () => search.classList.remove('expanded'),
  retry: button => button.closest('#comments') ? render(true, true) : reload(),
  skip: () => main.focus(),
  scroll: button => byId(button.dataset.id)?.scrollIntoView({ behavior: 'smooth' }),
  format: insertFormatting,
  'clear-image': removeImage,
  'delete-content': deleteContent,
  'delete-comment': deleteComment,
  'withdraw-review': withdrawReview,
  interact, follow, report, respond, reply,
  stage: changeStage,
  'open-notification': markRead,
  read: markRead,
  'read-all': markRead,
  'maintain-tool': maintainTool,
  moderate
};
const requiresLogin = new Set([
  'publish', 'profile', 'interact', 'follow', 'report', 'respond', 'reply', 'stage',
  'delete-content', 'delete-comment', 'withdraw-review', 'moderate', 'maintain-tool', 'read', 'read-all', 'open-notification'
]);

// Lock just the initiating control or form. All mutations are checked again on the server.
async function perform(source, run) {
  if (source.dataset.busy) return;
  const isForm = source instanceof HTMLFormElement;
  const alert = isForm && source.querySelector('.error-message');
  const buttons = isForm ? [...source.querySelectorAll('button:not(:disabled), input[data-upload]:not(:disabled)')] : [source];
  source.dataset.busy = 'true';
  buttons.forEach(button => { button.disabled = true; });
  if (alert) alert.textContent = '';
  try {
    await run();
  } catch (err) {
    if (!source.isConnected) return;
    if (alert) {
      alert.textContent = err.message;
      alert.scrollIntoView({ block: 'nearest' });
    } else toast(err.message);
    if (err.status === 401 && !modal.open) authDialog('login', '会话已失效，请重新登录。');
  } finally {
    delete source.dataset.busy;
    buttons.forEach(button => { button.disabled = false; });
  }
}

document.addEventListener('submit', event => {
  const form = event.target;
  if (!Object.hasOwn(submitHandlers, form.dataset.form)) return;
  event.preventDefault();
  if (form.dataset.owner && form.dataset.owner !== session.user?.id) {
    if (!session.user) authDialog('login', '请重新登录原账号后提交');
    else toast('登录账号已切换，请刷新后再操作');
    return;
  }
  perform(form, () => submitHandlers[form.dataset.form](form, event.submitter));
});

document.addEventListener('click', event => {
  const visit = event.target.closest('[data-visit]');
  if (visit) {
    write('/tools/' + segment(visit.dataset.visit) + '/visit').catch(() => toast('访问次数记录失败'));
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (!Object.hasOwn(clickHandlers, action)) return;
  event.preventDefault();
  if (requiresLogin.has(action) && !session.user) {
    authDialog('login', '登录后可使用此功能');
    return;
  }
  perform(button, () => clickHandlers[action](button));
});
document.addEventListener('input', event => editorInput(event.target));
document.addEventListener('change', event => {
  const input = event.target;
  if (input.hasAttribute('data-upload')) perform(input.form, () => uploadImage(input));
  if (input.hasAttribute('data-image-url')) updatePreview(input);
  if (event.target.hasAttribute('data-auto-filter')) event.target.form.requestSubmit();
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !modal.open) {
    event.preventDefault();
    openSearch();
  }
  if (event.key === 'Escape' && !modal.open) search.classList.remove('expanded');
});
modal.addEventListener('click', event => {
  if (event.target === modal && !modal.querySelector('[data-busy]')) modal.close();
});
modal.addEventListener('cancel', event => {
  if (modal.querySelector('[data-busy]')) event.preventDefault();
});

async function start() {
  if (protectedPages.has(parseRoute().route)) {
    header();
    return render();
  }
  try {
    updateSession((await get('/auth/me')).user);
  } catch (err) {
    updateSession(null);
    if (err.status !== 401) toast('会话恢复失败，请检查网络');
  }
  await render();
}

start();
