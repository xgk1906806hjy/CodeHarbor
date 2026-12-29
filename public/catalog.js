import {
  date, error, esc, external, get, href, isAdmin, navigate, openForm, segment, toast, write
} from './shared.js';

const linkLabels = {
  available: '链接可访问', missing: '链接可能已失效', restricted: '访问受限',
  redirect: '链接发生跳转', timeout: '检查超时', error: '暂时无法确认链接'
};

export function infoFields(item) {
  return `<label>价格说明<input name="price" maxlength="80" value="${esc(item.price)}" placeholder="如免费试用、订阅制"></label>
    <label>使用限制<input name="usageLimits" maxlength="200" value="${esc(item.usageLimits)}" placeholder="如次数、地区或账号限制"></label>
    <label>资费来源<input name="pricingUrl" type="url" maxlength="2048" value="${esc(item.pricingUrl)}" placeholder="https://"></label>
    <label>核对日期<input name="verifiedOn" type="date" value="${esc(item.verifiedOn)}" max="${new Date().toISOString().slice(0, 10)}"></label>`;
}

export function infoSummary(item) {
  const check = item.linkCheck;
  const warning = check && check.status !== 'available' ? linkLabels[check.status] : '';
  const price = item.price ? esc(item.price) + (item.infoStale ? '（待复核）' : '') : '';
  return price || warning ? `<small class="catalog-note">${[price, warning].filter(Boolean).join(' · ')}</small>` : '';
}

function pricing(item) {
  return `<div class="catalog-info">
    <div><b>价格</b><span>${esc(item.price || '待核对')}</span></div>
    <div><b>使用限制</b><span>${esc(item.usageLimits || '待核对')}</span></div>
    <div class="meta">
      ${item.verifiedOn ? esc(item.verifiedOn) + ' 核对' : '尚未核对'}
      ${item.infoStale ? '<strong class="danger-text">超过 90 天，待复核</strong>' : ''}
      ${external(item.pricingUrl, '资费来源')}
    </div>
  </div>`;
}

export function toolInfo(item) {
  const ai = item.tags.some(tag => tag.toUpperCase() === 'AI');
  if (!ai && !item.price && !item.usageLimits && !item.pricingUrl && !item.verifiedOn) return '';
  const check = item.linkCheck;
  const edit = ai && item.status === 'published' && isAdmin();
  return `${pricing(item)}
    <div class="split">
      <small>${check ? linkLabels[check.status] + ' · ' + date(check.checkedAt, true) + ' · ' : ''}实际价格与限制以官网为准</small>
      ${edit ? `<button class="btn small" data-action="maintain-tool" data-id="${esc(item.id)}">维护资费</button>` : ''}
    </div>`;
}

export async function maintainTool(button) {
  if (!isAdmin()) throw error('仅管理员可维护目录', 403);
  const item = await get('/tools/' + segment(button.dataset.id));
  if (!button.isConnected) return;
  openForm({
    title: '维护资费 · ' + item.title, submit: '提交目录审核',
    body: `<p>审核通过后更新目录。请根据公开来源填写，不确定的项目留空。</p>${infoFields(item)}`,
    onSubmit: async (data, form) => {
      await write('/admin/ai-candidates', { contentId: item.id, ...data }, 'POST', form);
      toast('已提交目录审核');
      navigate('#admin?tab=ai-candidates&status=pending');
    }
  });
}

export function candidateRow(item, adminButton, statuses) {
  const { proposed, current, status, stale } = item;
  const action = task => adminButton('aiCandidate', item.id, task);
  return `<article class="row catalog-candidate">
    <div class="meta">
      <span class="badge ${status}">${statuses[status]}</span>${proposed.summary ? '收录工具' : '更新资费'} · ${date(item.createdAt, true)}
    </div>
    <h3>${esc(proposed.title)}</h3>
    <p class="user-text">${esc(proposed.url)}</p>
    ${proposed.summary ? `<p class="user-text">${esc(proposed.category)} · ${esc(proposed.summary)}</p>` : ''}
    <div class="catalog-comparison">
      ${status === 'pending' && current ? `<div><strong>当前资费</strong>${pricing(current)}</div>` : ''}
      <div><strong>提议资费</strong>${pricing(proposed)}</div>
    </div>
    ${stale ? '<p class="danger-text">条目已变化，请驳回后重新核对。</p>' : ''}
    <div class="actions">
      ${external(proposed.url, '核对官网')}
      ${current ? `<a href="${href('tool', item.contentId)}">查看工具</a>` : ''}
      ${status === 'pending' ? (stale ? '' : action('approve')) + action('reject') : ''}
    </div>
  </article>`;
}
