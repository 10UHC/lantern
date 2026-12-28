const { contextBridge, ipcRenderer } = require('electron')
const { injectBrowserAction } = require('electron-chrome-extensions/browser-action')

injectBrowserAction()
contextBridge.exposeInMainWorld('browser', {
  send: (name, arg) => ipcRenderer.send('ui', name, arg),
  on: (channel, fn) => {
    if (['state', 'focus-address', 'rename', 'show-find', 'found'].includes(channel)) ipcRenderer.on(channel, (_e, v) => fn(v))
  },
})
