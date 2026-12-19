import { describe, expect, it } from 'vitest'
import {
  classifyAlibabaExportStatus,
  isLoginErrorMessage,
  parseAlibabaExportResponse,
  selectAlibabaExportRecord,
} from './alibabaOrdersPure'

describe('classifyAlibabaExportStatus', () => {
  it('classifies pending, ready and failed status texts', () => {
    expect(classifyAlibabaExportStatus('导出中')).toBe('pending')
    expect(classifyAlibabaExportStatus('导出成功')).toBe('ready')
    expect(classifyAlibabaExportStatus('已完成')).toBe('ready')
    expect(classifyAlibabaExportStatus('导出失败')).toBe('failed')
    expect(classifyAlibabaExportStatus('已取消')).toBe('failed')
    expect(classifyAlibabaExportStatus(null)).toBe('pending')
  })
})

describe('parseAlibabaExportResponse', () => {
  it('parses a successful mtop buyerExportOrder response into its creation timestamp', () => {
    expect(
      parseAlibabaExportResponse(
        JSON.stringify({
          api: 'mtop.1688.trading.dataline.service',
          data: { data: '1797659787740' },
          ret: ['SUCCESS::调用成功'],
        }),
      ),
    ).toEqual({ ok: true, createdAtMs: 1797659787740, error: '' })
  })

  it('returns the mtop failure message when ret is not SUCCESS', () => {
    const parsed = parseAlibabaExportResponse(
      JSON.stringify({
        api: 'mtop.1688.trading.dataline.service',
        data: {},
        ret: ['FAIL_BIZ::两次导出间隔需5分钟以上'],
      }),
    )
    expect(parsed.ok).toBe(false)
    expect(parsed.createdAtMs).toBeNull()
    expect(parsed.error).toContain('两次导出间隔需5分钟以上')
  })

  it('fails cleanly for invalid JSON or missing timestamp', () => {
    const invalid = parseAlibabaExportResponse('not json')
    expect(invalid.ok).toBe(false)
    expect(invalid.error).toContain('返回内容')
    const missing = parseAlibabaExportResponse(
      JSON.stringify({ data: { data: '' }, ret: ['SUCCESS::调用成功'] }),
    )
    expect(missing.ok).toBe(false)
    expect(missing.createdAtMs).toBeNull()
    expect(missing.error).toBeTruthy()
  })
})

describe('selectAlibabaExportRecord', () => {
  const rows = [
    { createdAt: '2026-12-19 13:54:34', status: '导出成功', href: 'old' },
    { createdAt: '2026-12-19 13:56:27', status: '导出中', href: '' },
  ]
  const expected = new Date(2026, 11, 19, 13, 56, 27, 740).getTime()

  it('picks the row whose application time is closest to the export timestamp within tolerance', () => {
    expect(selectAlibabaExportRecord(rows, expected)).toBe(rows[1])
    // The server record second may differ by one second from the response timestamp.
    expect(selectAlibabaExportRecord(rows, expected + 1075)).toBe(rows[1])
    expect(selectAlibabaExportRecord(rows, expected - 3000)).toBe(rows[1])
  })

  it('returns null when no row matches or is outside tolerance', () => {
    expect(selectAlibabaExportRecord(rows, new Date(2026, 11, 19, 14, 0, 0).getTime())).toBeNull()
    expect(selectAlibabaExportRecord(rows, expected, 100)).toBeNull()
    expect(selectAlibabaExportRecord(null, expected)).toBeNull()
  })
})

describe('isLoginErrorMessage', () => {
  it('recognises login/session failures and ignores unrelated errors', () => {
    expect(isLoginErrorMessage('SESSION_EXPIRED')).toBe(true)
    expect(isLoginErrorMessage('登录已失效，请重新登录')).toBe(true)
    expect(isLoginErrorMessage('网络错误')).toBe(false)
    expect(isLoginErrorMessage('')).toBe(false)
  })
})
