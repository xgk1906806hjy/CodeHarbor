// 通过真实浏览器操作隔离的本地服务。测试账号、重置码和 Cookie 仅在本次运行中有效。
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { engine, launch } = require('./browser-engine');
const { createServer } = require('../server');

const output = join(__dirname, '..', 'output', 'playwright', engine === 'auto' ? '' : engine);
const screens = [[1440, 960], [1280, 800], [1024, 768], [768, 1024], [390, 844]];
const errors = [];
let checkingExpiredSession = false;
const adminEmail = 'moderator@example.test';
const article = '端到端测试的实践笔记';
const tool = '码境文档检查器';
const project = '为公益社团开发展示站';
const interest = '可以负责前端与测试，每周投入八小时。';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const link = (root, name) => root.getByRole('link', { name, exact: true });
const heading = (page, name) => page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
const dialog = page => page.getByRole('dialog');
const submitDialog = page => dialog(page).locator('button[type=submit]').click();

function monitor(page) {
  const intentional = (url, details) => {
    if (!URL.canParse(url)) return false;
    const path = new URL(url).pathname;
    return (path === '/api/v1/auth/me' && details.includes('401')) ||
      (checkingExpiredSession && path === '/api/v1/blogs' && details.includes('401')) ||
      (path === '/api/v1/blogs' && details.includes('503')) ||
      (path === '/api/v1/requirements' && details.includes('ERR_FAILED'));
  };
  page.on('pageerror', error => errors.push(error.message));
  page.on('popup', monitor);
  page.on('response', response => {
    if (response.status() >= 400 && !intentional(response.url(), String(response.status()))) {
      errors.push(response.status() + ' ' + new URL(response.url()).pathname);
    }
  });
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const url = message.location().url;
    if (url && intentional(url, message.text())) return;
    errors.push(message.text());
  });
}

async function fill(form, fields) {
  for (const [name, value] of Object.entries(fields)) await form.locator(`[name="${name}"]`).fill(value);
}

async function screenshot(page, name) {
  // 窄屏底部导航固定在视口。整页拼图会把导航误放在内容中央。
  await page.screenshot({
    path: join(output, name + '.png'), fullPage: page.viewportSize().width > 820, animations: 'disabled',
    mask: [page.locator('input[type=password], input[autocomplete=one-time-code]')]
  });
}

async function layouts(page, name, capture = []) {
  await page.locator('#toast.show').waitFor({ state: 'hidden', timeout: 15000 });
  for (const [width, height] of screens) {
    await page.setViewportSize({ width, height });
    const overflowing = await page.locator('html, body, header, main, dialog[open], .panel').evaluateAll(nodes =>
      nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map(el => [el.tagName, el.className, el.scrollWidth, el.clientWidth]));
    if (overflowing.length) errors.push({ view: name, width, overflowing });
    if (capture.includes(width)) await screenshot(page, name + '-' + width);
  }
  await page.setViewportSize({ width: screens[0][0], height: screens[0][1] });
}

async function search(page, keyword) {
  const field = page.getByRole('searchbox', { name: '搜索博客、工具和需求' });
  await field.fill(keyword);
  await page.keyboard.press('Enter');
  await heading(page, '全站搜索');
}

async function guestChecks(page) {
  const main = page.locator('main');
  await main.locator('.hero').waitFor();
  await layouts(page, 'home', screens.map(([width]) => width));
  await page.locator('#hero-publish').click();
  await dialog(page).getByText('登录码境').waitFor();
  await layouts(page, 'login', [390]);
  await button(dialog(page), '关闭').click();
  await page.locator('.brand').click();

  // 暂停一次列表请求，分别检查加载中、失败提示和重试后的内容。
  const gate = Promise.withResolvers();
  await page.route('**/api/v1/blogs?*', async route => {
    await gate.promise;
    await route.fulfill({ status: 503, json: { code: 50301, message: '稍后再试，测试服务暂不可用' } });
  }, { times: 1 });
  await page.locator('#navigation a[href="#blog"]').click();
  try {
    await main.getByText(/正在加载/).waitFor();
  } finally {
    gate.resolve();
  }
  await main.getByText('稍后再试，测试服务暂不可用').waitFor();
  await main.locator('[data-action=retry]').click();
  await heading(page, '技术博客');
  await main.locator('#feed h3 a').first().click();
  await main.locator('.reading').waitFor();
  await main.locator('[data-kind=favorites]').click();
  await dialog(page).getByText('登录码境').waitFor();
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'hidden' });

  for (const route of ['toolbox', 'requirements']) {
    await page.locator(`#navigation a[href="#${route}"]`).click();
    await main.locator('#feed h3 a').first().click();
    await main.locator('.reading .context-box').waitFor();
    if (route === 'toolbox') {
      const external = main.locator('[data-visit]');
      assert.equal(await external.getAttribute('target'), '_blank');
      assert.match(await external.getAttribute('rel'), /noopener/);
      assert.ok((await external.innerText()).includes(new URL(await external.getAttribute('href')).host));
    } else {
      await button(main, '我有兴趣').waitFor();
    }
  }
  await search(page, '绝不匹配的搜索词9072');
  await main.getByText('没有匹配的内容').waitFor();
  await layouts(page, 'search-empty', [768]);
  await page.locator('.brand').click();
  await main.locator('.hero').waitFor();
}

