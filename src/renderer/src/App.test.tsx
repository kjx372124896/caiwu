// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchApi } from '../../shared/api'
import { App } from './App'

function stubWorkbench(): WorkbenchApi {
  const api = {
    settings: {
      getProfileRoot: vi.fn().mockResolvedValue('C:/root'),
      setProfileRoot: vi.fn().mockResolvedValue(undefined),
    },
    categories: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      rename: vi.fn(),
      updateProfilePrefix: vi.fn(),
      remove: vi.fn(),
    },
    categoryFields: {
      listByCategory: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
    relations: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    },
    accounts: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      rename: vi.fn(),
      updateFields: vi.fn(),
      setLinks: vi.fn(),
      refreshLoginStatus: vi.fn(),
      remove: vi.fn(),
      openEnv: vi.fn().mockResolvedValue(undefined),
    },
    collection: {
      items: vi.fn().mockResolvedValue([]),
      bindings: vi.fn().mockResolvedValue([]),
      saveBinding: vi.fn(),
      run: vi.fn(),
      getBatch: vi.fn(),
      listBatches: vi.fn().mockResolvedValue([]),
      retryRun: vi.fn(),
      cancelBatch: vi.fn(),
    },
    data: {
      datasets: vi.fn().mockResolvedValue([]),
      queryDataset: vi.fn(),
      listRawFiles: vi.fn().mockResolvedValue([]),
      revealRawFile: vi.fn().mockResolvedValue(undefined),
    },
    statistics: {
      items: vi.fn().mockResolvedValue([]),
      bindings: vi.fn().mockResolvedValue([]),
      saveBinding: vi.fn(),
      run: vi.fn(),
      latest: vi.fn(),
    },
    exceptions: {
      setDisposition: vi.fn().mockResolvedValue(undefined),
    },
  }
  window.workbench = api as unknown as WorkbenchApi
  return window.workbench
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (window as unknown as Record<string, unknown>).workbench
})

describe('App', () => {
  it('renders the sidebar with four nav buttons, the accounts page by default and the profile root', async () => {
    stubWorkbench()
    render(<App />)

    const nav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(nav).getByText('淘宝对账工作台')).toBeInTheDocument()

    const accountsButton = within(nav).getByRole('button', { name: '账号管理' })
    expect(accountsButton).toHaveAttribute('aria-current', 'page')
    expect(accountsButton).toHaveClass('active')
    expect(within(nav).getByRole('button', { name: '采集管理' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '数据管理' })).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: '财务统计' })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: '分类与关联' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '账号' })).toBeInTheDocument()
    expect(await screen.findByText('环境根目录：C:/root')).toBeInTheDocument()
  })

  it('switches the main area when clicking the other nav buttons', async () => {
    stubWorkbench()
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '分类与关联' })

    await user.click(screen.getByRole('button', { name: '采集管理' }))
    expect(await screen.findByText('暂无采集项')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '采集管理' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '一键采集' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '分类与关联' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '采集管理' })).toHaveAttribute('aria-current', 'page')

    await user.click(screen.getByRole('button', { name: '数据管理' }))
    expect(screen.getByRole('heading', { name: '数据管理' })).toBeInTheDocument()
    expect(await screen.findByText('暂无数据集')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '数据集' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: '财务统计' }))
    expect(screen.getByRole('heading', { name: '财务统计' })).toBeInTheDocument()
    expect(
      await screen.findByText('暂无统计结果，请先采集数据后运行统计'),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '账号管理' }))
    expect(await screen.findByRole('heading', { name: '分类与关联' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '账号管理' })).toHaveAttribute('aria-current', 'page')
  })
})
