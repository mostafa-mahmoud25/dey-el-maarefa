'use strict';

const crypto = require('crypto');
const {
  BANK,
  CATEGORIES,
  makeMathQuestion,
  makeTiebreakQuestion,
  aiGenerate,
  shuffle,
  ALL_CATS,
} = require('./questions');

const PHASE = {
  LOBBY: 'lobby',
  COUNTDOWN: 'countdown',
  TARGETING: 'targeting',
  QUESTION: 'question',
  REVEAL: 'reveal',
  BATTLE: 'battle',
  ROUND_BATTLE: 'round_battle',
  ROUND_SUMMARY: 'round_summary',
  TIEBREAK: 'tiebreak',
  GAME_OVER: 'game_over',
};

const TIMING = {
  countdown: 5000,
  targeting: 10000,
  question: 30000,
  reveal: 2600,
  battle: 3200,
  roundBattle: 7000,
  roundSummary: 8000,
  tiebreak: 25000,
  tiebreakResult: 5000,
};

// GAME_SPEED>1 compresses every phase duration; used by the automated tests.
if (process.env.GAME_SPEED) {
  const factor = Math.max(1, Number(process.env.GAME_SPEED) || 1);
  for (const key of Object.keys(TIMING)) TIMING[key] = Math.max(150, Math.round(TIMING[key] / factor));
}

if (process.env.BATTLE_MS) TIMING.battle = Number(process.env.BATTLE_MS);
if (process.env.ROUND_BATTLE_MS) TIMING.roundBattle = Number(process.env.ROUND_BATTLE_MS);

const HELPER_KEYS = ['fifty', 'time', 'shield', 'swap'];

const HELPERS = {
  fifty: { key: 'fifty', name: 'حذف إجابتين', icon: '✂️', desc: 'بيشيل اختيارين غلط من السؤال.' },
  time: { key: 'time', name: 'وقت إضافي', icon: '⏳', desc: 'بيزود 10 ثواني على وقتك في السؤال.' },
  shield: { key: 'shield', name: 'درع القلعة', icon: '🛡️', desc: 'بيحمي قلعة واحدة من الاستيلاء عليها في الجولة.' },
  swap: { key: 'swap', name: 'تبديل السؤال', icon: '🔄', desc: 'بيجيب لك سؤال تاني من نفس التصنيف.' },
};

const COLORS = ['blue', 'red', 'green', 'gold'];
const PARTS_PER_KINGDOM = 5;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const QUESTIONS_PER_ROUND = 5;      // default; the host can change it in the lobby
const MIN_QUESTIONS_PER_ROUND = 3;
const MAX_QUESTIONS_PER_ROUND = 6;
const LEAVE_WINDOW_MS = 120000;     // a player who leaves keeps their kingdom this long

function rand(n) {
  return Math.floor(Math.random() * n);
}

function id(prefix) {
  return prefix + crypto.randomBytes(5).toString('hex');
}

class Room {
  constructor(opts) {
    this.code = opts.code;
    this.name = opts.name;
    this.passwordHash = opts.passwordHash || null;
    this.joinToken = opts.joinToken;
    this.maxRounds = Math.min(10, Math.max(5, opts.maxRounds || 10));
    this.createdAt = Date.now();
    this.updatedAt = Date.now();

    this.players = new Map();
    this.order = [];

    this.phase = PHASE.LOBBY;
    this.phaseEndsAt = 0;
    this.phaseStartedAt = 0;
    this.round = 0;
    this.questionIndex = 0;
    this.questionsPerRound = QUESTIONS_PER_ROUND;
    this.war = null;

    this.pool = []; // AI-generated questions waiting to be used
    this.usedIds = new Set();
    this.usedTexts = new Set();
    this.roundQuestions = [];
    this.question = null;
    this.questionStartedAt = 0;

    this.answers = new Map();
    this.deadlines = new Map();
    this.targets = new Map();
    this.correctThisRound = new Map();
    this.penaltyFlags = new Set();
    this.reveal = null;
    this.battle = null;
    this.captures = [];
    this.tiebreak = null;
    this.tieQueue = [];
    this.pendingCaptures = [];
    this.winnerId = null;
    this.endReason = null;

    this.log = [];
    this.timer = null;
    this.rematchVotes = new Set();

    this.onUpdate = opts.onUpdate || (() => {});
    this.aiStatus = process.env.AI_API_KEY ? 'pending' : 'off';
    this.preparePool();
  }

  // ---------- helpers ----------
  log_(text) {
    this.log.push({ t: Date.now(), text });
    if (this.log.length > 60) this.log.shift();
  }

  touch() {
    this.updatedAt = Date.now();
    this.onUpdate();
  }

  alivePlayers() {
    return this.order.map((pid) => this.players.get(pid)).filter((p) => p && this.isAlive(p));
  }

