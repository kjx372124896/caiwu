import type { Db } from '../db/database'
import type { StatContext, StatItem, StatResult, StoreAccount } from './types'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function computeStatisticItem(
  db: Db,
  item: StatItem<any>,
  input: { period: string; params: unknown; stores: StoreAccount[] },
): Promise<StatResult> {
  const { period } = input
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    throw new Error(`无效的期间 period：${String(period)}`)
  }
  let parsed: unknown
  try {
    parsed = item.paramsSchema.parse(input.params)
  } catch (err) {
    throw new Error(`统计参数不合法：${errorMessage(err)}`)
  }
  const ctx: StatContext = {
    period,
    db: {
      queryRows: async <R,>(sql: string, params?: unknown[]) =>
        db.prepare(sql).all(...((params ?? []) as never[])) as R[],
    },
    stores: input.stores,
    log: () => {},
  }
  try {
    return await item.run(ctx, parsed)
  } catch (err) {
    throw new Error(errorMessage(err))
  }
}