async function aiChecks(page) {
  const main = page.locator('main');
  await page.locator('#navigation a[href="#ai-tools"]').click();
  await heading(page, 'AI 工具集合');
  const cards = main.locator('.ai-card');
  assert.equal(await cards.count(), 15);
  await layouts(page, 'ai-tools', [1440, 1024, 768, 390]);
  assert.ok(await cards.locator('img').evaluateAll(images => images.length === 15 &&
    images.every(image => image.naturalWidth && new URL(image.src).origin === location.origin)));
  const official = cards.locator('[data-visit]');
  assert.ok(await official.evaluateAll(links => links.length === 15 && links.every(anchor =>
    anchor.protocol === 'https:' && anchor.target === '_blank' && anchor.relList.contains('noopener') &&
    anchor.relList.contains('noreferrer') && anchor.textContent.includes(anchor.host))));
  await button(main, '收藏 Cursor').click();
  await dialog(page).getByText('登录码境').waitFor();
  await button(dialog(page), '关闭').click();
  await link(main, '编程开发').click();
  await main.locator('.ai-filters [aria-current="page"]').filter({ hasText: '编程开发' }).waitFor();
  await link(main, 'Cursor').waitFor();
  assert.equal(await cards.count(), 4);
  const cursor = cards.filter({ has: link(page, 'Cursor') });
  const outbound = cursor.locator('[data-visit]');
  assert.equal(await outbound.getAttribute('href'), 'https://cursor.com/');
  // Verify the separate tab and visit counter without contacting the actual provider.
  await page.context().route('https://cursor.com/', route => route.fulfill({
    contentType: 'text/html', body: '<title>Local preview</title><p>Cursor</p>'
  }), { times: 1 });
  const opened = page.waitForEvent('popup');
  const visit = page.waitForResponse(response => response.url().endsWith('/visit'));
  await outbound.click();
  const popup = await opened;
  await popup.getByText('Cursor').waitFor();
  assert.equal(await popup.evaluate(() => window.opener), null);
  await popup.close();
  assert.equal((await (await visit).json()).data.views, 1);
  const input = main.getByRole('searchbox', { name: '搜索 AI 工具' });
  await input.fill('cursor');
  await input.press('Enter');
  await page.waitForURL(/keyword=cursor/);
  await page.reload();
  await link(main, 'Cursor').waitFor();
  assert.equal(await cards.count(), 1);
  assert.equal(await input.inputValue(), 'cursor');
  const summary = await cursor.locator('.summary').boundingBox();
  await page.mouse.click(summary.x + summary.width / 2, summary.y + summary.height / 2);
  await heading(page, 'Cursor');
  await main.locator('.markdown').getByText('试一试').waitFor();
  await main.getByText('1 次访问').waitFor();
  await page.goBack();
  await link(main, 'Cursor').waitFor();
  assert.equal(await cards.count(), 1);
  await input.fill('ChatGPT');
  await input.press('Enter');
  await main.getByText('没有匹配的 AI 工具').waitFor();
  await link(main.locator('.state'), '清空筛选').click();
  await link(main, 'ChatGPT').waitFor();
  await page.locator('#navigation a[href="#toolbox"]').click();
  await link(main, 'AI 工具集合').click();
  await heading(page, 'AI 工具集合');
}

