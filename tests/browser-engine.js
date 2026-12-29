const { chromium, firefox } = require('playwright');

const engine = process.env.CODEHARBOR_BROWSER || 'auto';
if (!['auto', 'chrome', 'msedge', 'chromium', 'firefox'].includes(engine)) throw new Error('请选择支持的测试浏览器');

async function launch() {
  if (engine === 'firefox') return firefox.launch({ headless: true });
  if (engine !== 'auto') return chromium.launch({ channel: engine === 'chromium' ? undefined : engine, headless: true });
  const channels = process.platform === 'win32' ? ['chrome', 'msedge', undefined] : [undefined, 'chrome', 'msedge'];
  for (const channel of channels) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch (error) {
      if (!/not found|doesn't exist/i.test(error.message)) throw error;
    }
  }
  throw new Error('未找到可用浏览器，请安装 Chrome、Edge 或执行 npx playwright install chromium');
}

module.exports = { engine, launch };
