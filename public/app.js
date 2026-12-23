'use strict';

/* ================= أدوات مساعدة ================= */
const $ = (sel) => document.querySelector(sel);
const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
const ar = (n) => String(n).replace(/\d/g, (d) => AR_DIGITS[+d]);

const COLORS = { blue: '#3b82f6', red: '#ef4444', green: '#22c55e', gold: '#eab308' };

/* أيقونات SVG بدل الإيموجي عشان تظهر على كل الأجهزة */
const ICONS = {
  fifty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="18" r="2.2"/><path d="M8.6 16.4L18 4M15.4 16.4L6 4"/></svg>',
  time: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h10M7 21h10"/><path d="M8 3c0 4 8 5 8 9s-8 5-8 9"/><path d="M16 3c0 4-8 5-8 9s8 5 8 9"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 3l8 3v6c0 5-3.6 7.7-8 9-4.4-1.3-8-4-8-9V6z"/><path d="M9 12l2 2 4-4" stroke-linecap="round"/></svg>',
  swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h14l-3.5-3.5"/><path d="M20 16H6l3.5 3.5"/></svg>',
  castle: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 21V8h3V5h2.5v3H11V5h2v3h2.5V5H18v3h3v13H3zm7-4h4v-5h-4v5z"/></svg>',
  swords: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.2 4.2V13h2.3v2.2h-2.3V21h-4.4v-5.8H7.5V13h2.3V6.2z"/></svg>',
  crown: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 19h18l-1.4-11-4.3 3.4L12 5 8.7 11.4 4.4 8z"/></svg>',
  target: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/></svg>',
};

const socket = io({ autoConnect: true });

let state = null;
let clockOffset = 0; // serverNow - localNow
let session = loadSession();
let overlayKey = '';
let toastTimer = null;
let tieValue = '';
let lastPhase = null;
let soundOn = true;

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem('deym:session') || 'null');
  } catch (_) {
    return null;
  }
}

function saveSession(s) {
  session = s;
  if (s) localStorage.setItem('deym:session', JSON.stringify(s));
  else localStorage.removeItem('deym:session');
}

/* ================= صوت بسيط ================= */
let audioCtx = null;
function beep(freq = 440, dur = 0.12, type = 'sine', gain = 0.05) {
  if (!soundOn) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.value = gain;
    o.connect(g);
    g.connect(audioCtx.destination);
    o.start();
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    o.stop(audioCtx.currentTime + dur);
  } catch (_) {}
}

const SFX = {
  tick: () => beep(660, 0.06, 'square', 0.03),
  start: () => beep(880, 0.18, 'sine', 0.06),
  correct: () => { beep(784, 0.1); setTimeout(() => beep(1046, 0.16), 90); },
  wrong: () => beep(180, 0.25, 'sawtooth', 0.05),
  clash: () => beep(120, 0.18, 'triangle', 0.07),
  win: () => { beep(523, 0.14); setTimeout(() => beep(659, 0.14), 130); setTimeout(() => beep(784, 0.24), 260); },
};

/* ================= توست ================= */
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

/* ================= الشاشات ================= */
function showScreen(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

document.querySelectorAll('[data-go]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.go;
    ['form-create', 'form-join', 'home-actions'].forEach((id) => $('#' + id).classList.add('hidden'));
    if (target === 'create') $('#form-create').classList.remove('hidden');
    else if (target === 'join') $('#form-join').classList.remove('hidden');
    else $('#home-actions').classList.remove('hidden');
  });
});

$('#form-create').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#c-err').textContent = '';
  socket.emit('room:create', {
    playerName: $('#c-name').value.trim(),
    roomName: $('#c-room').value.trim(),
    password: $('#c-pass').value,
    maxRounds: Number($('#c-rounds').value),
  });
});

$('#form-join').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#j-err').textContent = '';
  socket.emit('room:join', {
    playerName: $('#j-name').value.trim(),
    roomCode: $('#j-code').value.trim().toUpperCase(),
    password: $('#j-pass').value,
    joinToken: $('#form-join').dataset.joinToken || null,
  });
});

$('#btn-ready').addEventListener('click', () => {
  const ready = !(state && state.you && state.you.ready);
  socket.emit('lobby:ready', { ready });
  SFX.tick();
});

