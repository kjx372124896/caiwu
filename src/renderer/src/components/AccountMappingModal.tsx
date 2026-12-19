import { useEffect, useState, type FormEvent, type JSX } from 'react'
import type { DatasetDef } from '../../../core/data/datasets'
import type { BillAccountMapping } from '../../../core/imports/accountMappings'
import Modal from './Modal'
import { formatDateTime } from '../utils'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export default function AccountMappingModal(props: {
  dataset: DatasetDef
  onClose: () => void
  onChanged: () => void
}): JSX.Element {
  const { dataset, onClose, onChanged } = props
  const [mappings, setMappings] = useState<BillAccountMapping[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [accountId, setAccountId] = useState('')
  const [accountName, setAccountName] = useState('')
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    window.workbench.data
      .listBillAccountMappings(dataset.id)
      .then((list) => {
        if (!cancelled) setMappings(list)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [dataset.id])

  const resetForm = (): void => {
    setAccountId('')
    setAccountName('')
    setEditingAccountId(null)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (saving) return
    const trimmedId = accountId.trim()
    const trimmedName = accountName.trim()
    if (!editingAccountId && !trimmedId) {
      setError('请输入支付宝账号')
      return
    }
    if (!trimmedName) {
      setError('请输入账号名称')
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      await window.workbench.data.saveBillAccountMapping({
        datasetId: dataset.id,
        accountId: editingAccountId ?? trimmedId,
        accountName: trimmedName,
      })
      const next = await window.workbench.data.listBillAccountMappings(dataset.id)
      setMappings(next)
      resetForm()
      setNotice('账号映射已保存')
      onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const startEdit = (mapping: BillAccountMapping): void => {
    setEditingAccountId(mapping.accountId)
    setAccountId(mapping.accountId)
    setAccountName(mapping.accountName)
    setError(null)
    setNotice(null)
  }

  const handleRemove = async (mapping: BillAccountMapping): Promise<void> => {
    if (saving) return
    if (!window.confirm(`确定删除支付宝账号「${mapping.accountId}」的映射吗？`)) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      await window.workbench.data.removeBillAccountMapping({
        datasetId: dataset.id,
        accountId: mapping.accountId,
      })
      const next = await window.workbench.data.listBillAccountMappings(dataset.id)
      setMappings(next)
      if (editingAccountId === mapping.accountId) resetForm()
      setNotice('账号映射已删除')
      onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={`账号映射 - ${dataset.title}`} onClose={onClose} closeDisabled={saving}>
      <div className="account-mapping-modal">
        <p className="import-modal-hint">
          仅对「{dataset.title}」生效。导入账单前请先配置账单中的支付宝账号映射，未配置的账号会被拒绝导入。
        </p>
        <form className="account-mapping-form" onSubmit={handleSubmit}>
          <div className="form-row">
            <label htmlFor="account-mapping-id">支付宝账号</label>
            <input
              id="account-mapping-id"
              type="text"
              value={accountId}
              disabled={editingAccountId !== null || saving}
              placeholder="账单文件 #账号 中的号码"
              onChange={(event) => setAccountId(event.target.value)}
            />
          </div>
          <div className="form-row">
            <label htmlFor="account-mapping-name">账号名称</label>
            <input
              id="account-mapping-name"
              type="text"
              value={accountName}
              disabled={saving}
              placeholder="店铺名称或采购号名称"
              onChange={(event) => setAccountName(event.target.value)}
            />
          </div>
          <div className="account-mapping-form-actions">
            <button type="submit" className="primary-button" disabled={saving}>
              {saving ? '保存中…' : editingAccountId ? '保存修改' : '添加映射'}
            </button>
            {editingAccountId && (
              <button
                type="button"
                className="ghost-button"
                disabled={saving}
                onClick={resetForm}
              >
                取消修改
              </button>
            )}
          </div>
        </form>
        {error && (
          <p className="account-mapping-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="account-mapping-notice" role="status">
            {notice}
          </p>
        )}
        {loading ? (
          <p className="empty-hint">加载中…</p>
        ) : mappings.length === 0 ? (
          <p className="empty-hint">暂无账号映射</p>
        ) : (
          <ul className="account-mapping-list">
            {mappings.map((mapping) => (
              <li key={mapping.accountId} className="account-mapping-item">
                <div className="account-mapping-info">
                  <span className="account-mapping-id">{mapping.accountId}</span>
                  <span className="account-mapping-name">{mapping.accountName}</span>
                  <span className="account-mapping-time">{formatDateTime(mapping.updatedAt)}</span>
                </div>
                <div className="account-mapping-item-actions">
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={saving}
                    onClick={() => startEdit(mapping)}
                  >
                    修改
                  </button>
                  <button
                    type="button"
                    className="ghost-button danger-action"
                    disabled={saving}
                    onClick={() => void handleRemove(mapping)}
                  >
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose} disabled={saving}>
            关闭
          </button>
        </div>
      </div>
    </Modal>
  )
}
