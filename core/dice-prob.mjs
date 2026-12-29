/**
 * 内置精确骰池概率引擎（纯 JS，零依赖）
 * ---------------------------------------------------------------------------
 * 面向 dnd_prob_eval 的常用 D&D 骰池表达式；概率用 BigInt 整数权重表示，
 * 不做蒙特卡洛采样，因此结果是精确的（输出时再转百分比）。
 *
 * 支持示例：
 *   d6 / d20 / d(12)
 *   d6 + 2 / 2 @ d6 / 2 @ d6 + 4
 *   keep_high(d6, 4, 3) / keep_low(d6, 4, 3)
 *   adv(7) / dis(5) / elven_acc(0)
 *   adv(7) >= 16 / d20 == 20 / d20 >= 10
 *   d6.reroll({1, 2}, depth=1) / d6.reroll({1, 2}, depth=inf)
 *   d6.explode() / d6.explode({6}, depth=2)
 *   d6.count(4, {5, 6}) / d6.clip(1, 3)
 *   d6.highest(2) / d6.highest(4, keep=3) / d6.lowest(3, keep=2)
 *   (d20 >= 10).if_else(1, 0)
 *
 * 与完整 Icepool 的差异：不支持 Pool()/Deck 构造、deck、切片/保持任意索引、
 * star/depth 的 end 等高级特性；遇到会给出明确的错误信息。
 */

const MAX_EXPR_LEN = 400;
const MAX_ROLLS = 30;
const MAX_OUTCOMES = 20000;
const MAX_DP_STATES = 250000;

// ── 数值/比较辅助 ──────────────────────────────────────────────────────────
function toNumberLoose(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  return NaN;
}
function cmpOutcome(a, b) {
  const na = toNumberLoose(a), nb = toNumberLoose(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na < nb ? -1 : na > nb ? 1 : 0;
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}
function roundTo(x, digits) {
  const f = 10 ** digits;
  return Math.round((x + Number.EPSILON) * f) / f;
}
function ratio(num, den) {
  if (den === 0n) throw new Error('概率分母为 0');
  const n = Number(num), d = Number(den);
  if (Number.isFinite(n) && Number.isFinite(d) && d !== 0) return n / d;
  return Number((num * 1000000000000n) / den) / 1000000000000;
}
function bigPow(base, exp) {
  let result = 1n, b = base, e = exp;
  while (e > 0) {
    if (e & 1) result *= b;
    b *= b;
    e >>= 1;
  }
  return result;
}
function gcdBig(a, b) { while (b) { const t = a % b; a = b; b = t; } return a < 0n ? -a : a; }
function lcmBig(a, b) { return a / gcdBig(a, b) * b; }

// ── Die（骰子分布）─────────────────────────────────────────────────────────
function addWeight(map, key, w) {
  if (w === 0n) return;
  map.set(key, (map.get(key) || 0n) + w);
}

export class Die {
  constructor(map) {
    const out = new Map();
    for (const [k, v] of map) {
      const w = typeof v === 'bigint' ? v : BigInt(v);
      if (w < 0n) throw new Error('骰子权重不能为负');
      if (w > 0n) addWeight(out, k, w);
    }
    if (out.size === 0) throw new Error('表达式结果为空分布');
    if (out.size > MAX_OUTCOMES) throw new Error(`分布结果过多（>${MAX_OUTCOMES} 种），请简化表达式`);
    let total = 0n;
    for (const w of out.values()) total += w;
    this.weights = out;
    this.total = total;
  }
  clone() { return new Die(new Map(this.weights)); }
}

function scalarDie(v) { return new Die(new Map([[v, 1n]])); }
function asDie(v) {
  if (v instanceof Die) return v;
  if (typeof v === 'number' || typeof v === 'boolean') return scalarDie(v);
  throw new Error(`需要骰子或数值，得到 ${typeof v}`);
}
function sortEntries(die) {
  return [...die.weights.entries()].sort((a, b) => cmpOutcome(a[0], b[0]));
}

// ── 词法/语法分析 ──────────────────────────────────────────────────────────
function tokenize(src) {
  const out = [];
  let i = 0;
  const isDigit = (c) => c >= '0' && c <= '9';
  const isIdentStart = (c) => /[A-Za-z_]/.test(c || '');
  const isIdentChar = (c) => /[A-Za-z0-9_]/.test(c || '');
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (isDigit(ch) || (ch === '.' && isDigit(src[i + 1] || ''))) {
      let j = i;
      while (isDigit(src[j] || '')) j++;
      if (src[j] === '.') { j++; while (isDigit(src[j] || '')) j++; }
      if (src[j] === 'e' || src[j] === 'E') throw new Error('不支持科学计数法');
      out.push({ type: 'num', value: Number(src.slice(i, j)) });
      i = j; continue;
    }
    if (isIdentStart(ch)) {
      let j = i;
      while (isIdentChar(src[j] || '')) j++;
      out.push({ type: 'ident', value: src.slice(i, j) });
      i = j; continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch; let j = i + 1; let s = '';
      while (j < src.length && src[j] !== quote) { s += src[j++]; }
      if (j >= src.length) throw new Error('字符串没有闭合');
      j++;
      out.push({ type: 'str', value: s }); i = j; continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '**') throw new Error('不支持幂运算 **');
    if (['//', '<=', '>=', '==', '!='].includes(two)) {
      out.push({ type: 'op', value: two }); i += 2; continue;
    }
    if ('+-*/%@<>(),.:[]{}='.includes(ch)) {
      out.push({ type: 'op', value: ch }); i++; continue;
    }
    throw new Error(`表达式里有无法识别的字符：${ch}`);
  }
  out.push({ type: 'eof', value: '' });
  return out;
}

