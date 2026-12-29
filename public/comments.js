import {
  author, confirmAction, date, empty, error, esc, get, navigate, replaceParams,
  segment, session, toast, withQuery, write
} from './shared.js';

function commentBody({ body, mentions }) {
  let result = '';
  let from = 0;
  for (const { id, start, end } of mentions) {
    result += esc(body.slice(from, start));
    result += `<a class="mention" href="#user/${segment(id)}">${esc(body.slice(start, end))}</a>`;
    from = end;
  }
  return result + esc(body.slice(from));
}

function commentForm(username) {
  const label = username ? '回复' : '评论';
  const hint = username ? '回复 @' + username : '分享看法或补充使用经验';
  return `<form data-form="comment" data-owner="${esc(session.user.id)}">
    <textarea name="body" aria-label="${label}内容" maxlength="2000" rows="3" required
      placeholder="${esc(hint)}，可用 @用户名 提及他人"></textarea>
    <p class="error-message" role="alert"></p>
    <button class="btn primary" type="submit">发表${label}</button>
  </form>`;
}

function threadLink(comment, page, open, commentCursor) {
  if (!comment.replyCount) return '';
  const params = { comments: page, commentCursor, comment: open ? comment.id : '', thread: open ? '' : comment.id,
    replies: '', replyCursor: '' };
  return `<a class="plain" href="${esc(replaceParams(params))}" aria-expanded="${open}">
    ${open ? '收起回复' : '展开 ' + comment.replyCount + ' 条回复'}</a>`;
}

function commentPages(result, key, params) {
  const { page, pageSize, items, total, prevCursor, nextCursor, offset } = result;
  const cursorKey = key === 'comments' ? 'commentCursor' : 'replyCursor';
  const link = (label, n, cursor) => {
    const url = replaceParams({ ...params, [key]: n, [cursorKey]: cursor });
    return `<a class="btn" href="${esc(url)}">${label}</a>`;
  };
  if (!items.length && total) return link('返回第一页', 1, '');
  if (!prevCursor && !nextCursor) return '';
  // Insertions or removals can move a stable window between numbered pages.
  const position = offset % pageSize || (items.length < pageSize && nextCursor)
    ? `第 ${offset + 1}–${offset + items.length} 条`
    : `${page} / ${Math.ceil(total / pageSize)} 页`;
  return `<nav class="pagination" aria-label="${key === 'comments' ? '评论' : '回复'}分页">
    ${prevCursor ? link('上一页', Math.max(1, page - 1), prevCursor) : '<button class="btn" disabled>上一页</button>'}
    <span>${position} · 共 ${total} 条</span>
    ${nextCursor ? link('下一页', page + 1, nextCursor) : '<button class="btn" disabled>下一页</button>'}
  </nav>`;
}

function commentRow(comment, actions, focus, link = '') {
  const { replyTo, id } = comment;
  const { nickname, username } = comment.author;
  const parent = replyTo ? `<span>回复 <a href="#user/${segment(replyTo.id)}">@${esc(replyTo.username)}</a></span>` : '';
  return `<article class="comment" data-comment-id="${esc(id)}" data-username="${esc(username)}" ${focus === id ? 'data-comment-focus' : ''}>
    <div class="meta">${author(comment.author)}${nickname !== username ? `<span>@${esc(username)}</span>` : ''}
      ${parent}${date(comment.createdAt, true)}</div>
    <p class="user-text">${commentBody(comment)}</p>
    <div class="actions">
      <button class="plain" data-action="reply" aria-expanded="false">回复</button>
      ${actions(comment)}${link}
    </div>
  </article>`;
}

function loadError(title, failure) {
  return empty(title, failure.message, '<button class="btn" data-action="retry">重试</button>');
}

// A comment page change is not a fresh article read. Other navigation still loads the full detail.
export function isCommentNavigation(previous, next) {
  if (!next.id || previous.path !== next.path) return false;
  const keys = ['comments', 'comment', 'thread', 'replies', 'commentCursor', 'replyCursor'];
  const rest = query => {
    const params = new URLSearchParams(query);
    for (const key of keys) params.delete(key);
    return params.toString();
  };
  return keys.some(key => previous.query.get(key) !== next.query.get(key)) && rest(previous.query) === rest(next.query);
}

export function replaceDiscussion(section, markup) {
  const draft = section.querySelector(':scope > form');
  section.outerHTML = markup;
  if (draft?.elements.body.value && draft.dataset.owner === session.user?.id) {
    document.querySelector('#comments > form')?.replaceWith(draft);
  }
}

