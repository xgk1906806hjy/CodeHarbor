const { text, link, date, fail } = require('./common');

function toolInfo(input) {
  const verifiedOn = date(input.verifiedOn === undefined ? '' : input.verifiedOn, '核对');
  if (verifiedOn > new Date().toISOString().slice(0, 10)) fail(400, '核对日期不能晚于今天');
  return {
    price: text(input.price, '价格说明', 80),
    usageLimits: text(input.usageLimits, '使用限制', 200),
    pricingUrl: link(input.pricingUrl, '资费来源'),
    verifiedOn
  };
}

function publicInfo(row) {
  const info = JSON.parse(row.tool_info);
  const verifiedOn = info.verifiedOn || '';
  return {
    price: info.price || '', usageLimits: info.usageLimits || '', pricingUrl: info.pricingUrl || '', verifiedOn,
    infoStale: !!verifiedOn && verifiedOn < new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10),
    linkCheck: row.link_check ? JSON.parse(row.link_check) : null
  };
}

module.exports = { toolInfo, publicInfo };
