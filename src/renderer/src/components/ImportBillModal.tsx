import { useRef, useState, type ChangeEvent, type DragEvent, type JSX } from 'react'
import type { DatasetDef } from '../../../core/data/datasets'
import Modal from './Modal'

interface StagedFile {
  key: string
  file: File
  status: 'pending' | 'uploading' | 'success' | 'failed'
  message: string
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isCsvFile(file: File): boolean {
  return /\.csv$/i.test(file.name)
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer().then((buffer) => new Uint8Array(buffer))
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsArrayBuffer(file)
  })
}

export default function ImportBillModal(props: {
  dataset: DatasetDef
  onClose: () => void
  onImported: () => void
}): JSX.Element {
  const { dataset, onClose, onImported } = props
  const [files, setFiles] = useState<StagedFile[]>([])
  const [importing, setImporting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)

  const addFiles = (incoming: File[]): void => {
    if (incoming.length === 0) return
    const csvFiles = incoming.filter(isCsvFile)
    const skipped = incoming.filter((file) => !isCsvFile(file))
    setNotice(
      skipped.length > 0
        ? `仅支持 .csv 文件，已忽略：${skipped.map((file) => file.name).join('、')}`
        : null,
    )
    if (csvFiles.length === 0) return
    setFiles((prev) => {
      const seen = new Set(prev.map((item) => item.key))
      const next = [...prev]
      for (const file of csvFiles) {
        const key = `${file.name}:${file.size}:${file.lastModified}`
        if (seen.has(key)) continue
        seen.add(key)
        next.push({ key, file, status: 'pending', message: '等待导入' })
      }
      return next
    })
  }

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const list = event.target.files ? Array.from(event.target.files) : []
    addFiles(list)
    event.target.value = ''
  }

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    dragDepthRef.current += 1
    setDragging(true)
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragging(false)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setDragging(false)
    const list = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
    addFiles(list)
  }

  const removeFile = (key: string): void => {
    setFiles((prev) => prev.filter((item) => item.key !== key))
  }

  const pendingCount = files.filter((item) => item.status === 'pending').length

  const startImport = async (): Promise<void> => {
    if (importing) return
    const targets = files.filter((item) => item.status === 'pending')
    if (targets.length === 0) return
    setImporting(true)
    setNotice(null)
    for (const item of targets) {
      setFiles((prev) =>
        prev.map((entry) =>
          entry.key === item.key ? { ...entry, status: 'uploading', message: '导入中…' } : entry,
        ),
      )
      try {
        const bytes = await readFileBytes(item.file)
        const result = await window.workbench.data.importManualBill({
          datasetId: dataset.id,
          fileName: item.file.name,
          bytes,
        })
        if (result.failure !== null || result.parseStatus === 'failed') {
          const message = '导入失败：' + (result.failure ?? '解析失败')
          setFiles((prev) =>
            prev.map((entry) =>
              entry.key === item.key ? { ...entry, status: 'failed', message } : entry,
            ),
          )
        } else {
          const rowErrors =
            result.parseErrors.length > 0 ? `，${result.parseErrors.length} 条行级错误` : ''
          const message = `导入成功：${result.rawFile.period}，写入 ${result.rowCount} 行${rowErrors}`
          setFiles((prev) =>
            prev.map((entry) =>
              entry.key === item.key ? { ...entry, status: 'success', message } : entry,
            ),
          )
        }
      } catch (err) {
        const message = '导入失败：' + errorMessage(err)
        setFiles((prev) =>
          prev.map((entry) =>
            entry.key === item.key ? { ...entry, status: 'failed', message } : entry,
          ),
        )
      }
    }
    setImporting(false)
    onImported()
  }

  return (
    <Modal title={`导入${dataset.title}`} onClose={onClose} closeDisabled={importing}>
      <div className="import-modal">
        {dataset.description && <p className="import-modal-hint">{dataset.description}</p>}
        <div
          className={dragging ? 'import-dropzone dragging' : 'import-dropzone'}
          role="button"
          tabIndex={0}
          aria-label="拖入或选择账单文件"
          onClick={() => inputRef.current?.click()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              inputRef.current?.click()
            }
          }}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <p className="import-dropzone-title">
            将支付宝账务明细 CSV 文件拖到此处，或点击选择文件
          </p>
          <p className="import-dropzone-hint">支持同时拖入或选择多个 .csv 文件</p>
        </div>
        <input
          ref={inputRef}
          className="import-file-input"
          type="file"
          accept=".csv,text/csv"
          multiple
          aria-label="选择账单文件"
          onChange={handleInputChange}
        />
        {notice && (
          <p className="import-notice" role="status">
            {notice}
          </p>
        )}
        {files.length > 0 && (
          <ul className="import-file-list">
            {files.map((item) => (
              <li key={item.key} className={`import-file-item ${item.status}`}>
                <div className="import-file-info">
                  <span className="import-file-name" title={item.file.name}>
                    {item.file.name}
                  </span>
                  <span className="import-file-size">{formatSize(item.file.size)}</span>
                </div>
                <span className="import-file-status" role="status">
                  {item.message}
                </span>
                <button
                  type="button"
                  className="ghost-button"
                  disabled={item.status === 'uploading'}
                  aria-label={`移除 ${item.file.name}`}
                  onClick={() => removeFile(item.key)}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose} disabled={importing}>
            关闭
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={importing || pendingCount === 0}
            onClick={() => void startImport()}
          >
            {importing ? '导入中…' : '开始导入'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
