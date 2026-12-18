import type { DatasetDef } from '../../data/datasets'
import type { CollectionItem } from '../types'
import { jstOrdersItem } from './jstOrders'
import { jstRefundsItem } from './jstRefunds'

export const BUILTIN_COLLECTION_ITEMS: CollectionItem[] = [jstOrdersItem, jstRefundsItem]
export const BUILTIN_DATASETS: DatasetDef[] = BUILTIN_COLLECTION_ITEMS.flatMap((item) => item.datasets)
