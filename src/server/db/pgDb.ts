import { Client, Pool, type PoolClient } from 'pg'

export function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"'
}

export interface PgQueryResult<R> {
  rows: R[]
  rowCount: number | null
}

export interface PgDb {
  query<R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<PgQueryResult<R>>
  queryRows<R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<R[]>
  withTransaction<T>(fn: (tx: PgDb) => Promise<T>): Promise<T>
}

type Queryable = {
  query<R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>
}

function createClientDb(client: PoolClient): PgDb {
  const query: PgDb['query'] = async <R,>(sql: string, params?: unknown[]) => {
    const res = await client.query(sql, params as unknown[])
    return { rows: res.rows as R[], rowCount: res.rowCount ?? null }
  }
  return {
    query,
    queryRows: async <R,>(sql: string, params?: unknown[]) => (await query<R>(sql, params)).rows,
    withTransaction: async () => {
      throw new Error('不支持嵌套事务')
    },
  }
}

export function createPgPool(connectionString: string, schema = '工作台'): Pool {
  return new Pool({ connectionString, max: 10, options: `-c search_path=${schema}` })
}

export function createPgDb(pool: Pool): PgDb {
  const query: PgDb['query'] = async <R,>(sql: string, params?: unknown[]) => {
    const res = await pool.query(sql, params as unknown[])
    return { rows: res.rows as R[], rowCount: res.rowCount ?? null }
  }
  return {
    query,
    queryRows: async <R,>(sql: string, params?: unknown[]) => (await query<R>(sql, params)).rows,
    withTransaction: async <T>(fn: (tx: PgDb) => Promise<T>): Promise<T> => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await fn(createClientDb(client))
        await client.query('COMMIT')
        return result
      } catch (err) {
        try {
          await client.query('ROLLBACK')
        } catch {
          // Keep the original error.
        }
        throw err
      } finally {
        client.release()
      }
    },
  }
}

/** Ensures the target schema exists before a pool connects with search_path. */
export async function ensureSchema(connectionString: string, schema: string): Promise<void> {
  const client = new Client({ connectionString })
  await client.connect()
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`)
  } finally {
    await client.end()
  }
}

export type { Queryable }
