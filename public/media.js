import { esc, imageURL, session, write } from './shared.js';

const fields = { avatar: 'avatar', cover: 'coverUrl', body: 'body' };
const labels = { avatar: '上传头像', cover: '上传封面', body: '插入图片' };
const formats = ['image/jpeg', 'image/png', 'image/webp'];

export function uploadButton(kind) {
  return `<label class="btn small upload-button">
    ${labels[kind]}<input type="file" accept="${formats.join(',')}" aria-label="${labels[kind]}" data-upload="${kind}" data-owner="${esc(session.user.id)}">
  </label>`;
}

export function uploadStatus(kind) {
  return `<div class="upload-status"><progress hidden aria-label="图片处理中"></progress>
    <small role="status" data-upload-status="${kind}">静态 JPEG、PNG 或 WebP，最多 5 MiB、1600 万像素。</small></div>`;
}

export function imageField(kind, value) {
  const src = imageURL(value);
  return `<div class="upload-field">
    <label>${kind === 'avatar' ? '头像链接' : '封面图片链接'}
      <input name="${fields[kind]}" inputmode="url" maxlength="2048" value="${esc(value)}" data-image-url="${kind}" placeholder="上传图片或填写 https:// 链接">
    </label>
    <div class="actions">
      <img class="image-preview" alt="${kind === 'avatar' ? '头像预览' : '封面预览'}" data-preview="${kind}" ${src ? `src="${esc(src.href)}"` : 'hidden'}>
      ${uploadButton(kind)}
      <button class="plain" type="button" data-action="clear-image">移除图片</button>
    </div>
    ${uploadStatus(kind)}
  </div>`;
}

export function updatePreview(input) {
  const image = input.closest('.upload-field').querySelector('[data-preview]');
  const src = imageURL(input.value.trim());
  image.hidden = !src;
  if (src) image.src = src.href;
  else image.removeAttribute('src');
}

export function removeImage(button) {
  const field = button.closest('.upload-field');
  const input = field.querySelector('[data-image-url]');
  input.value = '';
  updatePreview(input);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const status = field.querySelector('[data-upload-status]');
  status.classList.remove('danger-text');
  status.textContent = '图片已移除，保存后生效。';
}

export async function uploadImage(input) {
  const file = input.files[0];
  if (!file) return;
  input.value = ''; // Re-selecting the same file must retry after a failed request.
  const { upload: kind, owner } = input.dataset;
  const form = input.form;
  const target = form.elements[fields[kind]];
  const status = form.querySelector(`[data-upload-status="${kind}"]`);
  const progress = status.parentElement.querySelector('progress');
  const caret = target.selectionStart;
  status.classList.remove('danger-text');
  target.readOnly = true;
  try {
    if (!session.user || session.user.id !== owner) throw new Error('请使用原账号重新登录后上传');
    if (!formats.includes(file.type)) throw new Error('仅支持 JPEG、PNG 和 WebP 图片');
    if (!file.size || file.size > 5 * 1024 * 1024) throw new Error('请选择不超过 5 MiB 的非空图片');
    progress.hidden = false;
    status.textContent = '正在上传并压缩图片…';
    const media = await write('/media?kind=' + kind, file);
    if (!input.isConnected || session.user?.id !== owner) return;
    if (kind === 'body') {
      const markdown = `![图片说明](${media.url})`;
      if (target.value.length + markdown.length > target.maxLength) throw new Error('正文过长，无法插入图片');
      target.setRangeText(markdown, caret, caret, 'end');
      target.focus();
      target.setSelectionRange(caret + 2, caret + 6);
    } else {
      target.value = media.url;
      updatePreview(target);
    }
    target.dispatchEvent(new Event('input', { bubbles: true }));
    const hint = kind === 'body' ? '可修改图片说明。' : '保存后生效。';
    status.textContent = `已上传 ${media.width} × ${media.height} · ${Math.ceil(media.bytes / 1024)} KiB。${hint}`;
  } catch (err) {
    status.classList.add('danger-text');
    status.textContent = err.message;
    if (err.status === 401) throw err;
  } finally {
    target.readOnly = false;
    progress.hidden = true;
  }
}
