const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture} = require('./fixture');
const { handleCommunity } = require('../src/community');

function create(post, type, extra = {}) {
  const paths = { blog: 'blogs', tool: 'tools', requirement: 'requirements' };
  const item = post('POST', '/' + paths[type], {
    title: '贡献统计样本', category: '前端', body: '用于验证贡献统计的公开内容。',
    publish: true, tags: ['UI'],
    ...(type === 'tool' ? { url: 'https://example.com/tool' } : {}),
    ...extra
  });
  assert.ok(item && item.id, '创建必须成功');
  assert.equal(item.type, type);
  return item;
}

function actor(db, index) {
  const user = { id: 'contributor-' + index, username: 'Contributor' + index, role: 'user' };
  db.prepare('INSERT INTO users(id,username,nickname,role,status,created_at) VALUES(?,?,?,?,?,?)')
    .run(user.id, user.username, user.username, user.role, 'active', '2026-12-01T00:00:00.000Z');
  return {
    user,
    request(method, uri, body) {
      const { pathname: path, searchParams: query } = new URL(uri, 'http://localhost');
      return handleCommunity({ db, user, method, path, query, body });
    }
  };
}

function react(request, item, action, active = true) {
  const result = request('POST', '/interactions/' + action, {
    targetType: item.type, targetId: item.id, active
  });
  assert.equal(result.active, active);
}

function check(f, points, level, badges, sources, counts) {
  const own = f.post('GET', '/users/usr1');
  const publicProfile = f.guest('GET', '/users/usr1');
  const readerProfile = f.view('GET', '/users/usr1');
  assert.deepEqual(own.stats, publicProfile.stats);
  assert.deepEqual(own.contribution, publicProfile.contribution);
  assert.deepEqual(readerProfile.contribution, publicProfile.contribution);
  assert.deepEqual(publicProfile.contribution, {
    total: counts.blogs + counts.tools + counts.requirements,
    sources, points, level, badges
  });
  for (const [key, value] of Object.entries(counts)) assert.equal(publicProfile.stats[key], value);
}

const noSources = { blogs: 0, tools: 0, requirements: 0, likes: 0, favorites: 0 };
const noCounts = { blogs: 0, tools: 0, requirements: 0 };

test('贡献积分覆盖全部等级边界，重复与自身互动不累加', t => {
  const f = fixture(t);
  check(f, 0, 1, [], noSources, noCounts);
  const item = create(f.post, 'requirement');
  assert.equal(item.status, 'published');
  const counts = { ...noCounts, requirements: 1 };
  const sources = { ...noSources, requirements: 5 };
  check(f, 5, 1, ['first'], sources, counts);
  react(f.post, item, 'likes');
  react(f.post, item, 'favorites');
  check(f, 5, 1, ['first'], sources, counts);

  const contributors = Array.from({ length: 48 }, (_, index) => actor(f.db, index));
  const boundaries = new Map([[4, [9, 1]], [5, [10, 2]], [44, [49, 2]],
    [45, [50, 3]], [94, [99, 3]], [95, [100, 4]]]);
  for (let index = 0; index < 95; index++) {
    const action = index % 2 === 0 ? 'likes' : 'favorites';
    const request = contributors[Math.floor(index / 2)].request;
    react(request, item, action);
    react(request, item, action);
    sources[action]++;
    const recognition = index + 1;
    if (boundaries.has(recognition) || recognition === 9 || recognition === 10) {
      const [points, level] = boundaries.get(recognition) || [5 + recognition, 2];
      check(f, points, level, recognition >= 10 ? ['first', 'recognized'] : ['first'], sources, counts);
    }
  }
  const last = contributors[47];
  react(last.request, item, 'likes', false);
  react(last.request, item, 'likes', false);
  sources.likes--;
  check(f, 99, 3, ['first', 'recognized'], sources, counts);
  react(last.request, item, 'likes');
  react(last.request, item, 'likes');
  sources.likes++;
  check(f, 100, 4, ['first', 'recognized'], sources, counts);

  f.manage('PATCH', '/admin/users/' + last.user.id, { status: 'disabled' });
  check(f, 99, 3, ['first', 'recognized'], { ...sources, likes: sources.likes - 1 }, counts);
  f.manage('PATCH', '/admin/users/' + last.user.id, { status: 'active' });
  check(f, 100, 4, ['first', 'recognized'], sources, counts);

  f.manage('POST', '/admin/moderation/' + item.id + '/hide', { targetType: 'requirement' });
  check(f, 0, 1, [], noSources, noCounts);
  f.manage('POST', '/admin/moderation/' + item.id + '/restore', { targetType: 'requirement' });
  check(f, 100, 4, ['first', 'recognized'], sources, counts);
  f.post('DELETE', '/requirements/' + item.id);
  check(f, 0, 1, [], noSources, noCounts);
});