class Parser {
  constructor(tokens) { this.tokens = tokens; this.i = 0; }
  peek(off = 0) { return this.tokens[this.i + off] || { type: 'eof', value: '' }; }
  next() { return this.tokens[this.i++]; }
  isOp(v, off = 0) { const t = this.peek(off); return t.type === 'op' && t.value === v; }
  isIdent(v, off = 0) { const t = this.peek(off); return t.type === 'ident' && t.value === v; }
  expectOp(v) { const t = this.next(); if (t.type !== 'op' || t.value !== v) throw new Error(`这里需要 '${v}'`); return t; }
  expectIdent(v) { const t = this.next(); if (t.type !== 'ident' || t.value !== v) throw new Error(`这里需要 ${v}`); return t; }

  parse() {
    const node = this.parseTernary();
    if (this.peek().type !== 'eof') throw new Error(`表达式在 '${this.peek().value}' 处有无法解析的内容`);
    return node;
  }
  parseTernary() {
    let node = this.parseOr();
    if (this.isIdent('if')) {
      this.next();
      const cond = this.parseOr();
      this.expectIdent('else');
      const alt = this.parseTernary();
      node = { type: 'ifexp', then: node, cond, else: alt };
    }
    return node;
  }
  parseOr() {
    let left = this.parseAnd();
    while (this.isIdent('or')) { this.next(); const right = this.parseAnd(); left = { type: 'binop', op: 'or', left, right }; }
    return left;
  }
  parseAnd() {
    let left = this.parseNot();
    while (this.isIdent('and')) { this.next(); const right = this.parseNot(); left = { type: 'binop', op: 'and', left, right }; }
    return left;
  }
  parseNot() {
    if (this.isIdent('not') && !(this.peek(1).type === 'ident' && this.peek(1).value === 'in')) {
      this.next();
      return { type: 'unary', op: 'not', arg: this.parseNot() };
    }
    return this.parseComparison();
  }
  parseComparison() {
    let left = this.parseArith();
    while (true) {
      let op = null;
      const t = this.peek();
      if (t.type === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(t.value)) { op = this.next().value; }
      else if (this.isIdent('in')) { op = this.next().value; }
      else if (this.isIdent('not') && this.isIdent('in', 1)) { this.next(); this.next(); op = 'not in'; }
      if (!op) break;
      const right = this.parseArith();
      left = { type: 'binop', op, left, right };
    }
    return left;
  }
  parseArith() {
    let left = this.parseTerm();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.next().value;
      const right = this.parseTerm();
      left = { type: 'binop', op, left, right };
    }
    return left;
  }
  parseTerm() {
    let left = this.parseUnary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('//') || this.isOp('%') || this.isOp('@')) {
      const op = this.next().value;
      const right = this.parseUnary();
      left = { type: 'binop', op, left, right };
    }
    return left;
  }
  parseUnary() {
    if (this.isOp('+') || this.isOp('-')) {
      const op = this.next().value;
      return { type: 'unary', op, arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }
  parsePostfix() {
    let node = this.parsePrimary();
    while (true) {
      if (this.isOp('.')) {
        this.next();
        const t = this.next();
        if (t.type !== 'ident') throw new Error('属性名格式不对');
        node = { type: 'attr', obj: node, name: t.value };
      } else if (this.isOp('(')) {
        this.next();
        const { args, kwargs } = this.parseCallArgs();
        node = { type: 'call', callee: node, args, kwargs };
      } else break;
    }
    return node;
  }
  parseCallArgs() {
    const args = []; const kwargs = {}; let sawKw = false;
    if (this.isOp(')')) { this.next(); return { args, kwargs }; }
    while (true) {
      if (this.peek().type === 'ident' && this.isOp('=', 1)) {
        sawKw = true;
        const name = this.next().value; this.next();
        kwargs[name] = this.parseTernary();
      } else {
        if (sawKw) throw new Error('位置参数不能写在关键字参数后面');
        args.push(this.parseTernary());
      }
      if (this.isOp(',')) {
        this.next();
        if (this.isOp(')')) break;
        continue;
      }
      break;
    }
    this.expectOp(')');
    return { args, kwargs };
  }
  parsePrimary() {
    const t = this.next();
    if (t.type === 'num' || t.type === 'str') return { type: 'lit', value: t.value };
    if (t.type === 'ident') return { type: 'name', name: t.value };
    if (t.type === 'op' && t.value === '(') {
      if (this.isOp(')')) { this.next(); return { type: 'list', items: [] }; }
      const first = this.parseTernary();
      if (this.isOp(',')) {
        const items = [first];
        while (this.isOp(',')) {
          this.next();
          if (this.isOp(')')) break;
          items.push(this.parseTernary());
        }
        this.expectOp(')');
        return { type: 'list', items };
      }
      this.expectOp(')');
      return first;
    }
    if (t.type === 'op' && t.value === '[') {
      const items = [];
      if (this.isOp(']')) { this.next(); return { type: 'list', items }; }
      while (true) {
        items.push(this.parseTernary());
        if (this.isOp(',')) { this.next(); if (this.isOp(']')) break; continue; }
        break;
      }
      this.expectOp(']');
      return { type: 'list', items };
    }
    if (t.type === 'op' && t.value === '{') {
      const items = [];
      if (this.isOp('}')) { this.next(); return { type: 'set', items }; }
      while (true) {
        items.push(this.parseTernary());
        if (this.isOp(',')) { this.next(); if (this.isOp('}')) break; continue; }
        break;
      }
      this.expectOp('}');
      return { type: 'set', items };
    }
    throw new Error(`表达式里 '${t.value ?? t.type}' 这个位置不该出现`);
  }
}

// ── 求值 ──────────────────────────────────────────────────────────────────
function truthy(v) {
  if (v instanceof Die) throw new Error('条件必须是布尔值或布尔骰子，不能直接拿骰子当条件');
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  return Boolean(v);
}
function containsVal(container, v) {
  if (container instanceof Set) return container.has(v);
  if (Array.isArray(container)) return container.some((x) => cmpOutcome(x, v) === 0);
  throw new Error('in / not in 右边需要是集合或列表，如 {1, 2}');
}

function mapDie(die, fn) {
  const out = new Map();
  for (const [v, w] of die.weights) {
    const nv = fn(v);
    if (nv === undefined) continue;
    addWeight(out, nv, w);
  }
  return new Die(out);
}

function combineDies(a, b, fn) {
  if (a.weights.size * b.weights.size > MAX_OUTCOMES * 4) {
    throw new Error('组合后的分布过大，请简化表达式');
  }
  const out = new Map();
  for (const [va, wa] of a.weights) {
    for (const [vb, wb] of b.weights) {
      const nv = fn(va, vb);
      if (nv === undefined) continue;
      addWeight(out, nv, wa * wb);
    }
  }
  return new Die(out);
}

function scalarBinary(op, a, b) {
  if (op === 'in') return containsVal(b, a);
  if (op === 'not in') return !containsVal(b, a);
  if (op === '==') return cmpOutcome(a, b) === 0;
  if (op === '!=') return cmpOutcome(a, b) !== 0;
  if (op === '<') return cmpOutcome(a, b) < 0;
  if (op === '<=') return cmpOutcome(a, b) <= 0;
  if (op === '>') return cmpOutcome(a, b) > 0;
  if (op === '>=') return cmpOutcome(a, b) >= 0;
  const na = toNumberLoose(a), nb = toNumberLoose(b);
  if (!Number.isFinite(na) || !Number.isFinite(nb)) throw new Error(`运算 ${op} 需要数值`);
  switch (op) {
    case '+': return na + nb;
    case '-': return na - nb;
    case '*': return na * nb;
    case '/': if (nb === 0) throw new Error('除数为 0'); return na / nb;
    case '//': if (nb === 0) throw new Error('除数为 0'); return Math.floor(na / nb);
    case '%': if (nb === 0) throw new Error('除数为 0'); return ((na % nb) + nb) % nb;
    default: throw new Error(`不支持的运算符：${op}`);
  }
}

function truthDie(d) { return mapDie(asDie(d), (v) => Boolean(truthy(v))); }

function applyBinary(op, l, r) {
  if (op === '@') {
    if (l instanceof Die) throw new Error('N @ die 的 N 必须是整数常量（不能是骰子）');
    if (typeof l !== 'number' || !Number.isInteger(l) || l < 0) throw new Error('N @ die 的 N 必须是非负整数');
    if (l > MAX_ROLLS) throw new Error(`N @ die 的 N 过大（上限 ${MAX_ROLLS}）`);
    const rd = asDie(r);
    let acc = scalarDie(0);
    for (let i = 0; i < l; i++) acc = combineDies(acc, rd, (x, y) => toNumberLoose(x) + toNumberLoose(y));
    return acc;
  }
  if (op === 'and' || op === 'or') {
    if (!(l instanceof Die) && !(r instanceof Die)) return op === 'and' ? (truthy(l) && truthy(r)) : (truthy(l) || truthy(r));
    return combineDies(truthDie(l), truthDie(r), (a, b) => (op === 'and' ? a && b : a || b));
  }
  if (l instanceof Die || r instanceof Die) {
    if ((op === 'in' || op === 'not in') && r instanceof Die) throw new Error('in / not in 的右侧不能是骰子');
    if (op === 'in' || op === 'not in') return mapDie(asDie(l), (v) => (op === 'in' ? containsVal(r, v) : !containsVal(r, v)));
    return combineDies(asDie(l), asDie(r), (a, b) => scalarBinary(op, a, b));
  }
  return scalarBinary(op, l, r);
}

function combTable(n) {
  const c = Array.from({ length: n + 1 }, () => new Array(n + 1).fill(0n));
  for (let i = 0; i <= n; i++) {
    c[i][0] = 1n; c[i][i] = 1n;
    for (let j = 1; j < i; j++) c[i][j] = c[i - 1][j - 1] + c[i - 1][j];
  }
  return c;
}

function keepDistribution(die, rolls, keep, high) {
  if (!Number.isInteger(rolls) || rolls < 1 || rolls > MAX_ROLLS) throw new Error(`骰子数量必须是 1~${MAX_ROLLS} 的整数`);
  if (!Number.isInteger(keep) || keep < 1 || keep > rolls) throw new Error('keep 数量必须在 1~rolls 之间');
  for (const v of die.weights.keys()) if (typeof v !== 'number') throw new Error('keep_high / keep_low 只支持数值结果骰子');
  const entries = [...die.weights.entries()];
  entries.sort((a, b) => (high ? cmpOutcome(b[0], a[0]) : cmpOutcome(a[0], b[0])));
  const comb = combTable(rolls);
  let dp = new Map([['0|0|0', 1n]]);
  for (const [v, w] of entries) {
    const ndp = new Map();
    for (const [key, c] of dp) {
      const [tStr, jStr, sumStr] = key.split('|');
      const t = Number(tStr), j = Number(jStr), sum = Number(sumStr);
      const rem = rolls - t;
      let wp = 1n;
      for (let k = 0; k <= rem; k++) {
        const ways = c * comb[rem][k] * wp;
        if (ways > 0n) {
          const nj = j + Math.min(k, keep - j);
          const nsum = sum + (nj - j) * v;
          const nk = `${t + k}|${nj}|${nsum}`;
          ndp.set(nk, (ndp.get(nk) || 0n) + ways);
        }
        wp *= w;
      }
    }
    dp = ndp;
    if (dp.size > MAX_DP_STATES) throw new Error('骰池状态过多，请减少骰子数量或简化表达式');
  }
  const out = new Map();
  for (const [key, c] of dp) {
    const [tStr, jStr, sumStr] = key.split('|');
    if (Number(tStr) === rolls && Number(jStr) === keep) {
      const s = Number(sumStr);
      addWeight(out, s, c);
    }
  }
  if (out.size === 0) throw new Error('keep_high / keep_low 计算失败');
  return new Die(out);
}

function makeOutcomeSet(spec, die, mode) {
  if (spec === undefined || spec === null) {
    const vals = [...die.weights.keys()].filter((v) => typeof v === 'number');
    if (!vals.length) throw new Error('骰子结果不是数值，无法自动选择 outcomes');
    const v = mode === 'reroll' ? Math.min(...vals) : Math.max(...vals);
    return new Set([v]);
  }
  if (spec instanceof Set) return new Set(spec);
  if (Array.isArray(spec)) return new Set(spec);
  if (typeof spec === 'number' || typeof spec === 'boolean') return new Set([spec]);
  throw new Error('outcomes 应该是集合（如 {1, 2}）、列表或单个结果');
}

function rerollDie(die, outcomesSpec, depthRaw) {
  const set = makeOutcomeSet(outcomesSpec, die, 'reroll');
  let depth = depthRaw === undefined ? 1 : depthRaw;
  if (depth === 'inf' || depth === null) {
    const out = new Map();
    for (const [v, w] of die.weights) if (!set.has(v)) addWeight(out, v, w);
    if (out.size === 0) throw new Error('reroll：所有结果都会被重掷，永远停不下来');
    return new Die(out);
  }
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 0) throw new Error('reroll 的 depth 必须是 >=0 整数或 inf');
  if (depth > 50) throw new Error('reroll 的 depth 过大（上限 50）');
  let cur = die;
  for (let step = 1; step <= depth; step++) {
    const next = new Map();
    for (const [v, w] of die.weights) {
      if (set.has(v)) {
        for (const [x, c] of cur.weights) addWeight(next, x, w * c);
      } else {
        addWeight(next, v, w * cur.total);
      }
    }
    cur = new Die(next);
  }
  return cur;
}

