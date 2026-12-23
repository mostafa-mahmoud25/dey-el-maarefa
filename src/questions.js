'use strict';

const BANK = require('./content/bank').concat(require('./content/bank2'));

const CATEGORIES = {
  islamic: 'التاريخ الإسلامي',
  egypt: 'التاريخ المصري',
  pharaoh: 'التاريخ الفرعوني',
  geography: 'جغرافيا مصر',
  science: 'علوم',
  arabic: 'لغة عربية',
  math: 'رياضيات',
};

// Categories a numeric tie-break question can be drawn from.
const HISTORY_CATS = ['islamic', 'egypt', 'pharaoh'];
const ALL_CATS = ['islamic', 'egypt', 'pharaoh', 'geography', 'science', 'arabic'];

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
  const ops = level <= 1 ? ['+', '-'] : level === 2 ? ['+', '-', '×'] : ['+', '-', '×', '÷'];
  const op = ops[rand(ops.length)];
  let a, b, answer;
  if (op === '+') {
    a = 10 + rand(level <= 1 ? 40 : 90);
    b = 5 + rand(level <= 1 ? 30 : 70);
    answer = a + b;
  } else if (op === '-') {
    a = 20 + rand(level <= 1 ? 60 : 120);
    b = 1 + rand(a - 1);
    answer = a - b;
  } else if (op === '×') {
    a = 2 + rand(level === 2 ? 9 : 12);
    b = 2 + rand(level === 2 ? 9 : 12);
    answer = a * b;
  } else {
    b = 2 + rand(9);
    answer = 2 + rand(11);
    a = b * answer;
  }

  const opts = new Set([answer]);
  while (opts.size < 4) {
    const delta = [1, -1, 2, -2, 3, -3, 5, -5, 10, -10][rand(10)];
    const cand = answer + delta;
    if (cand >= 0 && cand !== answer) opts.add(cand);
  }
  const options = shuffle(Array.from(opts));
  return {
    id: 'math-' + Math.random().toString(36).slice(2, 9),
    cat: 'math',
    diff: level,
    q: `احسب: ${fmt(a)} ${op} ${fmt(b)} = ؟`,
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
  const numeric = pick.replace(/[^\d٠-٩]/g, '');
  const western = numeric.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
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
