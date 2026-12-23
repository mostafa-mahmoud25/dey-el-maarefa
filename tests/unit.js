'use strict';
/**
 * Unit tests for the room engine, driven directly (no sockets, no real waits).
 * Run: node tests/unit.js
 */
process.env.GAME_SPEED = '1000';

const assert = require('assert');
const { Room, HELPER_KEYS } = require('../src/game');

let passed = 0;
function ok(name) {
  passed++;
  console.log('  ✓ ' + name);
}

function newRoom(playerCount = 2) {
  const room = new Room({ code: 'T1', name: 'اختبار', joinToken: 'k', maxRounds: 10 });
  const players = [];
  for (let i = 0; i < playerCount; i++) {
    const { player } = room.addPlayer('لاعب' + (i + 1));
    players.push(player);
  }
  return { room, players };
}

// ---------------------------------------------------------------- helpers
function startRound(room) {
  room.clearTimer();
  room.beginRound();
  room.clearTimer();
}

function playQuestion(room, correctByPlayer) {
  // correctByPlayer: {playerId: bool}
  room.clearTimer();
  room.beginQuestion();
  room.clearTimer();
  const q = room.question;
  for (const p of room.alivePlayers()) {
    const wantCorrect = !!correctByPlayer[p.id];
    const own = room.questionFor(p);
    const option = wantCorrect ? own.a : (own.a + 1) % 4;
    room.submitAnswer(p.id, option);
  }
  room.clearTimer();
  room.endQuestion();
  room.clearTimer();
  room.runBattle();
  room.clearTimer();
  const battle = room.battle;
  const reveal = room.reveal;
  room.afterBattle();
  room.clearTimer();
  return { battle, reveal };
}

function resolveWar(room) {
  room.clearTimer();
  room.resolveRound();
  room.clearTimer();
}

// ---------------------------------------------------------------- tests
console.log('1) إنشاء غرفة ودخول اللاعبين');
{
  const { room, players } = newRoom(2);
  assert.strictEqual(room.players.size, 2);
  assert.deepStrictEqual(players[0].parts, Array(5).fill(players[0].id));
  assert.strictEqual(room.getHostId(), players[0].id);
  ok('غرفتين لاعبين + ٥ قلاع لكل مملكة');
}

console.log('2) الاستعداد والعد التنازلي');
{
  const { room, players } = newRoom(2);
  room.setReady(players[0].id, true);
  assert.strictEqual(room.phase, 'lobby');
  room.setReady(players[1].id, true);
  assert.strictEqual(room.phase, 'countdown');
  room.clearTimer();
  ok('اللعبة بتبدأ لما الكل يستعد');
}

console.log('3) هدف تلقائي في لعبة الاتنين + سؤال صح/غلط');
{
  const { room, players } = newRoom(2);
  room.clearTimer();
  room.beginRound();
  room.clearTimer();
  assert.strictEqual(room.phase, 'question');
  assert.strictEqual(room.targets.get(players[0].id), players[1].id);
  assert.strictEqual(room.targets.get(players[1].id), players[0].id);

  const { battle: battleObj } = playQuestion(room, { [players[0].id]: true, [players[1].id]: false });
  assert.strictEqual(room.correctThisRound.get(players[0].id), 1);
  assert.strictEqual(room.correctThisRound.get(players[1].id), 0);
  const battle = battleObj.results[0];
  assert.strictEqual(battle.outcome, 'attacker_win');
  ok('الإجابة الصح كسبت المعركة');
}

console.log('4) الجولة ٣ أسئلة والاستيلاء بعدها');
{
  const { room, players } = newRoom(2);
  startRound(room);
  for (let i = 0; i < room.questionsPerRound; i++) playQuestion(room, { [players[0].id]: true, [players[1].id]: false });
  assert.strictEqual(room.phase, 'round_battle');
  assert.strictEqual(room.war.battles[0].attackerSoldiers, room.questionsPerRound);
  assert.strictEqual(room.war.battles[0].defenderSoldiers, 0);
  resolveWar(room);
  assert.strictEqual(room.phase, 'round_summary');
  const target = players[1];
  const captured = target.parts.filter((o) => o === players[0].id).length;
  assert.strictEqual(captured, 1);
  assert.strictEqual(room.ownPartsLeft(target), 4);
  ok('المهاجم الكاسب استولى على قلعة واحدة');
}

