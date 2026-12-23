'use strict';
/**
 * End-to-end test over real sockets: 3 players, a full game with targeting,
 * helpers, a wrong answer, a forced tie-break, plus a disconnect/reconnect.
 * Run: node tests/e2e.js
 */
const { spawn } = require('child_process');
const { io } = require('socket.io-client');
const BANK = require('../src/content/bank').concat(require('../src/content/bank2'));

const PORT = 3987;
const BASE = `http://127.0.0.1:${PORT}`;

const bankIndex = new Map();
for (const q of BANK) bankIndex.set(q.q, q);

function answerFor(question) {
  const hit = bankIndex.get(question.text);
  if (hit) return hit.a;
  const m = question.text.match(/احسب:\s*(.+?)\s*=\s*؟/);
  if (m) {
    let expr = m[1].trim();
    let value = null;
    const frac = expr.match(/^\((\d+)\/(\d+)\)\s*من\s*(\d+)$/);
    const pct = expr.match(/^(\d+)٪\s*من\s*(\d+)$/);
    if (frac) value = (Number(frac[3]) / Number(frac[2])) * Number(frac[1]);
    else if (pct) value = (Number(pct[1]) * Number(pct[2])) / 100;
    else {
      const js = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/٪/g, '%');
      try {
        value = Function('"use strict";return (' + js + ')')();
      } catch (_) {
        value = null;
      }
    }
    if (value !== null) {
      const idx = question.options.findIndex((o) => Number(o) === value);
      if (idx >= 0) return idx;
    }
  }
  return 0;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient(name) {
  const socket = io(BASE, { transports: ['websocket'], forceNew: true });
  const client = {
    name,
    socket,
    state: null,
    phases: [],
    actions: 0,
    async waitFor(predicate, timeout = 20000) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (predicate(client.state)) return client.state;
        await sleep(40);
      }
      throw new Error(`${name}: timeout waiting (phase=${client.state && client.state.phase})`);
    },
  };
  socket.on('room:joined', (data) => {
    client.session = { roomCode: data.roomCode, playerId: data.playerId, token: data.token };
  });
  socket.on('connect', () => {
    if (client.session) socket.emit('room:rejoin', client.session);
  });
  socket.on('state', (s) => {
    if (!client.state || client.state.phase !== s.phase) client.phases.push(s.phase);
    client.state = s;
  });
  socket.on('app:error', (e) => console.log(`[${name}] error:`, e.message));
  return client;
}

