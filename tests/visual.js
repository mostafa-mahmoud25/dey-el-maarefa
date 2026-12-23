'use strict';
/**
 * Visual check: drives two real Chrome sessions and saves screenshots.
 * Usage: node tests/visual.js [speed]
 */
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const fs = require('fs');

const PORT = 3988;
const BASE = `http://127.0.0.1:${PORT}`;
const SPEED = process.argv[2] || '6';
const OUT = '/downloads/shots';
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('  📸 ' + name);
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname + '/..',
    env: { ...process.env, PORT: String(PORT), GAME_SPEED: SPEED, BATTLE_MS: '2500' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write('[srv] ' + d));
  await sleep(900);

  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const ctx1 = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2, locale: 'ar-EG' });
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ar-EG' });
    const p1 = await ctx1.newPage();
    const p2 = await ctx2.newPage();
    p1.on('pageerror', (e) => console.log('[p1 js error]', e.message));
    p2.on('pageerror', (e) => console.log('[p2 js error]', e.message));
    p1.on('console', (m) => { if (m.type() === 'error') console.log('[p1 console]', m.text()); });

    await p1.goto(BASE, { waitUntil: 'networkidle' });
    await sleep(400);
    await shot(p1, '01-home');

    await p1.click('[data-go="create"]');
    await p1.fill('#c-name', 'مصطفى');
    await p1.fill('#c-room', 'تحدي الخميس');
    await p1.fill('#c-pass', '1234');
    await p1.click('#form-create button[type="submit"]');
    await p1.waitForSelector('#screen-lobby.active', { timeout: 10000 });
    await sleep(300);
    await shot(p1, '02-lobby-host');

    const shareUrl = await p1.inputValue('#share-url');
    console.log('  share link:', shareUrl);

    await p2.goto(shareUrl, { waitUntil: 'networkidle' });
    await sleep(300);
    await shot(p2, '03-join-via-link');
    await p2.fill('#j-name', 'منة');
    await p2.click('#form-join button[type="submit"]');
    await p2.waitForSelector('#screen-lobby.active', { timeout: 10000 });
    await sleep(300);
    await shot(p1, '04-lobby-two');

    await p1.click('#btn-ready');
    await sleep(150);
    await p2.click('#btn-ready');

    await p1.waitForSelector('#screen-game.active', { timeout: 10000 });
    await sleep(300);
    await shot(p1, '05-countdown');

    await p1.waitForSelector('.opt', { timeout: 15000 });
    await sleep(500);
    await shot(p1, '06-question');
    await shot(p2, '07-question-mobile');

    // نجرب مساعدة ٥٠/٥٠ على الشاشة
    await p1.click('.helper.available >> nth=0');
    await sleep(300);
    await shot(p1, '08-helper-5050');

    await p1.click('.opt >> nth=0');
    await p2.click('.opt >> nth=2');
    await sleep(400);
    await shot(p1, '09-answered');

    // استنى المعركة (بنستنى الظهور ونصور فورًا)
    let sawBattle = false;
    for (let i = 0; i < 300; i++) {
      const el = await p1.$('.battle');
      if (el) {
        sawBattle = true;
        await shot(p1, '10-battle');
        break;
      }
      await sleep(60);
    }
    if (!sawBattle) console.log('  ! مفيش معركة اتلقطت');

    // نهاية الجولة
    for (let i = 0; i < 200; i++) {
      const el = await p1.$('#overlay:not(.hidden) .summary-list');
      if (el) {
        await shot(p1, '11-round-summary');
        break;
      }
      await sleep(80);
    }

    if (process.env.SHORT) {
      await sleep(800);
      await shot(p1, '12-last-state');
      return;
    }
    // نلعب لحد نهاية اللعبة
    let over = false;
    for (let i = 0; i < 400 && !over; i++) {
      const overlay = await p1.$('#overlay:not(.hidden) #btn-rematch');
      if (overlay) {
        over = true;
        break;
      }
      const opt = await p1.$('.opt:not([disabled])');
      if (opt) {
        await opt.click().catch(() => {});
      }
      const target = await p1.$('.target-btn');
      if (target) await target.click().catch(() => {});
      const tb = await p1.$('#tb-input');
      if (tb) {
        await p1.fill('#tb-input', '12').catch(() => {});
        await p1.click('#tb-send').catch(() => {});
      }
      await sleep(400);
    }
    await sleep(600);
    await shot(p1, '12-game-over');
    await shot(p2, '13-game-over-mobile');

    const errors = [];
    p1.on('pageerror', (e) => errors.push(e.message));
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