console.log('5) ٣ لاعبين: مرحلة استهداف ١٠ ثواني واختيار يدوي');
{
  const { room, players } = newRoom(3);
  startRound(room);
  assert.strictEqual(room.phase, 'targeting');
  room.chooseTarget(players[0].id, players[1].id);
  room.chooseTarget(players[1].id, players[2].id);
  assert.strictEqual(room.phase, 'targeting');
  room.chooseTarget(players[2].id, players[0].id);
  room.clearTimer();
  assert.strictEqual(room.phase, 'question');
  ok('الاستهداف بيخلص لما الكل يختار');
}

console.log('6) اختيار عشوائي لو لاعب مختارش');
{
  const { room, players } = newRoom(3);
  startRound(room);
  room.chooseTarget(players[0].id, players[1].id);
  room.lockTargets();
  room.clearTimer();
  assert.ok(room.targets.get(players[1].id));
  assert.ok(room.targets.get(players[2].id));
  ok('السيرفر اختار للباقي');
}

console.log('7) أكتر من مهاجم على نفس المملكة → سؤال فيصلي');
{
  const { room, players } = newRoom(3);
  startRound(room);
  const [a, b, c] = players;
  // الكل بيهجم على c، وقلاع c خلصت ما عدا قلعة واحدة
  room.targets.set(a.id, c.id);
  room.targets.set(b.id, c.id);
  room.targets.set(c.id, a.id);
  c.parts = [c.id, a.id, a.id, b.id, b.id]; // فاضل قلعة واحدة لـ c
  room.correctThisRound.set(a.id, 3);
  room.correctThisRound.set(b.id, 2);
  room.correctThisRound.set(c.id, 0);
  room.finishRound();
  assert.strictEqual(room.phase, 'round_battle');
  resolveWar(room);
  assert.strictEqual(room.phase, 'tiebreak');
  assert.strictEqual(room.tiebreak.candidates.length, 2);
  assert.strictEqual(room.tiebreak.available, 1);

  const answer = room.tiebreak.answer;
  room.submitTiebreak(a.id, answer + 5);
  room.submitTiebreak(b.id, answer + 1);
  room.clearTimer();
  room.resolveTiebreak();
  room.clearTimer();
  room.afterTiebreak();
  assert.strictEqual(room.ownPartsLeft(c), 0);
  assert.strictEqual(c.parts.filter((o) => o === b.id).length, 3);
  ok('الفيصلي حسم القلعة الوحيدة للأقرب');
}

console.log('8) درع القلعة بيمنع الاستيلاء');
{
  const { room, players } = newRoom(2);
  startRound(room);
  const [a, b] = players;
  const res = room.useHelper(b.id, 'shield');
  assert.ok(res.ok, 'المفروض الدرع يتفعّل في مرحلة الاستهداف');
  assert.strictEqual(b.shield, true);
  for (let i = 0; i < room.questionsPerRound; i++) playQuestion(room, { [a.id]: true, [b.id]: false });
  resolveWar(room);
  assert.strictEqual(room.ownPartsLeft(b), 5, 'الدرع صد الاستيلاء');
  assert.strictEqual(room.phase, 'round_summary');
  ok('الدرع حمى القلعة');
}

console.log('9) المساعدات: ٥٠/٥٠ وتبديل السؤال ووقت إضافي');
{
  const { room, players } = newRoom(2);
  startRound(room);
  const [a] = players;
  room.clearTimer();
  room.beginQuestion();
  room.clearTimer();
  const before = room.question;
  assert.ok(room.useHelper(a.id, 'fifty').ok);
  assert.strictEqual(a.hiddenOptions.length, 2);
  const wrongHidden = a.hiddenOptions.every((i) => i !== before.a);
  assert.ok(wrongHidden, 'الاختيارات المخفية لازم تكون غلط');
  const second = room.useHelper(a.id, 'shield');
  assert.ok(second.ok, 'مساعدتين في نفس السؤال مسموحين');
  assert.ok(a.shield, 'الدرع اتفعل في نفس السؤال');
  assert.strictEqual(a.helpers.length, HELPER_KEYS.length - 2, 'كل مساعدة بتتحسب');

  room.clearTimer();
  room.beginQuestion();
  room.clearTimer();
  const q2 = room.questionFor(a);
  const swapRes = room.useHelper(a.id, 'swap');
  assert.ok(swapRes.ok);
  assert.notStrictEqual(room.questionFor(a).q, q2.q);
  assert.strictEqual(room.questionFor(a).cat, q2.cat);
  const deadlineBefore = room.deadlines.get(a.id);
  room.clearTimer();
  room.beginQuestion();
  room.clearTimer();
  assert.ok(room.useHelper(a.id, 'time').ok);
  assert.ok(room.deadlines.get(a.id) > deadlineBefore);
  ok('٥٠/٥٠ + التبديل + الوقت الإضافي شغالين');
}

