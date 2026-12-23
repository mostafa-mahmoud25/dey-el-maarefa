'use strict';
/**
 * Visual check v2: two real Chrome sessions at phone sizes.
 * Usage: node tests/visual.js [speed]
 */
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const fs = require('fs');

const PORT = 3988;
const BASE = `http://127.0.0.1:${PORT}`;
const SPEED = process.argv[2] || '6';
const OUT = '/downloads/shots2';
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('  📸 ' + name);
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname + '/..',
    env: { ...process.env, PORT: String(PORT), GAME_SPEED: SPEED, BATTLE_MS: '1800', ROUND_BATTLE_MS: '4000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write('[srv] ' + d));
  await sleep(900);

  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const errors = [];

  try {
    const ctx1 = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2, locale: 'ar-EG' });
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ar-EG' });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    for (const p of [p1, p2]) p.on('pageerror', (e) => errors.push(e.message));

    await p1.goto(BASE, { waitUntil: 'networkidle' });
    await p1.click('[data-go="create"]');
    await p1.fill('#c-name', 'مصطفى');
    await p1.fill('#c-room', 'تحدي الخميس');
    await p1.fill('#c-pass', '1234');
    await p1.click('#form-create button[type="submit"]');
    await p1.waitForSelector('#screen-lobby.active', { timeout: 10000 });
    await sleep(300);

    const shareUrl = await p1.inputValue('#share-url');
    await p2.goto(shareUrl, { waitUntil: 'networkidle' });
    await p2.fill('#j-name', 'منة');
    await p2.click('#form-join button[type="submit"]');
    await p2.waitForSelector('#screen-lobby.active', { timeout: 10000 });
    await sleep(400);
    await shot(p1, '01-lobby-settings');

    await p1.click('#btn-ready');
    await sleep(150);
    await p2.click('#btn-ready');

    await p1.waitForSelector('.opt', { timeout: 20000 });
    await sleep(400);
    await shot(p1, '02-question-30s');

    await p1.click('#btn-exit-game');
    await sleep(300);
    await shot(p1, '03-exit-confirm');
    await p1.click('#confirm-no');
    await sleep(200);

    let sawWar = false;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline && !sawWar) {
      if (await p1.$('.war')) {
        sawWar = true;
        await sleep(600);
        await shot(p1, '04-round-war');
        await sleep(900);
        await shot(p1, '05-round-war-result');
        break;
      }
      const opt = await p1.$('.opt:not([disabled])');
      if (opt) await opt.click().catch(() => {});
      const opt2 = await p2.$('.opt:not([disabled])');
      if (opt2) await opt2.click().catch(() => {});
      await sleep(250);
    }
    if (!sawWar) console.log('  ! مفيش حرب نهاية جولة اتلقطت');

    await sleep(1200);
    await shot(p1, '06-after-war');

    for (let i = 0; i < 200; i++) {
      const el = await p1.$('#overlay:not(.hidden) .summary-list');
      if (el) {
        await shot(p1, '07-round-summary');
        break;
      }
      await sleep(100);
    }

    let over = false;
    for (let i = 0; i < 500 && !over; i++) {
      if (await p1.$('#btn-rematch')) {
        over = true;
        break;
      }
      const opt = await p1.$('.opt:not([disabled])');
      if (opt) await opt.click().catch(() => {});
      const target = await p1.$('.target-btn');
      if (target) await target.click().catch(() => {});
      const tb = await p1.$('#tb-input');
      if (tb) {
        await p1.fill('#tb-input', '12').catch(() => {});
        await p1.click('#tb-send').catch(() => {});
      }
      await sleep(300);
    }
    await sleep(600);
    await shot(p1, '08-game-over');

    console.log(errors.length ? 'JS errors: ' + errors.join(' | ') : '  ✓ مفيش JavaScript errors');
  } finally {
    await browser.close();
    server.kill('SIGKILL');
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
