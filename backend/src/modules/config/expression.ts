/**
 * Safe Expression Engine cho Formula Field, điều kiện hiển thị, điều kiện chuyển bước workflow và điều kiện Automation.
 *
 * Nguyên tắc an toàn (Configuration Governance, mục 16):
 * - Tự viết bộ phân tích cú pháp (tokenizer + recursive descent), KHÔNG dùng eval / new Function / vm.
 * - Chỉ có các hàm trong danh sách trắng FUNCTIONS; tham chiếu biến chỉ đọc từ ngữ cảnh được truyền vào (không truy cập prototype).
 * - Giới hạn độ dài, độ sâu cây, số nút và số bước tính để không làm treo hệ thống.
 * - Số học dùng số thập phân cố định (BigInt, 6 chữ số lẻ), không dùng số thực -> phù hợp tính tiền.
 */

export const LIMITS = { maxLength: 2000, maxDepth: 40, maxNodes: 400, maxSteps: 5000, maxStringLength: 4000 } as const;
const SCALE = 1_000_000n; // 6 chữ số thập phân

export class ExprError extends Error {
  constructor(public code: string, message: string, public pos?: number) { super(message); }
}

// ---------------- Giá trị ----------------
export type Value = null | boolean | string | Dec | Value[];
/** Số thập phân cố định: v = giá trị * 10^6 */
export class Dec {
  constructor(public readonly v: bigint) {}
  static parse(s: string): Dec {
    const str = s.trim();
    if (!/^-?\d+(\.\d+)?$/.test(str)) throw new ExprError('INVALID_NUMBER', `Số không hợp lệ: ${s}`);
    const neg = str.startsWith('-');
    const [i, f = ''] = (neg ? str.slice(1) : str).split('.');
    let v = BigInt(i) * SCALE + BigInt((f + '000000').slice(0, 6));
    if (f.length > 6 && Number(f[6]) >= 5) v += 1n;
    return new Dec(neg ? -v : v);
  }
  static fromInt(n: number | bigint): Dec { return new Dec(BigInt(n) * SCALE); }
  toString(): string {
    const neg = this.v < 0n; const a = neg ? -this.v : this.v;
    const frac = String(a % SCALE).padStart(6, '0').replace(/0+$/, '');
    return `${neg ? '-' : ''}${a / SCALE}${frac ? '.' + frac : ''}`;
  }
}
const isDec = (v: Value): v is Dec => v instanceof Dec;

function roundDiv(a: bigint, b: bigint): bigint {
  // làm tròn half-away-from-zero
  const q = a / b; const r = a % b;
  if (r === 0n) return q;
  const neg = (a < 0n) !== (b < 0n);
  const twice = (r < 0n ? -r : r) * 2n;
  const bb = b < 0n ? -b : b;
  return twice >= bb ? (neg ? q - 1n : q + 1n) : q;
}

// ---------------- Tokenizer ----------------
type Tok = { t: 'num' | 'str' | 'id' | 'op' | 'eof'; v: string; pos: number };
const OPS = ['<=', '>=', '!=', '<>', '==', '=', '<', '>', '+', '-', '*', '/', '%', '&', '(', ')', ',', '[', ']'];

export function tokenize(src: string): Tok[] {
  if (typeof src !== 'string') throw new ExprError('INVALID_EXPRESSION', 'Biểu thức phải là chuỗi');
  if (src.length > LIMITS.maxLength) throw new ExprError('EXPRESSION_TOO_LONG', `Biểu thức dài quá ${LIMITS.maxLength} ký tự`);
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if (/\d/.test(ch)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: m[0], pos: i }); i += m[0].length; continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1; let s = '';
      while (j < src.length && src[j] !== ch) {
        if (src[j] === '\\' && j + 1 < src.length) { s += src[j + 1]; j += 2; continue; }
        s += src[j]; j++;
      }
      if (j >= src.length) throw new ExprError('UNTERMINATED_STRING', 'Chuỗi chưa đóng ngoặc kép', i);
      out.push({ t: 'str', v: s, pos: i }); i = j + 1; continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0], pos: i }); i += m[0].length; continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError('UNEXPECTED_CHAR', `Ký tự không hợp lệ "${ch}" tại vị trí ${i}`, i);
    out.push({ t: 'op', v: op, pos: i }); i += op.length;
  }
  out.push({ t: 'eof', v: '', pos: src.length });
  return out;
}

