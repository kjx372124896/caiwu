// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LoginScreen from './LoginScreen'

const USER = { id: 'u1', username: 'admin', displayName: '管理员' }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('LoginScreen', () => {
  it('submits server address, username and password', async () => {
    const onLogin = vi.fn().mockResolvedValue(USER)
    const user = userEvent.setup()
    render(<LoginScreen initialServerUrl="http://srv" onLogin={onLogin} />)

    expect(screen.getByLabelText('服务端地址')).toHaveValue('http://srv')
    await user.type(screen.getByLabelText('用户名'), 'admin')
    await user.type(screen.getByLabelText('密码'), 'pw')
    await user.click(screen.getByRole('button', { name: '连接' }))

    expect(onLogin).toHaveBeenCalledWith({
      serverUrl: 'http://srv',
      username: 'admin',
      password: 'pw',
    })
  })

  it('shows errors, disables the button while pending and allows retry', async () => {
    let resolveLogin: (value: typeof USER) => void = () => {}
    const onLogin = vi
      .fn()
      .mockRejectedValueOnce(new Error('用户名或密码错误'))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLogin = resolve }))
    const user = userEvent.setup()
    render(<LoginScreen initialServerUrl="" onLogin={onLogin} />)

    await user.type(screen.getByLabelText('服务端地址'), 'http://srv')
    await user.type(screen.getByLabelText('用户名'), 'admin')
    await user.type(screen.getByLabelText('密码'), 'bad')
    await user.click(screen.getByRole('button', { name: '连接' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码错误')

    await user.clear(screen.getByLabelText('密码'))
    await user.type(screen.getByLabelText('密码'), 'pw')
    await user.click(screen.getByRole('button', { name: '连接' }))
    expect(screen.getByRole('button', { name: '连接中…' })).toBeDisabled()
    resolveLogin(USER)
    await vi.waitFor(() => expect(screen.getByRole('button', { name: '连接' })).toBeEnabled())
  })
})
