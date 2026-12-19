import type { StatContext, StatItem, StatResult, StoreAccount } from '../../core/statistics/types'
import type { PgDb } from '../db/pgDb'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export async function computeStatisticItem(
  db: PgDb,
  item: StatItem<any>,
  input: { period: string; params: unknown; stores: StoreAccount[] },
): Promise<StatResult> {
  const { period } = input
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    throw new Error(`无效的期间 period：${String(period)}`)
  }
  const parsed = item.paramsSchema.parse(input.params)
  const ctx: StatContext = {
    period,
    db: {
      queryRows: (sql, params) => db.queryRows(sql, params),
    },
    stores: input.stores,
    log: () => {},
  }
  return await item.run(ctx, parsed)
}