// Only fetch the expanded discussion. Its page is independent from the root comment page.
export async function discussion(item, query, actions, partial = false) {
  const target = { targetType: item.type, targetId: item.id };
  const load = params => get(withQuery('/comments', { ...target, ...params })).catch(err => err);
  const focus = query.get('comment') || query.get('thread') || '';
  let commentCursor = query.get('commentCursor') || '';
  let roots = await load({ page: query.get('comments') || 1, pageSize: 10, cursor: commentCursor,
    focusId: commentCursor ? '' : focus });
  if (commentCursor && focus && roots.items && !roots.items.some(row => row.id === focus)) {
    commentCursor = '';
    roots = await load({ pageSize: 10, focusId: focus });
  }
  let notice = '';
  if (focus && roots.status === 404) {
    notice = '<p class="notice">这条评论已不可见。</p>';
    roots = await load({ pageSize: 10 });
  }
  if (partial && roots.status === 404) throw roots;
  const panel = `<section class="panel discussion" id="comments" data-type="${item.type}" data-id="${esc(item.id)}" data-page="${roots.page || 1}">`;
  const form = session.user ? commentForm() : '<button class="btn" data-action="auth">登录后发表评论</button>';
  // Keep the discussion mount point and same-user draft while retrying this request.
  if (roots instanceof Error) return `${panel}<h2>评论</h2>${form}${loadError('评论加载失败', roots)}</section>`;
  const thread = roots.focusRootId || query.get('thread');
  let replies = '';
  if (roots.items.some(root => root.id === thread && root.replyCount)) {
    const result = await load({ rootId: thread, pageSize: 5, page: query.get('replies') || 1,
      cursor: roots.focusRootId ? '' : query.get('replyCursor') || '', focusId: roots.focusRootId ? focus : '' });
    replies = result instanceof Error ? loadError('回复加载失败', result)
      : result.items.map(row => commentRow(row, actions, focus)).join('') +
        commentPages(result, 'replies', { comments: roots.page, commentCursor, thread, comment: '' });
  }
  const rows = roots.items.map(root => {
    const open = root.id === thread && !!replies;
    return `<div class="thread" data-root="${esc(root.id)}">
      ${commentRow(root, actions, focus, threadLink(root, roots.page, open, commentCursor))}
      ${open ? `<div class="replies">${replies}</div>` : ''}
    </div>`;
  }).join('');
  return `${panel}
    <h2>评论 · ${roots.commentCount}</h2>
    ${notice}${form}${rows || (roots.total ? '<p class="hint">本页暂无可见评论。</p>' : '<p class="hint">还没有评论，欢迎分享你的想法。</p>')}
    ${commentPages(roots, 'comments', { comment: '', thread: '', replies: '', replyCursor: '' })}
  </section>`;
}

export function reply(button) {
  const row = button.closest('[data-comment-id]');
  const form = row.querySelector('form');
  if (form?.dataset.busy) return;
  if (form) form.remove();
  else {
    row.insertAdjacentHTML('beforeend', commentForm(row.dataset.username));
    row.querySelector('textarea').focus();
  }
  button.textContent = form ? '回复' : '取消回复';
  button.setAttribute('aria-expanded', !form);
}

export async function postComment(form) {
  const { id, type } = form.closest('#comments').dataset;
  const parentId = form.closest('[data-comment-id]')?.dataset.commentId;
  const body = form.elements.body.value.trim();
  if (!body) throw error('请输入评论内容', 400);
  const created = await write('/comments', { targetType: type, targetId: id, parentId, body }, 'POST', form);
  if (!form.isConnected) return;
  form.reset();
  toast(parentId ? '回复已发布' : '评论已发布');
  navigate(replaceParams({ comment: created.id, comments: '', thread: '', replies: '', commentCursor: '', replyCursor: '' }));
}

export function deleteComment(button) {
  const root = button.closest('.thread').dataset.root;
  const section = button.closest('#comments');
  const { id } = button.dataset;
  confirmAction('删除评论', '这条评论和下方所有直接、间接回复将不再显示。', async () => {
    await write('/comments/' + segment(id), {}, 'DELETE');
    if (!button.isConnected) return;
    toast('评论已删除');
    const page = Number(section.dataset.page);
    const last = root === id && page > 1 && section.querySelectorAll('.thread').length === 1;
    navigate(replaceParams({ comments: last ? page - 1 : page, thread: root === id ? '' : root,
      replies: '', comment: '', commentCursor: '', replyCursor: '' }));
  });
}
