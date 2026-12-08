const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout } = require('node:timers/promises')
const { promisify } = require('node:util')
const { app, dialog } = require('electron')

const deadline = global.setTimeout(() => {
  console.error('Packaged FileIndex did not finish its verification in time.')
  app.exit(1)
}, 45_000)

const peerIndex = process.argv.indexOf('--development-peer')
const isPeer = peerIndex >= 0
const temp = isPeer ? process.argv[peerIndex + 1] : mkdtempSync(join(tmpdir(), 'fileindex-packaged-'))
const profile = join(temp, 'FileIndex')
const devProfile = join(temp, 'FileIndex Dev')
const root = join(temp, 'documents')
const largeSize = 2 * 1024 ** 3
if (!isPeer) {
  Object.defineProperty(app, 'isPackaged', { value: true })
  mkdirSync(profile)
  mkdirSync(root)
  writeFileSync(join(root, 'sample.txt'), 'abc')
  writeFileSync(join(root, 'renamed.bin'), 'abc')
  const large = join(root, 'large.bin')
  writeFileSync(large, '')
  truncateSync(large, largeSize)
}
app.setPath('appData', temp)
app.setPath('userData', profile)

// Exercise the renderer's add action without asking a human to operate the native picker.
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })

async function waitFor(win, expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await win.webContents.executeJavaScript(expression)
    if (result) return result
    await setTimeout(60)
  }
  const content = await win.webContents.executeJavaScript('document.body.innerText')
  throw new Error(`Interface did not reach the expected state: ${expression}\n${content}`)
}

async function check(win) {
  const exec = script => win.webContents.executeJavaScript(script)
  const checkProfile = async (dataPath, theme) => {
    assert.equal(app.getPath('userData'), dataPath)
    assert.equal(app.getPath('sessionData'), dataPath)
    assert.equal(app.getPath('logs'), join(dataPath, 'logs'))
    const settings = await exec('window.fileIndex.settings()')
    assert.equal(settings.databasePath, join(dataPath, 'fileindex.sqlite3'))
    assert.equal(settings.theme, theme)
  }
  const click = text => exec(`Array.from(document.querySelectorAll('button')).find(button =>
    button.textContent.trim() === ${JSON.stringify(text)}).click()`)
  await waitFor(win, "document.body.innerText.includes('Nenhum diretório cadastrado')")
  if (isPeer) {
    await checkProfile(devProfile, 'system')
    await exec("window.fileIndex.saveSettings({theme:'light',concurrency:1})")
    console.log('Development side opened independently.')
    return
  }
  await checkProfile(profile, 'system')
  await exec("window.fileIndex.saveSettings({theme:'dark',concurrency:4})")
  const { stdout } = await promisify(execFile)(process.execPath, [__filename, '--development-peer', temp],
    { timeout: 20_000, windowsHide: true })
  assert.match(stdout, /Development side opened independently/)
  await checkProfile(profile, 'dark')
  assert.equal(await exec('typeof require'), 'undefined')
  assert.equal(await exec('typeof window.fileIndex.startScan'), 'function')
  await click('Adicionar diretórios')
  await waitFor(win, "document.body.innerText.includes('Indexar todos')")
  await exec(`window.scanSamples = []; window.fileIndex.onScanProgress(sample => {
    if (sample) window.scanSamples.push(sample)
  }); true`)
  await click('Indexar todos')
  await waitFor(win, "document.querySelector('.progress-panel')?.innerText.includes('large.bin')")
  await waitFor(win, `document.querySelector('.progress-panel button') &&
    document.querySelectorAll('.stat-value')[1]?.textContent === '2'`)
  await click('Pausar')
  await waitFor(win, "document.querySelector('.progress-panel')?.innerText.includes('Indexação pausada')")
  const pause = await exec('window.fileIndex.scanProgress()')
  assert.equal(pause.processed, 2)
  await click('Continuar')
  await waitFor(win, "window.fileIndex.history(1).then(page => page.items[0]?.status === 'completed')")
  await waitFor(win, "document.querySelector('.progress-panel')?.innerText.includes('Indexação finalizada')")
  const data = await exec('window.fileIndex.dashboard()')
  assert.equal(data.directories, 1)
  assert.equal(data.files, 3)
  assert.equal(data.bytes, largeSize + 6)
  const samples = await exec('window.scanSamples')
  assert.equal(samples[0].phase, 'inventory')
  assert.ok(samples.some(sample => sample.activeFiles.some(file => file.readBytes > 0 && file.readBytes < largeSize)))
  assert.equal(samples.at(-1).filePercent, 100)
  assert.equal(samples.at(-1).bytePercent, 100)
  assert.equal(samples.at(-1).readBytes, largeSize + pause.readBytes)
  await click('Arquivos')
  await waitFor(win, "document.body.innerText.includes('sample.txt')")
  await exec("Array.from(document.querySelectorAll('.file-entry')).find(button => button.textContent.startsWith('sample.txt')).click()")
  const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  await waitFor(win, `document.querySelector('[role=dialog]')?.innerText.includes('${hash}')`)
  await exec("document.querySelector('[role=dialog] button[aria-label=Fechar]').click()")
  await waitFor(win, "!document.querySelector('[role=dialog]')")
  await click('Duplicados')
  await waitFor(win, "document.querySelector('.duplicate-group-button')?.innerText.includes('2 arquivos idênticos')")
  await exec("document.querySelector('.duplicate-group-button').click()")
  await waitFor(win, "document.querySelector('.duplicate-members')?.innerText.includes('renamed.bin')")
  await exec("document.querySelector('.duplicate-filters summary').click(); document.querySelector('.duplicate-filters input[name=name]').value = 'renamed'")
  await click('Aplicar filtros')
  await waitFor(win, "document.querySelector('.duplicate-members')?.innerText.includes('sample.txt')")
  await click('Atualizar')
  await waitFor(win, "document.querySelector('.duplicate-members')?.innerText.includes('sample.txt')")
  await click('Histórico')
  await waitFor(win, "document.body.innerText.includes('Concluída')")
  await click('Configurações')
  await waitFor(win, "document.body.innerText.includes('fileindex.sqlite3')")
  await exec("document.querySelector('input[value=light]').click()")
  await click('Salvar configurações')
  await waitFor(win, "document.documentElement.dataset.theme === 'light'")
  assert.equal((await exec('window.fileIndex.settings()')).theme, 'light')
  console.log('Packaged FileIndex: concurrent profiles, live indexing, 2 GiB hash, and duplicates UI with preserved group members passed.')
}

app.on('browser-window-created', (_event, win) => {
  win.show = () => {}
  win.webContents.once('did-finish-load', () => {
    check(win).then(() => app.quit()).catch(error => {
      console.error(error)
      app.exit(1)
    })
  })
})
app.once('quit', () => {
  clearTimeout(deadline)
  if (!isPeer) {
    try { rmSync(temp, { recursive: true, force: true }) } catch {}
  }
})

require(resolve(isPeer ? 'dist/desktop/main.cjs' : 'release/win-unpacked/resources/app.asar/dist/desktop/main.cjs'))