  connectedPlayers() {
    return this.order.map((pid) => this.players.get(pid)).filter((p) => p && p.connected);
  }

  isAlive(player) {
    if (!player || player.released) return false;
    return player.parts.filter((o) => o === player.id).length > 0;
  }

  partsOwned(pid) {
    let n = 0;
    for (const p of this.players.values()) {
      for (const owner of p.parts) if (owner === pid) n++;
    }
    return n;
  }

  ownPartsLeft(player) {
    return player.parts.filter((o) => o === player.id).length;
  }

  getHostId() {
    for (const pid of this.order) {
      const p = this.players.get(pid);
      if (p && p.connected) return pid;
    }
    return this.order[0] || null;
  }

  getPlayerBySocket(socketId) {
    for (const p of this.players.values()) if (p.socketId === socketId) return p;
  }

  setPhase(phase, ms, next) {
    this.phase = phase;
    this.phaseStartedAt = Date.now();
    this.phaseEndsAt = ms ? Date.now() + ms : 0;
    clearTimeout(this.timer);
    this.timer = null;
    this.touch();
    if (ms && next) {
      this.timer = setTimeout(() => {
        this.timer = null;
        next.call(this);
      }, ms);
    }
  }

  clearTimer() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  // ---------- questions ----------
  async preparePool() {
    if (!process.env.AI_API_KEY) return;
    const questions = await aiGenerate(30, new Set());
    if (questions.length) {
      this.pool = questions;
      this.aiStatus = 'ready';
      this.log_(`تم توليد ${questions.length} سؤال بالذكاء الاصطناعي.`);
      this.touch();
    } else {
      this.aiStatus = 'failed';
      this.touch();
    }
  }

  takeOne(cat) {
    while (this.pool.length) {
      const q = this.pool[0];
      if (q.cat === cat && !this.usedTexts.has(q.q)) {
        this.pool.shift();
        this.usedTexts.add(q.q);
        return q;
      }
      if (q.cat === cat) this.pool.shift();
      else break;
    }
    if (cat === 'math') {
      const mq = makeMathQuestion(Math.min(3, 1 + Math.floor(this.round / 4)));
      this.usedTexts.add(mq.q);
      return mq;
    }
    const pool = BANK.filter((q) => q.cat === cat && !this.usedIds.has(q.id));
    const q = shuffle(pool)[0];
    if (q) {
      this.usedIds.add(q.id);
      return { ...q, opts: q.opts.slice() };
    }
    const mq = makeMathQuestion(2);
    this.usedTexts.add(mq.q);
    return mq;
  }

  takeQuestions(n) {
    const out = [];
    while (out.length < n && this.pool.length) {
      const q = this.pool.shift();
      if (!this.usedTexts.has(q.q)) {
        this.usedTexts.add(q.q);
        out.push(q);
      }
    }
    const cats = shuffle(ALL_CATS.concat(['math']));
    for (const cat of cats) {
      if (out.length >= n) break;
      if (out.some((q) => q.cat === cat)) continue;
      out.push(this.takeOne(cat));
    }
    while (out.length < n) out.push(this.takeOne('math'));
    return shuffle(out).slice(0, n);
  }

  // ---------- players ----------
  addPlayer(name) {
    if (this.players.size >= MAX_PLAYERS) return { error: 'الغرفة كاملة (4 لاعبين كحد أقصى).' };
    if (this.phase !== PHASE.LOBBY && this.phase !== PHASE.GAME_OVER) {
      return { error: 'اللعبة بدأت بالفعل، مش ممكن تنضم دلوقتي.' };
    }
    const player = {
      id: id('p-'),
      name: String(name || '').trim().slice(0, 16) || 'لاعب',
      token: crypto.randomBytes(16).toString('hex'),
      socketId: null,
      connected: true,
      ready: false,
      color: COLORS[this.order.length % COLORS.length],
      parts: Array(PARTS_PER_KINGDOM).fill(null),
      helpers: HELPER_KEYS.slice(),
      usedHelperThisQuestion: false,
      hiddenOptions: [],
      ownQuestion: null,
      shield: false,
      eliminated: false,
      joinedAt: Date.now(),
    };
    player.parts = Array(PARTS_PER_KINGDOM).fill(player.id);
    this.players.set(player.id, player);
    this.order.push(player.id);
    this.log_(`${player.name} دخل الغرفة.`);
    this.touch();
    return { player };
  }

  attachSocket(playerId, socketId) {
    const p = this.players.get(playerId);
    if (!p) return null;
    p.socketId = socketId;
    p.connected = true;
    p.left = false;
    this.touch();
    return p;
  }