$('#btn-copy').addEventListener('click', async () => {
  const val = $('#share-url').value;
  try {
    await navigator.clipboard.writeText(val);
    toast('اتنسخ اللينك');
  } catch (_) {
    $('#share-url').select();
    document.execCommand('copy');
    toast('اتنسخ اللينك');
  }
});

function openConfirm(kind) {
  const dlg = $('#confirm');
  const inGame = state && state.phase && state.phase !== 'lobby' && state.phase !== 'game_over';
  const isHost = !!(state && state.you && state.you.isHost);
  $('#confirm-title').textContent = kind === 'end' ? 'إنهاء المباراة' : inGame ? 'تأكيد الخروج' : 'الخروج من الغرفة';
  $('#confirm-text').textContent = kind === 'end'
    ? 'المباراة هتتقفل للجميع من غير فايز. متأكد؟'
    : inGame
      ? 'لو خرجت، مملكتك بتفضل محفوظة دقيقتين وترجع بنفس اللينك، واللعبة بتكمل مع الباقي.'
      : 'هتخرج من الغرفة، وتقدر تدخل تاني بالكود أو اللينك.';
  $('#confirm-yes').textContent = kind === 'end' ? 'إنهاء المباراة' : inGame ? 'خروج من المباراة' : 'خروج';
  $('#confirm-end').classList.toggle('hidden', !(inGame && isHost));
  dlg.classList.remove('hidden');
  dlg.dataset.kind = kind || 'leave';
}

function closeConfirm() {
  $('#confirm').classList.add('hidden');
}

function doLeave() {
  const wasPlaying = !!(state && state.phase && state.phase !== 'lobby' && state.phase !== 'game_over');
  socket.emit('room:leave');
  state = null;
  closeConfirm();
  showScreen('screen-home');
  ['form-create', 'form-join'].forEach((id) => $('#' + id).classList.add('hidden'));
  $('#home-actions').classList.remove('hidden');
  if (wasPlaying && session) {
    $('#btn-rejoin').classList.remove('hidden');
    toast('خرجت — مملكتك محفوظة دقيقتين، تقدر ترجع');
  } else {
    saveSession(null);
    $('#btn-rejoin').classList.add('hidden');
  }
}

$('#btn-rejoin').addEventListener('click', () => {
  if (!session) return;
  socket.emit('room:rejoin', session);
});

$('#btn-leave').addEventListener('click', () => openConfirm('leave'));
$('#btn-exit-game').addEventListener('click', () => openConfirm('leave'));
$('#confirm-no').addEventListener('click', closeConfirm);
$('#confirm-yes').addEventListener('click', () => {
  if ($('#confirm').dataset.kind === 'end') {
    socket.emit('match:end');
    closeConfirm();
    return;
  }
  doLeave();
});
$('#confirm-end').addEventListener('click', () => {
  socket.emit('match:end');
  closeConfirm();
});

$('#lobby-rounds').addEventListener('change', (e) => {
  socket.emit('room:maxRounds', { rounds: Number(e.target.value) });
});

$('#lobby-questions').addEventListener('change', (e) => {
  socket.emit('room:questionsPerRound', { count: Number(e.target.value) });
});

/* ================= الاتصال ================= */
socket.on('connect', () => {
  if (session) {
    socket.emit('room:rejoin', session);
  }
});

socket.on('room:joined', (data) => {
  saveSession({ roomCode: data.roomCode, playerId: data.playerId, token: data.token });
  if (data.shareUrl) $('#share-url').value = data.shareUrl;
  $('#btn-rejoin').classList.add('hidden');
  history.replaceState(null, '', '/');
});

socket.on('app:error', (e) => {
  toast(e.message || 'حصل خطأ');
  if (session && $('#btn-rejoin') && !$('#btn-rejoin').classList.contains('hidden')) {
    saveSession(null);
    $('#btn-rejoin').classList.add('hidden');
  }
  const active = document.querySelector('.screen.active');
  if (active && active.id === 'screen-home') {
    if (!$('#form-create').classList.contains('hidden')) $('#c-err').textContent = e.message;
    else $('#j-err').textContent = e.message;
  }
});

socket.on('state', (s) => {
  clockOffset = s.serverNow - Date.now();
  state = s;
  render();
});

/* ================= لينك المشاركة ================= */
(function showRejoinIfSession() {
  if (session && session.token) $('#btn-rejoin').classList.remove('hidden');
})();

