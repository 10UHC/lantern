const { app, BrowserWindow, WebContentsView, Menu, MenuItem, ipcMain, dialog, session, shell, clipboard, nativeTheme, Notification } = require('electron')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { ElectronChromeExtensions } = require('electron-chrome-extensions')
const { installChromeWebStore, installExtension, uninstallExtension } = require('electron-chrome-web-store')
const { ElectronBlocker } = require('@ghostery/adblocker-electron')
const bm = require('./bookmarks')
const store = require('./store')
const { topSites, errorScript } = require('./pages')

if (process.env.LANTERN_PROFILE) app.setPath('userData', process.env.LANTERN_PROFILE)

const NEWTAB = pathToFileURL(path.join(__dirname, 'ui', 'newtab.html')).href
const UI_HEIGHT = 112
const SLEEP_AFTER = 15 * 60 * 1000
const WEB_STORE = 'https://chromewebstore.google.com/'

let win, extensions, blocker, settings, bookmarks, history, saved
let tabs = []
let activeId = null
let nextId = 1
const closed = []

const theme = () => (nativeTheme.shouldUseDarkColors
  ? { frame: '#1b1d21', symbol: '#e8eaed', page: '#202226' }
  : { frame: '#dfe3e8', symbol: '#1f2328', page: '#ffffff' })

const urlFromArgs = (argv) => argv.slice(1).find((a) => /^(https?|file):/i.test(a) || (/\.html?$/i.test(a) && fs.existsSync(a)))
const asUrl = (a) => (/^(https?|file):/i.test(a) ? a : pathToFileURL(path.resolve(a)).href)

