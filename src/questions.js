'use strict';

const BANK = require('./content/bank')
  .concat(require('./content/bank2'))
  .concat(require('./content/bank3'));

const CATEGORIES = {
  islamic: 'التاريخ الإسلامي',
  egypt: 'التاريخ المصري',
  pharaoh: 'التاريخ الفرعوني',
  geography: 'جغرافيا مصر',
  science: 'علوم',
  arabic: 'لغة عربية',
  cinema: 'سينما مصرية',
  math: 'رياضيات',
};

// Categories a numeric tie-break question can be drawn from.
const HISTORY_CATS = ['islamic', 'egypt', 'pharaoh'];
const ALL_CATS = ['islamic', 'egypt', 'pharaoh', 'geography', 'science', 'arabic', 'cinema'];

const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 9000);

function rand(n) {
  return Math.floor(Math.random() * n);
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function fmt(n) {
  return String(n);
}

/** Build one arithmetic question with four options. */
function makeMathQuestion(level = 1) {
  const L = Math.min(3, Math.max(1, level));
  let text;
  let answer;

  if (L === 1) {
    if (Math.random() < 0.5) {
      const a = 12 + rand(70);
      const b = 6 + rand(50);
      text = `${a} + ${b}`;
      answer = a + b;
    } else {
      const a = 30 + rand(90);
      const b = 5 + rand(a - 5);
      text = `${a} − ${b}`;
      answer = a - b;
    }
  } else if (L === 2) {
    const kind = rand(3);
    if (kind === 0) {
      const a = 12 + rand(28);
      const b = 3 + rand(7);
      const c = 4 + rand(20);
      text = `(${a} + ${b}) × ${c}`;
      answer = (a + b) * c;
    } else if (kind === 1) {
      const b = 3 + rand(9);
      const answerQ = 6 + rand(18);
      const a = b * answerQ;
      text = `${a} ÷ ${b}`;
      answer = answerQ;
    } else {
      const a = 40 + rand(60);
      const b = 2 + rand(8);
      const c = 10 + rand(60);
      text = `${a} × ${b} − ${c}`;
      answer = a * b - c;
    }
  } else {
    const kind = rand(3);
    if (kind === 0) {
      const p = [15, 20, 25, 30, 40, 45, 60, 75][rand(8)];
      const n = 20 * (3 + rand(28));
      text = `${p}٪ من ${n}`;
      answer = (p * n) / 100;
    } else if (kind === 1) {
      const g = [2, 3, 4, 5, 8][rand(5)];
      const f = 1 + rand(g - 1);
      const n = g * (6 + rand(16));
      text = `(${f}/${g}) من ${n}`;
      answer = (n / g) * f;
    } else {
      const a = 30 + rand(70);
      const b = 10 + rand(50);
      const c = 2 + rand(7);
      const d = 20 + rand(60);
      text = `(${a} + ${b}) × ${c} − ${d}`;
      answer = (a + b) * c - d;
    }
  }

  const opts = new Set([answer]);
  const deltas = [1, -1, 2, -2, 3, -3, 5, -5, 10, -10, 15, -15, 20, -20, 25, -25, 50, -50];
  let guard = 0;
  while (opts.size < 4 && guard++ < 60) {
    const delta = deltas[rand(deltas.length)];
    const cand = answer + delta;
    if (cand >= 0 && Number.isInteger(cand) && cand !== answer) opts.add(cand);
  }
  let extra = 1;
  while (opts.size < 4) {
    const cand = answer + 7 * extra++;
    if (cand >= 0) opts.add(cand);
  }
  const options = shuffle(Array.from(opts));
  return {
    id: 'math-' + Math.random().toString(36).slice(2, 9),
    cat: 'math',
    diff: L,
    q: `احسب: ${text} = ؟`,
    opts: options.map(fmt),
    a: options.indexOf(answer),
  };
}

/** Build a tie-break question (typed numeric answer). */
function makeTiebreakQuestion(round = 1) {
  if (Math.random() < 0.5) {
    const level = Math.min(3, 1 + Math.floor(round / 4));
    const mq = makeMathQuestion(level);
    return { id: mq.id, cat: 'math', q: mq.q, answer: Number(mq.opts[mq.a]), text: mq.q };
  }
  // History tie-break: numeric-answer history question from the bank.
  const candidates = BANK.filter((q) => HISTORY_CATS.includes(q.cat) && /سنة|عام|كام|عدد/.test(q.q));
  const q = candidates[rand(candidates.length)] || BANK[0];
  // Derive a numeric answer from the option text when possible.
  const pick = q.opts[q.a];
  const numeric = pick.replace(/[^\d0-9]/g, '');
  const western = numeric.replace(/[0-9]/g, (d) => '0123456789'.indexOf(d));
  if (!western) {
    const mq = makeMathQuestion(2);
    return { id: mq.id, cat: 'math', q: mq.q, answer: Number(mq.opts[mq.a]), text: mq.q };
  }
  return {
    id: 'tb-' + q.id,
    cat: q.cat,
    q: q.q.replace(/[؟?]\s*$/, '') + ' (اكتب الرقم فقط)',
    answer: Number(western),
    text: q.q,
  };
}

/** Pick `count` questions, avoiding ids already used in this room. */
function pickFromBank(count, usedIds = new Set(), categories = ALL_CATS) {
  const out = [];
  for (const cat of categories) {
    const pool = shuffle(BANK.filter((q) => q.cat === cat && !usedIds.has(q.id)));
    for (const q of pool) {
      if (out.length >= count) break;
      out.push({ ...q, opts: q.opts.slice() });
      usedIds.add(q.id);
    }
  }
  // Top up with math if the history bank ran dry.
  while (out.length < count) {
    const mq = makeMathQuestion(1 + (out.length % 3));
    out.push(mq);
    usedIds.add(mq.id);
  }
  return shuffle(out);
}

function normalizeAiQuestion(raw, idx) {
  if (!raw || typeof raw !== 'object') return null;
  const q = String(raw.q || raw.question || '').trim();
  let opts = Array.isArray(raw.opts) ? raw.opts : Array.isArray(raw.options) ? raw.options : null;
  if (!q || !opts || opts.length !== 4) return null;
  opts = opts.map((o) => String(o).trim());
  if (opts.some((o) => !o)) return null;
  let a = typeof raw.a === 'number' ? raw.a : typeof raw.answer === 'number' ? raw.answer : -1;
  if (a < 0 || a > 3) {
    const idxFromText = opts.findIndex((o) => o === String(raw.answer || '').trim());
    a = idxFromText;
  }
  if (a < 0 || a > 3) return null;
  const cat = ['islamic', 'egypt', 'pharaoh'].includes(raw.cat) ? raw.cat : 'egypt';
  return {
    id: 'ai-' + Date.now().toString(36) + '-' + idx,
    cat,
    diff: 1 + (idx % 3),
    q,
    opts,
    a,
  };
}

async function callOpenAI(prompt) {
  const key = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL || 'gpt-4o-mini';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.9,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'أنت مولّد أسئلة مسابقات بالعربية المصرية. ترد بـ JSON فقط.' },
        { role: 'user', content: prompt },
      ],
    }),
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error('openai ' + res.status);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content || '{}';
  return JSON.parse(text);
}

