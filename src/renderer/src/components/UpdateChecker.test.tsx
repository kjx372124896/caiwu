// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../../shared/api'
import UpdateChecker from './UpdateChecker'

function stubUpdates() {
  const updates = {
    getState: vi.fn().mockResolvedValue({ status: 'idle', currentVersion: '1.0.0' }),
    check: vi.fn(),
    download: vi.fn(),
    install: vi.fn(),
  }
  window.workbench = { updates } as unknown as WorkbenchApi
  return updates
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('UpdateChecker', () => {
  it('shows current version and checks for updates', async () => {
    const updates = stubUpdates()
    updates.check.mockResolvedValue({
      status: 'available',
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
    })
    const user = userEvent.setup()
    render(<UpdateChecker />)

    expect(await screen.findByText('当前版本 v1.0.0')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '检查更新' }))
    expect(await screen.findByText('发现新版本 v1.2.0')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载更新' })).toBeInTheDocument()
  })

  it('downloads with progress and triggers restart install', async () => {
    const updates = stubUpdates()
    updates.getState
      .mockResolvedValueOnce({
        status: 'available',
        currentVersion: '1.0.0',
        latestVersion: '1.2.0',
      })
      .mockResolvedValue({
        status: 'downloaded',
        currentVersion: '1.0.0',
        latestVersion: '1.2.0',
        progress: 100,
      })
    updates.download.mockResolvedValue({
      status: 'downloading',
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      progress: 0,
    })
    updates.install.mockResolvedValue(undefined)
    const user = userEvent.setup()
    render(<UpdateChecker />)

    await user.click(await screen.findByRole('button', { name: '下载更新' }))
    expect(updates.download).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('button', { name: '重启并安装' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('新版本 v1.2.0 已下载')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: '重启并安装' }))
    expect(updates.install).toHaveBeenCalledTimes(1)
  })

  it('shows the latest-version message and unpackaged mode hint', async () => {
    const updates = stubUpdates()
    updates.getState.mockResolvedValue({ status: 'not-available', currentVersion: '1.0.0' })
    const { unmount } = render(<UpdateChecker />)
    expect(await screen.findByText('已是最新版本')).toBeInTheDocument()
    unmount()

    updates.getState.mockResolvedValue({ status: 'unsupported', currentVersion: '1.0.0' })
    render(<UpdateChecker />)
    expect(await screen.findByText('开发模式不检查更新')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '检查更新' })).not.toBeInTheDocument()
  })
})