console.log('10) عقوبة الخسران: مساعدة عشوائية بتتشال لباقي المباراة');
{
  const { room, players } = newRoom(2);
  startRound(room);
  for (let i = 0; i < room.questionsPerRound; i++) playQuestion(room, { [players[0].id]: true, [players[1].id]: false });
  resolveWar(room);
  assert.strictEqual(room.phase, 'round_summary');
  assert.ok(room.penaltyFlags.has(players[1].id), 'اللي خسر لازم يتعلم');
  assert.strictEqual(players[1].helpers.length, HELPER_KEYS.length - 1, 'المساعدة بتتشال على طول');
  assert.strictEqual(players[0].helpers.length, HELPER_KEYS.length);
  room.clearTimer();
  room.beginRound();
  room.clearTimer();
  assert.strictEqual(players[1].helpers.length, HELPER_KEYS.length - 1, 'المساعدة مش بترجع في الجولة الجديدة');
  assert.strictEqual(players[0].helpers.length, HELPER_KEYS.length);
  ok('الخسران فقد مساعدة واحدة للأبد');
}

console.log('10ب) الخسران كذا مرة: مساعدة واحدة كل جولة، ومفيش رجوع');
{
  const { room, players } = newRoom(2);
  const [a, b] = players;
  startRound(room);
  for (let r = 0; r < 3; r++) {
    for (let i = 0; i < room.questionsPerRound; i++) playQuestion(room, { [a.id]: true, [b.id]: false });
    resolveWar(room);
    room.clearTimer();
    if (room.phase === 'round_summary') { room.beginRound(); room.clearTimer(); }
  }
  assert.strictEqual(b.helpers.length, 1, '٣ جولات خسارة = ٣ مساعدات اتشالوا');
  b.helpers = [];
  room.penaltyFlags.clear();
  room.penalizeLifeline(b);
  assert.strictEqual(b.helpers.length, 0, 'مفيش مساعدات تتبقى لما تخلص');
  ok('المساعدات بتخلص ومش بترجع');
}

console.log('11) الفوز بالاستيلاء الكامل على المملكة');
{
  const { room, players } = newRoom(2);
  const [a, b] = players;
  b.parts = [a.id, a.id, a.id, a.id, b.id];
  room.round = 1;
  room.targets.set(a.id, b.id);
  room.targets.set(b.id, a.id);
  room.correctThisRound.set(a.id, 3);
  room.correctThisRound.set(b.id, 0);
  room.finishRound();
  resolveWar(room);
  assert.strictEqual(room.phase, 'game_over');
  assert.strictEqual(room.winnerId, a.id);
  assert.strictEqual(room.endReason, 'conquest');
  ok('اللي يستولي على المملكة كلها يكسب');
}

console.log('12) حد الجولات + التعادل في القلاع → فيصلي نهائي');
{
  const { room, players } = newRoom(2);
  const [a, b] = players;
  room.round = room.maxRounds;
  room.targets.set(a.id, b.id);
  room.targets.set(b.id, a.id);
  room.correctThisRound.set(a.id, 0);
  room.correctThisRound.set(b.id, 0);
  b.parts = [b.id, b.id, b.id, b.id, a.id]; // a عنده ٦ و b عنده ٤
  room.finishRound();
  resolveWar(room);
  assert.strictEqual(room.phase, 'game_over');
  assert.strictEqual(room.winnerId, a.id, 'الأكتر قلاع بيكسب بعد آخر جولة');

  const { room: room2, players: p2 } = newRoom(2);
  room2.round = room2.maxRounds;
  room2.targets.set(p2[0].id, p2[1].id);
  room2.targets.set(p2[1].id, p2[0].id);
  room2.correctThisRound.set(p2[0].id, 0);
  room2.correctThisRound.set(p2[1].id, 0);
  // تعادل بالظبط: نشيل قلعة من واحد ونحطها في التاني
  p2[0].parts = [p2[0].id, p2[0].id, p2[0].id, p2[0].id, p2[1].id];
  p2[1].parts = [p2[1].id, p2[1].id, p2[1].id, p2[1].id, p2[0].id];
  room2.finishRound();
  resolveWar(room2);
  assert.strictEqual(room2.phase, 'tiebreak');
  assert.strictEqual(room2.tiebreak.kind, 'winner');
  ok('التعادل في نهاية الجولات بيتحسم بفيصلي');
}

