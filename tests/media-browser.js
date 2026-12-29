// Isolated browser acceptance for #4. All images and accounts are synthetic.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const sharp = require('sharp');
const { launch } = require('./browser-engine');
const { createServer } = require('../server');

async function register(context, origin) {
  const username = 'upload_' + randomUUID().slice(0, 10);
  const response = await context.request.post(origin + '/api/v1/auth/register', {
    data: { username, email: username + '@example.test', password: randomUUID() }
  });
  assert.equal(response.status(), 201);
}

async function imageLoaded(page, selector) {
  const image = page.locator(selector).first();
  await image.waitFor();
  await image.scrollIntoViewIfNeeded();
  await image.evaluate(element => element.decode());
  return image.getAttribute('src');
}

async function layouts(page) {
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflows = await page.locator('body, header, main, dialog[open], .editor, .preview, .upload-field')
      .evaluateAll(nodes => nodes.filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1).length);
    assert.equal(overflows, 0, `${width}px 宽度下出现横向溢出`);
  }
}

async function run() {
  const dataDir = mkdtempSync(join(tmpdir(), 'codeharbor-media-browser-'));
  const server = createServer({ dataDir });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#1062e7' } }).png().toBuffer();
    const file = { name: '图片.png', mimeType: 'image/png', buffer: png };
    const external = 'https://assets.example.test/previous.png';
    browser = await launch();
    const context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce' });
    const guest = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.setDefaultTimeout(7000);
    await context.route(external, route => route.fulfill({ status: 200, contentType: 'image/png', body: png }));
    await register(context, origin);
    const upload = kind => page.locator(`input[type=file][data-upload="${kind}"]`);
    const button = name => page.getByRole('button', { name, exact: true });
    await page.goto(origin + '/#me');
    await button('编辑资料').click();
    await upload('avatar').setInputFiles(file);
    await imageLoaded(page, 'dialog [data-preview="avatar"]');
    const avatar = await page.locator('[name=avatar]').inputValue();
    assert.match(avatar, /^\/api\/v1\/media\//);
    assert.equal((await guest.request.get(origin + avatar)).status(), 404);
    await layouts(page);
    await button('保存资料').click();
    await imageLoaded(page, '.profile .avatar img');
    assert.equal((await guest.request.get(origin + avatar)).status(), 200);
    console.log('通过 头像预览、保存与公开范围');

    await page.goto(origin + '/#publish/blog');
    await page.fill('#publish-title', '上传图片验收');
    await page.fill('[name=category]', '工程实践');
    await upload('cover').setInputFiles(file);
    await imageLoaded(page, '[data-preview="cover"]');
    const cover = await page.locator('[name=coverUrl]').inputValue();
    const body = page.locator('#publish-body');
    const initial = `开头结尾\n\n![旧图片](${external})`;
    await body.fill(initial);
    await body.press('Control+Home');
    await body.press('ArrowRight');
    await body.press('ArrowRight');
    await page.route('**/api/v1/media?kind=body', route => route.abort('failed'), { times: 1 });
    await upload('body').setInputFiles(file);
    await page.locator('[data-upload-status=body]').filter({ hasText: /网络/ }).waitFor();
    assert.equal(await body.inputValue(), initial);
    const hold = Promise.withResolvers();
    await page.route('**/api/v1/media?kind=body', async route => {
      await hold.promise;
      await route.continue();
    }, { times: 1 });
    await upload('body').setInputFiles(file);
    try {
      await page.locator('#editor progress:visible').waitFor();
      assert.equal(await button('发布博客').isDisabled(), true);
      assert.equal(await upload('body').isDisabled(), true);
    } finally {
      hold.resolve();
    }
    const localSelector = 'img[src^="/api/v1/media/"]';
    const image = await imageLoaded(page, '#preview ' + localSelector);
    const markdown = await body.inputValue();
    assert.match(markdown, /^开头!\[[^\]]*\]\(\/api\/v1\/media\/[a-f0-9-]+\.webp\)结尾/);
    assert.equal(await imageLoaded(page, '#preview img[alt="旧图片"]'), external);
    await layouts(page);
    await button('保存草稿').click();
    await imageLoaded(page, '.reading .hero-cover');
    assert.equal(await imageLoaded(page, '.reading .markdown ' + localSelector), image);
    assert.equal((await guest.request.get(origin + cover)).status(), 404);
    assert.equal((await guest.request.get(origin + image)).status(), 404);
    console.log('通过 上传失败重试、按钮锁定、原光标插入、预览和私有草稿');

    await page.getByRole('link', { name: '编辑', exact: true }).click();
    assert.equal(await body.inputValue(), markdown);
    assert.equal(await page.locator('[name=coverUrl]').inputValue(), cover);
    await button('发布博客').click();
    await imageLoaded(page, '.reading .hero-cover');
    await page.reload();
    assert.equal(await imageLoaded(page, '.reading .markdown ' + localSelector), image);
    assert.equal(await imageLoaded(page, '.reading .markdown img[alt="旧图片"]'), external);
    assert.equal((await guest.request.get(origin + cover)).status(), 200);
    assert.equal((await guest.request.get(origin + image)).status(), 200);
    await page.getByRole('link', { name: '编辑', exact: true }).click();
    await body.waitFor();
    await register(context, origin);
    await upload('body').setInputFiles(file);
    await page.locator('[data-upload-status=body]').filter({ hasText: /账号已切换/ }).waitFor();
    assert.equal(await body.inputValue(), markdown);
    assert.deepEqual(errors, []);
    console.log('通过 重开与发布、外链兼容、账号切换保护和 320–1440 像素布局');
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    rmSync(join(dataDir, 'codeharbor.sqlite'));
    rmdirSync(dataDir);
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