(function readShareLink() {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  if (!m) return;
  const params = new URLSearchParams(location.search);
  $('#j-code').value = m[1].toUpperCase();
  if (params.get('k')) {
    $('#form-join').dataset.joinToken = params.get('k');
    $('#j-pass').value = '•••••';
    $('#j-pass').disabled = true;
    $('#j-pass').placeholder = 'الدخول من لينك المشاركة';
  }
  ['form-create', 'home-actions'].forEach((id) => $('#' + id).classList.add('hidden'));
  $('#form-join').classList.remove('hidden');
  $('#screen-home').classList.add('active');
})();

/* ================= الرسم ================= */
function render() {
  if (!state) return;
  if (state.phase === 'lobby' || state.phase === 'game_over') {
    if (state.phase === 'lobby') {
      showScreen('screen-lobby');
      renderLobby();
      hideOverlay();
      return;
    }
  }
  if (state.phase === 'lobby') return;
  showScreen('screen-game');
  renderHud();
  renderMap();
  renderPanel();
  renderOverlay();
}

function renderLobby() {
  const players = state.players || [];
  $('#lobby-room-name').textContent = state.name;
  $('#lobby-code').textContent = state.code;
  $('#lobby-count').textContent = `${ar(players.length)}/${ar(4)}`;
  const list = $('#lobby-players');
  list.innerHTML = '';
  players.forEach((p) => {
    const li = document.createElement('li');
    li.innerHTML = `
      <span class="swatch ${p.color}"></span>
      <span class="pname">${escapeHtml(p.name)}</span>
      ${p.isHost ? '<span class="badge host">الهوست</span>' : ''}
      ${!p.connected ? '<span class="badge">خارج</span>' : p.ready ? '<span class="badge ok">مستعد</span>' : '<span class="badge">مستني</span>'}
    `;
    list.appendChild(li);
  });
  const you = state.you;
  const btn = $('#btn-ready');
  btn.textContent = you && you.ready ? 'إلغاء الاستعداد' : 'مستعد';
  btn.classList.toggle('btn-ready', !(you && you.ready));
  btn.classList.toggle('btn-ghost', !!(you && you.ready));
  $('#host-settings').style.display = you && you.isHost ? '' : 'none';
  $('#lobby-rounds').value = String(state.maxRounds);
  $('#lobby-questions').value = String(state.questionsPerRound || 5);
  if (!$('#share-url').value) $('#share-url').value = `${location.origin}/r/${state.code}`;
}

function renderHud() {
  $('#hud-round').textContent = ar(state.round || 0);
  $('#hud-max').textContent = ar(state.maxRounds);
  $('#hud-qindex').textContent = `سؤال ${ar(Math.min(state.questionIndex + 1, state.questionsPerRound))} من ${ar(state.questionsPerRound)}`;

  const wrap = $('#helpers');
  const you = state.you;
  if (!you) return;
  const meta = you.helperMeta || {};
  const keys = ['fifty', 'time', 'shield', 'swap'];
  wrap.innerHTML = '';
  keys.forEach((k) => {
    const has = you.helpers.includes(k);
    const btn = document.createElement('button');
    btn.className = 'helper ' + (has ? 'available' : 'used');
    btn.innerHTML = `<span class="ico">${ICONS[k] || ''}</span><span class="lbl">${meta[k] ? meta[k].name : ''}</span>`;
    btn.title = meta[k] ? meta[k].desc : '';
    btn.disabled = !has;
    btn.addEventListener('click', () => {
      socket.emit('lifeline:use', { type: k });
      SFX.tick();
    });
    wrap.appendChild(btn);
  });
}

function renderMap() {
  const wrap = $('#kingdoms');
  const players = state.players || [];
  wrap.className = 'kingdoms n' + players.length;
  wrap.innerHTML = '';
  const targets = new Set(players.map((p) => p.target).filter(Boolean));

  players.forEach((p) => {
    const div = document.createElement('div');
    div.className = 'kingdom';
    div.dataset.pid = p.id;
    if (state.you && p.id === state.you.id) div.classList.add('you');
    if (!p.alive) div.classList.add('dead');
    if (targets.has(p.id)) div.classList.add('targeted');

    const castles = p.parts
      .map((ownerId, i) => {
        const owner = players.find((x) => x.id === ownerId);
        const color = owner ? owner.color : 'blue';
        const shield = p.shield && i === p.parts.findIndex((o) => o === p.id) ? 'shielded' : '';
        return `<div class="castle ${color} owned ${shield}">${ICONS.castle}</div>`;
      })
      .join('');

    div.innerHTML = `
      <div class="k-head">
        <span class="swatch ${p.color}"></span>
        <span class="k-name">${escapeHtml(p.name)}${state.you && p.id === state.you.id ? ' (أنت)' : ''}</span>
        <span class="k-count">قلاع: ${ar(p.partsOwned)}</span>
      </div>
      <div class="castles">${castles}</div>
    `;
    wrap.appendChild(div);
  });

  requestAnimationFrame(drawArrows);
}