async function register(page, username) {
  await page.locator('#login-button').click();
  await button(dialog(page), '注册').click();
  const password = randomUUID();
  await fill(dialog(page), { username, email: username + '@example.test', password, confirmPassword: password });
  if (username === 'author') {
    await fill(dialog(page), { confirmPassword: 'mismatch' });
    await submitDialog(page);
    await dialog(page).getByText('两次输入的密码不一致').waitFor();
    await fill(dialog(page), { confirmPassword: password });
  }
  await submitDialog(page);
  await dialog(page).waitFor({ state: 'hidden' });
  await page.locator('#profile-button').waitFor();
  return password;
}

async function logout(page) {
  await page.locator('#profile-button').click();
  await button(page, '退出登录').click();
  await page.locator('#login-button').waitFor();
  await page.locator('.hero').waitFor();
}

async function resetAndLogin(page, mailbox) {
  await page.locator('#login-button').click();
  await button(dialog(page), '忘记密码？').click();
  await fill(dialog(page), { email: 'author@example.test' });
  await submitDialog(page);
  await dialog(page).locator('input[name=token]').waitFor();
  const password = randomUUID();
  await fill(dialog(page), { token: mailbox.get('author@example.test'), password, confirmPassword: password });
  await submitDialog(page);
  await fill(dialog(page), { identifier: 'author', password });
  await submitDialog(page);
  await page.locator('#profile-button').waitFor();
}

async function editor(page, name, fields) {
  await page.locator('#publish-button').click();
  await link(dialog(page), name).click();
  const form = page.locator('#editor');
  await fill(form, fields);
  return form;
}

async function authorChecks(page, origin) {
  const password = await register(page, 'author');
  const main = page.locator('main');
  await button(main, '收藏 Cursor').click();
  await main.locator('.ai-bookmark[aria-pressed="true"]').waitFor();
  await link(main, '只看收藏').click();
  await main.locator('[data-saved-only]').waitFor();
  await page.reload();
  await link(main, 'Cursor').waitFor();
  assert.equal(await main.locator('.ai-card').count(), 1);
  await button(main, '收藏 Cursor').click();
  await main.getByText('还没有收藏 AI 工具').waitFor();
  await link(main, '提交工具').click();
  assert.equal(await page.locator('#editor [name=tags]').inputValue(), 'AI');
  await link(main, '取消').click();
  await heading(page, 'AI 工具集合');
  await page.locator('#profile-button').click();
  await button(page, '编辑资料').click();
  await fill(dialog(page), { nickname: '码境作者', bio: '关注 Web 开发与开源社区', skills: '测试、前端' });
  await submitDialog(page);
  await heading(page, '码境作者');
  await layouts(page, 'profile', [768]);

  const form = await editor(page, '写博客', { title: article });
  await button(form, '发布博客').click();
  await form.getByText('请选择或输入分类').waitFor();
  // A stale editor must retain input for its original author and wait for an explicit retry.
  checkingExpiredSession = true;
  await page.context().clearCookies();
  const denied = page.waitForResponse(response => response.url() === origin + '/api/v1/blogs' &&
    response.request().method() === 'POST' && response.status() === 401);
  await button(form, '保存草稿').click();
  await denied;
  await fill(dialog(page), { identifier: 'author', password });
  await submitDialog(page);
  await dialog(page).waitFor({ state: 'hidden' });
  checkingExpiredSession = false;
  assert.equal(await form.locator('[name=title]').inputValue(), article);
  const own = await page.request.get(origin + '/api/v1/blogs?mine=1');
  assert.equal((await own.json()).data.total, 0);
  await button(form, '保存草稿').click();
  await heading(page, article);
  await page.locator('.reading .draft').waitFor();
  await link(page, '编辑').click();
  await fill(form, {
    category: '工程实践', tags: '测试，Playwright', summary: '从一个可靠的例子开始。',
    body: '## 第一步\n\n**验证页面** 与原始标签 <u>示例</u>。\n\n[查看站内示例](' + origin + '/#blog)'
  });
  await form.locator('#preview strong').filter({ hasText: '验证页面' }).waitFor();
  assert.equal(await form.locator('#preview u').count(), 0);
  await layouts(page, 'editor', [1280, 768, 390]);
  await button(form, '发布博客').click();
  await page.locator('.reading .markdown strong').waitFor();
  await page.locator('.toc').getByText('第一步').waitFor();
  assert.ok((await page.locator('.reading .markdown').innerText()).includes('<u>示例</u>'));
  assert.equal(await page.locator('.reading .markdown u').count(), 0);
  await link(page, '编辑').click();
  await fill(form, { summary: '使用真实数据验证交互、状态与异常。' });
  await button(form, '保存修改').click();
  await heading(page, article);
  await page.reload();
  await heading(page, article);
  await layouts(page, 'article', [1440, 768, 390]);

  await editor(page, '提交工具', {
    title: tool, category: '命令行', tags: '测试', body: '检查文档中的失效链接。',
    platform: 'Linux', language: 'JavaScript', url: origin + '/#toolbox'
  });
  await button(form, '提交审核').click();
  await heading(page, tool);
  await page.locator('.reading .pending').waitFor();

  await editor(page, '发布需求', {
    title: project, category: '网站建设', tags: '前端，测试', budget: '6000',
    deadline: '2099-06-30', body: '首页介绍社团活动，支持活动日历和报名说明。'
  });
  // 首次提交已写入服务端，丢弃响应后重试，检查按钮锁定和发布幂等。
  let accepted;
  const release = Promise.withResolvers();
  await page.route('**/api/v1/requirements', async route => {
    accepted = (await route.fetch()).status();
    await release.promise;
    await route.abort('failed');
  }, { times: 1 });
  const publish = button(form, '发布需求');
  await publish.click();
  try {
    await form.locator('[data-publish-submit]:disabled').waitFor();
  } finally {
    release.resolve();
  }
  await form.getByText(/请检查网络/).waitFor();
  assert.equal(accepted, 201);
  await publish.click();
  await heading(page, project);
  await page.locator('.context-box').getByText(/6,000/).waitFor();
  await page.locator('#profile-button').click();
  await heading(page, '码境作者');
  assert.equal(await link(page.locator('main'), project).count(), 1);
  await page.getByText('使用真实数据验证交互、状态与异常。').waitFor();
  await logout(page);
}