function toUrl(input) {
  const s = input.trim()
  if (/^(https?|file|chrome-extension):\/\//i.test(s) || /^(about|data):/i.test(s)) return s
  if (/^localhost(:\d+)?(\/.*)?$/i.test(s)) return 'http://' + s
  if (!/\s/.test(s) && /^[^/]+\.[a-z0-9-]{2,}(:\d+)?([/?#].*)?$/i.test(s)) return 'https://' + s
  return 'https://www.google.com/search?q=' + encodeURIComponent(s)
}

// The store greys out its own button outside Google Chrome, so the toolbar offers one instead.
const storeId = (url) => /^https:\/\/chromewebstore\.google\.com\/detail\/(?:[^/?#]+\/)?([a-p]{32})(?:[/?#]|$)/.exec(url)?.[1] || null

async function addExtension() {
  const t = current()
  const id = t && storeId(t.url)
  if (!id) return
  const name = t.title.replace(/ - Chrome Web Store$/, '')
  const r = await dialog.showMessageBox(win, { type: 'question', message: `Add "${name}"?`, detail: 'Extensions can read and change the pages you visit. Add only ones you trust.', buttons: ['Cancel', 'Add extension'], cancelId: 0, defaultId: 0 })
  if (r.response !== 1) return
  try {
    const x = await installExtension(id, { session: session.defaultSession })
    const perms = [...(x.manifest.permissions || []), ...(x.manifest.host_permissions || [])]
    const done = await dialog.showMessageBox(win, { message: `"${x.name}" was added.`, detail: perms.length ? 'It can use: ' + perms.join(', ') : '', buttons: ['Keep', 'Remove'], cancelId: 0, defaultId: 0 })
    if (done.response === 1) await uninstallExtension(x.id, { session: session.defaultSession })
  } catch (e) {
    dialog.showErrorBox('Could not add the extension', e.message)
  }
}

const current = () => tabs.find((t) => t.id === activeId)
const tabFor = (wc) => tabs.find((t) => t.view?.webContents === wc)

let pushQueued = false
function push() {
  if (pushQueued) return
  pushQueued = true
  setImmediate(() => {
    pushQueued = false
    if (!win || win.isDestroyed()) return
    const t = current()
    const wc = t?.view?.webContents
    const url = !t || t.url === NEWTAB ? '' : t.url
    win.webContents.send('state', {
      tabs: tabs.map((x) => ({ id: x.id, title: x.title, favicon: x.favicon, asleep: !x.view, loading: !!x.view?.webContents.isLoading(), audible: !!x.view?.webContents.isCurrentlyAudible(), muted: !!x.muted })),
      loading: !!wc?.isLoading(),
      failed: !!t?.failed,
      activeId,
      url,
      canBack: !!wc?.navigationHistory.canGoBack(),
      canForward: !!wc?.navigationHistory.canGoForward(),
      bookmarked: !!url && !!findByUrl(bookmarks.data, url),
      bookmarks: bookmarks.data,
      history: history.data.slice(0, 300),
      adblock: settings.data.adblock,
      canAddExtension: !!storeId(url),
      tabId: wc?.id ?? null,
    })
  })
}

function findByUrl(list, url) {
  for (const n of list) {
    if (n.url === url) return n
    const hit = n.children && findByUrl(n.children, url)
    if (hit) return hit
  }
  return null
}

function layout() {
  const view = current()?.view
  if (!view) return
  const [width, height] = win.getContentSize()
  const top = win.fullScreenTab ? 0 : UI_HEIGHT
  view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) })
}

function remember(url, title) {
  if (!/^https?:/.test(url)) return
  const icon = history.data.find((h) => h.url === url)?.icon
  history.data = [{ url, title, icon }, ...history.data.filter((h) => h.url !== url)].slice(0, 2000)
}

function wire(tab, view) {
  tab.view = view
  const wc = view.webContents
  view.setBackgroundColor(theme().page)
  wc.setAudioMuted(!!tab.muted)
  win.contentView.addChildView(view)
  view.setVisible(false)
  extensions.addTab(wc, win)

  const sync = () => { tab.url = wc.getURL() || tab.url; push() }
  wc.on('did-start-loading', push)
  wc.on('did-stop-loading', sync)
  wc.on('did-navigate', () => { tab.favicon = null; sync() })
  // Websites expect a white page behind them; only the browser's own pages follow the theme.
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return
    tab.failed = false
    view.setBackgroundColor(d.url === NEWTAB ? theme().page : '#ffffff')
  })
  wc.on('did-finish-load', () => {
    if (wc.getURL() === NEWTAB) wc.executeJavaScript(`showSites(${JSON.stringify(topSites(bookmarks.data, history.data))})`).catch(() => {})
  })
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    // -3 means the load was stopped or replaced, which is not an error to report.
    if (!isMainFrame || code === -3) return
    tab.url = url
    tab.title = url
    tab.failed = true
    wc.executeJavaScript(errorScript(url, description)).catch(() => {})
    push()
  })
  wc.on('audio-state-changed', push)
  wc.on('did-navigate-in-page', sync)
  wc.on('page-title-updated', (_e, title) => { tab.title = title; remember(wc.getURL(), title); push() })
  wc.on('page-favicon-updated', (_e, icons) => {
    tab.favicon = icons[0]
    const visit = history.data.find((h) => h.url === wc.getURL())
    if (visit) visit.icon = icons[0]
    const b = findByUrl(bookmarks.data, wc.getURL())
    if (b && b.icon !== icons[0]) { b.icon = icons[0]; bookmarks.save() }
    push()
  })
  wc.on('enter-html-full-screen', () => { win.fullScreenTab = true; win.setFullScreen(true); layout() })
  wc.on('leave-html-full-screen', () => { win.fullScreenTab = false; win.setFullScreen(false); layout() })
  wc.on('found-in-page', (_e, r) => win.webContents.send('found', `${r.activeMatchOrdinal}/${r.matches}`))
  wc.on('context-menu', (_e, params) => pageMenu(tab, params))
  wc.on('destroyed', () => {
    // window.close() from the page; sleeping tabs have already dropped their view.
    if (tab.view === view) closeTab(tab.id)
  })
  wc.setWindowOpenHandler(({ disposition }) => ({
    action: 'allow',
    createWindow: (options) => {
      const child = new WebContentsView({ webContents: options.webContents, webPreferences: options.webPreferences })
      const t = addTab(null, { view: child, activate: disposition !== 'background-tab' })
      return t.view.webContents
    },
  }))
}

function wake(tab) {
  if (tab.view) return
  wire(tab, new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } }))
  tab.view.webContents.loadURL(tab.url).catch(() => {})
}

function addTab(url, { activate = true, view = null, title = 'New tab' } = {}) {
  const tab = { id: nextId++, url: url || NEWTAB, title, favicon: null, view: null, used: Date.now() }
  tabs.push(tab)
  if (view) wire(tab, view)
  else wake(tab)
  if (activate) activateTab(tab.id)
  else push()
  return tab
}

