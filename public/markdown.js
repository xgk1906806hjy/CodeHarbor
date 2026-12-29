import { esc, imageURL } from './shared.js';

function createRenderer() {
  const md = window.markdownit({ html: false, linkify: true, breaks: true });
  md.validateLink = value => Boolean(imageURL(value));
  const image = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, i, options, env, renderer) => {
    tokens[i].attrSet('loading', 'lazy');
    tokens[i].attrSet('referrerpolicy', 'no-referrer');
    return image(tokens, i, options, env, renderer);
  };
  md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
    const token = tokens[i];
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer nofollow ugc');
    env.host = imageURL(token.attrGet('href'))?.host;
    return renderer.renderToken(tokens, i, options);
  };
  md.renderer.rules.link_close = (tokens, i, options, env) =>
    `<small class="link-host"> ↗ ${esc(env.host)}</small></a>`;
  md.renderer.rules.heading_open = (tokens, i, options, env, renderer) => {
    const id = `heading-${env.headings.length}`;
    tokens[i].attrSet('id', id);
    env.headings.push({ id, name: tokens[i + 1].content, level: tokens[i].tag });
    return renderer.renderToken(tokens, i, options);
  };
  return md;
}

let renderer;
export function renderMarkdown(source) {
  if (!window.markdownit) return { body: `<pre>${esc(source)}</pre>`, toc: '' };
  renderer ??= createRenderer();
  const env = { headings: [] };
  const body = renderer.render(source || '', env);
  const toc = env.headings.map(({ id, name, level }) =>
    `<button class="toc-${level}" type="button" data-action="scroll" data-id="${id}">${esc(name)}</button>`
  ).join('');
  return { body, toc };
}
