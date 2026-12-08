import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { App } from 'electron'

export function configureProfile(app: App) {
  const productionProfile = app.isPackaged ? app.getPath('userData') : join(app.getPath('appData'), 'FileIndex')
  const developmentProfile = join(app.getPath('appData'), 'FileIndex Dev')
  const profile = app.isPackaged ? productionProfile : developmentProfile
  const logs = join(profile, 'logs')
  mkdirSync(logs, { recursive: true })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.setAppLogsPath(logs)
  return {
    databasePath: join(profile, 'fileindex.sqlite3'),
    excludedDatabases: [join(productionProfile, 'fileindex.sqlite3'), join(developmentProfile, 'fileindex.sqlite3')],
  }
}
