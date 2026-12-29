const { createHash, randomUUID } = require('node:crypto');
const sharp = require('sharp');
const MarkdownIt = require('markdown-it');
const { readBytes } = require('./http');
const { choice, fail, link, requireUser, text } = require('./community/common');

const maxPixels = 16_000_000;
const maxSide = { avatar: 512, cover: 1600, body: 1920 };
const mediaPath = /^\/api\/v1\/media\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.webp$/;
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
// Match public/markdown.js so only the images the renderer recognises are bound.
md.validateLink = value => {
  if (mediaPath.test(value)) return true;
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
};
let processing = 0;

// Only hand recognised raster formats to the decoder. Never run an SVG or document loader.
function detectFormat(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) {
    return 'jpeg';
  }
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    for (let offset = 8; offset + 12 <= bytes.length; offset += bytes.readUInt32BE(offset) + 12) {
      const chunk = bytes.toString('latin1', offset + 4, offset + 8);
      if (chunk === 'acTL') fail(415, '请上传静态图片');
      if (chunk === 'IEND') return offset + 12 === bytes.length ? 'png' : undefined;
    }
  }
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
      && bytes.readUInt32LE(4) + 8 === bytes.length) return 'webp';
}

async function encode(bytes, mime, kind) {
  if (!bytes.length) fail(400, '请选择非空图片');
  const format = detectFormat(bytes);
  if (!format || mime !== 'image/' + format) fail(415, '图片内容与格式不符，请使用 JPEG、PNG 或 WebP');
  try {
    const image = sharp(bytes, { limitInputPixels: maxPixels, failOn: 'warning' });
    const info = await image.metadata();
    if (info.format !== format || info.pages > 1) fail(415, '请上传静态 JPEG、PNG 或 WebP 图片');
    if (Math.max(info.width, info.height) > 8192 || info.width * info.height > maxPixels) {
      fail(413, '单边不能超过 8192 像素，总像素不能超过 1600 万');
    }
    // Apply orientation before discarding EXIF. No original file or metadata is persisted.
    const side = maxSide[kind];
    const output = await image.autoOrient().resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).timeout({ seconds: 10 }).toBuffer({ resolveWithObject: true });
    if (output.data.length > 2 * 1024 * 1024) fail(413, '压缩后图片仍超过 2 MiB，请降低分辨率');
    return output;
  } catch (err) {
    if (err.status) throw err;
    if (/pixel limit/i.test(err.message)) fail(413, '总像素不能超过 1600 万');
    fail(415, '图片损坏或无法解码，请更换静态图片后重试');
  }
}

async function uploadMedia({ db, request, query, user }, currentUser) {
  const owner = requireUser(user);
  const kind = choice(query.get('kind'), Object.keys(maxSide), '图片用途');
  const mime = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) fail(415, '仅支持 JPEG、PNG 和 WebP 图片');
  if (processing >= 4) fail(429, '图片处理繁忙，请稍后重试');
  processing++;
  try {
    const bytes = await readBytes(request, 5 * 1024 * 1024, '图片大小不能超过 5 MiB');
    const { info, data } = await encode(bytes, mime, kind);
    if (currentUser()?.id !== owner) fail(401, '登录已失效，请重新登录');
    const digest = createHash('sha256').update(data).digest('hex');
    db.prepare(`INSERT INTO media(id,owner_id,kind,digest,width,height,data,created_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,kind,digest) DO NOTHING`)
      .run(randomUUID(), owner, kind, digest, info.width, info.height, data, new Date().toISOString());
    const { id } = db.prepare('SELECT id FROM media WHERE owner_id=? AND kind=? AND digest=?').get(owner, kind, digest);
    return { id, kind, width: info.width, height: info.height, bytes: data.length, url: '/api/v1/media/' + id + '.webp' };
  } finally {
    processing--;
  }
}

function ownedImage(db, owner, kind, path) {
  const id = mediaPath.exec(path)?.[1];
  if (!id || !db.prepare('SELECT 1 FROM media WHERE id=? AND owner_id=? AND kind=?').get(id, owner, kind)) {
    fail(400, '请使用当前账号为此用途上传的图片');
  }
  return id;
}

// A copied browser URL must have exactly the same ownership rules as the relative path.
function localMediaPath(value, origin) {
  if (value.startsWith('/api/v1/media/')) return value;
  if (!origin || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.origin === origin && url.pathname.startsWith('/api/v1/media/') ? url.pathname : null;
}

function imageLink({ db, user, origin }, kind, value, field) {
  const input = text(value, field, 2048);
  const href = input.startsWith('/api/v1/media/') ? input : link(input, field);
  const path = localMediaPath(href, origin);
  if (!path) return href;
  ownedImage(db, user.id, kind, path);
  return path;
}

// Update bindings in the same transaction as the content. Plain URLs, links and fenced
// code are not images and must never cause a draft upload to become public.
function bindContentMedia({ db, user, origin }, contentId, values) {
  const ids = new Set();
  const coverId = mediaPath.exec(values.cover_url)?.[1];
  if (coverId) ids.add(coverId);
  if (values.body.includes('!')) {
    for (const token of md.parse(values.body, {})) {
      if (token.type !== 'inline') continue;
      for (const child of token.children) {
        if (child.type !== 'image') continue;
        const path = localMediaPath(child.attrGet('src'), origin);
        if (path) ids.add(ownedImage(db, user.id, 'body', path));
      }
    }
  }
  db.prepare('DELETE FROM content_media WHERE content_id=?').run(contentId);
  const insert = db.prepare('INSERT INTO content_media(content_id,media_id) VALUES (?,?)');
  for (const id of ids) insert.run(contentId, id);
}

function serveMedia(db, user, path, response) {
  const id = mediaPath.exec(path)?.[1];
  if (!id) fail(404, '图片不存在');
  // Visibility follows the owner and live references, including moderation and soft deletion.
  const image = db.prepare(`SELECT m.data FROM media m JOIN users u ON m.owner_id=u.id
    WHERE m.id=? AND (
      (u.status='active' AND (m.owner_id=? OR (m.kind='avatar' AND u.avatar=?))) OR EXISTS (
        SELECT 1 FROM content_media cm JOIN contents c ON cm.content_id=c.id
        WHERE cm.media_id=m.id AND c.author_id=m.owner_id AND c.deleted_at IS NULL
          AND ((c.status='published' AND u.status='active') OR (? AND c.status!='draft'))
      )
    )`).get(id, user?.id ?? null, path, user?.role === 'admin' ? 1 : 0);
  if (!image) fail(404, '图片不存在');
  response.writeHead(200, {
    'Content-Type': 'image/webp', 'Content-Length': image.data.length,
    'Cache-Control': 'private, no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  response.end(image.data);
}

module.exports = { uploadMedia, serveMedia, imageLink, bindContentMedia };