function explodeDie(die, outcomesSpec, depthRaw) {
  const set = makeOutcomeSet(outcomesSpec, die, 'explode');
  const depth = depthRaw === undefined ? 9 : depthRaw;
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 0) throw new Error('explode 的 depth 必须是 >=0 整数');
  if (depth > 20) throw new Error('explode 的 depth 过大（上限 20）');
  for (const v of die.weights.keys()) if (typeof v !== 'number') throw new Error('explode 只支持数值结果骰子');
  let cur = die;
  for (let step = 1; step <= depth; step++) {
    const next = new Map();
    for (const [v, w] of die.weights) {
      if (set.has(v)) {
        for (const [x, c] of cur.weights) addWeight(next, v + x, w * c);
      } else {
        addWeight(next, v, w * cur.total);
      }
    }
    cur = new Die(next);
  }
  return cur;
}

function countDie(die, rolls, outcomesSpec) {
  if (!Number.isInteger(rolls) || rolls < 1 || rolls > 100) throw new Error('count 的掷骰次数必须是 1~100 的整数');
  if (outcomesSpec === undefined || outcomesSpec === null) throw new Error('count 需要 outcomes，例如 d6.count(4, {5, 6})');
  const set = makeOutcomeSet(outcomesSpec, die, 'count');
  let p = 0n;
  for (const [v, w] of die.weights) if (set.has(v)) p += w;
  const q = die.total - p;
  const comb = combTable(rolls);
  const out = new Map();
  for (let k = 0; k <= rolls; k++) {
    if (k > 0 && p === 0n) continue;
    if (k < rolls && q === 0n) continue;
    addWeight(out, k, comb[rolls][k] * bigPow(p, k) * bigPow(q, rolls - k));
  }
  return new Die(out);
}

