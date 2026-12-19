import type { CollectionItem } from '../types'
import { alibabaOrdersItem } from './alibabaOrders'
import { jstOrdersItem } from './jstOrders'
import { storeAccountBalanceItem } from './storeAccountBalance'
import { wpsPurchaseRegistrationItem } from './wpsPurchaseRegistration'

export { alibabaOrdersItem } from './alibabaOrders'
export { jstOrdersItem } from './jstOrders'
export { storeAccountBalanceItem } from './storeAccountBalance'
export { wpsPurchaseRegistrationItem } from './wpsPurchaseRegistration'

export const BUILTIN_COLLECTION_ITEMS: CollectionItem[] = [
  jstOrdersItem,
  alibabaOrdersItem,
  storeAccountBalanceItem,
  wpsPurchaseRegistrationItem,
]
