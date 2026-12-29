import {
  byId, error, esc, fieldValues, get, href, icon, isOwner, navigate, pageHeader, resource,
  session, statusNames, terms, toast, types, write
} from './shared.js';
import { infoFields } from './catalog.js';
import { renderMarkdown } from './markdown.js';
import { imageField, uploadButton, uploadStatus } from './media.js';

const categories = {
  blog: ['前端', '后端', '工程实践', '数据库', '开源', '产品设计', '人工智能'],
  tool: ['在线工具', '桌面工具', '命令行', '插件', '开源项目', '服务'],
  requirement: ['网站建设', '脚本编写', '软件开发', '技术咨询', 'UI 实现']
};
const names = { blog: '博客标题', tool: '工具名称', requirement: '需求标题' };
const publishText = { blog: '发布博客', tool: '提交审核', requirement: '发布需求' };

export function chooseType() {
  byId('modal-content').innerHTML = `<h2 id="modal-title">选择发布类型</h2>
    <div class="chooser">${Object.entries(types).map(([type, item]) =>
      `<a href="#publish/${type}"><span class="symbol ${type}">${icon(item.icon)}</span>${item.create}${icon('arrow')}</a>`
    ).join('')}</div>`;
  const dialog = byId('modal');
  dialog.showModal();
  dialog.querySelector('a').focus();
}

function specificFields(type, item) {
  const input = (key, label, attrs, value = item[key]) => `<label>${label}<input name="${key}" value="${esc(value)}" ${attrs}></label>`;
  const url = 'type="url" maxlength="2048" placeholder="https://"';
  if (type === 'tool') return `<div class="form-grid">
    ${input('url', '官方链接 *', url)}${input('sourceUrl', '源码链接', url)}
    ${input('platform', '支持平台', 'maxlength="64" placeholder="如 Web、Windows、Linux"')}
    ${input('language', '技术或语言', 'maxlength="64" placeholder="如 JavaScript"')}
    ${infoFields(item)}
    ${item.url ? '<small>更换官方链接时，只保留本次修改的资费资料，请重新核对。</small>' : ''}
  </div>`;
  if (type === 'requirement') {
    const money = 'type="number" min="0" max="1000000000" step="1"';
    return `<div class="form-grid">
      ${input('budget', '最低预算（元）', money + ' placeholder="0 或留空表示面议"')}
      ${input('budgetMax', '最高预算（元）', money + ' placeholder="留空表示固定金额"', item.budgetMax > item.budget ? item.budgetMax : '')}
      ${input('deadline', '期望完成时间', 'type="date"')}
    </div>`;
  }
  return imageField('cover', item.coverUrl);
}

function editorBody(item) {
  const tools = { heading: '标题', bold: '加粗', code: '代码块', link: '链接', list: '列表' };
  return `<div class="editor-toolbar">
    <strong>正文 *</strong>
    <div class="actions">${Object.entries(tools).map(([tool, label]) =>
      `<button class="plain" type="button" data-action="format" data-format="${tool}">${label}</button>`
    ).join('')}${uploadButton('body')}</div>
    <small id="editor-length">${item.body?.length || 0} / 50000</small>
  </div>
  ${uploadStatus('body')}
  <div class="writing-area">
    <textarea id="publish-body" name="body" maxlength="50000" aria-label="正文" placeholder="使用 Markdown 编写正文，右侧或下方会显示实时预览…" rows="16">${esc(item.body)}</textarea>
    <section class="preview">
      <h2>实时预览</h2>
      <div class="markdown" id="preview">${renderMarkdown(item.body).body}</div>
    </section>
  </div>`;
}