function clipDie(die, minV, maxV) {
  let lo = minV, hi = maxV;
  if (lo === undefined) lo = -Infinity;
  if (hi === undefined) hi = Infinity;
  for (const v of die.weights.keys()) if (typeof v !== 'number') throw new Error('clip 只支持数值结果骰子');
  if (typeof lo !== 'number' && lo !== -Infinity) throw new Error('clip 的 min 需要数值');
  if (typeof hi !== 'number' && hi !== Infinity) throw new Error('clip 的 max 需要数值');
  const l = lo === -Infinity ? -Infinity : Number(lo);
  const h = hi === Infinity ? Infinity : Number(hi);
  return mapDie(die, (v) => Math.min(h, Math.max(l, v)));
}

function selectByCondition(condDie, aVal, bVal) {
  const A = asDie(aVal), B = asDie(bVal);
  const L = lcmBig(A.total, B.total);
  const scaleA = L / A.total, scaleB = L / B.total;
  const out = new Map();
  for (const [cv, w] of condDie.weights) {
    const takeA = truthy(cv);
    const branch = takeA ? A : B;
    const scale = takeA ? scaleA : scaleB;
    for (const [x, cw] of branch.weights) addWeight(out, x, w * cw * scale);
  }
  return new Die(out);
}

function meanOf(die) {
  let m = 0;
  for (const [v, w] of die.weights) m += toNumberLoose(v) * ratio(w, die.total);
  return m;
}
function varianceOf(die) {
  const m = meanOf(die);
  let s = 0;
  for (const [v, w] of die.weights) { const d = toNumberLoose(v) - m; s += d * d * ratio(w, die.total); }
  return s;
}

