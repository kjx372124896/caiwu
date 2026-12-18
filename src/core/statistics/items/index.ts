import type { StatItem } from '../types'
import { storeSalesExpenseItem } from './storeSalesExpense'

export const BUILTIN_STAT_ITEMS: StatItem<any>[] = [storeSalesExpenseItem]
