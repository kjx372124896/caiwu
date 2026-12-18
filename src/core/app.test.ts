import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkbenchApp, type WorkbenchApp } from './app'

describe('workbench app', () => {
  let base: string
  let dataDir: string
  let defaultRoot: string
  let apps: WorkbenchApp[]

  const openApp = (): WorkbenchApp => {
    const app = createWorkbenchApp({ dataDir, defaultProfileRoot: defaultRoot })
    apps.push(app)
    return app
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'wb-app-'))
    dataDir = join(base, 'data')
    defaultRoot = join(base, 'ego-default')
    apps = []
  })

  afterEach(() => {
    for (const app of apps) {
      try {
        app.close()
      } catch {
        // Already closed by the test itself.
      }
    }
    rmSync(base, { recursive: true, force: true })
  })

  it('creates dataDir, seeds profileRoot from defaultProfileRoot and persists setProfileRoot', () => {
    const app = openApp()
    expect(existsSync(dataDir)).toBe(true)
    expect(existsSync(join(dataDir, 'data.db'))).toBe(true)
    expect(app.dataDir()).toBe(dataDir)
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)

    const otherRoot = join(base, 'custom-ego')
    app.settings.setProfileRoot(`  ${otherRoot}  `)
    expect(app.settings.getProfileRoot()).toBe(resolve(otherRoot))
    expect(existsSync(resolve(otherRoot))).toBe(true)
    app.close()

    const reopened = openApp()
    expect(reopened.settings.getProfileRoot()).toBe(resolve(otherRoot))
  })

  it('rejects a blank profile root', () => {
    const app = openApp()
    expect(() => app.settings.setProfileRoot('   ')).toThrow()
    expect(app.settings.getProfileRoot()).toBe(defaultRoot)
  })
})