function summarizeDie(die, target) {
  const entries = sortEntries(die);
  const probs = entries.map(([v, w]) => ({ v, prob: ratio(w, die.total) }));
  let mean = 0;
  for (const { v, prob } of probs) mean += toNumberLoose(v) * prob;
  let variance = 0;
  for (const { v, prob } of probs) { const d = toNumberLoose(v) - mean; variance += d * d * prob; }
  const std = Math.sqrt(variance);
  const quant = (p) => {
    let acc = 0;
    for (const { v, prob } of probs) { acc += prob; if (acc >= p - 1e-12) return v; }
    return probs[probs.length - 1].v;
  };
  let dist = probs;
  let truncated = false;
  if (dist.length > 30) {
    dist = [...dist].sort((a, b) => b.prob - a.prob).slice(0, 25);
    truncated = true;
  }
  const summary = {
    mean: roundTo(mean, 4),
    std: roundTo(std, 4),
    min: probs[0].v,
    max: probs[probs.length - 1].v,
    quantiles: { p10: quant(0.10), p25: quant(0.25), p50: quant(0.50), p75: quant(0.75), p90: quant(0.90) },
    outcomeCount: probs.length,
    truncated,
    distribution: dist.map((x) => ({ value: x.v, prob: roundTo(x.prob, 6) })),
  };
  if (target !== undefined && target !== null && target !== '') {
    const t = Number(target);
    if (!Number.isFinite(t)) throw new Error('target 必须是数字');
    let s = 0n;
    for (const [v, w] of entries) if (toNumberLoose(v) >= t) s += w;
    summary.probAtLeastTarget = roundTo(ratio(s, die.total), 6);
  }
  return summary;
}

