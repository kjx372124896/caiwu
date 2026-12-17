// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AccountsPage from './AccountsPage'

const accounts = [{ id: 'a1', type: 'jst', name: '聚水潭一号', fields: {}, profileDir: 'jst-acct-a1a2a3', profileId: null, loginStatus: 'pending_login', lastUsedAt: null, archivedAt: null, createdAt: '2026-12-17T00:00:00.000Z' }]
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('lists accounts and creates a new one', async () => {
  const create = vi.fn().mockResolvedValue({ ...accounts[0], id: 'a2', type: 'store', name: '新店铺', profileDir: 'store-xin-a2a2a2' })
  const list = vi.fn().mockResolvedValueOnce(accounts).mockResolvedValueOnce([...accounts, { ...accounts[0], id: 'a2', type: 'store', name: '新店铺', profileDir: 'store-xin-a2a2a2' }])
  ;(window as any).workbench = {
    accountTypes: { list: vi.fn().mockResolvedValue([{ type: 'jst', label: '聚水潭账号', profilePrefix: 'jst', fields: [] }, { type: 'store', label: '店铺', profilePrefix: 'store', fields: [] }]) },
    accounts: { list, create, openEnv: vi.fn(), rename: vi.fn(), archive: vi.fn(), remove: vi.fn() },
    settings: { getProfileRoot: vi.fn().mockResolvedValue('D:/EGO'), setProfileRoot: vi.fn() },
  }
  render(<AccountsPage />)
  expect(await screen.findByText('聚水潭一号')).toBeInTheDocument()
  expect(screen.getByText('待登录')).toBeInTheDocument()
  expect(screen.getByText('D:/EGO')).toBeInTheDocument()
  await userEvent.selectOptions(screen.getByLabelText('账号类型'), 'store')
  await userEvent.type(screen.getByLabelText('名称'), '新店铺')
  await userEvent.click(screen.getByRole('button', { name: '新增' }))
  await waitFor(() => expect(create).toHaveBeenCalledWith({ type: 'store', name: '新店铺', fields: {} }))
  expect(await screen.findByText('新店铺')).toBeInTheDocument()
})

it('shows the error banner when opening an environment fails', async () => {
  const openEnv = vi.fn().mockRejectedValue(new Error('无法打开环境目录'))
  ;(window as any).workbench = {
    accountTypes: { list: vi.fn().mockResolvedValue([{ type: 'jst', label: '聚水潭账号', profilePrefix: 'jst', fields: [] }]) },
    accounts: { list: vi.fn().mockResolvedValue(accounts), create: vi.fn(), openEnv, rename: vi.fn(), archive: vi.fn(), remove: vi.fn() },
    settings: { getProfileRoot: vi.fn().mockResolvedValue('D:/EGO'), setProfileRoot: vi.fn() },
  }
  render(<AccountsPage />)
  expect(await screen.findByText('聚水潭一号')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '打开环境' }))
  expect(await screen.findByText('无法打开环境目录')).toBeInTheDocument()
  expect(openEnv).toHaveBeenCalledWith('a1')
})