function activateTab(id) {
  const tab = tabs.find((t) => t.id === id)
  if (!tab) return
  const prev = current()
  if (prev && prev !== tab) {
    prev.used = Date.now()
    prev.view?.setVisible(false)
    prev.view?.webContents.stopFindInPage('clearSelection')
  }
  activeId = id
  wake(tab)
  tab.view.setVisible(true)
  layout()
  extensions.selectTab(tab.view.webContents)
  if (tab.url === NEWTAB) focusAddress()
  else tab.view.webContents.focus()
  push()
}

function drop(tab) {
  const view = tab.view
  if (!view) return
  tab.view = null
  if (!win.isDestroyed()) win.contentView.removeChildView(view)
  if (!view.webContents.isDestroyed()) view.webContents.close()
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id)
  if (i < 0 || win.isDestroyed()) return
  const [tab] = tabs.splice(i, 1)
  if (tab.url !== NEWTAB) closed.push({ url: tab.url, title: tab.title, index: i })
  drop(tab)
  if (!tabs.length) return win.close()
  if (activeId === id) activateTab(tabs[Math.min(i, tabs.length - 1)].id)
  else push()
}

// Frees the memory of background tabs that have not been looked at for a while.
function sleepIdleTabs() {
  for (const t of tabs) {
    const wc = t.view?.webContents
    if (!wc || t.id === activeId || wc.isCurrentlyAudible() || wc.isLoading()) continue
    if (Date.now() - t.used > SLEEP_AFTER && /^https?:/.test(t.url)) drop(t)
  }
  push()
}

function focusAddress() {
  win.webContents.focus()
  win.webContents.send('focus-address')
}

function saveBookmarks() { bookmarks.save(); push() }

function addImported(label, items) {
  if (!items.length) return dialog.showMessageBox(win, { message: `No bookmarks found in ${label}.` })
  // An empty bar takes the imported layout as is; otherwise it goes into its own folder.
  if (!bookmarks.data.length) bookmarks.data = items
  else bookmarks.data.push(bm.folder(`Imported from ${label}`, items))
  saveBookmarks()
  dialog.showMessageBox(win, { message: `Imported ${bm.count(items)} bookmarks from ${label}, folders included.` })
}

async function importFile() {
  const r = await dialog.showOpenDialog(win, { title: 'Import bookmarks HTML file', filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }], properties: ['openFile'] })
  if (r.canceled) return
  try {
    addImported(path.basename(r.filePaths[0]), bm.parseHtml(fs.readFileSync(r.filePaths[0], 'utf8')))
  } catch (e) {
    dialog.showErrorBox('Import failed', e.message)
  }
}

async function exportFile() {
  const r = await dialog.showSaveDialog(win, { defaultPath: 'bookmarks.html', filters: [{ name: 'Bookmarks', extensions: ['html'] }] })
  if (r.canceled) return
  try { fs.writeFileSync(r.filePath, bm.toHtml(bookmarks.data)) } catch (e) { dialog.showErrorBox('Export failed', e.message) }
}

function importMenuItems() {
  const sources = bm.findSources().map((s) => ({
    label: `From ${s.label}`,
    click: () => {
      try { addImported(s.label, bm.readChromium(s.file)) } catch (e) { dialog.showErrorBox('Import failed', e.message) }
    },
  }))
  return [...sources, { label: 'From HTML file (Firefox, Safari, any browser)…', click: importFile }]
}

async function makeDefault() {
  if (process.platform === 'win32' && app.isPackaged) {
    // Windows only lets the user pick the default browser; open the page for this app.
    await shell.openExternal('ms-settings:defaultapps?registeredAppUser=Lantern')
  } else {
    dialog.showMessageBox(win, { message: 'Install Lantern with its setup program first, then choose this again.' })
  }
}

async function setAdblock(on) {
  settings.data.adblock = on
  settings.save()
  if (blocker) {
    if (on) blocker.enableBlockingInSession(session.defaultSession)
    else if (blocker.isBlockingEnabled(session.defaultSession)) blocker.disableBlockingInSession(session.defaultSession)
  }
  current()?.view?.webContents.reload()
  push()
}

async function startBlocker() {
  try {
    const file = path.join(app.getPath('userData'), 'adblock.bin')
    // Refresh the filter lists weekly; keep the old copy if the download fails.
    let stale = false
    try { stale = Date.now() - fs.statSync(file).mtimeMs > 7 * 86400000 } catch {}
    if (stale) fs.renameSync(file, file + '.old')
    const cache = { path: file, read: fs.promises.readFile, write: fs.promises.writeFile }
    try {
      blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, cache)
    } catch (e) {
      if (!fs.existsSync(file + '.old')) throw e
      fs.renameSync(file + '.old', file)
      blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, cache)
    }
    if (settings.data.adblock) blocker.enableBlockingInSession(session.defaultSession)
    console.log('adblock ready')
  } catch (e) {
    console.error('Ad blocker could not load:', e.message)
  }
}