test('公开作品及勋章随审核、隐藏、删除和账号状态重算', t => {
  const f = fixture(t);
  const draft = create(f.post, 'blog', { publish: false });
  assert.equal(draft.status, 'draft');
  const tool = create(f.post, 'tool');
  assert.equal(tool.status, 'pending');
  check(f, 0, 1, [], noSources, noCounts);
  f.manage('POST', '/admin/moderation/' + tool.id + '/reject', { targetType: 'tool', note: '待完善' });
  check(f, 0, 1, [], noSources, noCounts);
  f.post('POST', '/tools/' + tool.id + '/publish');
  f.manage('POST', '/admin/moderation/' + tool.id + '/approve', { targetType: 'tool' });
  assert.equal(f.guest('GET', '/tools/' + tool.id).status, 'published');
  check(f, 10, 2, ['first'], { ...noSources, tools: 10 }, { ...noCounts, tools: 1 });

  const blog = create(f.post, 'blog');
  const requirement = create(f.post, 'requirement');
  assert.equal(blog.status, 'published');
  assert.equal(requirement.status, 'published');
  const counts = { blogs: 1, tools: 1, requirements: 1 };
  const sources = { blogs: 10, tools: 10, requirements: 5, likes: 0, favorites: 0 };
  check(f, 25, 2, ['first', 'versatile'], sources, counts);
  const contributors = Array.from({ length: 5 }, (_, index) => actor(f.db, index));
  for (const contributor of contributors) {
    react(contributor.request, blog, 'likes');
    react(contributor.request, blog, 'favorites');
  }
  sources.likes = 5;
  sources.favorites = 5;
  check(f, 35, 2, ['first', 'versatile', 'recognized'], sources, counts);
  f.manage('PATCH', '/admin/users/' + contributors[0].user.id, { status: 'disabled' });
  check(f, 33, 2, ['first', 'versatile'], { ...sources, likes: 4, favorites: 4 }, counts);
  f.manage('PATCH', '/admin/users/' + contributors[0].user.id, { status: 'active' });
  check(f, 35, 2, ['first', 'versatile', 'recognized'], sources, counts);

  const comment = f.post('POST', '/comments', { targetType: 'blog', targetId: blog.id, body: '作者评论' });
  assert.ok(comment.id);
  react(f.view, { type: 'comment', id: comment.id }, 'likes');
  const follow = f.view('POST', '/interactions/follows', { targetId: 'usr1', active: true });
  assert.equal(follow.active, true);
  check(f, 35, 2, ['first', 'versatile', 'recognized'], sources, counts);

  f.manage('POST', '/admin/moderation/' + blog.id + '/hide', { targetType: 'blog' });
  check(f, 15, 2, ['first'], { ...sources, blogs: 0, likes: 0, favorites: 0 }, { ...counts, blogs: 0 });
  f.manage('POST', '/admin/moderation/' + blog.id + '/restore', { targetType: 'blog' });
  check(f, 35, 2, ['first', 'versatile', 'recognized'], sources, counts);
  f.post('PATCH', '/tools/' + tool.id, { title: '工具修订' });
  check(f, 25, 2, ['first', 'recognized'], { ...sources, tools: 0 }, { ...counts, tools: 0 });
  f.manage('POST', '/admin/moderation/' + tool.id + '/approve', { targetType: 'tool' });
  check(f, 35, 2, ['first', 'versatile', 'recognized'], sources, counts);

  f.manage('PATCH', '/admin/users/usr1', { status: 'disabled' });
  assert.throws(() => f.guest('GET', '/users/usr1'));
  assert.equal(f.guest('GET', '/search?authorId=usr1').total, 0);
  f.manage('PATCH', '/admin/users/usr1', { status: 'active' });
  check(f, 35, 2, ['first', 'versatile', 'recognized'], sources, counts);
  f.post('DELETE', '/blogs/' + blog.id);
  check(f, 15, 2, ['first'], { ...sources, blogs: 0, likes: 0, favorites: 0 }, { ...counts, blogs: 0 });
});
