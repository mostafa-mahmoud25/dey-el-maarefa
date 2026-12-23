'use strict';
const { io } = require('socket.io-client');
const URL = process.env.URL || 'https://dey-el-maarefa.onrender.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const check = (name, cond, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' :: ' + extra : '')); if (!cond) fails.push(name); };

function mk(name) {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  const c = { s, state: null, errors: [] };
  s.on('state', (st) => (c.state = st));
  s.on('error', (e) => c.errors.push(typeof e === 'string' ? e : e.message || JSON.stringify(e)));
  return c;
}
const wait = async (c, pred, ms = 25000) => { const end = Date.now() + ms; while (Date.now() < end) { if (c.state && pred(c.state)) return c.state; await sleep(120); } return null; };

(async () => {
  const a = mk('a'), b = mk('b');
  await new Promise((r) => a.s.on('connect', r));
  const created = await new Promise((r) => a.s.emit('room:create', { playerName: 'أ', roomName: 'فحص', password: '1234', maxRounds: 10 }, r));
  check('create room', !!created && !!created.roomCode, JSON.stringify(created).slice(0, 80));
  await new Promise((r) => { if (b.s.connected) return r(); b.s.on('connect', r); setTimeout(r, 8000); });
  const joined = await new Promise((r) => {
    let done = false;
    b.s.emit('room:join', { playerName: 'ب', roomCode: created.roomCode, password: '1234' }, (x) => { done = true; r(x); });
    setTimeout(() => { if (!done) r({ timeout: true, errors: b.errors, connected: b.s.connected }); }, 12000);
  });
  check('join room', !!joined && !!joined.playerId, JSON.stringify(joined).slice(0, 160));

  await wait(a, (s) => s.phase === 'lobby');
  check('questionsPerRound default 5', a.state.questionsPerRound === 5, 'got ' + a.state.questionsPerRound);

  a.s.emit('lobby:ready', { ready: true });
  b.s.emit('lobby:ready', { ready: true });
  const q = await wait(a, (s) => s.phase === 'question' || s.phase === 'targeting', 40000);
  check('match started', !!q, q ? q.phase : 'timeout');

  const st = await wait(a, (s) => s.phase === 'question', 30000);
  check('question phase', !!st);
  if (st) {
    const dur = st.phaseEndsAt - st.phaseStartedAt;
    check('question time 30s', Math.abs(dur - 30000) < 1500, 'duration ' + dur);
    check('4 options', Array.isArray(st.question?.options) && st.question.options.length === 4);
    a.s.emit('lifeline:use', { type: 'fifty' });
    await sleep(600);
    a.s.emit('lifeline:use', { type: 'shield' });
    await sleep(900);
    const you = a.state.you;
    check('two lifelines in one question', you.helpers.length === 2, 'left ' + you.helpers.length);
    check('fifty hid two options', you.hiddenOptions.length === 2);
    check('shield active', you.shield === true);
    check('no error on second lifeline', a.errors.filter((e) => /مساعدة/.test(e)).length === 0, a.errors.join('|'));
  }
  console.log(fails.length ? 'FAILED: ' + fails.join(', ') : 'ALL PROD CHECKS PASSED');
  a.s.close(); b.s.close();
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