  markDisconnected(playerId) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.connected = false;
    p.socketId = null;
    this.log_(`${p.name} خرج من الاتصال — مملكته محفوظة لو رجع.`);
    if (this.phase === PHASE.LOBBY) p.ready = false;
    this.maybeFinishEarly();
    this.touch();
  }

  leaveMatch(playerId) {
    const p = this.players.get(playerId);
    if (!p) return;
    if (this.phase === PHASE.LOBBY || this.phase === PHASE.GAME_OVER) {
      this.players.delete(playerId);
      this.order = this.order.filter((x) => x !== playerId);
      this.log_(`${p.name} خرج من الغرفة.`);
      this.touch();
      return;
    }
    p.left = true;
    p.connected = false;
    p.socketId = null;
    p.leftAt = Date.now();
    this.log_(`${p.name} خرج من المباراة — مملكته محفوظة دقيقتين لو رجع.`);
    const remaining = this.connectedPlayers().filter((x) => !x.left);
    if (!remaining.length) {
      this.gameOver(null, 'abandoned');
      return;
    }
    this.maybeFinishEarly();
    const releaseTimer = setTimeout(() => this.releasePlayer(playerId), LEAVE_WINDOW_MS);
    if (releaseTimer.unref) releaseTimer.unref();
    this.touch();
  }

  releasePlayer(playerId) {
    const p = this.players.get(playerId);
    if (!p || !p.left || p.released) return;
    p.released = true;
    this.log_(`مملكة ${p.name} اتسابت بعد ما خرج.`);
    const alive = this.alivePlayers();
    if (this.phase !== PHASE.LOBBY && this.phase !== PHASE.GAME_OVER && alive.length <= 1) {
      this.gameOver(alive[0]?.id || null, 'abandoned');
      return;
    }
    this.maybeFinishEarly();
    this.touch();
  }

  endMatch(playerId) {
    if (playerId !== this.getHostId()) return { error: 'إنهاء المباراة للهوست بس.' };
    if (this.phase === PHASE.LOBBY) return { error: 'مفيش مباراة شغالة.' };
    if (this.phase === PHASE.GAME_OVER) return { ok: true };
    this.log_('الهوست أنهى المباراة.');
    this.gameOver(null, 'ended');
    return { ok: true };
  }

  removePlayer(playerId) {
    const p = this.players.get(playerId);
    if (!p) return;
    if (this.phase === PHASE.LOBBY || this.phase === PHASE.GAME_OVER) {
      this.players.delete(playerId);
      this.order = this.order.filter((x) => x !== playerId);
      this.log_(`${p.name} خرج من الغرفة.`);
    } else {
      p.connected = false;
      p.socketId = null;
      p.left = true;
    }
    this.touch();
  }

  setReady(playerId, ready) {
    const p = this.players.get(playerId);
    if (!p) return;
    if (this.phase !== PHASE.LOBBY) return;
    p.ready = !!ready;
    this.touch();
    const active = this.connectedPlayers().filter((x) => !x.left);
    if (active.length >= MIN_PLAYERS && active.every((x) => x.ready)) {
      this.startGame();
    }
  }

  setQuestionsPerRound(playerId, count) {
    if (playerId !== this.getHostId()) return;
    if (this.phase !== PHASE.LOBBY) return;
    const n = Number(count);
    if (!Number.isFinite(n)) return;
    this.questionsPerRound = Math.min(MAX_QUESTIONS_PER_ROUND, Math.max(MIN_QUESTIONS_PER_ROUND, Math.round(n)));
    this.touch();
  }

  setMaxRounds(playerId, rounds) {
    if (playerId !== this.getHostId()) return;
    if (this.phase !== PHASE.LOBBY) return;
    const r = Number(rounds);
    if (!Number.isFinite(r)) return;
    this.maxRounds = Math.min(10, Math.max(5, Math.round(r)));
    this.touch();
  }

  // ---------- game flow ----------
  startGame() {
    if (this.phase !== PHASE.LOBBY) return;
    const active = this.connectedPlayers().filter((x) => !x.left);
    if (active.length < MIN_PLAYERS) return;
    for (const p of this.players.values()) {
      p.parts = Array(PARTS_PER_KINGDOM).fill(p.id);
      p.shield = false;
      p.ready = false;
      p.eliminated = false;
      p.helpers = HELPER_KEYS.slice();
    }
    this.round = 0;
    this.winnerId = null;
    this.endReason = null;
    this.captures = [];
    this.penaltyFlags.clear();
    this.log_('كل اللاعبين جاهزين — اللعبة هتبدأ بعد 5 ثواني.');
    this.setPhase(PHASE.COUNTDOWN, TIMING.countdown, this.beginRound);
  }

  beginRound() {
    this.round += 1;
    this.questionIndex = 0;
    this.answers.clear();
    this.deadlines.clear();
    this.targets.clear();
    this.reveal = null;
    this.battle = null;
    this.war = null;
    this.captures = [];
    this.tiebreak = null;
    this.tieQueue = [];
    this.pendingCaptures = [];
    for (const p of this.players.values()) {
      this.correctThisRound.set(p.id, 0);
      p.shield = false;
      p.usedHelperThisQuestion = false;
      p.hiddenOptions = [];
      p.ownQuestion = null;
    }
    // Lifelines are never refilled: whatever a player has left carries over
    // to the next round, and losses already took theirs for good.
    const alive = this.alivePlayers();
    this.penaltyFlags.clear();
    this.roundQuestions = this.takeQuestions(this.questionsPerRound);
    this.log_(`بدأت الجولة ${this.round} من ${this.maxRounds}.`);

    if (alive.length > 2) {
      this.setPhase(PHASE.TARGETING, TIMING.targeting, this.lockTargets);
    } else {
      const [a, b] = alive;
      if (a && b) {
        this.targets.set(a.id, b.id);
        this.targets.set(b.id, a.id);
      }
      this.beginQuestion();
    }
  }

  chooseTarget(playerId, targetId) {
    if (this.phase !== PHASE.TARGETING) return { error: 'مش وقت اختيار الهدف.' };
    const p = this.players.get(playerId);
    const t = this.players.get(targetId);
    if (!p || !t || !this.isAlive(p) || !this.isAlive(t) || p.id === t.id) {
      return { error: 'هدف غير صالح.' };
    }
    this.targets.set(playerId, targetId);
    const alive = this.alivePlayers();
    if (alive.every((x) => this.targets.has(x.id))) this.lockTargets();
    else this.touch();
    return { ok: true };
  }

  lockTargets() {
    if (this.phase !== PHASE.TARGETING) return;
    const alive = this.alivePlayers();
    for (const p of alive) {
      if (!this.targets.has(p.id)) {
        const others = alive.filter((x) => x.id !== p.id);
        this.targets.set(p.id, others[rand(others.length)].id);
      }
    }
    this.log_('الأهداف: ' + alive.map((p) => `${p.name} ← ${this.players.get(this.targets.get(p.id)).name}`).join(' • '));
    this.beginQuestion();
  }

  beginQuestion() {
    const q = this.roundQuestions[this.questionIndex];
    if (!q) return this.finishRound();
    this.question = q;
    this.questionStartedAt = Date.now();
    this.answers.clear();
    this.deadlines.clear();
    for (const p of this.alivePlayers()) {
      p.usedHelperThisQuestion = false;
      p.hiddenOptions = [];
      p.ownQuestion = null;
      this.deadlines.set(p.id, Date.now() + TIMING.question);
    }
    this.reveal = null;
    this.battle = null;
    this.setPhase(PHASE.QUESTION, TIMING.question, this.endQuestion);
  }

  questionFor(player) {
    if (player && player.ownQuestion) return player.ownQuestion;
    return this.question;
  }

  questionPayload(viewerId) {
    const viewer = this.players.get(viewerId);
    const q = this.questionFor(viewer);
    if (!q) return null;
    const revealed = [PHASE.REVEAL, PHASE.BATTLE, PHASE.ROUND_SUMMARY, PHASE.GAME_OVER].includes(this.phase);
    return {
      index: this.questionIndex + 1,
      total: this.questionsPerRound,
      cat: q.cat,
      catName: CATEGORIES[q.cat] || '',
      text: q.q,
      options: q.opts,
      diff: q.diff || 1,
      swapped: !!(viewer && viewer.ownQuestion),
      correctIndex: revealed ? q.a : null,
    };
  }

  submitAnswer(playerId, optionIndex) {
    if (this.phase !== PHASE.QUESTION) return { error: 'مش وقت الإجابة.' };
    const p = this.players.get(playerId);
    if (!p || !this.isAlive(p)) return { error: 'مش مشارك في اللعبة.' };
    if (this.answers.has(playerId)) return { error: 'جاوبت خلاص.' };
    const idx = Number(optionIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx > 3) return { error: 'اختيار غير صالح.' };
    const deadline = this.deadlines.get(playerId) || this.phaseEndsAt;
    if (Date.now() > deadline + 300) return { error: 'الوقت خلص.' };
    this.answers.set(playerId, { option: idx, at: Date.now() });
    this.maybeFinishEarly();
    this.touch();
    return { ok: true };
  }

  maybeFinishEarly() {
    if (this.phase !== PHASE.QUESTION) return;
    const alive = this.alivePlayers();
    const pending = alive.filter(
      (x) => !this.answers.has(x.id) && Date.now() <= (this.deadlines.get(x.id) || 0)
    );
    if (!pending.length) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.endQuestion();
      }, 300);
    }
  }

  endQuestion() {
    if (this.phase !== PHASE.QUESTION) return;
    clearTimeout(this.timer);
    this.timer = null;
    const alive = this.alivePlayers();
    const perPlayer = alive.map((p) => {
      const q = this.questionFor(p);
      const a = this.answers.get(p.id);
      const correct = !!a && a.option === q.a;
      if (correct) this.correctThisRound.set(p.id, (this.correctThisRound.get(p.id) || 0) + 1);
      return {
        playerId: p.id,
        option: a ? a.option : null,
        correct,
        correctIndex: q.a,
        ms: a ? a.at - this.questionStartedAt : null,
      };
    });
    this.reveal = { perPlayer };
    this.setPhase(PHASE.REVEAL, TIMING.reveal, this.runBattle);
  }

  runBattle() {
    const alive = this.alivePlayers();
    const results = [];
    for (const p of alive) {
      const targetId = this.targets.get(p.id);
      const t = this.players.get(targetId);
      if (!t || !this.isAlive(t)) continue;
      const me = this.reveal?.perPlayer.find((r) => r.playerId === p.id);
      const them = this.reveal?.perPlayer.find((r) => r.playerId === t.id);
      const myCorrect = !!me?.correct;
      const theirCorrect = !!them?.correct;
      let outcome;
      if (myCorrect && !theirCorrect) outcome = 'attacker_win';
      else if (!myCorrect && theirCorrect) outcome = 'defender_win';
      else if (myCorrect && theirCorrect) outcome = 'both_stand';
      else outcome = 'both_damaged';
      if (outcome === 'attacker_win') this.penalizeLifeline(t);
      if (outcome === 'defender_win') this.penalizeLifeline(p);
      results.push({
        attackerId: p.id,
        defenderId: t.id,
        attackerCorrect: myCorrect,
        defenderCorrect: theirCorrect,
        outcome,
      });
    }
    this.battle = { results };
    this.setPhase(PHASE.BATTLE, TIMING.battle, this.afterBattle);
  }

  afterBattle() {
    this.questionIndex += 1;
    if (this.questionIndex < this.roundQuestions.length) this.beginQuestion();
    else this.finishRound();
  }

  finishRound() {
    // War scene: every army is as big as the questions its player answered right.
    const alive = this.alivePlayers();
    const war = [];
    for (const p of alive) {
      const targetId = this.targets.get(p.id);
      const t = this.players.get(targetId);
      if (!t || !this.isAlive(t)) continue;
      const mine = this.correctThisRound.get(p.id) || 0;
      const theirs = this.correctThisRound.get(t.id) || 0;
      war.push({
        attackerId: p.id,
        defenderId: t.id,
        attackerSoldiers: mine,
        defenderSoldiers: theirs,
        outcome: mine > theirs ? 'attacker' : mine < theirs ? 'defender' : 'draw',
        shield: !!t.shield,
      });
    }
    this.war = { battles: war, perRound: this.questionsPerRound };
    this.setPhase(PHASE.ROUND_BATTLE, TIMING.roundBattle, this.resolveRound);
  }

  resolveRound() {
    const alive = this.alivePlayers();
    const captures = [];
    const tieQueue = [];
    for (const t of alive) {
      const attackers = alive.filter((p) => p.id !== t.id && this.targets.get(p.id) === t.id);
      if (!attackers.length) continue;
      const targetScore = this.correctThisRound.get(t.id) || 0;
      let qualified = attackers.filter((a) => (this.correctThisRound.get(a.id) || 0) > targetScore);
      if (!qualified.length) continue;

      if (t.shield && qualified.length) {
        const blocked = qualified[rand(qualified.length)];
        qualified = qualified.filter((a) => a.id !== blocked.id);
        t.shield = false;
        this.log_(`درع ${t.name} صد هجوم ${blocked.name}.`);
        if (!qualified.length) continue;
      }

      const available = this.ownPartsLeft(t);
      if (available <= 0) continue;
      if (qualified.length <= available) {
        for (const a of qualified) captures.push({ targetId: t.id, attackerId: a.id });
      } else {
        tieQueue.push({
          kind: 'capture',
          targetId: t.id,
          candidates: qualified.map((a) => a.id),
          available,
        });
      }
    }
    this.pendingCaptures = captures;
    this.tieQueue = tieQueue;
    this.captures = captures.slice();
    if (tieQueue.length) this.startTiebreak(this.tieQueue.shift());
    else this.applyCaptures();
  }

  // ---------- tie-break ----------
  startTiebreak(entry) {
    const question = makeTiebreakQuestion(this.round);
    this.tiebreak = {
      ...entry,
      question: { q: question.q, cat: question.cat, catName: CATEGORIES[question.cat] || '' },
      answer: question.answer,
      answers: new Map(),
      resolved: null,
      needsAnother: false,
      subParticipants: null,
    };
    this.setPhase(PHASE.TIEBREAK, TIMING.tiebreak, this.resolveTiebreak);
  }

  submitTiebreak(playerId, value) {
    if (this.phase !== PHASE.TIEBREAK || !this.tiebreak) return { error: 'مش وقت السؤال الفيصلي.' };
    if (!this.tiebreak.candidates.includes(playerId)) return { error: 'مش من المشاركين في الفيصلي.' };
    if (this.tiebreak.answers.has(playerId)) return { error: 'جاوبت خلاص.' };
    const raw = String(value).replace(/[0-9]/g, (d) => '0123456789'.indexOf(d));
    const v = Number(raw.replace(/[^\d.-]/g, ''));
    if (!Number.isFinite(v)) return { error: 'اكتب رقم صحيح.' };
    this.tiebreak.answers.set(playerId, { value: v, at: Date.now() });
    const pending = this.tiebreak.candidates.filter((c) => !this.tiebreak.answers.has(c));
    if (!pending.length) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        this.resolveTiebreak();
      }, 400);
    }
    this.touch();
    return { ok: true };
  }

  resolveTiebreak() {
    if (!this.tiebreak || this.tiebreak.resolved) return;
    const tb = this.tiebreak;
    const correct = tb.answer;
    const rows = tb.candidates.map((pid) => {
      const a = tb.answers.get(pid);
      const v = a ? a.value : null;
      return {
        playerId: pid,
        value: v,
        dist: v === null ? Number.POSITIVE_INFINITY : Math.abs(v - correct),
        at: a ? a.at : Number.POSITIVE_INFINITY,
      };
    });
    // Closest wins; an exact tie goes to whoever submitted first.
    rows.sort((a, b) => a.dist - b.dist || a.at - b.at);

    const winnersCount = tb.kind === 'winner' ? 1 : tb.available;
    const cutoff = rows.length > winnersCount ? rows[winnersCount - 1].dist : Number.POSITIVE_INFINITY;
    const strictlyBetter = rows.filter((r) => r.dist < cutoff);
    const atCutoff = rows.filter((r) => r.dist === cutoff);
    const winners = strictlyBetter.concat(atCutoff.slice(0, Math.max(0, winnersCount - strictlyBetter.length)));

    tb.resolved = {
      correct,
      rows: rows.map((r) => ({
        playerId: r.playerId,
        value: r.value,
        dist: Number.isFinite(r.dist) ? r.dist : null,
      })),
      winners: winners.map((w) => w.playerId),
    };
    this.setPhase(PHASE.TIEBREAK, TIMING.tiebreakResult, this.afterTiebreak);
  }

  afterTiebreak() {
    const tb = this.tiebreak;
    if (!tb) return this.applyCaptures();
    if (tb.kind === 'winner') {
      const winnerId = tb.resolved.winners[0] || null;
      return this.gameOver(winnerId, 'tiebreak');
    }
    for (const winnerId of tb.resolved.winners) {
      this.pendingCaptures.push({ targetId: tb.targetId, attackerId: winnerId });
    }
    this.captures = this.pendingCaptures.slice();
    this.tiebreak = null;
    if (this.tieQueue.length) this.startTiebreak(this.tieQueue.shift());
    else this.applyCaptures();
  }

  // ---------- resolution ----------
  applyCaptures() {
    for (const cap of this.pendingCaptures) {
      const target = this.players.get(cap.targetId);
      const attacker = this.players.get(cap.attackerId);
      if (!target || !attacker) continue;
      const idx = target.parts.findIndex((o) => o === target.id);
      if (idx === -1) continue;
      target.parts[idx] = attacker.id;
      this.penalizeLifeline(target);
      this.log_(`${attacker.name} استولى على قلعة من ${target.name}.`);
    }
    this.captures = this.pendingCaptures.slice();
    for (const p of this.players.values()) {
      if (!p.eliminated && !this.isAlive(p)) {
        p.eliminated = true;
        this.log_(`مملكة ${p.name} اتهدت بالكامل — خرج من اللعبة.`);
      }
    }
    const alive = this.alivePlayers();
    if (alive.length <= 1) return this.gameOver(alive[0]?.id || null, 'conquest');
    if (this.round >= this.maxRounds) {
      const ranked = alive.map((p) => ({ p, owned: this.partsOwned(p.id) })).sort((a, b) => b.owned - a.owned);
      if (ranked.length > 1 && ranked[0].owned === ranked[1].owned) {
        const leaders = ranked.filter((r) => r.owned === ranked[0].owned).map((r) => r.p.id);
        return this.startTiebreak({ kind: 'winner', candidates: leaders, available: 1 });
      }
      return this.gameOver(ranked[0].p.id, 'rounds');
    }
    this.setPhase(PHASE.ROUND_SUMMARY, TIMING.roundSummary, this.beginRound);
  }

  gameOver(winnerId, reason) {
    this.winnerId = winnerId || null;
    this.endReason = reason || 'rounds';
    const w = winnerId ? this.players.get(winnerId) : null;
    if (w) this.log_(`${w.name} كسب اللعبة!`);
    this.setPhase(PHASE.GAME_OVER, 0, null);
  }

  rematch(playerId) {
    if (this.phase !== PHASE.GAME_OVER) return;
    this.rematchVotes.add(playerId);
    const active = this.connectedPlayers().filter((p) => !p.left);
    if (this.rematchVotes.size >= active.length) this.resetForRematch();
    else this.touch();
  }

  resetForRematch() {
    for (const p of this.players.values()) {
      p.parts = Array(PARTS_PER_KINGDOM).fill(p.id);
      p.helpers = HELPER_KEYS.slice();
      p.shield = false;
      p.ready = false;
      p.eliminated = false;
      p.ownQuestion = null;
      p.hiddenOptions = [];
    }
    this.round = 0;
    this.questionIndex = 0;
    this.question = null;
    this.reveal = null;
    this.battle = null;
    this.war = null;
    this.captures = [];
    this.tiebreak = null;
    this.tieQueue = [];
    this.pendingCaptures = [];
    this.answers.clear();
    this.targets.clear();
    this.winnerId = null;
    this.rematchVotes.clear();
    this.penaltyFlags.clear();
    this.log_('مباراة جديدة — كل اللاعبين رجعوا لمملكتهم الأصلية.');
    this.setPhase(PHASE.LOBBY, 0, null);
  }

  // ---------- helpers ----------
  // Lose one lifeline at random, for the rest of the match. Once per round
  // per player: losing a battle and a castle in the same round costs one.
  penalizeLifeline(player) {
    if (!player || player.eliminated) return;
    if (this.penaltyFlags.has(player.id)) return;
    this.penaltyFlags.add(player.id);
    if (!player.helpers.length) {
      this.log_(`${player.name} خسر — بس مبقاش معاه ولا مساعدة.`);
      return;
    }
    const drop = player.helpers[rand(player.helpers.length)];
    player.helpers = player.helpers.filter((h) => h !== drop);
    this.log_(`${player.name} خسر — فقد مساعدة "${HELPERS[drop].name}" لباقي المباراة.`);
  }

  useHelper(playerId, type) {
    const p = this.players.get(playerId);
    if (!p || !this.isAlive(p)) return { error: 'مش مشارك في اللعبة.' };
    if (!p.helpers.includes(type)) return { error: 'المساعدة دي مش متاحة معاك.' };
    if (this.phase === PHASE.TARGETING) {
      if (type !== 'shield') return { error: 'في مرحلة الاستهداف متاح الدرع فقط.' };
      p.helpers = p.helpers.filter((h) => h !== type);
      p.shield = true;
      this.log_(`${p.name} فعّل درع القلعة.`);
      this.touch();
      return { ok: true };
    }
    if (this.phase !== PHASE.QUESTION) return { error: 'مش وقت استخدام المساعدات.' };
    if (this.answers.has(playerId)) return { error: 'جاوبت خلاص، المساعدة ملهاش لازمة.' };
    // Any number of lifelines on the same question, as long as they are left.

    if (type === 'shield') {
      p.shield = true;
    } else if (type === 'fifty') {
      const q = this.questionFor(p);
      const wrong = [0, 1, 2, 3].filter((i) => i !== q.a);
      shuffle(wrong);
      p.hiddenOptions = wrong.slice(0, 2);
    } else if (type === 'time') {
      const current = this.deadlines.get(playerId) || Date.now();
      this.deadlines.set(playerId, current + 10000);
      const maxDeadline = Math.max(...Array.from(this.deadlines.values()));
      if (maxDeadline > this.phaseEndsAt) {
        this.phaseEndsAt = maxDeadline;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          this.endQuestion();
        }, Math.max(0, maxDeadline - Date.now()));
      }
    } else if (type === 'swap') {
      if (p.ownQuestion) return { error: 'السؤال متبدل خلاص.' };
      const q = this.questionFor(p);
      p.ownQuestion = this.takeOne(q.cat);
      p.hiddenOptions = [];
    }
    p.helpers = p.helpers.filter((h) => h !== type);
    p.usedHelperThisQuestion = true;
    this.log_(`${p.name} استخدم ${HELPERS[type].name}.`);
    this.touch();
    return { ok: true };
  }

  // ---------- snapshot ----------
  snapshotFor(viewerId) {
    const viewer = this.players.get(viewerId);
    const players = this.order
      .map((pid) => this.players.get(pid))
      .filter(Boolean)
      .map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        connected: p.connected,
        ready: p.ready,
        parts: p.parts.slice(),
        partsOwned: this.partsOwned(p.id),
        ownParts: this.ownPartsLeft(p),
        alive: this.isAlive(p),
        correct: this.correctThisRound.get(p.id) || 0,
        shield: !!p.shield,
        helpersCount: p.helpers.length,
        isHost: p.id === this.getHostId(),
        target: this.targets.get(p.id) || null,
      }));

    const revealForViewer = this.reveal
      ? {
          perPlayer: this.reveal.perPlayer.map((r) => ({
            playerId: r.playerId,
            option: r.option,
            correct: r.correct,
            correctIndex: r.correctIndex,
          })),
        }
      : null;

    const tb = this.tiebreak
      ? {
          kind: this.tiebreak.kind,
          question: this.tiebreak.question,
          candidates: this.tiebreak.candidates,
          available: this.tiebreak.available,
          targetId: this.tiebreak.targetId || null,
          answered: this.tiebreak.candidates.filter((c) => this.tiebreak.answers.has(c)).length,
          youAnswered: this.tiebreak.answers.has(viewerId),
          resolved: this.tiebreak.resolved,
        }
      : null;

    return {
      code: this.code,
      name: this.name,
      phase: this.phase,
      phaseEndsAt: this.phaseEndsAt,
      phaseStartedAt: this.phaseStartedAt,
      serverNow: Date.now(),
      round: this.round,
      maxRounds: this.maxRounds,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      questionsPerRound: this.questionsPerRound,
      minQuestions: MIN_QUESTIONS_PER_ROUND,
      maxQuestions: MAX_QUESTIONS_PER_ROUND,
      questionIndex: this.questionIndex,
      players,
      hostId: this.getHostId(),
      aiStatus: this.aiStatus,
      question: this.questionPayload(viewerId),
      answeredCount: this.answers.size,
      reveal: revealForViewer,
      battle: this.battle,
      war: this.war,
      captures: this.captures,
      tiebreak: tb,
      winnerId: this.winnerId,
      endReason: this.endReason,
      log: this.log.slice(-8),
      you: viewer
        ? {
            id: viewer.id,
            name: viewer.name,
            color: viewer.color,
            helpers: viewer.helpers.slice(),
            helperMeta: HELPERS,
            hiddenOptions: viewer.hiddenOptions.slice(),
            shield: !!viewer.shield,
            answered: this.answers.has(viewer.id),
            myAnswer: this.answers.has(viewer.id) ? this.answers.get(viewer.id).option : null,
            deadline: this.deadlines.get(viewer.id) || this.phaseEndsAt,
            target: this.targets.get(viewer.id) || null,
            isHost: viewer.id === this.getHostId(),
            alive: this.isAlive(viewer),
            ready: viewer.ready,
            votedRematch: this.rematchVotes.has(viewer.id),
          }
        : null,
    };
  }
}