// ── 名称/函数/方法解析 ─────────────────────────────────────────────────────
const DIE_CONST_CACHE = new Map();
function standardDie(sides) {
  if (!Number.isInteger(sides) || sides < 1 || sides > 10000) throw new Error('骰子面数必须是 1~10000 的整数');
  if (DIE_CONST_CACHE.has(sides)) return DIE_CONST_CACHE.get(sides);
  const m = new Map();
  for (let i = 1; i <= sides; i++) m.set(i, 1n);
  const d = new Die(m);
  DIE_CONST_CACHE.set(sides, d);
  return d;
}
function intArg(v, name) {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`${name} 必须是整数`);
  return v;
}
function numArg(v, name) {
  if (typeof v !== 'number') throw new Error(`${name} 必须是数值`);
  return v;
}

function resolveName(name) {
  if (name === 'True') return true;
  if (name === 'False') return false;
  if (name === 'None') return null;
  if (name === 'inf') return 'inf';
  if (/^d\d+$/.test(name)) return standardDie(Number(name.slice(1)));
  if (['d', 'keep_high', 'keep_low', 'adv', 'dis', 'elven_acc', 'abs', 'min', 'max', 'sum', 'Die', 'Pool', 'coin'].includes(name)) {
    return { __fn: name };
  }
  throw new Error(`未知标识符：${name}`);
}

