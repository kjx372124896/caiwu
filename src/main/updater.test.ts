import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '1.0.0' },
}))

vi.mock('electron-updater', () => {
  const mod = { autoUpdater: {} }
  return { default: mod, ...mod }
})

import { createUpdateService } from './updater'

class FakeUpdater {
  autoDownload = true
  autoInstallOnAppQuit = false
  listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  checkForUpdates = vi.fn(async (): Promise<unknown> => null)
  downloadUpdate = vi.fn(async (): Promise<unknown> => [])
  quitAndInstall = vi.fn(() => {})

  on(event: string, listener: (...args: unknown[]) => void): this {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args)
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('update service', () => {
  it('reports unsupported in unpackaged mode', async () => {
    const updater = new FakeUpdater()
    const service = createUpdateService({
      updater: updater as never,
      isPackaged: false,
      currentVersion: '1.0.0',
    })
    expect(service.getState()).toEqual({ status: 'unsupported', currentVersion: '1.0.0' })
    expect(await service.check()).toMatchObject({
      status: 'unsupported',
      error: expect.stringContaining('开发模式'),
    })
    expect(await service.download()).toMatchObject({ status: 'unsupported' })
    await expect(service.install()).rejects.toThrow('开发模式')
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('checks updates, reports availability and exposes release notes', async () => {
    const updater = new FakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', {
        version: '1.2.0',
        releaseName: 'v1.2.0',
        releaseNotes: [{ note: '修复导出问题' }, '优化更新提示'],
      })
      return null
    })
    const service = createUpdateService({
      updater: updater as never,
      isPackaged: true,
      currentVersion: '1.0.0',
    })
    expect(updater.autoDownload).toBe(false)
    expect(updater.autoInstallOnAppQuit).toBe(true)

    expect(await service.check()).toMatchObject({
      status: 'available',
      currentVersion: '1.0.0',
      latestVersion: '1.2.0',
      releaseName: 'v1.2.0',
      releaseNotes: '修复导出问题\n优化更新提示',
    })
  })

  it('marks not-available when no update is found', async () => {
    const updater = new FakeUpdater()
    updater.checkForUpdates.mockResolvedValue(null)
    const service = createUpdateService({
      updater: updater as never,
      isPackaged: true,
      currentVersion: '1.0.0',
    })
    expect(await service.check()).toEqual({ status: 'not-available', currentVersion: '1.0.0' })
  })

  it('records errors from check and download', async () => {
    const updater = new FakeUpdater()
    updater.checkForUpdates.mockRejectedValue(new Error('网络不可用'))
    const service = createUpdateService({
      updater: updater as never,
      isPackaged: true,
      currentVersion: '1.0.0',
    })
    expect(await service.check()).toMatchObject({ status: 'error', error: '网络不可用' })
    await expect(service.download()).rejects.toThrow('请先检查更新')
  })

  it('downloads with progress and installs the downloaded update', async () => {
    const updater = new FakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-available', { version: '1.2.0', releaseNotes: null })
      return null
    })
    updater.downloadUpdate.mockImplementation(async () => {
      updater.emit('download-progress', { percent: 42.6 })
      return ['installer.exe']
    })
    const service = createUpdateService({
      updater: updater as never,
      isPackaged: true,
      currentVersion: '1.0.0',
    })
    await service.check()
    expect(await service.download()).toMatchObject({
      status: 'downloading',
      progress: 43,
    })
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1)

    updater.emit('update-downloaded', { version: '1.2.0' })
    expect(service.getState()).toMatchObject({
      status: 'downloaded',
      latestVersion: '1.2.0',
      progress: 100,
    })
    await service.install()
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('surfaces updater error events', async () => {
    const updater = new FakeUpdater()
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('error', new Error('校验失败'))
      return null
    })
    const service = createUpdateService({
      updater: updater as never,
      isPackaged: true,
      currentVersion: '1.0.0',
    })
    expect(await service.check()).toMatchObject({ status: 'error', error: '校验失败' })
  })
})