console.log('13) الفيصلي: التعادل بالظبط بيتحسم بالأسرع');
{
  const { room, players } = newRoom(3);
  room.startTiebreak({ kind: 'winner', candidates: [players[0].id, players[1].id], available: 1 });
  room.clearTimer();
  const ans = room.tiebreak.answer;
  room.submitTiebreak(players[0].id, ans + 3);
  room.submitTiebreak(players[1].id, ans - 3);
  room.clearTimer();
  room.resolveTiebreak();
  assert.strictEqual(room.tiebreak.resolved.winners.length, 1);
  assert.strictEqual(room.tiebreak.resolved.winners[0], players[0].id, 'الأسرع في الإرسال بيكسب التعادل');
  ok('التعادل المطلق بيتحسم بالأسرع');
}

console.log('14) الانقطاع: المملكة بتفضل موجودة');
{
  const { room, players } = newRoom(2);
  room.attachSocket(players[0].id, 's1');
  room.attachSocket(players[1].id, 's2');
  startRound(room);
  for (let i = 0; i < 3; i++) playQuestion(room, { [players[0].id]: true, [players[1].id]: false });
  const before = players[1].parts.slice();
  room.markDisconnected(players[1].id);
  assert.deepStrictEqual(players[1].parts, before);
  assert.strictEqual(room.players.size, 2);
  assert.strictEqual(room.getHostId(), players[0].id);
  room.attachSocket(players[1].id, 's3');
  assert.strictEqual(players[1].connected, true);
  ok('الانقطاع مش بياخد القلاع وهجرة الهوست شغالة');
}

console.log('15) الهوست بيهاجر لو خرج');
{
  const { room, players } = newRoom(3);
  assert.strictEqual(room.getHostId(), players[0].id);
  room.markDisconnected(players[0].id);
  assert.strictEqual(room.getHostId(), players[1].id);
  ok('هجرة الهوست');
}

console.log('16) عدد أسئلة الجولة: ٥ افتراضيًا والهوست يغيّره');
{
  const { room, players } = newRoom(2);
  assert.strictEqual(room.questionsPerRound, 5);
  room.setQuestionsPerRound(players[1].id, 3);
  assert.strictEqual(room.questionsPerRound, 5);
  room.setQuestionsPerRound(players[0].id, 6);
  assert.strictEqual(room.questionsPerRound, 6);
  room.setQuestionsPerRound(players[0].id, 99);
  assert.strictEqual(room.questionsPerRound, 6, 'الحد الأقصى ٦');
  room.clearTimer();
  room.beginRound();
  room.clearTimer();
  assert.strictEqual(room.roundQuestions.length, 6);
  ok('عدد الأسئلة إعداد غرفة والهوست بس اللي يغيّره');
}

console.log('17) الخروج في نص اللعب بيحفظ المملكة');
{
  const { room, players } = newRoom(3);
  startRound(room);
  const c = players[2];
  const before = c.parts.slice();
  room.leaveMatch(c.id);
  assert.deepStrictEqual(c.parts, before, 'القلاع لسه موجودة');
  assert.strictEqual(c.left, true);
  assert.ok(!room.connectedPlayers().includes(c));
  room.releasePlayer(c.id);
  assert.strictEqual(c.released, true);
  assert.ok(!room.alivePlayers().includes(c), 'بعد نافذة الرجوع بيخرج من اللعبة');
  ok('الخروج بيحفظ المملكة وبعدها بيخرج من اللعبة');
}

console.log('18) الهوست بس اللي ينهي المباراة');
{
  const { room, players } = newRoom(2);
  startRound(room);
  const res = room.endMatch(players[1].id);
  assert.ok(res.error, 'غير الهوست ممنوع');
  assert.notStrictEqual(room.phase, 'game_over');
  const okRes = room.endMatch(players[0].id);
  assert.ok(okRes.ok);
  assert.strictEqual(room.phase, 'game_over');
  assert.strictEqual(room.endReason, 'ended');
  ok('إنهاء المباراة للهوست بس');
}

console.log('19) لو الكل خرج المباراة بتخلص');
{
  const { room, players } = newRoom(2);
  startRound(room);
  room.leaveMatch(players[0].id);
  assert.notStrictEqual(room.phase, 'game_over');
  room.leaveMatch(players[1].id);
  assert.strictEqual(room.phase, 'game_over');
  assert.strictEqual(room.endReason, 'abandoned');
  ok('مفيش شاشة بتقفل على اللاعب');
}

console.log(`\nكل الاختبارات نجحت: ${passed}`);