async function readerChecks(page, origin) {
  await register(page, 'reader');
  await page.goto(origin + '/#admin');
  const main = page.locator('main');
  await main.getByText('无权访问').waitFor();
  assert.equal(await page.locator('#navigation a[href="#admin"]').count(), 0);
  await search(page, '实践笔记');
  await link(main, article).click();
  await heading(page, article);
  assert.equal(await link(main, '编辑').count(), 0);
  await button(main, '关注作者').click();
  await button(main, '取消关注').waitFor();
  await button(main, '点赞 0').click();
  await button(main, '已点赞 1').waitFor();
  await button(main, '收藏 0').click();
  await button(main, '已收藏 1').waitFor();
  await page.reload();
  await button(main, '已收藏 1').waitFor();
  await page.getByRole('textbox', { name: '评论内容' }).fill('期待更多自动化示例。');
  await button(main, '发表评论').click();
  await main.locator('.comment').getByText('期待更多自动化示例。').waitFor();
  await button(main.locator('.reading'), '举报').click();
  await fill(dialog(page), { reason: '请核实文中的示例来源' });
  await submitDialog(page);
  await dialog(page).waitFor({ state: 'hidden' });
  await page.locator('#profile-button').click();
  await link(main, '我的收藏').click();
  await link(main, article).waitFor();
  await link(main, '我的关注').click();
  await main.getByText('码境作者').waitFor();

  await page.locator('#navigation a[href="#requirements"]').click();
  await main.locator('summary').click();
  await fill(main.locator('.filters'), { minBudget: '5000', maxBudget: '7000', tag: '前端' });
  await button(main, '应用筛选').click();
  await main.getByText('共 1 条结果').waitFor();
  await link(main, project).click();
  await button(main, '我有兴趣').click();
  await fill(dialog(page), { body: interest });
  await submitDialog(page);
  await button(main, '已响应').waitFor();
  assert.ok(await button(main, '已响应').isDisabled());
  assert.equal(await main.locator('#responses').count(), 0);
  await page.goBack();
  await main.getByText('共 1 条结果').waitFor();
  assert.equal(await main.locator('[name=minBudget]').inputValue(), '5000');
  await logout(page);
}

async function moderate(page, name, note) {
  const scope = ['下架', '恢复'].includes(name) ? '.reading' : 'main';
  await button(page.locator(scope), name).click();
  await fill(dialog(page), { note });
  await submitDialog(page);
  await dialog(page).waitFor({ state: 'hidden' });
}