const FUNCS = {
  d(args) {
    if (args.length !== 1) throw new Error('d(n) 需要一个参数，如 d(6)');
    return standardDie(intArg(args[0], 'd(n) 的 n'));
  },
  keep_high(args, kwargs) {
    const die = asDie(args[0]); const rolls = intArg(args[1], 'keep_high 的 rolls');
    const keep = intArg(args[2] ?? kwargs.keep ?? kwargs.take ?? 1, 'keep_high 的 take');
    return keepDistribution(die, rolls, keep, true);
  },
  keep_low(args, kwargs) {
    const die = asDie(args[0]); const rolls = intArg(args[1], 'keep_low 的 rolls');
    const keep = intArg(args[2] ?? kwargs.keep ?? kwargs.take ?? 1, 'keep_low 的 take');
    return keepDistribution(die, rolls, keep, false);
  },
  adv(args, kwargs) { const b = args[0] ?? kwargs.bonus ?? 0; return applyBinary('+', keepDistribution(standardDie(20), 2, 1, true), b); },
  dis(args, kwargs) { const b = args[0] ?? kwargs.bonus ?? 0; return applyBinary('+', keepDistribution(standardDie(20), 2, 1, false), b); },
  elven_acc(args, kwargs) { const b = args[0] ?? kwargs.bonus ?? 0; return applyBinary('+', keepDistribution(standardDie(20), 3, 1, true), b); },
  abs(args) { if (args.length !== 1) throw new Error('abs(x) 需要一个参数'); const v = args[0]; return v instanceof Die ? mapDie(v, (x) => Math.abs(toNumberLoose(x))) : Math.abs(toNumberLoose(v)); },
  min(args) { if (args.length < 1) throw new Error('min(x, y) 至少一个参数'); return args.reduce((a, b) => (a instanceof Die || b instanceof Die) ? combineDies(asDie(a), asDie(b), (x, y) => Math.min(toNumberLoose(x), toNumberLoose(y))) : Math.min(a, b)); },
  max(args) { if (args.length < 1) throw new Error('max(x, y) 至少一个参数'); return args.reduce((a, b) => (a instanceof Die || b instanceof Die) ? combineDies(asDie(a), asDie(b), (x, y) => Math.max(toNumberLoose(x), toNumberLoose(y))) : Math.max(a, b)); },
  sum(args) {
    const list = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    if (!list.length) throw new Error('sum(...) 至少一个参数');
    return list.reduce((a, b) => applyBinary('+', a, b), 0);
  },
  Die(args) {
    if (args.length !== 1 || !Array.isArray(args[0])) throw new Error('Die([outcomes...]) 需要一个结果列表，如 Die([1, 2, 3])');
    const m = new Map();
    for (const v of args[0]) addWeight(m, v, 1n);
    return new Die(m);
  },
  Pool() { throw new Error('内置引擎不支持 Pool()，请改用 keep_high/keep_low/count 或组合表达式'); },
  coin(args) {
    // 对齐 Icepool.coin(n, d=1)：以 n/d 的概率出 True，否则 False。
    let p = 0.5;
    if (args.length >= 1) {
      const n = numArg(args[0], 'coin 的 n');
      const d = args.length >= 2 ? numArg(args[1], 'coin 的 d') : 1;
      if (d === 0) throw new Error('coin 的 d 不能为 0');
      p = n / d;
    }
    if (p <= 0) return scalarDie(false);
    if (p >= 1) return scalarDie(true);
    const scale = 1000000n;
    const wTrue = BigInt(Math.round(p * 1000000));
    return new Die(new Map([[true, wTrue], [false, scale - wTrue]]));
  },
};

function callDieMethod(die, name, args, kwargs) {
  switch (name) {
    case 'highest': {
      const rolls = intArg(args[0] ?? kwargs.rolls, 'highest 的 rolls');
      let keep = args[1] ?? kwargs.keep ?? null;
      const drop = kwargs.drop ?? null;
      if (keep === null && drop !== null) keep = rolls - intArg(drop, 'drop');
      if (keep === null) keep = 1;
      return keepDistribution(die, rolls, intArg(keep, 'keep'), true);
    }
    case 'lowest': {
      const rolls = intArg(args[0] ?? kwargs.rolls, 'lowest 的 rolls');
      let keep = args[1] ?? kwargs.keep ?? null;
      const drop = kwargs.drop ?? null;
      if (keep === null && drop !== null) keep = rolls - intArg(drop, 'drop');
      if (keep === null) keep = 1;
      return keepDistribution(die, rolls, intArg(keep, 'keep'), false);
    }
    case 'reroll': {
      const outcomes = args.length >= 1 ? args[0] : (kwargs.outcomes ?? null);
      const depth = kwargs.depth ?? (args.length >= 2 ? args[1] : 1);
      return rerollDie(die, outcomes, depth);
    }
    case 'explode': {
      const outcomes = args.length >= 1 ? args[0] : (kwargs.outcomes ?? null);
      const depth = kwargs.depth ?? (args.length >= 2 ? args[1] : 9);
      if (kwargs.end !== undefined) throw new Error('内置引擎的 explode 不支持 end 参数');
      return explodeDie(die, outcomes, depth);
    }
    case 'count': return countDie(die, intArg(args[0] ?? kwargs.rolls, 'count 的 rolls'), args[1] ?? kwargs.outcomes);
    case 'clip': return clipDie(die, args[0] ?? kwargs.min ?? -Infinity, args[1] ?? kwargs.max ?? Infinity);
    case 'if_else': return selectByCondition(die, args[0] ?? kwargs.outcome_if_true, args[1] ?? kwargs.outcome_if_false);
    case 'mean': return meanOf(die);
    case 'variance': return varianceOf(die);
    case 'standard_deviation': return Math.sqrt(varianceOf(die));
    case 'sum': return die;
    default: throw new Error(`内置引擎不支持方法 .${name}()`);
  }
}

