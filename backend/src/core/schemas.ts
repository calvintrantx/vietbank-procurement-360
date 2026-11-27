import { Type } from 'typebox';

export const Uuid = Type.String({ format: 'uuid' });
export const NullableUuid = Type.Union([Type.Null(), Uuid]);
export const DateStr = Type.String({ format: 'date' });
export const NullableDate = Type.Union([Type.Null(), DateStr]);
export const Money = Type.String({ pattern: '^[0-9]{1,18}(\\.[0-9]{1,2})?$', description: 'Decimal string, max 2 decimals' });
export const Qty = Type.String({ pattern: '^[0-9]{1,15}(\\.[0-9]{1,3})?$', description: 'Decimal string, max 3 decimals' });
export const Pct = Type.String({ pattern: '^(100(\\.0{1,3})?|[0-9]{1,2}(\\.[0-9]{1,3})?)$', description: 'Percentage 0-100' });
export const Currency = Type.String({ minLength: 3, maxLength: 3, pattern: '^[A-Z]{3}$' });
export const Version = Type.Integer({ minimum: 1 });
export const lit = <T extends string>(vals: readonly T[]) => Type.Union(vals.map((v) => Type.Literal(v)));
export const Paging = {
  page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
  page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 50 })),
};