function drawArrows() {
  const svg = $('#arrows');
  if (!svg || !state) return;
  const rect = $('.map-wrap').getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
  svg.innerHTML = `<defs>
    <marker id="arrowhead" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
      <path d="M0,0 L6,3 L0,6 z" fill="rgba(239,68,68,.85)" />
    </marker>
  </defs>`;
  if (!['targeting', 'question', 'reveal', 'battle', 'round_summary', 'tiebreak'].includes(state.phase)) return;

  const byId = {};
  document.querySelectorAll('.kingdom').forEach((el) => {
    const r = el.getBoundingClientRect();
    byId[el.dataset.pid] = {
      x: r.left - rect.left + r.width / 2,
      y: r.top - rect.top + r.height / 2,
    };
  });
  (state.players || []).forEach((p) => {
    if (!p.target || !byId[p.id] || !byId[p.target]) return;
    const a = byId[p.id];
    const b = byId[p.target];
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2 - 26;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`);
    path.setAttribute('stroke', COLORS[p.color] || '#ef4444');
    path.setAttribute('stroke-width', '2.5');
    path.setAttribute('fill', 'none');
    path.setAttribute('opacity', '.75');
    path.setAttribute('marker-end', 'url(#arrowhead)');
    path.setAttribute('stroke-dasharray', '6 5');
    svg.appendChild(path);
  });
}

function renderPanel() {
  const panel = $('#panel');
  const you = state.you;
  const q = state.question;

  // مشهد حرب نهاية الجولة
  if (state.phase === 'round_battle' && state.war) {
    $('#q-cat').textContent = 'حرب الجولة';
    $('#q-text').textContent = 'الجيوش بتتقدم…';
    $('#options').className = 'options war-mode';
    $('#options').innerHTML = renderWar();
    $('#panel-foot').innerHTML = '';
    $('#timerbar').style.width = pctRemaining() + '%';
    $('#timer-text').textContent = ar(Math.max(0, Math.ceil(remainingSec())));
    return;
  }

  // في المعركة بنعرض مشهد القتال
  if (state.phase === 'battle' && state.battle) {
    $('#q-cat').textContent = 'المعركة';
    $('#q-text').textContent = 'الجيوش بتتقابل…';
    $('#options').className = 'options';
    $('#options').innerHTML = renderBattle();
    $('#panel-foot').innerHTML = '';
    $('#timerbar').style.width = pctRemaining() + '%';
    $('#timer-text').textContent = Math.ceil(remainingSec()) + '';
    return;
  }

  if (!q) {
    $('#q-cat').textContent = '—';
    $('#q-text').textContent = 'استنى…';
    $('#options').innerHTML = '';
    $('#panel-foot').innerHTML = '';
    return;
  }

  $('#q-cat').textContent = q.catName;
  $('#q-text').textContent = q.text;

  const revealed = ['reveal', 'round_summary', 'game_over'].includes(state.phase);
  const myAnswer = you ? you.myAnswer : null;
  const myCorrect = state.reveal ? state.reveal.perPlayer.find((r) => you && r.playerId === you.id) : null;
  const correctIndex = revealed ? (myCorrect ? myCorrect.correctIndex : q.correctIndex) : null;

  const opts = $('#options');
  opts.className = 'options';
  opts.innerHTML = '';
  q.options.forEach((text, i) => {
    const btn = document.createElement('button');
    btn.className = 'opt';
    const hidden = you && you.hiddenOptions && you.hiddenOptions.includes(i);
    if (hidden) btn.classList.add('hidden-opt');
    if (myAnswer === i) btn.classList.add('picked');
    if (revealed && correctIndex === i) btn.classList.add('correct');
    if (revealed && myAnswer === i && correctIndex !== i) btn.classList.add('wrong');
    const ltr = /^[\d٠-٩]/.test(text) ? ' dir="ltr" style="text-align:right"' : '';
    btn.innerHTML = `<span class="num">${ar(i + 1)}</span><span${ltr}>${escapeHtml(text)}</span>`;
    btn.disabled = !you || you.answered || state.phase !== 'question';
    btn.addEventListener('click', () => {
      socket.emit('question:answer', { option: i });
    });
    opts.appendChild(btn);
  });

  const foot = [];
  if (state.phase === 'question') {
    const total = (state.players || []).filter((p) => p.alive).length;
    const answered = state.answeredCount || 0;
    foot.push(`<span class="pill">جاوبوا ${ar(answered)} من ${ar(total)}</span>`);
    if (you && you.answered) foot.push('<span class="pill ok">إجابتك اتسجلت</span>');
  }
  if (you && you.shield) foot.push('<span class="pill">الدرع شغال</span>');
  if (state.phase === 'reveal' && myCorrect) {
    foot.push(`<span class="pill ${myCorrect.correct ? 'ok' : 'bad'}">${myCorrect.correct ? 'إجابة صح' : (myAnswer === null ? 'مجاوبتش' : 'إجابة غلط')}</span>`);
  }
  $('#panel-foot').innerHTML = foot.join('');

  $('#timerbar').style.width = pctRemaining() + '%';
  const secs = Math.ceil(remainingSec());
  $('#timer-text').textContent = ar(Math.max(0, secs));
}

function renderBattle() {
  const rows = state.battle.results || [];
  const byId = {};
  (state.players || []).forEach((p) => (byId[p.id] = p));

  // نجمع الهجمات المتقابلة في صف واحد لكل اتنين
  const pairs = new Map();
  rows.forEach((r) => {
    const key = [r.attackerId, r.defenderId].sort().join('|');
    if (!pairs.has(key)) pairs.set(key, { ids: [r.attackerId, r.defenderId].sort(), correct: {} });
    const g = pairs.get(key);
    g.correct[r.attackerId] = r.attackerCorrect;
    g.correct[r.defenderId] = r.defenderCorrect;
  });

  const html = Array.from(pairs.values())
    .map((g) => {
      const [x, y] = g.ids;
      const px = byId[x] || { name: '؟', color: 'blue' };
      const py = byId[y] || { name: '؟', color: 'red' };
      const cx = !!g.correct[x];
      const cy = !!g.correct[y];
      let outcome;
      if (cx && !cy) outcome = 'x_win';
      else if (cy && !cx) outcome = 'y_win';
      else if (cx && cy) outcome = 'both_stand';
      else outcome = 'both_damaged';
      const label = {
        x_win: `جيش ${escapeHtml(px.name)} كسب`,
        y_win: `جيش ${escapeHtml(py.name)} كسب`,
        both_stand: 'الجيشين صامدين',
        both_damaged: 'الجيشين اتصابوا',
      }[outcome];
      const xCls = outcome === 'x_win' ? 'win' : outcome === 'y_win' ? 'lose' : outcome === 'both_stand' ? 'stand' : 'damaged';
      const yCls = outcome === 'y_win' ? 'win' : outcome === 'x_win' ? 'lose' : outcome === 'both_stand' ? 'stand' : 'damaged';
      const army = (p, cls, correct) => `<div class="army ${cls}" style="border-color:${COLORS[p.color]}">
          <div class="soldiers">${ICONS.swords}${ICONS.swords}${ICONS.swords}</div>
          <div>${escapeHtml(p.name)} ${correct ? '<b class="okmark">✔</b>' : '<b class="badmark">✘</b>'}</div>
        </div>`;
      return `<div class="battle-row">
        ${army(px, xCls, cx)}
        <div class="vs">${label}</div>
        ${army(py, yCls, cy)}
      </div>`;
    })
    .join('');
  return `<div class="battle">${html}</div>`;
}

function soldierIcons(n) {
  const shown = Math.min(n, 6);
  let html = '';
  for (let i = 0; i < shown; i++) html += `<span class="soldier">${ICONS.swords}</span>`;
  if (n > shown) html += `<span class="soldier-more">+${ar(n - shown)}</span>`;
  if (n === 0) html += '<span class="soldier-none">مفيش جنود</span>';
  return html;
}

function renderWar() {
  const war = state.war;
  const byId = {};
  (state.players || []).forEach((p) => (byId[p.id] = p));

  // صف واحد لكل اتنين بيتحاربوا، مهما كان اتجاه الهجوم
  const pairs = new Map();
  (war.battles || []).forEach((b) => {
    const key = [b.attackerId, b.defenderId].sort().join('|');
    if (!pairs.has(key)) pairs.set(key, { ids: [b.attackerId, b.defenderId].sort(), soldiers: {}, shield: false });
    const g = pairs.get(key);
    g.soldiers[b.attackerId] = b.attackerSoldiers;
    g.soldiers[b.defenderId] = b.defenderSoldiers;
    g.shield = g.shield || !!b.shield;
  });

  const rows = Array.from(pairs.values())
    .map((g) => {
      const [x, y] = g.ids;
      const px = byId[x] || { name: '؟', color: 'blue' };
      const py = byId[y] || { name: '؟', color: 'red' };
      const sx = g.soldiers[x] || 0;
      const sy = g.soldiers[y] || 0;
      const outcome = sx > sy ? 'x' : sy > sx ? 'y' : 'draw';
      const result = outcome === 'x'
        ? `جيش ${escapeHtml(px.name)} كسب الجولة`
        : outcome === 'y'
          ? `جيش ${escapeHtml(py.name)} كسب الجولة`
          : 'الجيشين متعادلين — مفيش استيلاء';
      return `<div class="war-row" data-outcome="${outcome}">
        <div class="war-side attacker">
          <div class="war-name" style="color:${COLORS[px.color]}">${escapeHtml(px.name)}</div>
          <div class="war-army">${soldierIcons(sx)}</div>
          <div class="war-count">${ar(sx)} صح</div>
        </div>
        <div class="war-mid">ضد</div>
        <div class="war-side defender">
          <div class="war-name" style="color:${COLORS[py.color]}">${escapeHtml(py.name)}${g.shield ? ' · درع' : ''}</div>
          <div class="war-army">${soldierIcons(sy)}</div>
          <div class="war-count">${ar(sy)} صح</div>
        </div>
        <div class="war-result">${result}</div>
      </div>`;
    })
    .join('');
  return `<div class="war">${rows || '<p class="war-empty">مفيش هجمات في الجولة دي.</p>'}</div>`;
}

/* ================= الطبقة العلوية ================= */
function hideOverlay() {
  $('#overlay').classList.add('hidden');
  $('#map-overlay').classList.remove('show');
  overlayKey = '';
}

function renderOverlay() {
  const phase = state.phase;
  const key = `${phase}:${state.round}:${state.questionIndex}:${state.tiebreak ? state.tiebreak.question.q : ''}:${state.winnerId || ''}`;
  if (phase === 'question' || phase === 'reveal' || phase === 'battle' || phase === 'round_battle') {
    hideOverlay();
    return;
  }
  if (phase === 'countdown') {
    $('#overlay').classList.remove('hidden');
    const secs = Math.max(0, Math.ceil(remainingSec()));
    if (overlayKey !== key + secs) {
      SFX.tick();
      $('#overlay-card').innerHTML = `
        <h2>استعدوا…</h2>
        <div class="count-num">${ar(secs)}</div>
        <p>اللعبة هتبدأ بعد ${ar(secs)} ثواني</p>`;
      overlayKey = key + secs;
    }
    return;
  }
  if (phase === 'targeting') {
    $('#overlay').classList.remove('hidden');
    if (overlayKey === key) return;
    const you = state.you;
    const others = (state.players || []).filter((p) => p.alive && you && p.id !== you.id);
    const picked = you && you.target;
    $('#overlay-card').innerHTML = `
      <h2>اختار هدفك 🎯</h2>
      <p>هتهجم على مملكة مين في الجولة دي؟ عندك ${ar(Math.ceil(remainingSec()))} ثانية، ولو مختارتش السيرفر هيختار لك.</p>
      <div class="target-grid">
        ${others
          .map(
            (p) => `<button class="target-btn ${picked === p.id ? 'picked' : ''}" data-target="${p.id}">
              <span class="swatch ${p.color}" style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-inline-end:6px"></span>
              ${escapeHtml(p.name)}
            </button>`
          )
          .join('')}
      </div>`;
    $('#overlay-card').querySelectorAll('[data-target]').forEach((b) => {
      b.addEventListener('click', () => {
        socket.emit('target:select', { targetId: b.dataset.target });
        SFX.tick();
      });
    });
    overlayKey = key;
    return;
  }
  if (phase === 'round_summary') {
    $('#overlay').classList.remove('hidden');
    if (overlayKey === key) return;
    const byId = {};
    (state.players || []).forEach((p) => (byId[p.id] = p));
    const rows = (state.captures || [])
      .map(
        (c) => `<li><span>${escapeHtml(byId[c.attackerId] ? byId[c.attackerId].name : '؟')} ← ${escapeHtml(
          byId[c.targetId] ? byId[c.targetId].name : '؟'
        )}</span><span class="gain">+ قلعة</span></li>`
      )
      .join('');
    const standings = (state.players || [])
      .slice()
      .sort((a, b) => b.partsOwned - a.partsOwned)
      .map(
        (p) => `<li><span><span class="swatch ${p.color}" style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-inline-end:6px"></span>${escapeHtml(
          p.name
        )}</span><span>${ar(p.partsOwned)}</span></li>`
      )
      .join('');
    $('#overlay-card').innerHTML = `
      <h2>نهاية الجولة ${ar(state.round)}</h2>
      ${rows ? `<ul class="summary-list">${rows}</ul>` : '<p>محدش استولى على قلعة في الجولة دي.</p>'}
      <h2 style="font-size:1rem;margin-top:8px">الترتيب</h2>
      <ul class="summary-list">${standings}</ul>
      <p>الجولة الجاية بعد ${ar(Math.max(0, Math.ceil(remainingSec())))} ثانية…</p>`;
    overlayKey = key;
    return;
  }
  if (phase === 'tiebreak' && state.tiebreak) {
    $('#overlay').classList.remove('hidden');
    const tb = state.tiebreak;
    const byId = {};
    (state.players || []).forEach((p) => (byId[p.id] = p));
    if (tb.resolved) {
      const rows = tb.resolved.rows
        .map(
          (r) => `<li><span>${escapeHtml(byId[r.playerId] ? byId[r.playerId].name : '؟')}</span>
            <span>${r.value === null ? 'مجاوبش' : ar(r.value)} ${r.dist === 0 ? '🎯' : ''}</span></li>`
        )
        .join('');
      const winners = tb.resolved.winners.map((id) => (byId[id] ? byId[id].name : '؟')).join(' و ');
      if (overlayKey !== key + 'r') {
        $('#overlay-card').innerHTML = `
          <h2>نتيجة الفيصلي</h2>
          <p>الإجابة الصح: <b>${ar(tb.resolved.correct)}</b></p>
          <ul class="summary-list">${rows}</ul>
          <p>${winners ? `كسب الفيصلي: <b>${escapeHtml(winners)}</b>` : 'محدش كسب'}</p>`;
        overlayKey = key + 'r';
      }
      return;
    }
    if (overlayKey === key) {
      const counter = $('#tb-count');
      if (counter) counter.textContent = `${ar(tb.answered)}/${ar(tb.candidates.length)}`;
      return;
    }
    const isMine = state.you && tb.candidates.includes(state.you.id);
    $('#overlay-card').innerHTML = `
      <h2>سؤال فيصلي ⚖️</h2>
      <p>${escapeHtml(tb.question.catName)} — اكتب أقرب رقم للإجابة. الأقرب يكسب، ولو التعادل بالظبط اللي جاوب الأول يكسب.</p>
      <p style="color:#eef2ff;font-size:1.05rem;font-weight:700">${escapeHtml(tb.question.q)}</p>
      <input class="tiebreak-input" id="tb-input" inputmode="numeric" placeholder="اكتب الرقم" ${isMine ? '' : 'disabled'} value="${tieValue}" />
      <div class="keypad">${['1','2','3','4','5','6','7','8','9','-','0','⌫']
        .map((k) => `<button data-key="${k}">${k}</button>`)
        .join('')}</div>
      <button class="btn btn-gold" id="tb-send" ${isMine ? '' : 'disabled'}>إرسال</button>
      <p style="margin-top:10px">جاوبوا <span id="tb-count">${ar(tb.answered)}/${ar(tb.candidates.length)}</span> — باقي ${ar(
      Math.max(0, Math.ceil(remainingSec()))
    )} ثانية</p>`;
    const input = $('#tb-input');
    $('#overlay-card').querySelectorAll('[data-key]').forEach((b) => {
      b.addEventListener('click', () => {
        const k = b.dataset.key;
        if (k === '⌫') tieValue = tieValue.slice(0, -1);
        else tieValue = (tieValue + k).slice(0, 12);
        input.value = tieValue;
        SFX.tick();
      });
    });
    $('#tb-send').addEventListener('click', () => {
      if (tieValue === '') return;
      socket.emit('tiebreaker:answer', { value: tieValue });
      tieValue = '';
    });
    overlayKey = key;
    return;
  }
  if (phase === 'game_over') {
    $('#overlay').classList.remove('hidden');
    if (overlayKey === key) return;
    const winner = (state.players || []).find((p) => p.id === state.winnerId);
    const standings = (state.players || [])
      .slice()
      .sort((a, b) => b.partsOwned - a.partsOwned)
      .map(
        (p) => `<li><span><span class="swatch ${p.color}" style="display:inline-block;width:10px;height:10px;border-radius:3px;margin-inline-end:6px"></span>${escapeHtml(
          p.name
        )}</span><span>${ar(p.partsOwned)} قلعة</span></li>`
      )
      .join('');
    const reason = {
      conquest: 'استولى على المملكة كلها',
      rounds: 'أكتر قلع بعد آخر جولة',
      tiebreak: 'كسب الفيصلي النهائي',
      ended: 'الهوست أنهى المباراة',
      abandoned: 'اللاعبين خرجوا من المباراة',
    }[state.endReason] || '';
    $('#overlay-card').innerHTML = `
      <div class="winner-crown">${ICONS.crown}</div>
      <h2>${winner ? escapeHtml(winner.name) + ' كسب!' : 'انتهت اللعبة'}</h2>
      <p>${reason}</p>
      <ul class="summary-list">${standings}</ul>
      <button class="btn btn-gold" id="btn-rematch" style="width:100%">مباراة جديدة</button>
      <p style="margin-top:10px;font-size:.8rem">${state.you && state.you.votedRematch ? 'مستني باقي اللاعبين يوافقوا…' : ''}</p>`;
    $('#btn-rematch').addEventListener('click', () => socket.emit('rematch:vote'));
    SFX.win();
    overlayKey = key;
    return;
  }
  hideOverlay();
}

/* ================= التايمر ================= */
function remainingSec() {
  if (!state || !state.phaseEndsAt) return 0;
  const ends = state.phaseEndsAt;
  const now = Date.now() + clockOffset;
  let deadline = ends;
  if (state.phase === 'question' && state.you && state.you.deadline) {
    deadline = Math.max(ends, state.you.deadline);
  }
  return Math.max(0, (deadline - now) / 1000);
}

function pctRemaining() {
  if (!state || !state.phaseEndsAt || !state.phaseStartedAt) return 100;
  const total = state.phaseEndsAt - state.phaseStartedAt;
  if (total <= 0) return 0;
  const now = Date.now() + clockOffset;
  let deadline = state.phaseEndsAt;
  if (state.phase === 'question' && state.you && state.you.deadline) deadline = Math.max(deadline, state.you.deadline);
  return Math.max(0, Math.min(100, ((deadline - now) / total) * 100));
}

function tick() {
  if (!state) return;
  if (['question', 'targeting', 'tiebreak', 'countdown', 'round_summary'].includes(state.phase)) {
    $('#timerbar').style.width = pctRemaining() + '%';
    if (state.phase === 'question') {
      const secs = Math.ceil(remainingSec());
      $('#timer-text').textContent = ar(Math.max(0, secs));
      if (secs <= 5 && secs > 0) {
        if (tick.lastSec !== secs) {
          tick.lastSec = secs;
          SFX.tick();
        }
      }
    }
    if (state.phase === 'countdown') {
      const secs = Math.max(0, Math.ceil(remainingSec()));
      if (tick.lastCount !== secs) {
        tick.lastCount = secs;
        renderOverlay();
      }
    }
    if (state.phase === 'targeting' || state.phase === 'round_summary' || state.phase === 'tiebreak') {
      const counter = $('#tb-count');
      if (counter && state.tiebreak) counter.textContent = `${ar(state.tiebreak.answered)}/${ar(state.tiebreak.candidates.length)}`;
      const countdownP = $('#overlay-card p:last-child');
      if (state.phase === 'round_summary' && countdownP) {
        countdownP.textContent = `الجولة الجاية بعد ${ar(Math.max(0, Math.ceil(remainingSec())))} ثانية…`;
      }
    }
  }
}
setInterval(tick, 120);

window.addEventListener('resize', drawArrows);

/* ================= أدوات ================= */
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
