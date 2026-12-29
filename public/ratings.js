import {
  author, confirmAction, date, empty, esc, isAdmin, isOwner, navigate, pagination, replaceParams,
  resource, segment, session, toast, write
} from './shared.js';
import { moderationButtons } from './admin.js';

export function ratingLabel(item, rank = 0) {
  const { rating, reviews } = item.stats;
  if (!reviews) return '<span class="hint">暂无评分</span>';
  const position = rank ? `<span class="rating-rank" data-rating-rank="${esc(item.id)}">第 ${rank} 名</span>` : '';
  return `<span class="rating-label">${position}<strong><span aria-hidden="true">★</span> ${rating.toFixed(1)} 分</strong> · ${reviews} 条评价</span>`;
}

export const rankingHint = '<p class="ranking-hint">仅展示有公开评价的工具。均分相同时，评价较多的排在前面。</p>';

function reviewForm(item, mine) {
  if (!session.user) return '<button class="btn" data-action="auth">登录后评价</button>';
  if (isOwner(item.author)) return '<p class="hint">不能评价自己提交的工具。</p>';
  if (mine?.status === 'hidden') return '<p class="notice">你的评价已下架，管理员恢复后可继续修改或撤回。</p>';
  const scores = [1, 2, 3, 4, 5].map(n => `<label>
    <input type="radio" name="rating" aria-label="${n} 分" value="${n}" ${n === mine?.rating ? 'checked' : ''} required>
    <span><b aria-hidden="true">★</b> ${n}</span>
  </label>`).join('');
  const form = `<form data-form="review" data-owner="${esc(session.user.id)}" data-tool="${esc(item.id)}" data-review="${esc(mine?.id)}">
    <fieldset class="rating-options">
      <legend>你的评分 <small>1 分最低，5 分最高</small></legend>
      <div>${scores}</div>
    </fieldset>
    <textarea name="body" aria-label="使用评价" maxlength="2000" rows="3" required
      placeholder="分享使用场景、优点或遇到的问题…">${esc(mine?.body)}</textarea>
    <p class="error-message" role="alert"></p>
    <button type="submit" class="btn primary">${mine ? '保存评价' : '提交评价'}</button>
  </form>`;
  if (!mine) return form;
  return `<div class="my-review">
    <button type="button" class="plain danger-text" data-action="withdraw-review" data-id="${esc(mine.id)}">撤回评价</button>
    <details><summary>修改评价</summary>${form}</details>
  </div>`;
}

export function reviewSection(item, result, reportButton) {
  if (!result) return '';
  if (result instanceof Error) {
    const message = result.status === 404 ? '工具未公开，暂不能查看评价。'
      : empty('评价加载失败', result.message, '<button class="btn" data-action="retry">重试</button>');
    return `<section class="panel discussion" id="reviews">${message}</section>`;
  }
  const rows = result.items.map(row => `<article class="comment">
    <div class="meta">${author(row.author)}<strong class="review-score">★ ${row.rating} 分</strong>${date(row.updatedAt, true)}</div>
    <p class="user-text">${esc(row.body)}</p>
    <div class="actions">
      ${isOwner(row.author) ? '' : reportButton('review', row.id)}
      ${isAdmin() ? moderationButtons('review', row.id, 'published') : ''}
    </div>
  </article>`).join('');
  return `<section class="panel discussion" id="reviews">
    <h2>使用评价 · ${result.total}</h2>
    ${reviewForm(item, result.mine)}
    ${rows || `<p class="hint">${result.total ? '本页没有评价，请返回上一页。' : '还没有人评价这款工具。'}</p>`}
    ${pagination(result, 'reviews')}
  </section>`;
}

export async function submitReview(form) {
  const { review, tool } = form.dataset;
  const rating = Number(form.elements.rating.value);
  const body = form.elements.body.value.trim();
  if (!body) throw new Error('请填写使用评价');
  const path = review ? '/reviews/' + segment(review) : resource('tool', tool) + '/reviews';
  await write(path, { rating, body }, review ? 'PATCH' : 'POST', form);
  if (!form.isConnected) return;
  toast(review ? '评价已更新' : '评价已发布');
  navigate(replaceParams({ reviews: 1 }));
}

export function withdrawReview(button) {
  confirmAction('撤回评价', '撤回后，评分和使用评价将从工具详情和排行榜中移除。', async () => {
    await write('/reviews/' + segment(button.dataset.id), {}, 'DELETE');
    toast('评价已撤回');
    navigate(replaceParams({ reviews: 1 }));
  });
}
