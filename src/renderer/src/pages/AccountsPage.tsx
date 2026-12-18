import { Fragment, useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import type { Account, LoginStatus } from '../../../core/accounts/accounts'
import type {
  Cardinality,
  Category,
  CategoryField,
  CategoryRelation,
} from '../../../core/accounts/categories'

const LOGIN_STATUS_LABELS: Record<LoginStatus, string> = {
  pending_login: '待登录',
  ready: '已就绪',
  expired: '登录失效',
}

const CARDINALITY_LABELS: Record<Cardinality, string> = {
  one: '单值（one）',
  many: '多值（many）',
}

function loginStatusLabel(status: LoginStatus): string {
  return LOGIN_STATUS_LABELS[status] ?? status
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function FieldRow(props: {
  field: CategoryField
  onSaveLabel: (field: CategoryField, label: string) => void
  onRemove: (field: CategoryField) => void
}): JSX.Element {
  const { field, onSaveLabel, onRemove } = props
  const [label, setLabel] = useState(field.label)

  useEffect(() => {
    setLabel(field.label)
  }, [field.label])

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    onSaveLabel(field, label)
  }

  return (
    <li className="item-row">
      <span className="item-name">{field.label}</span>
      <code className="item-key">{field.key}</code>
      <form className="field-label-form" aria-label="修改字段标签" onSubmit={handleSubmit}>
        <label htmlFor={`field-label-${field.id}`}>标签</label>
        <input
          id={`field-label-${field.id}`}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button type="submit">保存</button>
      </form>
      <button type="button" className="link-button" onClick={() => onRemove(field)}>
        删除字段
      </button>
    </li>
  )
}

function RelationRow(props: {
  relation: CategoryRelation
  fromName: string
  toName: string
  onSave: (
    relation: CategoryRelation,
    input: { name: string; fromCardinality: Cardinality; toCardinality: Cardinality },
  ) => void
  onRemove: (relation: CategoryRelation) => void
}): JSX.Element {
  const { relation, fromName, toName, onSave, onRemove } = props
  const [name, setName] = useState(relation.name)
  const [fromCard, setFromCard] = useState<Cardinality>(relation.fromCardinality)
  const [toCard, setToCard] = useState<Cardinality>(relation.toCardinality)

  useEffect(() => {
    setName(relation.name)
    setFromCard(relation.fromCardinality)
    setToCard(relation.toCardinality)
  }, [relation.name, relation.fromCardinality, relation.toCardinality])

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    onSave(relation, { name, fromCardinality: fromCard, toCardinality: toCard })
  }

  return (
    <li className="item-row">
      <span className="item-name">{relation.name}</span>
      <span className="item-meta">
        {fromName} → {toName}（{CARDINALITY_LABELS[relation.fromCardinality]} /{' '}
        {CARDINALITY_LABELS[relation.toCardinality]}）
      </span>
      <form className="field-label-form" aria-label="修改关联" onSubmit={handleSubmit}>
        <label htmlFor={`relation-name-${relation.id}`}>名称</label>
        <input
          id={`relation-name-${relation.id}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label htmlFor={`relation-from-card-${relation.id}`}>我方基数</label>
        <select
          id={`relation-from-card-${relation.id}`}
          value={fromCard}
          onChange={(e) => setFromCard(e.target.value as Cardinality)}
        >
          <option value="one">单值（one）</option>
          <option value="many">多值（many）</option>
        </select>
        <label htmlFor={`relation-to-card-${relation.id}`}>对方基数</label>
        <select
          id={`relation-to-card-${relation.id}`}
          value={toCard}
          onChange={(e) => setToCard(e.target.value as Cardinality)}
        >
          <option value="one">单值（one）</option>
          <option value="many">多值（many）</option>
        </select>
        <button type="submit">保存</button>
      </form>
      <button type="button" className="link-button" onClick={() => onRemove(relation)}>
        删除关联
      </button>
    </li>
  )
}

export default function AccountsPage(): JSX.Element {
  const [categories, setCategories] = useState<Category[]>([])
  const [fieldsByCategory, setFieldsByCategory] = useState<Record<string, CategoryField[]>>({})
  const [relations, setRelations] = useState<CategoryRelation[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null)
  const [filterCategoryId, setFilterCategoryId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const [newCategoryName, setNewCategoryName] = useState('')
  const [newCategoryPrefix, setNewCategoryPrefix] = useState('')

  const [renameValue, setRenameValue] = useState('')
  const [prefixValue, setPrefixValue] = useState('')

  const [newFieldKey, setNewFieldKey] = useState('')
  const [newFieldLabel, setNewFieldLabel] = useState('')

  const [newRelationName, setNewRelationName] = useState('')
  const [newRelationToId, setNewRelationToId] = useState('')
  const [newRelationFromCard, setNewRelationFromCard] = useState<Cardinality>('one')
  const [newRelationToCard, setNewRelationToCard] = useState<Cardinality>('one')

  const [accCategoryId, setAccCategoryId] = useState('')
  const [accName, setAccName] = useState('')
  const [accFields, setAccFields] = useState<Record<string, string>>({})
  const [accLinks, setAccLinks] = useState<Record<string, string[]>>({})

  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editFields, setEditFields] = useState<Record<string, string>>({})
  const [editLinks, setEditLinks] = useState<Record<string, string[]>>({})

  const mountedRef = useRef(true)

  const fetchAll = async (): Promise<void> => {
    const cats = await window.workbench.categories.list()
    const [rels, accts, fieldLists] = await Promise.all([
      window.workbench.relations.list(),
      window.workbench.accounts.list(),
      Promise.all(cats.map((cat) => window.workbench.categoryFields.listByCategory(cat.id))),
    ])
    if (!mountedRef.current) return
    const fieldMap: Record<string, CategoryField[]> = {}
    cats.forEach((cat, index) => {
      fieldMap[cat.id] = fieldLists[index] ?? []
    })
    setCategories(cats)
    setRelations(rels)
    setAccounts(accts)
    setFieldsByCategory(fieldMap)
    setSelectedCategoryId((current) => {
      if (current && cats.some((cat) => cat.id === current)) return current
      return cats[0]?.id ?? null
    })
    setFilterCategoryId((current) =>
      current && cats.some((cat) => cat.id === current) ? current : '',
    )
  }

  const reloadAccounts = async (): Promise<void> => {
    const accts = await window.workbench.accounts.list()
    if (mountedRef.current) setAccounts(accts)
  }

  const runAction = async (action: () => Promise<void>): Promise<void> => {
    setError(null)
    try {
      await action()
    } catch (err) {
      if (mountedRef.current) setError(errorMessage(err))
    }
  }

  useEffect(() => {
    mountedRef.current = true
    const load = async (): Promise<void> => {
      setError(null)
      try {
        await fetchAll()
      } catch (err) {
        if (mountedRef.current) setError(errorMessage(err))
      }
    }
    void load()
    return () => {
      mountedRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const selected = categories.find((cat) => cat.id === selectedCategoryId)
    setRenameValue(selected?.name ?? '')
    setPrefixValue(selected?.profilePrefix ?? '')
  }, [selectedCategoryId, categories])

  useEffect(() => {
    setNewRelationName('')
    setNewRelationFromCard('one')
    setNewRelationToCard('one')
    setNewRelationToId((current) => {
      if (
        current &&
        current !== selectedCategoryId &&
        categories.some((cat) => cat.id === current)
      ) {
        return current
      }
      return categories.find((cat) => cat.id !== selectedCategoryId)?.id ?? ''
    })
  }, [selectedCategoryId, categories])

  const categoryName = (id: string): string =>
    categories.find((cat) => cat.id === id)?.name ?? id

  const selectedCategory = categories.find((cat) => cat.id === selectedCategoryId) ?? null
  const selectedFields = selectedCategory ? fieldsByCategory[selectedCategory.id] ?? [] : []
  const selectedRelations = selectedCategory
    ? relations.filter(
        (rel) =>
          rel.fromCategoryId === selectedCategory.id || rel.toCategoryId === selectedCategory.id,
      )
    : []
  const otherCategories = categories.filter((cat) => cat.id !== selectedCategoryId)
  const filteredAccounts = filterCategoryId
    ? accounts.filter((account) => account.categoryId === filterCategoryId)
    : accounts

  const accFieldsList = accCategoryId ? fieldsByCategory[accCategoryId] ?? [] : []
  const accRelations = accCategoryId
    ? relations.filter((rel) => rel.fromCategoryId === accCategoryId)
    : []

  const fieldSummary = (account: Account): string => {
    const defs = fieldsByCategory[account.categoryId] ?? []
    const labelByKey = new Map(defs.map((field) => [field.key, field.label]))
    const parts = Object.entries(account.fields).map(
      ([key, value]) => `${labelByKey.get(key) ?? key}：${value}`,
    )
    return parts.length > 0 ? parts.join('；') : '—'
  }

  const linkSummary = (account: Account): string => {
    const parts: string[] = []
    for (const [relationId, targetIds] of Object.entries(account.links)) {
      const rel = relations.find((item) => item.id === relationId)
      const names = targetIds.map(
        (id) => accounts.find((item) => item.id === id)?.name ?? id,
      )
      parts.push(`${rel?.name ?? relationId}：${names.join('、')}`)
    }
    return parts.length > 0 ? parts.join('；') : '—'
  }

  const handleCreateCategory = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const name = newCategoryName.trim()
    if (!name) return
    const prefix = newCategoryPrefix.trim()
    await runAction(async () => {
      await window.workbench.categories.create(prefix ? { name, profilePrefix: prefix } : { name })
      if (!mountedRef.current) return
      setNewCategoryName('')
      setNewCategoryPrefix('')
      await fetchAll()
    })
  }

  const handleRenameCategory = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!selectedCategory) return
    const name = renameValue.trim()
    if (!name) return
    const id = selectedCategory.id
    await runAction(async () => {
      await window.workbench.categories.rename(id, name)
      await fetchAll()
    })
  }

  const handleUpdatePrefix = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!selectedCategory) return
    const prefix = prefixValue.trim()
    if (!prefix) return
    const id = selectedCategory.id
    await runAction(async () => {
      await window.workbench.categories.updateProfilePrefix(id, prefix)
      await fetchAll()
    })
  }

  const handleRemoveCategory = async (): Promise<void> => {
    if (!selectedCategory) return
    if (!window.confirm(`确定删除分类「${selectedCategory.name}」吗？`)) return
    const id = selectedCategory.id
    await runAction(async () => {
      await window.workbench.categories.remove(id)
      await fetchAll()
    })
  }

  const handleCreateField = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!selectedCategory) return
    const key = newFieldKey.trim()
    const label = newFieldLabel.trim()
    if (!key || !label) return
    const categoryId = selectedCategory.id
    await runAction(async () => {
      await window.workbench.categoryFields.create(categoryId, { key, label })
      if (!mountedRef.current) return
      setNewFieldKey('')
      setNewFieldLabel('')
      await fetchAll()
    })
  }

  const handleRemoveField = async (field: CategoryField): Promise<void> => {
    if (!window.confirm(`确定删除字段「${field.label}」吗？`)) return
    await runAction(async () => {
      await window.workbench.categoryFields.remove(field.id)
      await fetchAll()
    })
  }

  const handleUpdateFieldLabel = async (field: CategoryField, rawLabel: string): Promise<void> => {
    const label = rawLabel.trim()
    if (!label) {
      setError('字段标签不能为空')
      return
    }
    await runAction(async () => {
      await window.workbench.categoryFields.update(field.id, { label })
      await fetchAll()
    })
  }

  const handleCreateRelation = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!selectedCategory) return
    const name = newRelationName.trim()
    if (!name || !newRelationToId) return
    const fromCategoryId = selectedCategory.id
    const payload = {
      name,
      fromCategoryId,
      toCategoryId: newRelationToId,
      fromCardinality: newRelationFromCard,
      toCardinality: newRelationToCard,
    }
    await runAction(async () => {
      await window.workbench.relations.create(payload)
      if (!mountedRef.current) return
      setNewRelationName('')
      await fetchAll()
    })
  }

  const handleUpdateRelation = async (
    relation: CategoryRelation,
    input: { name: string; fromCardinality: Cardinality; toCardinality: Cardinality },
  ): Promise<void> => {
    const name = input.name.trim()
    if (!name) {
      setError('关联名称不能为空')
      return
    }
    await runAction(async () => {
      await window.workbench.relations.update(relation.id, {
        name,
        fromCardinality: input.fromCardinality,
        toCardinality: input.toCardinality,
      })
      await fetchAll()
    })
  }

  const handleRemoveRelation = async (relation: CategoryRelation): Promise<void> => {
    if (!window.confirm(`确定删除关联「${relation.name}」吗？`)) return
    await runAction(async () => {
      await window.workbench.relations.remove(relation.id)
      await fetchAll()
    })
  }

  const handleOpenEnv = async (id: string): Promise<void> => {
    await runAction(async () => {
      await window.workbench.accounts.openEnv(id)
    })
  }

  const handleRefreshLoginStatus = async (id: string): Promise<void> => {
    await runAction(async () => {
      await window.workbench.accounts.refreshLoginStatus(id)
      await reloadAccounts()
    })
  }

  const handleRemoveAccount = async (account: Account): Promise<void> => {
    if (!window.confirm(`确定删除账号「${account.name}」吗？`)) return
    await runAction(async () => {
      await window.workbench.accounts.remove(account.id)
      if (!mountedRef.current) return
      setEditingAccountId((current) => (current === account.id ? null : current))
      await reloadAccounts()
    })
  }

  const startEditAccount = (account: Account): void => {
    const links: Record<string, string[]> = {}
    for (const rel of relations) {
      if (rel.fromCategoryId === account.categoryId) {
        links[rel.id] = [...(account.links[rel.id] ?? [])]
      }
    }
    setEditingAccountId(account.id)
    setEditName(account.name)
    setEditFields({ ...account.fields })
    setEditLinks(links)
  }

  const cancelEditAccount = (): void => {
    setEditingAccountId(null)
  }

  const toggleEditLinkTarget = (relationId: string, targetId: string, checked: boolean): void => {
    setEditLinks((current) => {
      const existing = current[relationId] ?? []
      const next = checked
        ? existing.includes(targetId)
          ? existing
          : [...existing, targetId]
        : existing.filter((id) => id !== targetId)
      return { ...current, [relationId]: next }
    })
  }

  const handleSaveAccountEdit = async (
    event: FormEvent<HTMLFormElement>,
    account: Account,
  ): Promise<void> => {
    event.preventDefault()
    const name = editName.trim()
    if (!name) return
    const fields: Record<string, string> = {}
    for (const field of fieldsByCategory[account.categoryId] ?? []) {
      const value = (editFields[field.key] ?? '').trim()
      if (value !== '') fields[field.key] = value
    }
    const editRelations = relations.filter((rel) => rel.fromCategoryId === account.categoryId)
    const linksByRelation: Record<string, string[]> = {}
    for (const rel of editRelations) {
      if (rel.fromCardinality === 'one') {
        const target = editLinks[rel.id]?.[0]
        linksByRelation[rel.id] = target ? [target] : []
      } else {
        linksByRelation[rel.id] = [...(editLinks[rel.id] ?? [])]
      }
    }
    await runAction(async () => {
      if (name !== account.name) {
        await window.workbench.accounts.rename(account.id, name)
      }
      await window.workbench.accounts.updateFields(account.id, fields)
      for (const rel of editRelations) {
        await window.workbench.accounts.setLinks(account.id, rel.id, linksByRelation[rel.id])
      }
      if (!mountedRef.current) return
      setEditingAccountId(null)
      await reloadAccounts()
    })
  }

  const handleCreateAccount = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const categoryId = accCategoryId
    const name = accName.trim()
    if (!categoryId || !name) return
    const fields: Record<string, string> = {}
    for (const field of fieldsByCategory[categoryId] ?? []) {
      const value = (accFields[field.key] ?? '').trim()
      if (value !== '') fields[field.key] = value
    }
    const links: Record<string, string[]> = {}
    for (const rel of relations.filter((item) => item.fromCategoryId === categoryId)) {
      if (rel.fromCardinality === 'one') {
        const target = accLinks[rel.id]?.[0]
        if (target) links[rel.id] = [target]
      } else {
        const targets = accLinks[rel.id] ?? []
        if (targets.length > 0) links[rel.id] = [...targets]
      }
    }
    await runAction(async () => {
      await window.workbench.accounts.create({ categoryId, name, fields, links })
      if (!mountedRef.current) return
      setAccName('')
      setAccFields({})
      setAccLinks({})
      await reloadAccounts()
    })
  }

  const toggleLinkTarget = (relationId: string, targetId: string, checked: boolean): void => {
    setAccLinks((current) => {
      const existing = current[relationId] ?? []
      const next = checked
        ? existing.includes(targetId)
          ? existing
          : [...existing, targetId]
        : existing.filter((id) => id !== targetId)
      return { ...current, [relationId]: next }
    })
  }

  return (
    <section className="accounts-page">
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        <h2>分类与关联</h2>
        <div className="category-layout">
          <div className="category-list-pane">
            <h3>分类</h3>
            <ul className="category-list">
              {categories.map((cat) => (
                <li key={cat.id} className="category-list-item">
                  <button
                    type="button"
                    className={
                      cat.id === selectedCategoryId ? 'category-item active' : 'category-item'
                    }
                    aria-pressed={cat.id === selectedCategoryId}
                    onClick={() => setSelectedCategoryId(cat.id)}
                  >
                    {cat.name}
                  </button>
                  <span className="badge">{cat.profilePrefix}</span>
                </li>
              ))}
            </ul>
            {categories.length === 0 && <p className="empty-hint">暂无分类</p>}

            <form className="inline-form" aria-label="新增分类" onSubmit={(e) => void handleCreateCategory(e)}>
              <h3>新增分类</h3>
              <div className="form-row">
                <label htmlFor="new-category-name">名称</label>
                <input
                  id="new-category-name"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                />
              </div>
              <div className="form-row">
                <label htmlFor="new-category-prefix">前缀</label>
                <input
                  id="new-category-prefix"
                  value={newCategoryPrefix}
                  onChange={(e) => setNewCategoryPrefix(e.target.value)}
                  placeholder="可选，默认 acct"
                />
              </div>
              <button type="submit">新增分类</button>
            </form>
          </div>

          <div className="category-editor-pane">
            {selectedCategory ? (
              <>
                <h3>编辑分类：{selectedCategory.name}</h3>

                <form
                  className="inline-form"
                  aria-label="修改分类名称"
                  onSubmit={(e) => void handleRenameCategory(e)}
                >
                  <div className="form-row">
                    <label htmlFor="rename-category">分类名称</label>
                    <input
                      id="rename-category"
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                    />
                  </div>
                  <button type="submit">保存名称</button>
                </form>

                <form
                  className="inline-form"
                  aria-label="更新前缀"
                  onSubmit={(e) => void handleUpdatePrefix(e)}
                >
                  <div className="form-row">
                    <label htmlFor="update-category-prefix">环境目录前缀</label>
                    <input
                      id="update-category-prefix"
                      value={prefixValue}
                      onChange={(e) => setPrefixValue(e.target.value)}
                    />
                  </div>
                  <button type="submit">更新前缀</button>
                </form>

                <div className="editor-block">
                  <h4>字段</h4>
                  <ul className="item-list">
                    {selectedFields.map((field) => (
                      <FieldRow
                        key={field.id}
                        field={field}
                        onSaveLabel={(target, label) => void handleUpdateFieldLabel(target, label)}
                        onRemove={(target) => void handleRemoveField(target)}
                      />
                    ))}
                  </ul>
                  {selectedFields.length === 0 && <p className="empty-hint">暂无字段</p>}

                  <form
                    className="inline-form"
                    aria-label="新增字段"
                    onSubmit={(e) => void handleCreateField(e)}
                  >
                    <div className="form-row">
                      <label htmlFor="new-field-key">key</label>
                      <input
                        id="new-field-key"
                        value={newFieldKey}
                        onChange={(e) => setNewFieldKey(e.target.value)}
                      />
                    </div>
                    <div className="form-row">
                      <label htmlFor="new-field-label">标签</label>
                      <input
                        id="new-field-label"
                        value={newFieldLabel}
                        onChange={(e) => setNewFieldLabel(e.target.value)}
                      />
                    </div>
                    <button type="submit">新增字段</button>
                  </form>
                </div>

                <div className="editor-block">
                  <h4>关联</h4>
                  <ul className="item-list">
                    {selectedRelations.map((rel) => (
                      <RelationRow
                        key={rel.id}
                        relation={rel}
                        fromName={categoryName(rel.fromCategoryId)}
                        toName={categoryName(rel.toCategoryId)}
                        onSave={(target, input) => void handleUpdateRelation(target, input)}
                        onRemove={(target) => void handleRemoveRelation(target)}
                      />
                    ))}
                  </ul>
                  {selectedRelations.length === 0 && <p className="empty-hint">暂无关联</p>}

                  <form
                    className="inline-form"
                    aria-label="新建关联"
                    onSubmit={(e) => void handleCreateRelation(e)}
                  >
                    <div className="form-row">
                      <label htmlFor="new-relation-name">名称</label>
                      <input
                        id="new-relation-name"
                        value={newRelationName}
                        onChange={(e) => setNewRelationName(e.target.value)}
                      />
                    </div>
                    <div className="form-row">
                      <label htmlFor="new-relation-to">对方分类</label>
                      <select
                        id="new-relation-to"
                        value={newRelationToId}
                        onChange={(e) => setNewRelationToId(e.target.value)}
                      >
                        {otherCategories.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="form-row">
                      <label htmlFor="new-relation-from-card">我方基数</label>
                      <select
                        id="new-relation-from-card"
                        value={newRelationFromCard}
                        onChange={(e) => setNewRelationFromCard(e.target.value as Cardinality)}
                      >
                        <option value="one">单值（one）</option>
                        <option value="many">多值（many）</option>
                      </select>
                    </div>
                    <div className="form-row">
                      <label htmlFor="new-relation-to-card">对方基数</label>
                      <select
                        id="new-relation-to-card"
                        value={newRelationToCard}
                        onChange={(e) => setNewRelationToCard(e.target.value as Cardinality)}
                      >
                        <option value="one">单值（one）</option>
                        <option value="many">多值（many）</option>
                      </select>
                    </div>
                    <button type="submit">新建关联</button>
                  </form>
                </div>

                <button
                  type="button"
                  className="danger-button"
                  onClick={() => void handleRemoveCategory()}
                >
                  删除分类
                </button>
              </>
            ) : (
              <p className="empty-hint">请选择或新增分类</p>
            )}
          </div>
        </div>
      </section>

      <section className="card">
        <h2>账号</h2>

        <div className="toolbar">
          <label htmlFor="account-filter">分类筛选</label>
          <select
            id="account-filter"
            value={filterCategoryId}
            onChange={(e) => setFilterCategoryId(e.target.value)}
          >
            <option value="">全部</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>

        <table className="data-table accounts-table">
          <thead>
            <tr>
              <th>名称</th>
              <th>分类</th>
              <th>字段值摘要</th>
              <th>关联摘要</th>
              <th>登录状态</th>
              <th>环境目录名</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filteredAccounts.map((account) => (
              <Fragment key={account.id}>
                <tr>
                  <td>{account.name}</td>
                  <td>{categoryName(account.categoryId)}</td>
                  <td>{fieldSummary(account)}</td>
                  <td>{linkSummary(account)}</td>
                  <td>
                    <span className={`badge status-${account.loginStatus}`}>
                      {loginStatusLabel(account.loginStatus)}
                    </span>
                  </td>
                  <td>
                    <code>{account.profileDirName}</code>
                  </td>
                  <td className="row-actions">
                    <button type="button" onClick={() => startEditAccount(account)}>
                      编辑
                    </button>
                    <button type="button" onClick={() => void handleOpenEnv(account.id)}>
                      打开环境
                    </button>
                    <button type="button" onClick={() => void handleRefreshLoginStatus(account.id)}>
                      刷新登录状态
                    </button>
                    <button type="button" onClick={() => void handleRemoveAccount(account)}>
                      删除
                    </button>
                  </td>
                </tr>
                {editingAccountId === account.id && (
                  <tr className="account-edit-row">
                    <td colSpan={7}>
                      <form
                        className="inline-form wrap"
                        aria-label="编辑账号"
                        onSubmit={(e) => void handleSaveAccountEdit(e, account)}
                      >
                        <h4>编辑账号：{account.name}</h4>
                        <div className="form-row">
                          <label htmlFor={`edit-account-name-${account.id}`}>名称</label>
                          <input
                            id={`edit-account-name-${account.id}`}
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                          />
                        </div>
                        {(fieldsByCategory[account.categoryId] ?? []).map((field) => (
                          <div className="form-row" key={field.id}>
                            <label htmlFor={`edit-account-field-${field.id}`}>{field.label}</label>
                            <input
                              id={`edit-account-field-${field.id}`}
                              value={editFields[field.key] ?? ''}
                              onChange={(e) =>
                                setEditFields((current) => ({
                                  ...current,
                                  [field.key]: e.target.value,
                                }))
                              }
                            />
                          </div>
                        ))}
                        {relations
                          .filter((rel) => rel.fromCategoryId === account.categoryId)
                          .map((rel) => {
                            const targets = accounts.filter(
                              (candidate) => candidate.categoryId === rel.toCategoryId,
                            )
                            if (rel.fromCardinality === 'one') {
                              return (
                                <div className="form-row" key={rel.id}>
                                  <label htmlFor={`edit-account-link-${rel.id}`}>
                                    {rel.name}
                                  </label>
                                  <select
                                    id={`edit-account-link-${rel.id}`}
                                    value={editLinks[rel.id]?.[0] ?? ''}
                                    onChange={(e) =>
                                      setEditLinks((current) => ({
                                        ...current,
                                        [rel.id]: e.target.value ? [e.target.value] : [],
                                      }))
                                    }
                                  >
                                    <option value="">不关联</option>
                                    {targets.map((target) => (
                                      <option key={target.id} value={target.id}>
                                        {target.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )
                            }
                            return (
                              <fieldset className="link-group" key={rel.id}>
                                <legend>{rel.name}</legend>
                                {targets.map((target) => (
                                  <label className="checkbox-label" key={target.id}>
                                    <input
                                      type="checkbox"
                                      checked={(editLinks[rel.id] ?? []).includes(target.id)}
                                      onChange={(e) =>
                                        toggleEditLinkTarget(rel.id, target.id, e.target.checked)
                                      }
                                    />
                                    {target.name}
                                  </label>
                                ))}
                                {targets.length === 0 && (
                                  <span className="empty-hint">暂无可选账号</span>
                                )}
                              </fieldset>
                            )
                          })}
                        <div className="inline-actions">
                          <button type="submit">保存</button>
                          <button type="button" onClick={cancelEditAccount}>
                            取消
                          </button>
                        </div>
                      </form>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {filteredAccounts.length === 0 && <p className="empty-hint">暂无账号</p>}

        <form
          className="inline-form wrap"
          aria-label="新增账号"
          onSubmit={(e) => void handleCreateAccount(e)}
        >
          <h3>新增账号</h3>
          <div className="form-row">
            <label htmlFor="new-account-category">分类</label>
            <select
              id="new-account-category"
              value={accCategoryId}
              onChange={(e) => {
                setAccCategoryId(e.target.value)
                setAccFields({})
                setAccLinks({})
              }}
            >
              <option value="">请选择分类</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          {accFieldsList.map((field) => (
            <div className="form-row" key={field.id}>
              <label htmlFor={`acc-field-${field.id}`}>{field.label}</label>
              <input
                id={`acc-field-${field.id}`}
                value={accFields[field.key] ?? ''}
                onChange={(e) =>
                  setAccFields((current) => ({ ...current, [field.key]: e.target.value }))
                }
              />
            </div>
          ))}

          <div className="form-row">
            <label htmlFor="new-account-name">名称</label>
            <input
              id="new-account-name"
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
            />
          </div>

          {accRelations.map((rel) => {
            const targets = accounts.filter((account) => account.categoryId === rel.toCategoryId)
            if (rel.fromCardinality === 'one') {
              return (
                <div className="form-row" key={rel.id}>
                  <label htmlFor={`acc-link-${rel.id}`}>{rel.name}</label>
                  <select
                    id={`acc-link-${rel.id}`}
                    value={accLinks[rel.id]?.[0] ?? ''}
                    onChange={(e) =>
                      setAccLinks((current) => ({
                        ...current,
                        [rel.id]: e.target.value ? [e.target.value] : [],
                      }))
                    }
                  >
                    <option value="">不关联</option>
                    {targets.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                  </select>
                </div>
              )
            }
            return (
              <fieldset className="link-group" key={rel.id}>
                <legend>{rel.name}</legend>
                {targets.map((account) => (
                  <label className="checkbox-label" key={account.id}>
                    <input
                      type="checkbox"
                      checked={(accLinks[rel.id] ?? []).includes(account.id)}
                      onChange={(e) => toggleLinkTarget(rel.id, account.id, e.target.checked)}
                    />
                    {account.name}
                  </label>
                ))}
                {targets.length === 0 && <span className="empty-hint">暂无可选账号</span>}
              </fieldset>
            )
          })}

          <button type="submit">新增账号</button>
        </form>
      </section>
    </section>
  )
}
