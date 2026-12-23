'use strict';
/** Focused visual check: the round-end war scene at phone size. */
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const fs = require('fs');

const PORT = 3989;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = '/downloads/shots3';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => { await page.screenshot({ path: `${OUT}/${name}.png` }); console.log('shot ' + name); };

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname + '/..',
    env: { ...process.env, PORT: String(PORT), GAME_SPEED: '5', BATTLE_MS: '1200', ROUND_BATTLE_MS: '9000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write('[srv] ' + d));
  await sleep(900);
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const ctx1 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ar-EG' });
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ar-EG' });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    for (const p of [p1, p2]) p.on('pageerror', (e) => console.log('JS ERROR: ' + e.message));

    await p1.goto(BASE, { waitUntil: 'networkidle' });
    await p1.click('[data-go="create"]');
    await p1.fill('#c-name', 'مصطفى');
    await p1.fill('#c-room', 'حرب');
    await p1.fill('#c-pass', '1234');
    await p1.click('#form-create button[type="submit"]');
    await p1.waitForSelector('#screen-lobby.active', { timeout: 10000 });
    await sleep(300);
    const shareUrl = await p1.inputValue('#share-url');
    await p2.goto(shareUrl, { waitUntil: 'networkidle' });
    await p2.fill('#j-name', 'سلمى');
    await p2.click('#form-join button[type="submit"]');
    await p2.waitForSelector('#screen-lobby.active', { timeout: 10000 });
    await sleep(400);
    await p1.click('#btn-ready');
    await sleep(150);
    await p2.click('#btn-ready');

    let sawWar = false;
    const deadline = Date.now() + 80000;
    while (Date.now() < deadline && !sawWar) {
      if (await p1.$('.war')) {
        sawWar = true;
        await sleep(1200);
        await shot(p1, 'w1-war-clash');
        await sleep(2200);
        await shot(p1, 'w2-war-result');
        const counts = await p1.evaluate(() => Array.from(document.querySelectorAll('.kingdom')).map((k) => k.querySelector('.k-name').textContent + ' | ' + k.querySelector('.k-count').textContent + ' | icons=' + k.querySelectorAll('.castle').length));
        console.log('COUNTS ' + JSON.stringify(counts));
        break;
      }
      const o1 = await p1.$('.opt:not([disabled])');
      if (o1) await o1.click().catch(() => {});
      await sleep(200);
    }
    if (!sawWar) console.log('! no war scene captured');
  } finally {
    await browser.close();
    server.kill('SIGKILL');
  }
}
main().then(() => process.exit(0)).catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