function extensionMenuItems() {
  const list = session.defaultSession.extensions.getAllExtensions()
  return [
    { label: 'Get extensions from Chrome Web Store', click: () => addTab(WEB_STORE) },
    ...(list.length ? [{ type: 'separator' }] : []),
    ...list.map((x) => ({
      label: x.name,
      submenu: [
        ...(x.manifest.options_page || x.manifest.options_ui
          ? [{ label: 'Options', click: () => addTab(`chrome-extension://${x.id}/${x.manifest.options_page || x.manifest.options_ui.page}`) }]
          : []),
        { label: 'Remove', click: () => uninstallExtension(x.id).catch((e) => dialog.showErrorBox('Remove failed', e.message)) },
      ],
    })),
  ]
}

function historyMenu() {
  const items = history.data.slice(0, 25).map((h) => ({ label: (h.title || h.url).slice(0, 60).replace(/&/g, '&&'), click: () => navigate(h.url) }))
  Menu.buildFromTemplate(items.length ? items : [{ label: 'No history yet', enabled: false }]).popup({ window: win })
}

// Shows progress on the taskbar icon and a notification when a download ends.
function downloads(ses) {
  const active = new Set()
  const progress = () => {
    let got = 0
    let total = 0
    for (const d of active) { got += d.getReceivedBytes(); total += d.getTotalBytes() }
    if (win && !win.isDestroyed()) win.setProgressBar(!active.size ? -1 : total ? got / total : 2)
  }
  ses.on('will-download', (_e, item) => {
    active.add(item)
    item.on('updated', progress)
    item.once('done', (_event, result) => {
      active.delete(item)
      progress()
      if (result === 'cancelled') return
      const file = item.getSavePath()
      const note = new Notification({ title: result === 'completed' ? 'Download complete' : 'Download failed', body: item.getFilename() })
      if (result === 'completed') note.on('click', () => shell.showItemInFolder(file))
      note.show()
    })
  })
}

function mainMenu() {
  Menu.buildFromTemplate([
    { label: 'New tab', accelerator: 'Ctrl+T', click: () => addTab() },
    { label: 'Reopen closed tab', accelerator: 'Ctrl+Shift+T', enabled: !!closed.length, click: reopenTab },
    { label: 'Recent history', accelerator: 'Ctrl+H', click: () => setImmediate(historyMenu) },
    { label: 'Open downloads folder', click: () => shell.openPath(app.getPath('downloads')) },
    { label: 'Find in page', accelerator: 'Ctrl+F', click: () => { win.webContents.focus(); win.webContents.send('show-find') } },
    { type: 'separator' },
    { label: 'Block ads and trackers', type: 'checkbox', checked: settings.data.adblock, click: (i) => setAdblock(i.checked) },
    { label: 'Extensions', submenu: extensionMenuItems() },
    { label: 'Import bookmarks', submenu: importMenuItems() },
    { label: 'Export bookmarks to HTML…', click: exportFile },
    { label: 'New bookmark folder', click: () => newFolder(bookmarks.data) },
    { type: 'separator' },
    { label: 'Set as default browser…', click: makeDefault },
    { label: 'Clear browsing data', click: clearData },
  ]).popup({ window: win })
}

async function clearData() {
  const r = await dialog.showMessageBox(win, { type: 'warning', message: 'Clear history, cookies and cache? This signs you out of websites. Bookmarks are kept.', buttons: ['Cancel', 'Clear'], cancelId: 0, defaultId: 0 })
  if (r.response !== 1) return
  await session.defaultSession.clearStorageData()
  await session.defaultSession.clearCache()
  history.data = []
  history.save()
  push()
}

function newFolder(list) {
  const f = bm.folder('New folder')
  list.push(f)
  saveBookmarks()
  win.webContents.send('rename', { id: f.id, name: f.name })
}