// ---------------- AST ----------------
export type Node =
  | { k: 'lit'; v: Value }
  | { k: 'ref'; name: string }
  | { k: 'un'; op: '-' | 'NOT'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] }
  | { k: 'list'; items: Node[] };

const KEYWORDS = new Set(['AND', 'OR', 'NOT', 'IN', 'TRUE', 'FALSE', 'NULL']);
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

/** Danh sách trắng hàm: [số tham số tối thiểu, tối đa] */
export const FUNCTIONS: Record<string, [number, number]> = {
  IF: [3, 3], AND: [1, 20], OR: [1, 20], NOT: [1, 1], ROUND: [1, 2], MIN: [1, 20], MAX: [1, 20], ABS: [1, 1], SUM: [1, 50],
  COALESCE: [1, 10], ISBLANK: [1, 1], LEN: [1, 1], UPPER: [1, 1], LOWER: [1, 1], CONTAINS: [2, 2], CONCAT: [1, 20],
  DAYS_BETWEEN: [2, 2], TODAY: [0, 0], NUMBER: [1, 1], TEXT: [1, 1],
};

export function parse(src: string): Node {
  const toks = tokenize(src);
  let p = 0; let nodes = 0;
  const peek = () => toks[p]!;
  const next = () => toks[p++]!;
  const isOp = (v: string) => peek().t === 'op' && peek().v === v;
  const isKw = (v: string) => peek().t === 'id' && peek().v.toUpperCase() === v;
  const mk = <T extends Node>(n: T, depth: number): T => {
    if (++nodes > LIMITS.maxNodes) throw new ExprError('EXPRESSION_TOO_COMPLEX', `Biểu thức quá phức tạp (tối đa ${LIMITS.maxNodes} nút)`);
    if (depth > LIMITS.maxDepth) throw new ExprError('EXPRESSION_TOO_DEEP', `Biểu thức lồng quá sâu (tối đa ${LIMITS.maxDepth})`);
    return n;
  };
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExprError('SYNTAX_ERROR', `Thiếu "${v}" tại vị trí ${peek().pos}`, peek().pos);
    next();
  };
  const orE = (d: number): Node => {
    let a = andE(d + 1);
    while (isKw('OR')) { next(); a = mk({ k: 'bin', op: 'OR', a, b: andE(d + 1) }, d); }
    return a;
  };
  const andE = (d: number): Node => {
    let a = notE(d + 1);
    while (isKw('AND')) { next(); a = mk({ k: 'bin', op: 'AND', a, b: notE(d + 1) }, d); }
    return a;
  };
  const notE = (d: number): Node => {
    if (isKw('NOT') && !(toks[p + 1]?.t === 'op' && toks[p + 1]?.v === '(')) { next(); return mk({ k: 'un', op: 'NOT', a: notE(d + 1) }, d); }
    return cmpE(d + 1);
  };
  const cmpE = (d: number): Node => {
    const a = addE(d + 1);
    const t = peek();
    if (t.t === 'op' && ['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(t.v)) {
      next();
      const op = t.v === '==' ? '=' : t.v === '<>' ? '!=' : t.v;
      return mk({ k: 'bin', op, a, b: addE(d + 1) }, d);
    }
    if (isKw('IN')) { next(); return mk({ k: 'bin', op: 'IN', a, b: addE(d + 1) }, d); }
    return a;
  };
  const addE = (d: number): Node => {
    let a = mulE(d + 1);
    while (peek().t === 'op' && ['+', '-', '&'].includes(peek().v)) { const op = next().v; a = mk({ k: 'bin', op, a, b: mulE(d + 1) }, d); }
    return a;
  };
  const mulE = (d: number): Node => {
    let a = unE(d + 1);
    while (peek().t === 'op' && ['*', '/', '%'].includes(peek().v)) { const op = next().v; a = mk({ k: 'bin', op, a, b: unE(d + 1) }, d); }
    return a;
  };
  const unE = (d: number): Node => {
    if (isOp('-')) { next(); return mk({ k: 'un', op: '-', a: unE(d + 1) }, d); }
    return prim(d + 1);
  };
  const prim = (d: number): Node => {
    const t = next();
    if (t.t === 'num') return mk({ k: 'lit', v: Dec.parse(t.v) }, d);
    if (t.t === 'str') {
      if (t.v.length > LIMITS.maxStringLength) throw new ExprError('STRING_TOO_LONG', 'Chuỗi quá dài');
      return mk({ k: 'lit', v: t.v }, d);
    }
    if (t.t === 'op' && t.v === '(') { const e = orE(d + 1); expect(')'); return e; }
    if (t.t === 'op' && t.v === '[') {
      const items: Node[] = [];
      if (!isOp(']')) { do { items.push(orE(d + 1)); } while (isOp(',') && next()); }
      expect(']');
      return mk({ k: 'list', items }, d);
    }
    if (t.t === 'id') {
      const up = t.v.toUpperCase();
      if (up === 'TRUE') return mk({ k: 'lit', v: true }, d);
      if (up === 'FALSE') return mk({ k: 'lit', v: false }, d);
      if (up === 'NULL') return mk({ k: 'lit', v: null }, d);
      if (isOp('(')) {
        if (!(up in FUNCTIONS)) throw new ExprError('UNKNOWN_FUNCTION', `Hàm không được hỗ trợ: ${t.v}`, t.pos);
        next();
        const args: Node[] = [];
        if (!isOp(')')) { do { args.push(orE(d + 1)); } while (isOp(',') && next()); }
        expect(')');
        const [mn, mx] = FUNCTIONS[up]!;
        if (args.length < mn || args.length > mx) throw new ExprError('BAD_ARITY', `Hàm ${up} cần ${mn === mx ? mn : `${mn}-${mx}`} tham số`, t.pos);
        return mk({ k: 'call', fn: up, args }, d);
      }
      if (KEYWORDS.has(up)) throw new ExprError('SYNTAX_ERROR', `Từ khoá đặt sai vị trí: ${t.v}`, t.pos);
      if (t.v.split('.').some((s) => FORBIDDEN_SEGMENTS.has(s))) throw new ExprError('FORBIDDEN_REFERENCE', `Tham chiếu không hợp lệ: ${t.v}`, t.pos);
      return mk({ k: 'ref', name: t.v }, d);
    }
    throw new ExprError('SYNTAX_ERROR', `Cú pháp không hợp lệ tại vị trí ${t.pos}`, t.pos);
  };
  const ast = orE(0);
  if (peek().t !== 'eof') throw new ExprError('SYNTAX_ERROR', `Thừa ký tự tại vị trí ${peek().pos}`, peek().pos);
  return ast;
}

