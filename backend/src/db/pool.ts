import pg from 'pg';

// numeric -> string (giữ chính xác tiền tệ); date -> chuỗi 'YYYY-MM-DD' (không lệch múi giờ).
pg.types.setTypeParser(1082, (v: string) => v);

export type Db = pg.Pool;
export type DbClient = pg.PoolClient | pg.Pool;

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 20, idleTimeoutMillis: 30_000 });
}

/** Chạy fn trong 1 transaction; rollback nếu lỗi. */
export async function withTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