function folderItems(list) {
  if (!list.length) return [{ label: '(empty)', enabled: false }]
  return list.map((n) => {
    const label = n.name.slice(0, 60).replace(/&/g, '&&') || '(no name)'
    if (n.type === 'url') return { label, click: () => navigate(n.url) }
    return { label: '📁 ' + label, submenu: [...folderItems(n.children), { type: 'separator' }, { label: 'Manage this folder', submenu: manageItems(n) }] }
  })
}

function manageItems(node) {
  const move = (target) => () => {
    const hit = bm.find(bookmarks.data, node.id)
    if (!hit) return
    hit.list.splice(hit.index, 1)
    target.push(hit.node)
    saveBookmarks()
  }
  const folders = []
  const walk = (list, depth) => list.forEach((n) => {
    if (n.type !== 'folder' || n.id === node.id) return
    folders.push({ label: '  '.repeat(depth) + n.name.replace(/&/g, '&&'), click: move(n.children) })
    walk(n.children, depth + 1)
  })
  walk(bookmarks.data, 0)
  return [
    ...(node.type === 'folder'
      ? [{ label: 'Add current page here', click: () => addBookmark(node.children) }, { label: 'New folder inside', click: () => newFolder(node.children) }]
      : [{ label: 'Open in new tab', click: () => addTab(node.url) }]),
    { label: 'Rename', click: () => win.webContents.send('rename', { id: node.id, name: node.name }) },
    { label: 'Move to', submenu: [{ label: 'Bookmarks bar', click: move(bookmarks.data) }, ...folders] },
    { label: 'Delete', click: async () => {
      if (node.type === 'folder' && node.children.length) {
        const r = await dialog.showMessageBox(win, { type: 'warning', message: `Delete folder "${node.name}" and its ${bm.count(node.children)} bookmarks?`, buttons: ['Cancel', 'Delete'], cancelId: 0, defaultId: 0 })
        if (r.response !== 1) return
      }
      const hit = bm.find(bookmarks.data, node.id)
      if (hit) hit.list.splice(hit.index, 1)
      saveBookmarks()
    } },
  ]
}

function reopenTab() {
  const last = closed.pop()
  if (!last) return
  const tab = addTab(last.url, { title: last.title })
  tabs.splice(last.index, 0, ...tabs.splice(tabs.indexOf(tab), 1))
  push()
}

function addBookmark(list) {
  const t = current()
  if (!t || t.url === NEWTAB) return
  list.push({ ...bm.link(t.title, t.url), icon: t.favicon })
  saveBookmarks()
}

function navigate(url) {
  const wc = current()?.view?.webContents
  if (!wc) return
  wc.loadURL(url).catch(() => {})
  wc.focus()
}

function pageMenu(tab, p) {
  const wc = tab.view.webContents
  const menu = Menu.buildFromTemplate([
    ...(p.linkURL ? [
      { label: 'Open link in new tab', click: () => addTab(p.linkURL, { activate: false }) },
      { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) },
      { type: 'separator' },
    ] : []),
    ...(p.mediaType === 'image' ? [{ label: 'Save image', click: () => wc.downloadURL(p.srcURL) }, { type: 'separator' }] : []),
    ...(p.isEditable ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }]
      : p.selectionText ? [{ role: 'copy' }, { label: 'Search Google', click: () => addTab(toUrl(p.selectionText)) }, { type: 'separator' }] : []),
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Reload', click: () => wc.reload() },
    { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) },
  ])
  const extra = extensions.getContextMenuItems(wc, p)
  if (extra.length) menu.append(new MenuItem({ type: 'separator' }))
  extra.forEach((i) => menu.append(i))
  menu.popup({ window: win })
}