async function callAnthropic(prompt) {
  const key = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL || 'claude-3-5-haiku-latest';
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4000,
      messages: [
        {
          role: 'user',
          content:
            prompt +
            '\n\nرد بـ JSON فقط بالشكل: {"questions":[{"cat":"islamic|egypt|pharaoh","q":"...","opts":["","","",""],"a":0}]}',
        },
      ],
    }),
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error('anthropic ' + res.status);
  const data = await res.json();
  const text = (data.content || []).map((c) => c.text || '').join('');
  const match = text.match(/\{[\s\S]*\}/);
  return JSON.parse(match ? match[0] : '{}');
}

/**
 * Generate questions with the configured AI provider.
 * Returns [] on any failure (missing key, network, bad JSON) so the caller
 * can fall back to the built-in bank.
 */
async function aiGenerate(count = 24, usedTexts = new Set()) {
  const key = process.env.AI_API_KEY;
  if (!key) return [];
  const provider = (process.env.AI_PROVIDER || 'openai').toLowerCase();
  const avoid = Array.from(usedTexts).slice(-30).map((t) => '- ' + t).join('\n');
  const prompt = `ولّد ${count} سؤال اختيار من متعدد لمباراة معرفية بين مصريين.
شروط:
- الأسئلة من مناهج المدارس المصرية في: التاريخ الإسلامي، التاريخ المصري الحديث والمعاصر، التاريخ الفرعوني.
- كل سؤال له 4 اختيارات، واحد فقط صحيح، وثلاثة خاطئة معقولة.
- لغة عربية فصحى بسيطة، أرقام عربية، بدون أي شرح.
- نوّع الصعوبة، وتجنّب تكرار الأسئلة دي:
${avoid || '- (لا يوجد)'}
أرجع JSON بالشكل: {"questions":[{"cat":"islamic","q":"...","opts":["...","...","...","..."],"a":0}]}`;

  try {
    const raw = provider === 'anthropic' ? await callAnthropic(prompt) : await callOpenAI(prompt);
    const list = Array.isArray(raw) ? raw : raw.questions || raw.items || [];
    const out = [];
    for (let i = 0; i < list.length && out.length < count; i++) {
      const q = normalizeAiQuestion(list[i], i);
      if (q && !usedTexts.has(q.q)) out.push(q);
    }
    return out;
  } catch (err) {
    console.warn('[ai] question generation failed:', err.message);
    return [];
  }
}

module.exports = {
  BANK,
  CATEGORIES,
  ALL_CATS,
  HISTORY_CATS,
  makeMathQuestion,
  makeTiebreakQuestion,
  pickFromBank,
  aiGenerate,
  shuffle,
};
