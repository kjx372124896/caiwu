import type { CollectionItem } from '../types'
import { alibabaOrdersItem } from './alibabaOrders'
import { jstOrdersItem } from './jstOrders'

export { alibabaOrdersItem } from './alibabaOrders'
export { jstOrdersItem } from './jstOrders'

export const BUILTIN_COLLECTION_ITEMS: CollectionItem[] = [jstOrdersItem, alibabaOrdersItem]