const actions = {
  new: () => addTab(),
  close: (id) => closeTab(id ?? activeId),
  select: (id) => activateTab(id),
  go: (text) => text.trim() && navigate(toUrl(text)),
  back: () => current()?.view?.webContents.navigationHistory.goBack(),
  forward: () => current()?.view?.webContents.navigationHistory.goForward(),
  reload: () => {
    const wc = current()?.view?.webContents
    if (wc?.isLoading()) wc.stop()
    else wc?.reload()
  },
  mute: (id) => {
    const t = tabs.find((x) => x.id === id)
    if (!t) return
    t.muted = !t.muted
    t.view?.webContents.setAudioMuted(t.muted)
    push()
  },
  move: ({ id, before }) => {
    const from = tabs.findIndex((t) => t.id === id)
    const to = tabs.findIndex((t) => t.id === before)
    if (from < 0 || to < 0) return
    tabs.splice(to, 0, ...tabs.splice(from, 1))
    push()
  },
  menu: mainMenu,
  addExtension,
  star: () => {
    const t = current()
    const existing = t && findByUrl(bookmarks.data, t.url)
    if (existing) Menu.buildFromTemplate(manageItems(existing)).popup({ window: win })
    else addBookmark(bookmarks.data)
  },
  bookmark: (id) => {
    const n = bm.find(bookmarks.data, id)?.node
    if (!n) return
    if (n.type === 'url') navigate(n.url)
    else Menu.buildFromTemplate([...folderItems(n.children), { type: 'separator' }, { label: 'Manage this folder', submenu: manageItems(n) }]).popup({ window: win })
  },
  manage: (id) => {
    const n = bm.find(bookmarks.data, id)?.node
    if (n) Menu.buildFromTemplate(manageItems(n)).popup({ window: win })
  },
  renamed: ({ id, name }) => {
    const n = bm.find(bookmarks.data, id)?.node
    if (n && name.trim()) n.name = name.trim()
    saveBookmarks()
  },
  find: ({ text, next, forward }) => {
    const wc = current()?.view?.webContents
    if (!wc) return
    if (text) wc.findInPage(text, { findNext: !next, forward })
    else wc.stopFindInPage('clearSelection')
  },
  ready: push,
}

function shortcuts() {
  const wc = () => current()?.view?.webContents
  const zoom = (d) => () => wc()?.setZoomLevel(d ? wc().getZoomLevel() + d : 0)
  const step = (d) => () => activateTab(tabs[(tabs.findIndex((t) => t.id === activeId) + d + tabs.length) % tabs.length].id)
  const items = [
    ['Ctrl+T', () => addTab()], ['Ctrl+W', () => closeTab(activeId)], ['Ctrl+L', focusAddress],
    ['Ctrl+R', () => wc()?.reload()], ['F5', () => wc()?.reload()],
    ['Alt+Left', actions.back], ['Alt+Right', actions.forward],
    ['Ctrl+D', () => addBookmark(bookmarks.data)],
    ['Ctrl+F', () => { win.webContents.focus(); win.webContents.send('show-find') }],
    ['Ctrl+Tab', step(1)], ['Ctrl+Shift+Tab', step(-1)],
    ['Ctrl+=', zoom(0.5)], ['Ctrl+-', zoom(-0.5)], ['Ctrl+0', zoom(0)],
    ['F12', () => wc()?.toggleDevTools()], ['Ctrl+Shift+T', reopenTab], ['Ctrl+H', historyMenu],
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`Ctrl+${n}`, () => tabs[n - 1] && activateTab(tabs[n - 1].id)]),
    ['Ctrl+9', () => activateTab(tabs[tabs.length - 1].id)],
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Browser', submenu: items.map(([accelerator, click]) => ({ label: accelerator, accelerator, click })) },
    { role: 'editMenu' },
  ]))
}

function permissions(ses) {
  const names = { media: 'use your camera or microphone', geolocation: 'see your location', notifications: 'show notifications', 'clipboard-read': 'read your clipboard', openExternal: 'open another app', midiSysex: 'control MIDI devices', hid: 'use a device', serial: 'use a serial port', usb: 'use a USB device' }
  const harmless = ['fullscreen', 'pointerLock', 'clipboard-sanitized-write']
  const granted = new Set()
  const origin = (u) => { try { return new URL(u).origin } catch { return '' } }
  ses.setPermissionCheckHandler((_wc, permission, from) => harmless.includes(permission) || from?.startsWith('chrome-extension:') || granted.has(`${origin(from)} ${permission}`))
  ses.setPermissionRequestHandler((_wc, permission, done, details) => {
    const from = origin(details.requestingUrl)
    if (harmless.includes(permission) || from.startsWith('chrome-extension:') || granted.has(`${from} ${permission}`)) return done(true)
    if (!names[permission]) return done(false)
    dialog.showMessageBox(win, { type: 'question', message: `Let ${from || 'this page'} ${names[permission]}?`, detail: details.externalURL || '', buttons: ['Block', 'Allow'], cancelId: 0, defaultId: 0 })
      .then((r) => { if (r.response === 1) granted.add(`${from} ${permission}`); done(r.response === 1) })
  })
}

