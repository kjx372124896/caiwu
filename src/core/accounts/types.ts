export interface AccountFieldDef {
  key: string
  label: string
  required: boolean
}

export interface AccountTypeDef {
  type: string
  label: string
  profilePrefix: string
  fields: AccountFieldDef[]
}

export interface AccountTypeRegistry {
  list(): AccountTypeDef[]
  get(type: string): AccountTypeDef
  register(def: AccountTypeDef): void
  validateFields(type: string, fields: Record<string, string>): Record<string, string>
}

export class UnknownAccountTypeError extends Error {
  constructor(type: string) {
    super(`Unknown account type: ${type}`)
    this.name = 'UnknownAccountTypeError'
  }
}

export class AccountFieldsError extends Error {
  readonly missingKeys: string[]

  constructor(missingKeys: string[]) {
    super(`Missing required account fields: ${missingKeys.join(', ')}`)
    this.name = 'AccountFieldsError'
    this.missingKeys = missingKeys
  }
}
