const fs = require('node:fs');
const path = require('node:path');

function resetDelivery(dataDir, demo = false) {
  const url = process.env.CODEHARBOR_SMTP_URL;
  const from = process.env.CODEHARBOR_MAIL_FROM;
  if (!demo && url && from) {
    const transport = require('nodemailer').createTransport(url, { from });
    return ({ email, token }) => transport.sendMail({
      to: { address: email, name: '' }, subject: '码境账号密码重置',
      text: '请在 15 分钟内将以下一次性重置码填入码境密码重置页面。\n\n' + token + '\n\n如果你没有申请重置，请忽略这封邮件。'
    });
  }
  if (process.env.NODE_ENV === 'production' || (!demo && process.env.CODEHARBOR_DEV_MAILBOX !== '1')) return null;
  // Explicit local mode only. This file is outside the static allowlist.
  return message => fs.writeFileSync(path.join(dataDir, 'last-reset.json'), JSON.stringify(message), { mode: 0o600 });
}

module.exports = { resetDelivery };