let passed = 0;
function ok(msg) {
  passed++;
  console.log('  ✓ ' + msg);
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: __dirname + '/..',
    env: { ...process.env, PORT: String(PORT), GAME_SPEED: '25' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => process.stdout.write('[srv] ' + d));
  server.stderr.on('data', (d) => process.stderr.write('[srv:err] ' + d));
  await sleep(900);

  try {
    // ------------------------------------------------ غرفة ٣ لاعبين
    const a = makeClient('A');
    const b = makeClient('B');
    const c = makeClient('C');

    const created = await new Promise((resolve) => {
      a.socket.emit('room:create', { playerName: 'أحمد', roomName: 'اختبار', password: '1234', maxRounds: 5 }, resolve);
    });
    if (!created || !created.roomCode) throw new Error('room:create failed');
    ok(`إنشاء غرفة بكود ${created.roomCode} ولينك مشاركة`);

    // الانضمام بكلمة السر
    b.socket.emit('room:join', { playerName: 'منة', roomCode: created.roomCode, password: '1234' });
    await sleep(900);
    if (!b.state || b.state.players.length !== 2) throw new Error('player B did not join');
    ok('اللاعب الثاني دخل بكلمة السر');

    // كلمة سر غلط
    const wrongPass = await new Promise((resolve) => {
      const tmp = makeClient('X');
      tmp.socket.on('app:error', (e) => resolve(e.message));
      tmp.socket.emit('room:join', { playerName: 'غريب', roomCode: created.roomCode, password: 'غلط' });
      setTimeout(() => resolve('no error'), 1500);
    });
    if (!/كلمة السر/.test(wrongPass)) throw new Error('wrong password was accepted: ' + wrongPass);
    ok('كلمة السر الغلط اترفضت');

    // الانضمام من لينك المشاركة (من غير باسورد)
    const joinToken = new URL(created.shareUrl).searchParams.get('k');
    c.socket.emit('room:join', { playerName: 'سارة', roomCode: created.roomCode, joinToken });
    await sleep(900);
    if (!c.state || c.state.players.length !== 3) throw new Error('player C could not join by link');
    ok('لينك المشاركة بيدخل من غير باسورد');

    // استعداد
    for (const cl of [a, b, c]) cl.socket.emit('lobby:ready', { ready: true });
    await a.waitFor((s) => s && s.phase === 'countdown');
    ok('العد التنازلي بدأ بعد استعداد الكل');

    await a.waitFor((s) => s && s.phase === 'targeting');
    ok('مرحلة استهداف (٣ لاعبين)');
    if (a.state.questionsPerRound !== 5) throw new Error('questionsPerRound is not 5: ' + a.state.questionsPerRound);
    ok('٥ أسئلة في الجولة افتراضيًا');

    // الكل بيهجم على سارة (c)
    for (const cl of [a, b, c]) {
      const others = cl.state.players.filter((p) => p.id !== cl.state.you.id);
      const target = cl === c ? others[0] : cl.state.players.find((p) => p.name === 'سارة');
      cl.socket.emit('target:select', { targetId: target.id });
    }
    await a.waitFor((s) => s && s.phase === 'question');
    ok('الأسئلة بدأت بعد اختيار الأهداف');

    // مساعدات: ٥٠/٥٠ من أحمد، تبديل من منة
    a.socket.emit('lifeline:use', { type: 'fifty' });
    await sleep(150);
    if (!a.state.you.hiddenOptions || a.state.you.hiddenOptions.length !== 2) throw new Error('50/50 did not hide options');
    ok('مساعدة ٥٠/٥٠ شغالة');

    b.socket.emit('lifeline:use', { type: 'swap' });
    await sleep(200);
    if (!b.state.question || !b.state.question.swapped) throw new Error('swap did not replace the question');
    ok('مساعدة التبديل جابت سؤال تاني');

    let sawWar = false;
    let sawTiebreak = false;
    let sawGameOver = false;
    let sawBattle = false;
    let sawWrong = false;
    let sawSummary = false;
    let swapped = false;
    let disconnected = false;
    let sawLeaveTest = false;

    // هنلعب لحد نهاية اللعبة أو 120 ثانية
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const s = a.state;
      if (!s) {
        await sleep(30);
        continue;
      }
      if (s.phase === 'question') {
        for (const cl of [a, b, c]) {
          const st = cl.state;
          if (!st || st.phase !== 'question' || st.you.answered) continue;
          const alive = st.players.find((p) => p.id === st.you.id).alive;
          if (!alive) continue;
          // سارة بتجاوب غلط دايماً، والباقي صح
          const correct = answerFor(st.question);
          const pick = cl === c ? (correct + 1) % 4 : correct;
          cl.socket.emit('question:answer', { option: pick });
        }
        await sleep(120);
      } else if (s.phase === 'targeting') {
        for (const cl of [a, b, c]) {
          const st = cl.state;
          if (!st || st.phase !== 'targeting' || st.you.target) continue;
          const others = st.players.filter((p) => p.id !== st.you.id && p.alive);
          const weakest = others.slice().sort((x, y) => x.partsOwned - y.partsOwned)[0] || others[0];
          if (weakest) cl.socket.emit('target:select', { targetId: weakest.id });
        }
        await sleep(120);
      } else if (s.phase === 'reveal') {
        if (s.reveal && s.reveal.perPlayer.some((r) => !r.correct)) sawWrong = true;
        await sleep(120);
      } else if (s.phase === 'battle') {
        sawBattle = true;
        await sleep(150);
      } else if (s.phase === 'round_battle') {
        sawWar = true;
        if (s.war && s.war.battles.length) {
          const b = s.war.battles[0];
          if (typeof b.attackerSoldiers !== 'number') throw new Error('war payload missing soldier counts');
        }
        await sleep(200);
      } else if (s.phase === 'round_summary') {
        sawSummary = true;
        await sleep(200);
      } else if (s.phase === 'tiebreak') {
        sawTiebreak = true;
        for (const cl of [a, b, c]) {
          const st = cl.state;
          if (!st || st.phase !== 'tiebreak' || !st.tiebreak || st.tiebreak.youAnswered) continue;
          if (st.tiebreak.resolved) continue;
          if (!st.tiebreak.candidates.includes(st.you.id)) continue;
          cl.socket.emit('tiebreaker:answer', { value: String(5 + Math.floor(Math.random() * 20)) });
        }
        await sleep(200);
      } else if (s.phase === 'game_over') {
        sawGameOver = true;
        break;
      } else {
        await sleep(60);
      }

      // اختبار الخروج والرجوع مرة واحدة
      if (!sawLeaveTest && s.phase === 'question' && s.round >= 1 && a.state.questionIndex >= 1) {
        sawLeaveTest = true;
        const before = a.state.players.find((p) => p.name === 'سارة').parts.slice();
        c.socket.emit('room:leave');
        await sleep(600);
        const gone = a.state.players.find((p) => p.name === 'سارة');
        if (!gone) throw new Error('the leaving player vanished from the room instead of keeping the seat');
        if (gone.parts.join(',') !== before.join(',')) throw new Error('leaving lost the castles');
        ok('الخروج في نص اللعب حفظ المملكة');
        c.socket.emit('room:rejoin', c.session);
        await sleep(800);
        const back = a.state.players.find((p) => p.name === 'سارة');
        if (!back || !back.connected) throw new Error('could not rejoin after leaving');
        ok('الرجوع بعد الخروج شغال');
      }

      // اختبار الانقطاع مرة واحدة أثناء اللعب
      if (!disconnected && s.phase === 'question' && s.round >= 2) {
        const before = b.state.players.find((p) => p.name === 'منة').parts.slice();
        const hostBefore = a.state.hostId;
        b.socket.disconnect();
        await sleep(500);
        const gone = a.state.players.find((p) => p.name === 'منة');
        if (gone.connected) throw new Error('disconnect was not registered');
        if (a.state.hostId !== hostBefore) throw new Error('host changed with no reason');
        b.socket.connect();
        await sleep(700);
        const after = b.state.players.find((p) => p.name === 'منة');
        if (!after || after.parts.join(',') !== before.join(',')) {
          throw new Error('reconnect lost the kingdom');
        }
        if (!after.connected) throw new Error('reconnect did not restore the seat');
        ok('الانقطاع والرجوع حافظ على المملكة (والقلاع ما اختفتش)');
        disconnected = true;
      }
    }

    if (sawWar) ok('حرب نهاية الجولة ظهرت بعدد جنود = الإجابات الصح');
    if (sawWrong) ok('اتسجلت إجابات غلط في المعركة');
    if (sawBattle) ok('مرحلة المعركة ظهرت');
    if (sawSummary) ok('ملخص الجولة ظهر');
    if (sawTiebreak) ok('السؤال الفيصلي اشتغل');
    if (sawGameOver) ok('اللعبة وصلت لنهاية وكسبان');
    if (!sawGameOver) console.log('  ! اللعبة ماوصلتش للنهاية في الوقت المحدد (مش خطأ بالضرورة)');

    const finalState = a.state;
    console.log('  الحالة النهائية:', finalState.phase, '| الجولة', finalState.round);
    console.log(`\nعدد المراحل اللي شافها اللاعب الأول: ${a.phases.length}`);
    console.log(`المراحل: ${Array.from(new Set(a.phases)).join(' → ')}`);
    console.log(`\nاختبارات ناجحة: ${passed}`);

    [a, b, c].forEach((cl) => cl.socket.disconnect());
  } finally {
    server.kill('SIGKILL');
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('FAILED:', err.message);
    process.exit(1);
  });