function evalNode(node) {
  switch (node.type) {
    case 'lit': return node.value;
    case 'name': return resolveName(node.name);
    case 'list': return node.items.map(evalNode);
    case 'set': return new Set(node.items.map(evalNode));
    case 'unary': {
      const v = evalNode(node.arg);
      if (node.op === 'not') {
        if (v instanceof Die) return mapDie(truthDie(v), (x) => !x);
        return !truthy(v);
      }
      if (v instanceof Die) return mapDie(v, (x) => (node.op === '-' ? -toNumberLoose(x) : toNumberLoose(x)));
      return node.op === '-' ? -toNumberLoose(v) : toNumberLoose(v);
    }
    case 'binop': {
      const l = evalNode(node.left);
      const r = evalNode(node.right);
      return applyBinary(node.op, l, r);
    }
    case 'ifexp': {
      const c = evalNode(node.cond);
      if (!(c instanceof Die)) return truthy(c) ? evalNode(node.then) : evalNode(node.else);
      return selectByCondition(c, evalNode(node.then), evalNode(node.else));
    }
    case 'attr': {
      const obj = evalNode(node.obj);
      if (obj instanceof Die) return { __dieMethod: obj, name: node.name };
      throw new Error(`对象没有属性 .${node.name}`);
    }
    case 'call': {
      const vals = node.args.map(evalNode);
      const kwargs = {};
      for (const [k, v] of Object.entries(node.kwargs)) kwargs[k] = evalNode(v);
      if (node.callee.type === 'name') {
        const nm = node.callee.name;
        if (Object.prototype.hasOwnProperty.call(FUNCS, nm)) return FUNCS[nm](vals, kwargs);
        if (nm === 'd') return FUNCS.d(vals);
        // 允许直接调用从名字解析出来的函数对象（一般不会走到）
        const fn = resolveName(nm);
        if (fn && fn.__fn && FUNCS[fn.__fn]) return FUNCS[fn.__fn](vals, kwargs);
        if (nm === 'keep_high' || nm === 'keep_low') return FUNCS[nm](vals, kwargs);
        throw new Error(`未知函数：${nm}`);
      }
      const callee = evalNode(node.callee);
      if (callee && callee.__dieMethod) return callDieMethod(callee.__dieMethod, callee.name, vals, kwargs);
      if (callee && callee.__fn && FUNCS[callee.__fn]) return FUNCS[callee.__fn](vals, kwargs);
      throw new Error('这个表达式不可调用（只支持内置骰子函数与方法）');
    }
    default: throw new Error(`无法求值的语法节点：${node.type}`);
  }
}

function evalToDie(expr) {
  if (typeof expr !== 'string') throw new Error('表达式必须是字符串');
  const src = expr.trim();
  if (!src) throw new Error('表达式不能为空');
  if (src.length > MAX_EXPR_LEN) throw new Error(`表达式长度必须在 1~${MAX_EXPR_LEN} 个字符以内`);
  const ast = new Parser(tokenize(src)).parse();
  const v = evalNode(ast);
  if (v instanceof Die) return v;
  if (typeof v === 'number' || typeof v === 'boolean') return scalarDie(v);
  throw new Error('表达式结果必须是骰子或数值（不是列表/集合/函数）');
}

/**
 * 兼容旧 prob-engine 的原始结果形状。
 * @param {{expr?:string,target?:number|string,exprA?:string,exprB?:string}} args
 */
export function evaluateProbability(args = {}) {
  if (args.exprA && args.exprB) {
    const a = evalToDie(args.exprA), b = evalToDie(args.exprB);
    let gt = 0n, eq = 0n, lt = 0n;
    for (const [va, wa] of a.weights) {
      for (const [vb, wb] of b.weights) {
        const c = cmpOutcome(va, vb); const w = wa * wb;
        if (c > 0) gt += w; else if (c < 0) lt += w; else eq += w;
      }
    }
    const den = a.total * b.total;
    return {
      ok: true, mode: 'compare',
      pAgtB: roundTo(ratio(gt, den), 6), pAeqB: roundTo(ratio(eq, den), 6), pAltB: roundTo(ratio(lt, den), 6),
      a: summarizeDie(a), b: summarizeDie(b),
    };
  }
  const expr = String(args.expr ?? '').trim();
  if (!expr) throw new Error('必须提供 expr，或同时提供 exprA 与 exprB');
  const die = evalToDie(expr);
  return { ok: true, mode: 'eval', summary: summarizeDie(die, args.target) };
}

export { evalToDie, summarizeDie };
