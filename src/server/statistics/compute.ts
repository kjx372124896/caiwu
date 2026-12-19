import type { StatContext, StatItem, StatResult, StoreAccount } from '../../core/statistics/types'
import type { PgDb } from '../db/pgDb'
import { isDatabaseError, ValidationError } from '../httpError'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function computeStatisticItem(
  db: PgDb,
  item: StatItem<any>,
  input: { period: string; params: unknown; stores: StoreAccount[] },
): Promise<StatResult> {
  const { period } = input
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    throw new ValidationError(`无效的期间 period：${String(period)}`)
  }
  let parsed: unknown
  try {
    parsed = item.paramsSchema.parse(input.params)
  } catch (err) {
    throw new ValidationError(`统计参数不合法：${errorMessage(err)}`)
  }
  const ctx: StatContext = {
    period,
    db: {
      queryRows: (sql, params) => db.queryRows(sql, params),
    },
    stores: input.stores,
    log: () => {},
  }
  try {
    return await item.run(ctx, parsed)
  } catch (err) {
    if (isDatabaseError(err)) throw err
    throw new ValidationError(errorMessage(err))
  }
}
