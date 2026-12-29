// Plain phrases only. Neither submitted content nor configured terms become executable patterns.
const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu, '');

function blogReview(config = '刷单返现,加群领红包,代开发票') {
  const terms = [...new Set(config.split(/[,，\n]/u).map(normalize).filter(Boolean))];
  if (!terms.length || terms.length > 100 || terms.some(term => term.length > 64)) {
    throw new Error('博客审核配置应包含 1 至 100 个短语，每个不超过 64 个字符');
  }
  const match = value => {
    const field = normalize(value);
    return terms.some(term => field.includes(term));
  };
  return ({ title, summary, body, tags }) => {
    const hits = [];
    if (match(title)) hits.push('标题');
    if (match(summary)) hits.push('摘要');
    if (JSON.parse(tags).some(match)) hits.push('标签');
    if (match(body)) hits.push('正文');
    return hits.length ? '自动转入待审，需复核' + hits.join('、') + '。' : '';
  };
}

module.exports = { blogReview };
