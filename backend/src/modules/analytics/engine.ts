/**
 * Bộ truy vấn phân tích: nhận KHOÁ chiều / chỉ số / bộ lọc (đã kiểm tra theo whitelist của dataset), sinh SQL tham số hoá,
 * luôn kèm điều kiện phạm vi của người xem. Hỗ trợ nhóm theo thời gian (năm / quý / tháng / tuần / ngày), lọc, sắp xếp,
 * Top N, lọc theo chỉ số (HAVING), so sánh 2 kỳ, drill-down tới hồ sơ gốc và xuất CSV.
 */
import { badRequest, forbidden } from '../../core/errors.js';
import { SqlParams, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import { DATASETS, datasetFor, type Dataset, type Dim, type Measure } from './datasets.js';

export const GRAINS = ['year', 'quarter', 'month', 'week', 'day'] as const;
export type Grain = (typeof GRAINS)[number];
const GRAIN_FMT: Record<Grain, string> = { year: 'YYYY', quarter: 'YYYY-"Q"Q', month: 'YYYY-MM', week: 'IYYY-"W"IW', day: 'YYYY-MM-DD' };
export const FILTER_OPS = ['eq', 'neq', 'in', 'nin', 'gte', 'lte', 'between', 'contains'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export interface QDim { key: string; grain?: Grain }
export interface QFilter { field: string; op: FilterOp; value?: unknown; grain?: Grain }
export interface QHaving { measure: string; op: 'gte' | 'lte' | 'gt' | 'lt'; value: number }
export interface QSort { field: string; dir?: 'asc' | 'desc' }
export interface QCompare { field: string; from: string; to: string; prev_from: string; prev_to: string }
export interface Query {
  dataset: string; dimensions?: QDim[]; measures: string[]; filters?: QFilter[]; having?: QHaving[]; sort?: QSort[]; limit?: number; compare?: QCompare;
}
export interface Column { key: string; kind: 'dimension' | 'measure'; label: [string, string]; type?: string; unit?: string; grain?: Grain; masked?: boolean; partial?: boolean }
export interface QueryResult { dataset: string; columns: Column[]; rows: Record<string, unknown>[]; truncated: boolean; financial: 'FULL' | 'PARTIAL' | 'NONE' | 'N/A' }

const MAX_LIMIT = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const colKey = (dim: QDim) => (dim.grain ? `${dim.key}__${dim.grain}` : dim.key);

export function requireDataset(p: Principal, key: string): Dataset {
  if (!DATASETS[key]) throw badRequest('UNKNOWN_DATASET', `Unknown data source ${key}`);
  const ds = datasetFor(p, key);
  if (!ds) throw forbidden(`Missing permission ${DATASETS[key].perm} for data source ${key}`, 'DATASET_FORBIDDEN');
  return ds;
}

function dimSql(ds: Dataset, q: QDim): { dim: Dim; sql: string } {
  const dim = ds.dims[q.key];
  if (!dim) throw badRequest('UNKNOWN_DIMENSION', `Unknown dimension ${q.key} in ${ds.key}`);
  if (dim.type === 'date') return { dim, sql: `to_char(${dim.expr}, '${GRAIN_FMT[q.grain ?? 'day']}')` };
  if (q.grain) throw badRequest('INVALID_GRAIN', `Dimension ${q.key} is not a date`);
  return { dim, sql: dim.expr };
}

function filterSql(ds: Dataset, f0: QFilter, ps: SqlParams): string {
  // Chuẩn hoá: toán tử danh sách nhận cả 1 giá trị; toán tử đơn nhận cả mảng 1 phần tử (do ép kiểu của bộ kiểm tra schema)
  const multi = f0.op === 'in' || f0.op === 'nin' || f0.op === 'between';
  const f: QFilter = { ...f0, value: multi ? (Array.isArray(f0.value) ? f0.value : [f0.value]) : Array.isArray(f0.value) && f0.value.length === 1 ? f0.value[0] : f0.value };
  const dim = ds.dims[f.field];
  if (!dim) throw badRequest('UNKNOWN_FILTER_FIELD', `Unknown filter field ${f.field} in ${ds.key}`);
  if (!FILTER_OPS.includes(f.op)) throw badRequest('INVALID_FILTER', `Unknown operator ${f.op}`);
  const list = (v: unknown): unknown[] => {
    if (!Array.isArray(v) || !v.length || v.length > 500) throw badRequest('INVALID_FILTER', `Filter ${f.field} ${f.op} needs a list of 1-500 values`);
    return v;
  };
  if (dim.type === 'date') {
    const one = (v: unknown) => {
      if (f.grain) { if (typeof v !== 'string' || v.length > 10) throw badRequest('INVALID_FILTER', `Invalid period value for ${f.field}`); return v; }
      if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(v))) throw badRequest('INVALID_FILTER', `Filter ${f.field} needs a YYYY-MM-DD date`);
      return v;
    };
    if (f.grain) {
      // Lọc theo kỳ (vd. tháng 2026-03): so sánh chuỗi định dạng kỳ
      const e = `to_char(${dim.expr}, '${GRAIN_FMT[f.grain]}')`;
      if (f.op === 'eq') return `${e} = ${ps.add(one(f.value))}`;
      if (f.op === 'in') return `${e} = ANY(${ps.add(list(f.value).map(one))}::text[])`;
      throw badRequest('INVALID_FILTER', `Operator ${f.op} is not supported with a period grain`);
    }
    if (f.op === 'gte') return `${dim.expr} >= ${ps.add(one(f.value))}::date`;
    if (f.op === 'lte') return `${dim.expr} < ${ps.add(one(f.value))}::date + 1`;
    if (f.op === 'between') {
      const [a, b] = list(f.value).map(one);
      if (b === undefined || a > b) throw badRequest('INVALID_FILTER', `Filter ${f.field} between needs [from, to] with from ≤ to`);
      return `(${dim.expr} >= ${ps.add(a)}::date AND ${dim.expr} < ${ps.add(b)}::date + 1)`;
    }
    if (f.op === 'eq') return `${dim.expr}::date = ${ps.add(one(f.value))}::date`;
    throw badRequest('INVALID_FILTER', `Operator ${f.op} is not supported for dates`);
  }
  if (dim.type === 'number') {
    const num = (v: unknown) => { const n = Number(v); if (!Number.isFinite(n)) throw badRequest('INVALID_FILTER', `Filter ${f.field} needs a number`); return n; };
    if (f.op === 'eq') return `${dim.expr} = ${ps.add(num(f.value))}::numeric`;
    if (f.op === 'neq') return `${dim.expr} <> ${ps.add(num(f.value))}::numeric`;
    if (f.op === 'in') return `${dim.expr} = ANY(${ps.add(list(f.value).map(num))}::numeric[])`;
    if (f.op === 'nin') return `NOT (${dim.expr} = ANY(${ps.add(list(f.value).map(num))}::numeric[]))`;
    if (f.op === 'gte') return `${dim.expr} >= ${ps.add(num(f.value))}::numeric`;
    if (f.op === 'lte') return `${dim.expr} <= ${ps.add(num(f.value))}::numeric`;
    if (f.op === 'between') { const [a, b] = list(f.value).map(num); return `${dim.expr} BETWEEN ${ps.add(a)}::numeric AND ${ps.add(b ?? a)}::numeric`; }
    throw badRequest('INVALID_FILTER', `Operator ${f.op} is not supported for numbers`);
  }
  const str = (v: unknown) => { if (typeof v !== 'string' || v.length > 300) throw badRequest('INVALID_FILTER', `Filter ${f.field} needs a text value`); return v; };
  const e = `(${dim.expr})::text`;
  if (f.op === 'eq') return `${e} = ${ps.add(str(f.value))}`;
  if (f.op === 'neq') return `${e} <> ${ps.add(str(f.value))}`;
  if (f.op === 'in') return `${e} = ANY(${ps.add(list(f.value).map(str))}::text[])`;
  if (f.op === 'nin') return `NOT (${e} = ANY(${ps.add(list(f.value).map(str))}::text[]))`;
  if (f.op === 'contains') return `${e} ILIKE ${ps.add(`%${str(f.value).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`)}`;
  throw badRequest('INVALID_FILTER', `Operator ${f.op} is not supported for text`);
}

function measureSql(ms: Measure, fin: string): string {
  if (!ms.financial) return ms.expr;
  if (fin === 'FALSE') return 'MAX(NULL::numeric)'; // vẫn là hàm gộp: không làm vỡ GROUP BY
  const expr = ms.expr.replaceAll('{FIN}', `(${fin})`);
  // Xem giá một phần: nhóm không có bản ghi nào được xem giá trả NULL (không hiển thị 0 gây hiểu nhầm)
  return fin === 'TRUE' ? expr : `CASE WHEN COALESCE(bool_or(${fin}), false) THEN (${expr}) END`;
}

const toOut = (v: unknown, unit?: string) => {
  if (v === null || v === undefined) return null;
  if (unit === 'VND') return String(v); // tiền: trả chuỗi, không làm tròn bằng float
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
};

async function runOnce(c: DbClient, p: Principal, ds: Dataset, q: Query, extra: QFilter[]): Promise<{ rows: Record<string, unknown>[]; truncated: boolean; fin: string }> {
  const ps = new SqlParams();
  const base = ds.base(p, ps);
  const dims = (q.dimensions ?? []).map((x) => ({ q: x, ...dimSql(ds, x) }));
  for (const k of q.measures) if (!ds.measures[k]) throw badRequest('UNKNOWN_MEASURE', `Unknown measure ${k} in ${ds.key}`);
  // Chỉ dựng điều kiện tài chính (và tham số của nó) khi có chỉ số tiền
  const needFin = q.measures.some((k) => ds.measures[k].financial);
  const fin = typeof base.fin === 'function' ? (needFin ? base.fin() : 'FALSE') : base.fin;
  const measures = q.measures.map((k) => ({ key: k, ms: ds.measures[k], sql: measureSql(ds.measures[k], fin) }));
  const where = [`(${base.where})`, ...[...(q.filters ?? []), ...extra].map((f) => filterSql(ds, f, ps))];
  const select = [...dims.map((x) => `${x.sql} AS "${colKey(x.q)}"`), ...measures.map((x) => `${x.sql} AS "${x.key}"`)];
  const having = (q.having ?? []).map((h) => {
    const mm = measures.find((x) => x.key === h.measure);
    if (!mm) throw badRequest('INVALID_HAVING', `Measure ${h.measure} must be selected to filter on it`);
    const op = { gte: '>=', lte: '<=', gt: '>', lt: '<' }[h.op];
    if (!op || !Number.isFinite(Number(h.value))) throw badRequest('INVALID_HAVING', 'Invalid measure filter');
    return `(${mm.sql}) ${op} ${ps.add(Number(h.value))}::numeric`;
  });
  const keys = [...dims.map((x) => colKey(x.q)), ...measures.map((x) => x.key)];
  const order = (q.sort?.length ? q.sort : dims.length ? [{ field: colKey(dims[0].q), dir: 'asc' as const }] : []).map((s) => {
    if (!keys.includes(s.field)) throw badRequest('INVALID_SORT', `Sort field ${s.field} must be a selected dimension or measure`);
    return `"${s.field}" ${s.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`;
  });
  const limit = Math.min(Math.max(1, q.limit ?? 500), MAX_LIMIT);
  const sql = `SELECT ${select.join(', ')} FROM ${base.from} WHERE ${where.join(' AND ')}
    ${dims.length ? `GROUP BY ${dims.map((_, i) => i + 1).join(', ')}` : ''} ${having.length ? `HAVING ${having.join(' AND ')}` : ''}
    ${order.length ? `ORDER BY ${order.join(', ')}` : ''} LIMIT ${limit + 1}`;
  const r = await c.query(sql, ps.values);
  const rows = r.rows.slice(0, limit).map((row) => {
    const out: Record<string, unknown> = {};
    for (const x of dims) out[colKey(x.q)] = x.dim.type === 'number' ? toOut(row[colKey(x.q)]) : row[colKey(x.q)];
    for (const x of measures) out[x.key] = toOut(row[x.key], x.ms.unit);
    return out;
  });
  return { rows, truncated: r.rows.length > limit, fin };
}

export async function runQuery(c: DbClient, p: Principal, q: Query): Promise<QueryResult> {
  const ds = requireDataset(p, q.dataset);
  if (!q.measures?.length) throw badRequest('MEASURES_REQUIRED', 'Select at least one measure');
  if ((q.dimensions?.length ?? 0) > 4) throw badRequest('TOO_MANY_DIMENSIONS', 'At most 4 dimensions');
  if (new Set(q.measures).size !== q.measures.length) throw badRequest('DUPLICATE_MEASURE', 'A measure appears twice');
  const dimKeys = (q.dimensions ?? []).map(colKey);
  if (new Set(dimKeys).size !== dimKeys.length) throw badRequest('DUPLICATE_DIMENSION', 'A dimension appears twice');

  const anyFin = q.measures.some((k) => ds.measures[k]?.financial);
  let rows: Record<string, unknown>[]; let truncated: boolean; let fin: string;
  if (q.compare) {
    const cmp = q.compare;
    if (ds.dims[cmp.field]?.type !== 'date') throw badRequest('INVALID_COMPARE', 'Compare needs a date field');
    if ((q.dimensions ?? []).some((x) => x.key === cmp.field)) throw badRequest('INVALID_COMPARE', 'Do not group by the compared date field');
    const cur = await runOnce(c, p, ds, q, [{ field: cmp.field, op: 'between', value: [cmp.from, cmp.to] }]);
    const prev = await runOnce(c, p, ds, { ...q, sort: undefined, limit: MAX_LIMIT }, [{ field: cmp.field, op: 'between', value: [cmp.prev_from, cmp.prev_to] }]);
    const keyOf = (row: Record<string, unknown>) => JSON.stringify(dimKeys.map((k) => row[k]));
    const prevBy = new Map(prev.rows.map((row) => [keyOf(row), row]));
    rows = cur.rows.map((row) => {
      const pr = prevBy.get(keyOf(row));
      const out = { ...row };
      for (const k of q.measures) {
        const a = row[k]; const b = pr ? pr[k] : null;
        out[`${k}__prev`] = b ?? null;
        const na = a === null || a === undefined ? null : Number(a); const nb = b === null || b === undefined ? null : Number(b);
        out[`${k}__delta_pct`] = na !== null && nb !== null && nb !== 0 ? Math.round(((na - nb) / Math.abs(nb)) * 10000) / 100 : null;
      }
      return out;
    });
    truncated = cur.truncated; fin = cur.fin;
  } else {
    ({ rows, truncated, fin } = await runOnce(c, p, ds, q, []));
  }
  const financial = !anyFin ? 'N/A' : fin === 'TRUE' ? 'FULL' : fin === 'FALSE' ? 'NONE' : 'PARTIAL';
  const columns: Column[] = [
    ...(q.dimensions ?? []).map((x) => ({ key: colKey(x), kind: 'dimension' as const, label: ds.dims[x.key].label, type: ds.dims[x.key].type, grain: x.grain })),
    ...q.measures.map((k) => {
      const ms = ds.measures[k];
      return { key: k, kind: 'measure' as const, label: ms.label, unit: ms.unit, masked: !!ms.financial && financial === 'NONE', partial: !!ms.financial && financial === 'PARTIAL' };
    }),
  ];
  return { dataset: ds.key, columns, rows, truncated, financial };
}

/**
 * Điều kiện tập hồ sơ mà 1 chỉ số đếm / cộng: lấy mệnh đề FILTER (WHERE ...) trong biểu thức chỉ số (do máy chủ định nghĩa, không từ client).
 * Chỉ số tỷ lệ: dùng mệnh đề của mẫu số, tức tập hồ sơ được xét (mẫu số không lọc thì không thêm điều kiện). {FIN} thay bằng TRUE vì drill-down
 * chỉ trả mã / tên / trạng thái (không trả số tiền) và hồ sơ đã nằm trong phạm vi đọc của người xem.
 */
export function measureDrillCond(expr: string): string | null {
  const marker = 'FILTER (WHERE ';
  const at = expr.lastIndexOf(marker);
  if (at < 0) return null;
  // Chỉ số tỷ lệ: mẫu số không có FILTER (vd. count(*)) thì tập hồ sơ được xét là toàn bộ nhóm -> không thêm điều kiện
  const den = expr.indexOf('/ NULLIF(');
  if (den >= 0 && at < den) return null;
  let depth = 1; let i = at + marker.length;
  for (; i < expr.length && depth > 0; i++) {
    if (expr[i] === '(') depth++;
    else if (expr[i] === ')') depth--;
  }
  if (depth !== 0) return null;
  return expr.slice(at + marker.length, i - 1).replaceAll('{FIN}', 'TRUE');
}

/** Drill-down: hồ sơ gốc của 1 điểm dữ liệu (các giá trị chiều) + bộ lọc; có `measure` thì chỉ lấy hồ sơ mà chỉ số đó tính đến. */
export async function drill(c: DbClient, p: Principal, b: { dataset: string; measure?: string; filters?: QFilter[]; point?: { key: string; grain?: Grain; value: unknown }[]; limit?: number; offset?: number }) {
  const ds = requireDataset(p, b.dataset);
  if (b.measure && !ds.measures[b.measure]) throw badRequest('UNKNOWN_MEASURE', `Unknown measure ${b.measure}`);
  const ps = new SqlParams();
  const base = ds.base(p, ps);
  const where = [`(${base.where})`, ...(b.filters ?? []).map((f) => filterSql(ds, f, ps))];
  const mCond = b.measure ? measureDrillCond(ds.measures[b.measure].expr) : null;
  if (mCond) where.push(`(${mCond})`);
  for (const pt of b.point ?? []) {
    const { dim, sql } = dimSql(ds, pt);
    if (pt.value === null || pt.value === undefined) where.push(`${sql} IS NULL`);
    else if (dim.type === 'number' && !pt.grain) where.push(`${sql} = ${ps.add(Number(pt.value))}::numeric`);
    else where.push(`(${sql})::text = ${ps.add(String(pt.value))}`);
  }
  const limit = Math.min(Math.max(1, b.limit ?? 50), 500);
  const offset = Math.max(0, b.offset ?? 0);
  const dr = ds.drill;
  const r = await c.query(
    `SELECT id, code, title, status, count(*) OVER () AS total FROM (
       SELECT id, code, title, status, min(rn) AS rn FROM (
         SELECT (${dr.id})::text AS id, (${dr.code})::text AS code, (${dr.title})::text AS title, (${dr.status})::text AS status, row_number() OVER (ORDER BY ${dr.order}) AS rn
           FROM ${base.from} WHERE ${where.join(' AND ')}) x GROUP BY id, code, title, status) y
      ORDER BY rn LIMIT ${limit} OFFSET ${offset}`, ps.values);
  return { entity: dr.entity, measure_filter: !!mCond, total: Number(r.rows[0]?.total ?? 0), items: r.rows.map(({ total: _t, ...row }) => row) };
}

/** Danh mục nguồn dữ liệu người xem được dùng, kèm định nghĩa / công thức / nguồn của từng chỉ số. */
export function catalog(p: Principal) {
  return Object.values(DATASETS).filter((ds) => p.perms[ds.perm]).map((ds) => ({
    key: ds.key, label: ds.label, description: ds.description, source: ds.source, permission: ds.perm, drill_entity: ds.drill.entity,
    dimensions: Object.entries(ds.dims).map(([key, x]) => ({ key, label: x.label, type: x.type, grains: x.type === 'date' ? GRAINS : undefined })),
    measures: Object.entries(ds.measures).map(([key, x]) => ({ key, label: x.label, unit: x.unit, definition: x.definition, formula: x.formula, financial: !!x.financial })),
  }));
}

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Chống CSV/Formula injection khi mở bằng Excel
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/** CSV UTF-8 có BOM (Excel đọc đúng tiếng Việt). */
export function toCsv(res: QueryResult, lang: 'vi' | 'en' = 'vi'): string {
  const i = lang === 'en' ? 1 : 0;
  const cols: { key: string; label: string }[] = [];
  for (const col of res.columns) {
    const unit = col.unit ? ` (${col.unit})` : '';
    cols.push({ key: col.key, label: `${col.label[i]}${col.grain ? ` [${col.grain}]` : ''}${unit}` });
    if (col.kind === 'measure' && res.rows.some((r) => `${col.key}__prev` in r)) {
      cols.push({ key: `${col.key}__prev`, label: `${col.label[i]} (${lang === 'en' ? 'previous' : 'kỳ trước'})` });
      cols.push({ key: `${col.key}__delta_pct`, label: `${col.label[i]} (% ${lang === 'en' ? 'change' : 'thay đổi'})` });
    }
  }
  const lines = [cols.map((x) => csvCell(x.label)).join(','), ...res.rows.map((r) => cols.map((x) => csvCell(r[x.key])).join(','))];
  return `﻿${lines.join('\r\n')}\r\n`;
}
