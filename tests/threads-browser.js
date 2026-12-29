const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { launch } = require('./browser-engine');
const { withServer } = require('./threads-server');

const button = (root, name) => root.getByRole('button', { name, exact: true });
const link = (root, name) => root.getByRole('link', { name, exact: true });
const row = (page, id) => page.locator('[data-comment-id="' + id + '"]');
const focused = page => page.locator('[data-comment-focus]');
const errors = [];

async function api(page, method, path, data, expected = 200) {
  const response = await page.request.fetch('/api/v1' + path, { method, data });
  assert.equal(response.status(), expected, method + ' ' + path);
  return (await response.json()).data;
}

async function visitor(browser, origin, username) {
  const page = await browser.newPage({ baseURL: origin, locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  if (username) {
    const password = randomUUID();
    const { user } = await api(page, 'POST', '/auth/register', { username, email: username + '@example.test', password }, 201);
    return { page, user, password };
  }
  return { page };
}

async function layout(page) {
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflowing = await page.locator('html, body, main, .panel, .thread, .replies, .comment, .pagination').evaluateAll(elements =>
      elements.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflowing, [], '横向溢出 ' + width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function initialComment(reader, guest, ownerId, url) {
  await reader.goto(url);
  const body = '🙂 问题 @owner @OWNER @unknown <img src=x onerror="alert(1)">';
  await reader.getByRole('textbox', { name: '评论内容' }).fill(body);
  await button(reader, '发表评论').click();
  const root = focused(reader);
  await root.getByText(body, { exact: true }).waitFor();
  assert.equal(await root.locator('.user-text img').count(), 0);
  assert.equal(await root.locator('.mention').count(), 2);
  const profile = link(root, '@owner');
  assert.equal(await profile.getAttribute('href'), '#user/' + ownerId);
  const rootId = await root.getAttribute('data-comment-id');
  await profile.click();
  await reader.locator('main .profile').waitFor();
  await reader.goBack();
  await row(reader, rootId).waitFor();
  await guest.goto(url);
  await button(row(guest, rootId), '回复').click();
  await guest.getByRole('dialog').getByText('登录码境').waitFor();
  assert.equal(await guest.locator('#comments form').count(), 0);
  return rootId;
}

async function firstReply(owner, reader, rootId, url) {
  await owner.goto(url);
  const root = row(owner, rootId);
  await button(root, '回复').click();
  await button(root, '取消回复').click();
  assert.equal(await root.locator('form').count(), 0);
  await button(root, '回复').click();
  const body = '解法 @reader @Reader @moderator';
  await root.getByRole('textbox', { name: '回复内容' }).fill(body);
  // Simulate a lost response after commit. Two rapid attempts and a retry must create only one reply.
  let attempts = 0;
  await owner.route('**/api/v1/comments', async route => {
    attempts++;
    if (attempts === 1) {
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await root.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await root.getByText(/请检查网络后重试/).waitFor();
  assert.equal(attempts, 1);
  await button(root, '发表回复').click();
  await focused(owner).getByText(body, { exact: true }).waitFor();
  assert.equal(attempts, 2);
  assert.equal(await owner.locator('.replies .comment').count(), 1);
  assert.equal((await api(reader, 'GET', '/notifications')).unread, 1);
  const id = await focused(owner).getAttribute('data-comment-id');
  await reader.goto('/#notifications');
  await reader.locator('main').getByText('owner 回复了你的评论').click();
  await focused(reader).getByText(body, { exact: true }).waitFor();
  assert.equal((await api(reader, 'GET', '/notifications')).unread, 0);
  return id;
}

async function nestedReply(reader, password, parentId) {
  const parent = row(reader, parentId);
  await button(parent, '回复').click();
  const field = parent.getByRole('textbox', { name: '回复内容' });
  const body = '追问 @owner @moderator <script>throw 1</script>';
  await field.fill(body);
  await reader.context().clearCookies();
  await button(parent, '发表回复').click();
  const login = reader.getByRole('dialog');
  await login.locator('[name=identifier]').fill('reader');
  await login.locator('[name=password]').fill(password);
  await button(login, '登录').last().click();
  await login.waitFor({ state: 'hidden' });
  assert.equal(await field.inputValue(), body);
  await button(parent, '发表回复').click();
  await focused(reader).getByText(body, { exact: true }).waitFor();
  assert.equal(await focused(reader).locator('script').count(), 0);
  await focused(reader).locator('.meta').getByText('回复 @owner').waitFor();
  const id = await focused(reader).getAttribute('data-comment-id');
  await reader.reload();
  await row(reader, id).waitFor();
  return id;
}

async function paginate(owner, admin, target, rootId, childId) {
  const views = async () => (await api(owner, 'GET', '/blogs/' + target.targetId)).stats.views;
  for (let i = 1; i <= 6; i++) {
    await api(owner, 'POST', '/comments', { ...target, parentId: rootId, body: '补充回答 ' + i }, 201);
  }
  for (let i = 1; i <= 10; i++) {
    await api(owner, 'POST', '/comments', { ...target, body: '新话题 ' + i }, 201);
  }
  await admin.goto('/#notifications');
  const before = await views();
  await admin.locator('main').getByText(/reader 在评论中提到了你/).click();
  await row(admin, childId).waitFor();
  assert.equal(await focused(admin).getAttribute('data-comment-id'), childId);
  const roots = admin.locator('#comments > nav');
  const replies = admin.locator('.replies');
  await roots.getByText('2 / 2 页 · 共 11 条').waitFor();
  await replies.getByText('2 / 2 页 · 共 8 条').waitFor();
  await layout(admin);
  assert.equal(await views(), before + 1, '打开通知进入博客应记录阅读');
  const visible = () => replies.locator('.comment').evaluateAll(nodes => nodes.map(node => node.dataset.commentId));
  const older = await visible();
  const draft = admin.getByRole('textbox', { name: '评论内容' });
  await draft.fill('待补充的草稿');
  await admin.route('**/api/v1/comments?*', route => route.abort('failed'), { times: 1 });
  await link(replies, '上一页').click();
  await admin.getByText('评论加载失败', { exact: true }).waitFor();
  await button(admin, '重试').click();
  await replies.getByText('1 / 2 页 · 共 8 条').waitFor();
  assert.equal(await draft.inputValue(), '待补充的草稿', '翻页失败重试应保留同账号未发表的内容');
  const newer = await visible();
  assert.equal(new Set(older.concat(newer)).size, 8);
  assert.equal(await views(), before + 1, '回复翻页不增加阅读量');
  await admin.reload();
  await replies.getByText('1 / 2 页 · 共 8 条').waitFor();
  assert.equal(await views(), before + 2, '浏览器刷新应记录阅读');
  await link(replies, '下一页').click();
  await row(admin, childId).waitFor();
  await link(roots, '上一页').click();
  await roots.getByText('1 / 2 页 · 共 11 条').waitFor();
  assert.equal(await replies.count(), 0);
  await link(roots, '下一页').click();
  await link(row(admin, rootId), '展开 8 条回复').click();
  await link(replies, '下一页').click();
  await row(admin, childId).waitFor();
  assert.equal(await views(), before + 2, '展开讨论和评论分页不增加阅读量');
}

async function changingPages(owner, reader, admin) {
  const item = await api(owner, 'POST', '/blogs', { title: '分页变更', body: '交流', category: '开发', publish: true }, 201);
  const add = async (body, parentId) => (await api(reader, 'POST', '/comments', {
    targetType: 'blog', targetId: item.id, body, parentId
  }, 201)).id;
  const visible = selector => admin.locator(selector).evaluateAll(nodes => nodes.map(node => node.dataset.commentId));
  const rootIds = [];
  const replies = [];
  for (let i = 0; i < 12; i++) rootIds.unshift(await add('主题 ' + i));
  for (let i = 0; i < 7; i++) replies.unshift(await add('回答 ' + i, rootIds[0]));
  await admin.goto('/#blog/' + item.id);
  const rootNav = admin.locator('#comments > nav');
  await row(admin, rootIds[0]).waitFor();
  assert.deepEqual(await visible('.thread > .comment'), rootIds.slice(0, 10));
  const newest = await add('翻页前新增');
  await link(rootNav, '下一页').click();
  await row(admin, rootIds.at(-1)).waitFor();
  assert.deepEqual(await visible('.thread > .comment'), rootIds.slice(10));
  assert.match(admin.url(), /commentCursor=/);
  await admin.reload();
  await row(admin, rootIds.at(-1)).waitFor();
  assert.deepEqual(await visible('.thread > .comment'), rootIds.slice(10));
  await admin.goBack();
  await row(admin, newest).waitFor();
  await api(admin, 'POST', '/admin/moderation/' + rootIds[8] + '/hide', { targetType: 'comment' });
  await link(rootNav, '下一页').click();
  await row(admin, rootIds.at(-1)).waitFor();
  assert.deepEqual(await visible('.thread > .comment'), rootIds.slice(9));
  await link(rootNav, '上一页').click();
  await row(admin, newest).waitFor();
  await link(row(admin, rootIds[0]), '展开 7 条回复').click();
  const nested = admin.locator('.replies');
  await row(admin, replies[0]).waitFor();
  assert.deepEqual(await visible('.replies > .comment'), replies.slice(0, 5));
  await api(reader, 'DELETE', '/comments/' + replies[4]);
  await link(nested, '下一页').click();
  await row(admin, replies.at(-1)).waitFor();
  assert.deepEqual(await visible('.replies > .comment'), replies.slice(5));
  assert.match(admin.url(), /replyCursor=/);
  await link(nested, '上一页').click();
  await row(admin, replies[0]).waitFor();
  assert.deepEqual(await visible('.replies > .comment'), replies.slice(0, 4));
  const extra = await add('楼内新回复', rootIds[0]);
  await link(nested, '下一页').click();
  await row(admin, replies.at(-1)).waitFor();
  assert.deepEqual(await visible('.replies > .comment'), replies.slice(5));
  await admin.reload();
  await row(admin, replies.at(-1)).waitFor();
  assert.deepEqual(await visible('.replies > .comment'), replies.slice(5));
  await admin.goBack();
  await row(admin, extra).waitFor();
  assert.deepEqual(await visible('.replies > .comment'), [extra, ...replies.slice(0, 4)]);
}

async function moderation(admin, reader, parentId, childId) {
  const child = row(admin, childId);
  await button(child, '点赞 0').click();
  await button(child, '已点赞 1').waitFor();
  await button(child, '举报').click();
  const dialog = admin.getByRole('dialog');
  await dialog.locator('[name=reason]').fill('复核这条回复');
  await button(dialog, '提交举报').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await api(admin, 'GET', '/admin/reports')).items[0].targetId, childId);
  await button(row(admin, parentId), '下架').click();
  await dialog.locator('[name=note]').fill('测试父级下架');
  await button(dialog, '确认下架').click();
  await dialog.waitFor({ state: 'hidden' });
  await reader.reload();
  await reader.getByText('这条评论已不可见。').waitFor();
  assert.equal(await row(reader, childId).count(), 0);
  assert.equal((await api(admin, 'GET', '/notifications')).total, 0);
  await api(admin, 'POST', '/admin/moderation/' + parentId + '/restore', { targetType: 'comment' });
  await reader.reload();
  await button(row(reader, childId), '删除评论').click();
  await button(reader, '确认删除评论').click();
  await reader.locator('.replies').getByText('1 / 2 页 · 共 7 条').waitFor();
  assert.equal(await row(reader, childId).count(), 0);
}

withServer(async origin => {
  const browser = await launch();
  try {
    const { page: owner, user } = await visitor(browser, origin, 'owner');
    const { page: reader, password } = await visitor(browser, origin, 'reader');
    const { page: admin } = await visitor(browser, origin, 'moderator');
    const { page: guest } = await visitor(browser, origin);
    const blog = await api(owner, 'POST', '/blogs', { title: '公开讨论', body: '分享经验', category: '开发', publish: true }, 201);
    const url = '/#blog/' + blog.id;
    const root = await initialComment(reader, guest, user.id, url);
    const parent = await firstReply(owner, reader, root, url);
    const child = await nestedReply(reader, password, parent);
    console.log('通过 #10 游客登录、提及跳转、转义、网络重试、回复回复、会话恢复与刷新');
    await paginate(owner, admin, { targetType: 'blog', targetId: blog.id }, root, child);
    console.log('通过 #10 通知跨页定位、两级独立翻页、刷新及四种宽度布局');
    await moderation(admin, reader, parent, child);
    console.log('通过 #10 楼内点赞举报、管理员下架恢复与本人删除');
    await changingPages(owner, reader, admin);
    assert.deepEqual(errors, []);
    console.log('通过 #10 翻页期间新增、删除、隐藏，双向游标、刷新与浏览器返回');
  } finally {
    await browser.close();
  }
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