class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.sweeper = setInterval(() => this.sweep(), 30000);
    this.sweeper.unref?.();
  }

  create({ name, password, maxRounds }) {
    let code;
    do {
      code = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
    } while (this.rooms.has(code));
    const room = new Room({
      code,
      name: String(name || '').trim().slice(0, 24) || 'غرفة ' + code,
      passwordHash: password ? hashPassword(password) : null,
      joinToken: crypto.randomBytes(8).toString('hex'),
      maxRounds,
    });
    this.rooms.set(code, room);
    return room;
  }

  get(code) {
    return this.rooms.get(String(code || '').toUpperCase());
  }

  findByJoinToken(token) {
    for (const room of this.rooms.values()) if (room.joinToken === token) return room;
    return null;
  }

  sweep() {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      const idle = now - room.updatedAt;
      const anyConnected = Array.from(room.players.values()).some((p) => p.connected);
      if ((!anyConnected && idle > 5 * 60 * 1000) || idle > 6 * 60 * 60 * 1000) {
        room.clearTimer();
        this.rooms.delete(code);
      }
    }
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(8).toString('hex');
  const hash = crypto.createHash('sha256').update(salt + password).digest('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored) return true;
  const [salt, hash] = stored.split(':');
  return crypto.createHash('sha256').update(salt + (password || '')).digest('hex') === hash;
}

module.exports = {
  Room,
  RoomManager,
  PHASE,
  TIMING,
  HELPERS,
  HELPER_KEYS,
  COLORS,
  MIN_QUESTIONS_PER_ROUND,
  MAX_QUESTIONS_PER_ROUND,
  LEAVE_WINDOW_MS,
  PARTS_PER_KINGDOM,
  MIN_PLAYERS,
  MAX_PLAYERS,
  QUESTIONS_PER_ROUND,
  hashPassword,
  verifyPassword,
};