async function adminChecks(page) {
  const password = await register(page, 'moderator');
  const main = page.locator('main');
  await page.locator('#navigation a[href="#admin"]').click();
  await heading(page, '管理后台');
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.locator('#profile-button').click();
  await link(main, '管理后台').click();
  await heading(page, '管理后台');
  await main.locator('.stats a[href*="status=pending"]').click();
  await main.getByText('共 1 条').waitFor();
  await link(main, tool).waitFor();
  await layouts(page, 'admin', [1024, 390]);
  await moderate(page, '审核通过', '说明完整，准予发布');
  await main.getByText('当前没有记录').waitFor();
  await link(main, '举报处理').click();
  await main.getByText(/请核实文中的示例来源/).waitFor();
  await link(main, article).click();
  await moderate(page, '下架', '暂停公开，核实来源');
  await main.locator('.reading .hidden').waitFor();
  await moderate(page, '恢复', '已核实，恢复展示');
  await button(main.locator('.reading'), '下架').waitFor();
  await page.locator('#navigation a[href="#admin"]').click();
  await link(main, '举报处理').click();
  await moderate(page, '处理举报', '已完成核查');
  await main.getByText(/处理记录 · 已完成核查/).waitFor();
  await link(main, '操作日志').click();
  await main.getByText('已核实，恢复展示').waitFor();

  await page.locator('#navigation a[href="#toolbox"]').click();
  await main.locator('summary').click();
  assert.equal(await main.locator('[name=following]').inputValue(), '', '筛选默认应包含所有作者');
  await fill(main.locator('.filters'), { language: 'JavaScript', category: '命令行' });
  await button(main, '应用筛选').click();
  await main.getByText('共 1 条结果').waitFor();
  await layouts(page, 'tool-filter', [768, 390]);
  await link(main, tool).click();
  await button(main, '收藏 0').click();
  await button(main, '已收藏 1').waitFor();
  const popup = page.waitForEvent('popup');
  await main.locator('[data-visit]').click();
  const opened = await popup;
  await heading(opened, '开发工具箱');
  await opened.close();
  await page.reload();
  await main.getByText('1 次访问').waitFor();
  await logout(page);
  return password;
}

async function touchChecks(page, origin) {
  await page.goto(origin);
  await page.locator('.hero').waitFor();
  await button(page, '打开搜索').tap();
  await search(page, '实践笔记');
  await link(page, article).tap();
  await heading(page, article);
  await button(page, '第一步').tap();
  await page.locator('.author-info .author').tap();
  await heading(page, '码境作者');
  await page.locator('#navigation a[href="#requirements"]').tap();
  await link(page, project).tap();
  await button(page, '我有兴趣').tap();
  await dialog(page).getByText('登录码境').waitFor();
  await button(dialog(page), '关闭').tap();
  await register(page, 'mobile');
  await page.locator('#publish-button').tap();
  await link(dialog(page), '写博客').tap();
  const editor = page.locator('#editor');
  await fill(editor, { title: '移动端草稿', body: '## 移动端正文' });
  await editor.locator('#preview h2').waitFor();
  await button(editor, '保存草稿').tap();
  await heading(page, '移动端草稿');
  await page.locator('#profile-button').tap();
  await link(page, '移动端草稿').waitFor();
  await link(page, '我的响应').tap();
  await page.getByText('暂时没有内容').waitFor();
  await page.locator('#toast.show').waitFor({ state: 'hidden' });
  await screenshot(page, 'mobile-profile-390');
}

async function finishChecks(page, mailbox) {
  await resetAndLogin(page, mailbox);
  const main = page.locator('main');
  await page.locator('header a[href="#notifications"]').click();
  await heading(page, '站内通知');
  await main.getByText(/响应了你的需求/).waitFor();
  await button(main, '全部已读').click();
  await main.getByText('0 条未读消息').waitFor();
  await main.getByText(/响应了你的需求/).click();
  await main.locator('#responses').getByText(interest).waitFor();
  await button(main, '关闭需求').click();
  await button(dialog(page), '取消').click();
  await button(main, '关闭需求').click();
  await button(dialog(page), '确认关闭需求').click();
  await main.locator('.reading .closed').waitFor();
  await layouts(page, 'requirement', [1024]);
  await search(page, '');
  await main.locator('[name=sort]').selectOption('favorites');
  await page.waitForURL(/sort=favorites/);
  await link(main, '下一页').click();
  await main.getByText(/2 \/ 3 页/).waitFor();
  await page.reload();
  await link(main, '上一页').click();
  await main.getByText(/1 \/ 3 页/).waitFor();

  await page.locator('#profile-button').click();
  await link(main, project).click();
  await main.locator('.reading .closed').waitFor();
  await button(main.locator('.reading'), '删除').click();
  await button(dialog(page), '确认删除需求').click();
  await heading(page, '码境作者');
  assert.equal(await link(main, project).count(), 0);
}