/** Các biến mà biểu thức tham chiếu (phục vụ kiểm tra phụ thuộc và vòng lặp). */
export function references(node: Node, out = new Set<string>()): Set<string> {
  switch (node.k) {
    case 'ref': out.add(node.name); break;
    case 'un': references(node.a, out); break;
    case 'bin': references(node.a, out); references(node.b, out); break;
    case 'call': node.args.forEach((a) => references(a, out)); break;
    case 'list': node.items.forEach((a) => references(a, out)); break;
  }
  return out;
}

// ---------------- Evaluator ----------------
export type Context = Record<string, unknown>;

function lookup(ctx: Context, name: string): Value {
  let cur: unknown = ctx;
  for (const seg of name.split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, seg)) return null;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return toValue(cur);
}

/** Chuyển dữ liệu ngoài vào kiểu an toàn của engine. */
export function toValue(v: unknown): Value {
  if (v === null || v === undefined) return null;
  if (v instanceof Dec) return v;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v)) return null; return Dec.parse(String(Number.isInteger(v) ? v : v.toFixed(6))); }
  if (typeof v === 'bigint') return Dec.fromInt(v);
  if (typeof v === 'string') return v.length > LIMITS.maxStringLength ? v.slice(0, LIMITS.maxStringLength) : v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (Array.isArray(v)) return v.slice(0, 500).map(toValue);
  return null; // object lồng không được dùng trực tiếp như giá trị
}

