import type { ZodType } from 'zod'
import type { Db } from '../db/database'
import type { Store } from '../records/service'

export interface PeriodContext {
  period: string
  db: Db
  stores: Store[]
  log(msg: string): void
}

export interface Metric {
  storeId: string | null
  key: string
  label: string
  valueCents: number
  note?: string
}

export interface ExceptionInput {
  type: string
  storeId: string | null
  refKey: string
  amountCents: number | null
  message: string
}

export interface ItemResult {
  metrics: Metric[]
  details: Record<string, string | number | null>[]
  exceptions: ExceptionInput[]
  inputRawFileIds?: string[]
}

export interface ReconciliationItem<P = unknown> {
  id: string
  name: string
  paramsSchema: ZodType<P>
  run(ctx: PeriodContext, params: P): Promise<ItemResult> | ItemResult
}