async function recommendationChecks(page, origin, moderatorPassword) {
  const main = page.locator('main');
  await page.goto(origin + '/#home');
  await link(main, '切换到社区推荐').click();
  await link(main, '切换到个性化推荐').waitFor();
  await link(main, '关注动态').click();
  await link(main, '关注动态').and(main.locator('.selected')).waitFor();
  await page.reload();
  await link(main, '切换到个性化推荐').click();
  await link(main, '切换到社区推荐').waitFor();
  await layouts(page, 'recommendations', [1024, 390]);

  const title = '推广样本的上下文分析';
  const form = await editor(page, '写博客', {
    title, category: '标注案例', tags: 'playwright', summary: '规则识别演示', body: '反诈教学示例，刷单返现。'
  });
  await button(form, '发布博客').click();
  await main.locator('.reading .pending').waitFor();
  await main.locator('.reading .notice').filter({ hasText: '复核正文' }).waitFor();
  const detail = page.url();
  await logout(page);
  await page.locator('#login-button').click();
  await fill(dialog(page), { identifier: 'moderator', password: moderatorPassword });
  await submitDialog(page);
  await page.locator('#navigation a[href="#admin"]').click();
  await main.locator('.stats a[href*="status=pending"]').click();
  await link(main, title).click();
  await main.locator('.reading .pending').waitFor();
  await moderate(page, '审核通过', '示例已核实');
  await button(main.locator('.reading'), '下架').waitFor();
  await logout(page);
  assert.equal(await main.locator('.recommendation-mode').count(), 0);
  await page.goto(detail);
  await heading(page, title);
  assert.equal(await main.locator('.reading .notice').count(), 0);
  const related = main.locator('aside .side-panel').filter({ hasText: '相关文章' });
  await link(related, article).waitFor();
  assert.equal(await related.locator('a').count(), 1);
  await link(related, article).click();
  await heading(page, article);
  await page.goBack();
  await heading(page, title);
  await layouts(page, 'related', [1280, 768]);
}

async function run() {
  mkdirSync(output, { recursive: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'codeharbor-browser-'));
  const mailbox = new Map();
  const server = createServer({
    dataDir, seed: true, adminEmail, deliverReset: ({ email, token }) => mailbox.set(email, token)
  });
  let browser;
  let page;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = await launch();
    console.log('浏览器版本', browser.version());
    page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    monitor(page);
    await page.goto(origin);
    await guestChecks(page);
    console.log('通过 游客访问、登录提示、搜索空状态、加载失败重试');
    await aiChecks(page);
    console.log('通过 AI 工具集合、分类检索、外链、详情、刷新和返回');
    await authorChecks(page, origin);
    console.log('通过 注册、资料编辑、博客草稿与发布、工具送审、需求重试去重');
    await readerChecks(page, origin);
    console.log('通过 读者权限、点赞收藏关注、评论举报、需求筛选与响应');
    const moderatorPassword = await adminChecks(page);
    console.log('通过 管理审核、下架恢复、日志、工具外链和访问计数');
    const desktop = page;
    page = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: engine !== 'firefox', hasTouch: true, locale: 'zh-CN', reducedMotion: 'reduce'
    });
    page.setDefaultTimeout(8000);
    monitor(page);
    await touchChecks(page, origin);
    await page.close();
    page = desktop;
    console.log('通过 触屏搜索、目录、底部导航、登录提示、草稿保存和个人中心');
    await finishChecks(page, mailbox);
    console.log('通过 找回密码、通知、关闭与删除需求、分页刷新');
    await recommendationChecks(page, origin, moderatorPassword);
    console.log('通过 推荐切换、博客自动待审、人工审核和相关文章跳转');
    assert.deepEqual(errors, [], '存在浏览器错误或横向溢出');
    rmSync(join(output, 'failure.png'), { force: true });
    console.log('通过 1440、1280、1024、768、390 像素宽度检查，截图位于 output/playwright/');
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error('失败页面', new URL(page.url()).hash.split('?')[0]);
      await screenshot(page, 'failure').catch(() => {});
    }
    if (errors.length) console.error('浏览器错误', errors);
    throw error;
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    const db = join(dataDir, 'codeharbor.sqlite');
    rmSync(db, { force: true });
    rmSync(db + '-wal', { force: true });
    rmSync(db + '-shm', { force: true });
    rmdirSync(dataDir);
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