const truthy = (v: Value): boolean => v === true || (isDec(v) && v.v !== 0n) || (typeof v === 'string' && v !== '') || (Array.isArray(v) && v.length > 0);
const blank = (v: Value) => v === null || v === '' || (Array.isArray(v) && v.length === 0);

function num(v: Value, what: string): Dec {
  if (isDec(v)) return v;
  if (v === null || v === '') return new Dec(0n);
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Dec.parse(v);
  if (typeof v === 'boolean') return Dec.fromInt(v ? 1 : 0);
  throw new ExprError('TYPE_ERROR', `${what}: cần giá trị số`);
}
function str(v: Value): string {
  if (v === null) return '';
  if (isDec(v)) return v.toString();
  if (Array.isArray(v)) return v.map(str).join(', ');
  return String(v);
}
function eq(a: Value, b: Value): boolean {
  if (a === null || b === null) return blank(a) && blank(b);
  if (isDec(a) || isDec(b)) { try { return num(a, '=').v === num(b, '=').v; } catch { return false; } }
  if (Array.isArray(a) || Array.isArray(b)) return str(a) === str(b);
  return a === b;
}
function cmp(a: Value, b: Value): number {
  if (isDec(a) || isDec(b)) { const x = num(a, 'so sánh').v; const y = num(b, 'so sánh').v; return x < y ? -1 : x > y ? 1 : 0; }
  const x = str(a); const y = str(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
function dateDays(v: Value, what: string): number {
  const s = str(v);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) throw new ExprError('TYPE_ERROR', `${what}: cần ngày dạng YYYY-MM-DD`);
  const t = Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  if (Number.isNaN(t)) throw new ExprError('TYPE_ERROR', `${what}: ngày không hợp lệ`);
  return Math.round(t / 86_400_000);
}

export interface EvalOptions { today?: string }

export function evaluate(node: Node, ctx: Context, opts: EvalOptions = {}): Value {
  let steps = 0;
  const ev = (n: Node): Value => {
    if (++steps > LIMITS.maxSteps) throw new ExprError('EVALUATION_LIMIT', 'Vượt giới hạn số bước tính');
    switch (n.k) {
      case 'lit': return n.v;
      case 'ref': return lookup(ctx, n.name);
      case 'list': return n.items.map(ev);
      case 'un': return n.op === '-' ? new Dec(-num(ev(n.a), 'phép đổi dấu').v) : !truthy(ev(n.a));
      case 'bin': {
        if (n.op === 'AND') return truthy(ev(n.a)) && truthy(ev(n.b));
        if (n.op === 'OR') return truthy(ev(n.a)) || truthy(ev(n.b));
        const a = ev(n.a); const b = ev(n.b);
        switch (n.op) {
          case '=': return eq(a, b);
          case '!=': return !eq(a, b);
          case '<': return cmp(a, b) < 0;
          case '<=': return cmp(a, b) <= 0;
          case '>': return cmp(a, b) > 0;
          case '>=': return cmp(a, b) >= 0;
          case 'IN': return Array.isArray(b) ? b.some((x) => eq(a, x)) : false;
          case '&': { const s = str(a) + str(b); if (s.length > LIMITS.maxStringLength) throw new ExprError('STRING_TOO_LONG', 'Chuỗi kết quả quá dài'); return s; }
          case '+': return new Dec(num(a, '+').v + num(b, '+').v);
          case '-': return new Dec(num(a, '-').v - num(b, '-').v);
          case '*': return new Dec(roundDiv(num(a, '*').v * num(b, '*').v, SCALE));
          case '/': case '%': {
            const y = num(b, n.op).v;
            if (y === 0n) throw new ExprError('DIVISION_BY_ZERO', 'Chia cho 0');
            const x = num(a, n.op).v;
            return n.op === '/' ? new Dec(roundDiv(x * SCALE, y)) : new Dec(x % y);
          }
        }
        throw new ExprError('SYNTAX_ERROR', `Toán tử không hỗ trợ ${n.op}`);
      }
      case 'call': return call(n.fn, n.args);
    }
  };
  const call = (fn: string, args: Node[]): Value => {
    switch (fn) {
      case 'IF': return truthy(ev(args[0]!)) ? ev(args[1]!) : ev(args[2]!);
      case 'AND': return args.every((a) => truthy(ev(a)));
      case 'OR': return args.some((a) => truthy(ev(a)));
      case 'NOT': return !truthy(ev(args[0]!));
      case 'ISBLANK': return blank(ev(args[0]!));
      case 'COALESCE': { for (const a of args) { const v = ev(a); if (!blank(v)) return v; } return null; }
      case 'TODAY': return opts.today ?? new Date().toISOString().slice(0, 10);
      case 'DAYS_BETWEEN': return Dec.fromInt(dateDays(ev(args[1]!), 'DAYS_BETWEEN') - dateDays(ev(args[0]!), 'DAYS_BETWEEN'));
      case 'LEN': return Dec.fromInt(str(ev(args[0]!)).length);
      case 'UPPER': return str(ev(args[0]!)).toUpperCase();
      case 'LOWER': return str(ev(args[0]!)).toLowerCase();
      case 'TEXT': return str(ev(args[0]!));
      case 'NUMBER': return num(ev(args[0]!), 'NUMBER');
      case 'CONCAT': { const s = args.map((a) => str(ev(a))).join(''); if (s.length > LIMITS.maxStringLength) throw new ExprError('STRING_TOO_LONG', 'Chuỗi kết quả quá dài'); return s; }
      case 'CONTAINS': { const hay = ev(args[0]!); const needle = ev(args[1]!); return Array.isArray(hay) ? hay.some((x) => eq(x, needle)) : str(hay).includes(str(needle)); }
      case 'ABS': { const x = num(ev(args[0]!), 'ABS'); return new Dec(x.v < 0n ? -x.v : x.v); }
      case 'ROUND': {
        const x = num(ev(args[0]!), 'ROUND');
        const dRaw = args[1] ? num(ev(args[1]), 'ROUND').v / SCALE : 0n;
        const d = dRaw < 0n ? 0n : dRaw > 6n ? 6n : dRaw;
        const unit = 10n ** (6n - d);
        return new Dec(roundDiv(x.v, unit) * unit);
      }
      case 'MIN': case 'MAX': case 'SUM': {
        const vals = args.flatMap((a) => { const v = ev(a); return Array.isArray(v) ? v : [v]; }).filter((v) => !blank(v)).map((v) => num(v, fn));
        if (!vals.length) return fn === 'SUM' ? new Dec(0n) : null;
        if (fn === 'SUM') return new Dec(vals.reduce((s, x) => s + x.v, 0n));
        return vals.reduce((m, x) => (fn === 'MIN' ? (x.v < m.v ? x : m) : (x.v > m.v ? x : m)));
      }
    }
    throw new ExprError('UNKNOWN_FUNCTION', `Hàm không được hỗ trợ: ${fn}`);
  };
  return ev(node);
}

/** Tiện ích: phân tích + tính, trả về giá trị JSON-friendly (số -> chuỗi thập phân). */
export function evalExpr(src: string, ctx: Context, opts: EvalOptions = {}): unknown {
  return toJson(evaluate(parse(src), ctx, opts));
}
export function evalCondition(src: string, ctx: Context, opts: EvalOptions = {}): boolean {
  return truthy(evaluate(parse(src), ctx, opts));
}
export function toJson(v: Value): unknown {
  if (isDec(v)) return v.toString();
  if (Array.isArray(v)) return v.map(toJson);
  return v;
}

/** Kiểm tra cú pháp + tham chiếu hợp lệ. Trả về danh sách lỗi (rỗng = hợp lệ). */
export function checkExpression(src: string, allowedRefs?: Set<string> | ((name: string) => boolean)): { ok: boolean; errors: string[]; refs: string[] } {
  try {
    const ast = parse(src);
    const refs = [...references(ast)];
    const errors: string[] = [];
    if (allowedRefs) {
      const allow = typeof allowedRefs === 'function' ? allowedRefs : (n: string) => allowedRefs.has(n);
      for (const r of refs) if (!allow(r)) errors.push(`Trường không tồn tại: ${r}`);
    }
    return { ok: errors.length === 0, errors, refs };
  } catch (e) {
    return { ok: false, errors: [e instanceof Error ? e.message : String(e)], refs: [] };
  }
}