export async function editor({ route, id: type, extra: id, query }) {
  if (!Object.hasOwn(types, type) || (route === 'edit' ? !id : id)) throw error('发布地址无效', 404);
  const ai = type === 'tool' && !id && query.get('tag') === 'AI';
  const [item, options] = await Promise.all([
    id ? get(resource(type, id)) : { tags: ai ? ['AI'] : [], body: '', title: '', status: 'draft' },
    get(`/categories?type=${type}&pageSize=100`).catch(() => ({ items: [] }))
  ]);
  if (id && !isOwner(item.author)) throw error('只有作者可以编辑此内容', 403);
  if (item.status === 'hidden') throw error('内容已下架，需管理员恢复后才能编辑', 403);
  const suggestions = [...new Set([...categories[type], ...options.items])];
  const title = id ? '编辑' + types[type].name : types[type].create;
  const back = id ? href(type, id) : ai ? '#ai-tools' : '#' + types[type].route;
  const saving = item.status === 'published' && type !== 'tool';
  const hint = ai ? '保留 AI 标签，审核通过后工具会同时出现在集合和工具箱。'
    : type === 'tool' ? '提交或更新工具后，管理员审核通过才会公开。'
    : type === 'requirement' ? '请写明交付范围。平台仅提供站内响应，不处理交易。'
      : '支持 Markdown，HTML 以纯文本显示。命中审核规则的文章由管理员复核后公开。';
  return `${pageHeader(title, hint, `<a class="btn" href="${back}">取消</a>`)}
    <form id="editor" class="panel stack editor" data-form="editor" data-type="${type}" data-id="${esc(id)}" data-owner="${esc(session.user.id)}">
      <p class="hint">${id ? `当前状态 · ${statusNames[item.status]}。` : ''}标有 * 的项目为发布必填。保存草稿只需标题。</p>
      ${item.moderationNote ? `<p class="notice">审核意见 · ${esc(item.moderationNote)}</p>` : ''}
      <label>${names[type]} *<input id="publish-title" name="title" maxlength="80" required value="${esc(item.title)}" placeholder="用简短的标题概括内容"></label>
      <div class="form-grid">
        <label>${type === 'tool' ? '工具类型' : type === 'requirement' ? '需求类型' : '分类'} *
          <input name="category" maxlength="32" list="category-list" placeholder="选择或输入分类" value="${esc(item.category)}">
          <datalist id="category-list">${suggestions.map(value => `<option value="${esc(value)}"></option>`).join('')}</datalist>
        </label>
        <label>${type === 'requirement' ? '技术栈与标签' : '标签'}
          <input name="tags" maxlength="300" value="${esc(item.tags.join('，'))}" placeholder="逗号分隔，最多 10 个">
        </label>
      </div>
      ${specificFields(type, item)}
      <label>简介<textarea name="summary" id="publish-summary" maxlength="300" rows="2" placeholder="留空时自动提取正文开头">${esc(item.summary)}</textarea></label>
      ${editorBody(item)}
      <p class="error-message" role="alert"></p>
      <div class="actions editor-actions">
        ${['draft', 'rejected'].includes(item.status) ? '<button type="submit" class="btn" value="draft" data-save-draft>保存草稿</button>' : ''}
        <button class="btn primary" type="submit" value="publish" data-publish-submit>${saving ? '保存修改' : publishText[type]}</button>
      </div>
    </form>`;
}

let previewTimer;
export function editorInput(input) {
  const form = input.closest('#editor');
  if (!form || input.type === 'file') return;
  form.dataset.dirty = 'true';
  if (input.name !== 'body') return;
  byId('editor-length').textContent = `${input.value.length} / 50000`;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (input.isConnected) byId('preview').innerHTML = renderMarkdown(input.value).body;
  }, 140);
}

export function insertFormatting(button) {
  const field = byId('publish-body');
  const before = field.selectionStart;
  const end = field.selectionEnd;
  const selected = field.value.slice(before, end);
  const fragments = {
    heading: ['\n## ', '标题', '\n'],
    bold: ['**', '加粗内容', '**'],
    code: ['\n```\n', '代码', '\n```\n'],
    link: ['[', '链接文字', '](https://example.com)'],
    list: ['\n- ', '列表项目', '\n']
  };
  const [start, placeholder, finish] = fragments[button.dataset.format];
  const middle = selected || placeholder;
  if (field.value.length - selected.length + start.length + middle.length + finish.length > field.maxLength) {
    throw new Error('正文过长，无法插入');
  }
  field.setRangeText(start + middle + finish, before, end);
  field.focus();
  field.setSelectionRange(before + start.length, before + start.length + middle.length);
  editorInput(field);
}

export async function submitEditor(form, submitter) {
  const { id, type } = form.dataset;
  const data = fieldValues(form);
  data.publish = submitter?.value !== 'draft';
  data.tags = terms(data.tags);
  if (!data.title.trim()) throw new Error('请输入标题');
  if (data.tags.length > 10 || data.tags.some(value => value.length > 24)) throw new Error('最多 10 个标签，每项不超过 24 字');
  if (data.publish) {
    if (!data.category.trim()) throw new Error('请选择或输入分类');
    if (!data.body.trim()) throw new Error('请填写正文');
    if (type === 'tool' && !data.url.trim()) throw new Error('请填写工具官方链接');
  }
  if (type === 'tool' && id) {
    // Leave untouched fields to the server. It preserves them only if the URL still matches.
    for (const key of ['price', 'usageLimits', 'pricingUrl', 'verifiedOn']) {
      if (data[key] === form.elements[key].defaultValue) delete data[key];
    }
  }
  if (type === 'requirement') {
    data.budget = Number(data.budget);
    data.budgetMax = data.budgetMax === '' ? data.budget : Number(data.budgetMax);
    if (![data.budget, data.budgetMax].every(n => Number.isInteger(n) && n >= 0 && n <= 1_000_000_000)) {
      throw new Error('预算须为 0 至 10 亿之间的整数');
    }
    if (data.budget > data.budgetMax) throw new Error('最低预算不能高于最高预算');
    if (!data.budget && data.budgetMax) throw new Error('面议不能设置最高预算，请填写最低预算');
  }
  const item = id ? await write(resource(type, id), data, 'PATCH') : await write(types[type].path, data, 'POST', form);
  form.dataset.dirty = 'false';
  toast(item.status === 'draft' ? '草稿已保存' : item.status === 'pending' ? '已提交审核' : '已发布');
  navigate(href(type, item.id));
}