async function start() {
  settings = store('settings.json', { adblock: true, welcomed: false })
  bookmarks = store('bookmarks.json', [])
  history = store('history.json', [])
  saved = store('tabs.json', [])

  const ses = session.defaultSession
  // Present as plain Chrome so the Web Store and sites treat the browser normally.
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|lantern|Lantern)\/\S+/g, ''))
  app.userAgentFallback = ses.getUserAgent()
  permissions(ses)
  downloads(ses)
  shortcuts()

  extensions = new ElectronChromeExtensions({
    license: 'GPL-3.0',
    session: ses,
    createTab: async (d) => {
      const t = addTab(d.url, { activate: d.active !== false })
      return [t.view.webContents, win]
    },
    selectTab: (wc) => { const t = tabFor(wc); if (t) activateTab(t.id) },
    removeTab: (wc) => { const t = tabFor(wc); if (t) closeTab(t.id) },
    createWindow: async (d) => { [].concat(d.url || []).forEach((u) => addTab(u)); return win },
  })
  ElectronChromeExtensions.handleCRXProtocol(ses)

  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 600, minHeight: 400,
    title: 'Lantern', autoHideMenuBar: true, backgroundColor: theme().frame,
    titleBarStyle: 'hidden', titleBarOverlay: { color: theme().frame, symbolColor: theme().symbol, height: 37 },
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: false },
  })
  win.setMenuBarVisibility(false)
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('resize', layout)
  nativeTheme.on('updated', () => {
    if (win.isDestroyed()) return
    win.setTitleBarOverlay({ color: theme().frame, symbolColor: theme().symbol })
    for (const t of tabs) if (t.url === NEWTAB) t.view?.setBackgroundColor(theme().page)
  })
  for (const ev of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize']) win.on(ev, () => setImmediate(layout))

  const persist = () => {
    saved.data = tabs.filter((t) => /^https?:/.test(t.url)).map((t) => ({ url: t.url, title: t.title }))
    saved.save()
    history.save()
  }
  win.on('close', persist)
  setInterval(() => { if (!win.isDestroyed() && tabs.length) { persist(); sleepIdleTabs() } }, 60000)

  await win.loadFile(path.join(__dirname, 'ui', 'index.html'))

  // Blocker and extensions come first so restored pages are covered from their first request.
  await Promise.race([startBlocker(), new Promise((r) => setTimeout(r, 4000))])
  await installChromeWebStore({
    session: ses,
    beforeInstall: async (d) => {
      const perms = [...(d.manifest.permissions || []), ...(d.manifest.host_permissions || [])]
      const r = await dialog.showMessageBox(win, { type: 'question', message: `Add "${d.localizedName}"?`, detail: perms.length ? 'It asks for: ' + perms.join(', ') : '', buttons: ['Cancel', 'Add extension'], cancelId: 0, defaultId: 0 })
      return { action: r.response === 1 ? 'allow' : 'deny' }
    },
  }).catch((e) => console.error('Web Store support failed:', e.message))

  // Restored tabs stay asleep until clicked.
  for (const s of saved.data) tabs.push({ id: nextId++, url: s.url, title: s.title, favicon: null, view: null, used: Date.now() })
  const argUrl = urlFromArgs(process.argv)
  if (argUrl) addTab(asUrl(argUrl))
  else if (tabs.length) activateTab(tabs[tabs.length - 1].id)
  else addTab()
  console.log('lantern ready')

  if (!settings.data.welcomed && !process.env.LANTERN_PROFILE) {
    settings.data.welcomed = true
    settings.save()
    welcome()
  }
}

async function welcome() {
  const sources = bm.findSources()
  const buttons = [...sources.map((s) => `Import from ${s.label}`), 'Skip']
  const r = await dialog.showMessageBox(win, { message: 'Welcome to Lantern. Bring your bookmarks over?', buttons, cancelId: buttons.length - 1, noLink: true })
  const s = sources[r.response]
  if (s) try { addImported(s.label, bm.readChromium(s.file)) } catch (e) { dialog.showErrorBox('Import failed', e.message) }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.setAppUserModelId('local.lantern.browser')
  app.on('second-instance', (_e, argv) => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.focus()
    const u = urlFromArgs(argv)
    if (u) addTab(asUrl(u))
  })
  app.on('window-all-closed', () => app.quit())
  ipcMain.on('ui', (e, name, arg) => {
    // Only the toolbar may drive the browser.
    if (win && e.sender === win.webContents && Object.hasOwn(actions, name)) actions[name](arg)
  })
  app.whenReady().then(start)
}
