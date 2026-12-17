import { DIR_NAME_RE } from '../profiles/dirs'
import {
  AccountFieldsError,
  UnknownAccountTypeError,
  type AccountTypeDef,
  type AccountTypeRegistry,
} from './types'

export {
  AccountFieldsError,
  UnknownAccountTypeError,
  type AccountFieldDef,
  type AccountTypeDef,
  type AccountTypeRegistry,
} from './types'

const defaultFields = () => [{ key: 'remark', label: '备注', required: false }]

export const BUILTIN_ACCOUNT_TYPES: AccountTypeDef[] = [
  { type: 'jst', label: '聚水潭账号', profilePrefix: 'jst', fields: defaultFields() },
  { type: 'store', label: '店铺', profilePrefix: 'store', fields: defaultFields() },
  { type: 'procurement', label: '采购支付宝', profilePrefix: 'proc', fields: defaultFields() },
]

export function createAccountTypeRegistry(): AccountTypeRegistry {
  const types = new Map<string, AccountTypeDef>()

  for (const def of BUILTIN_ACCOUNT_TYPES) {
    types.set(def.type, def)
  }

  const get = (type: string): AccountTypeDef => {
    const def = types.get(type)
    if (!def) throw new UnknownAccountTypeError(type)
    return def
  }

  return {
    list() {
      return [...types.values()]
    },
    get,
    register(def) {
      if (!DIR_NAME_RE.test(def.type)) {
        throw new Error(`Invalid account type name: ${JSON.stringify(def.type)}`)
      }
      if (!DIR_NAME_RE.test(def.profilePrefix)) {
        throw new Error(`Invalid profile prefix: ${JSON.stringify(def.profilePrefix)}`)
      }
      if (types.has(def.type)) {
        throw new Error(`Account type already registered: ${def.type}`)
      }
      types.set(def.type, def)
    },
    validateFields(type, fields) {
      const def = get(type)
      const trimmed: Record<string, string> = {}
      for (const [key, value] of Object.entries(fields)) {
        trimmed[key] = value.trim()
      }
      const missing = def.fields
        .filter((f) => f.required && !trimmed[f.key])
        .map((f) => f.key)
      if (missing.length > 0) throw new AccountFieldsError(missing)
      return trimmed
    },
  }
}
