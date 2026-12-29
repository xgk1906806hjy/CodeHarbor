const { initCommunity } = require('./schema');
const { seedCommunity } = require('./seed');
const { requireUser, transaction } = require('./common');
const { contentList, home, facets } = require('./queries');
const { handleContent } = require('./content');
const { profile, personal, interact, watchRequirement, comments, report, notifications } = require('./interactions');
const { handleAdmin } = require('./moderation');
const { reviews, changeReview } = require('./reviews');
const { blogInsights } = require('./insights');

function route(ctx) {
  const { path, method, user } = ctx;
  if (path.startsWith('/admin/')) return handleAdmin(ctx);
  const tool = path.match(/^\/tools\/([^/]+)\/reviews$/);
  if (tool && ['GET', 'POST'].includes(method)) return reviews(ctx, tool[1]);
  const review = path.match(/^\/reviews\/([^/]+)$/);
  if (review && ['PATCH', 'DELETE'].includes(method)) return changeReview(ctx, review[1]);
  const resource = path.match(/^\/(blogs|tools|requirements)(?:\/([^/]+)(?:\/(publish|visit|close|responses))?)?$/);
  if (resource) return handleContent(ctx, ...resource.slice(1));

  if (method === 'GET') {
    if (path === '/home') return home(ctx);
    if (path === '/search') return contentList(ctx);
    if (path === '/tags' || path === '/categories') return facets(ctx, path === '/tags');
    if (path === '/notifications') return notifications(ctx);
    if (path === '/users/me/insights') return blogInsights(ctx);
    const tab = path.match(/^\/users\/me\/(favorites|following|responses|watching)$/);
    if (tab) return personal(ctx, tab[1]);
    const account = path.match(/^\/users\/([^/]+)$/);
    if (account) return profile(ctx, account[1] === 'me' ? requireUser(user) : account[1]);
  }
  const comment = path.match(/^\/comments(?:\/([^/]+))?$/);
  if (comment) return comments(ctx, comment[1]);
  if (method === 'POST') {
    if (path === '/reports') return report(ctx);
    const watch = path.match(/^\/requirements\/([^/]+)\/watch$/);
    if (watch) return watchRequirement(ctx, watch[1]);
    const action = path.match(/^\/interactions\/(likes|favorites|follows)$/);
    if (action) return interact(ctx, action[1]);
    const markRead = path.match(/^\/notifications\/([^/]+)\/read$/);
    if (markRead) return notifications(ctx, markRead[1]);
    if (path === '/notifications/read-all') return notifications(ctx);
  }
}

function handleCommunity(context) {
  const ctx = { ...context, body: context.body ?? {}, query: context.query ?? new URLSearchParams() };
  return ctx.method === 'GET' ? route(ctx) : transaction(ctx.db, () => route(ctx));
}

module.exports = { initCommunity, seedCommunity, handleCommunity };
