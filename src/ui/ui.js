const $ = (id) => document.getElementById(id)
const send = window.browser.send
let state = null
let renaming = null
let dragged = null
let drawn = ''

const ICONS = {
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  close: 'M6 6l12 12M18 6L6 18',
  sound: 'M4 10v4h4l5 4V6L8 10zM17 9a4 4 0 0 1 0 6',
  muted: 'M4 10v4h4l5 4V6L8 10zM17 10l4 4M21 10l-4 4',
}

function el(tag, props, ...kids) {
  const n = Object.assign(document.createElement(tag), props)
  n.append(...kids)
  return n
}

function icon(name, className = '') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const path = document.createElementNS(ns, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', className)
  path.setAttribute('d', ICONS[name])
  svg.append(path)
  return svg
}

// A site's icon, falling back to a globe if it is missing or fails to load.
function favicon(src) {
  if (!src) return icon('globe', 'favicon')
  const img = el('img', { className: 'favicon', src, draggable: false })
  img.onerror = () => img.replaceWith(icon('globe', 'favicon'))
  return img
}

function button(name, title, onclick) {
  const b = el('button', { title }, icon(name))
  b.onclick = (e) => { e.stopPropagation(); onclick() }
  return b
}

function drawTabs() {
  const nodes = state.tabs.map((t) => {
    const tab = el('div', { className: 'tab' + (t.id === state.activeId ? ' active' : '') + (t.asleep ? ' asleep' : ''), title: t.title, draggable: true })
    tab.append(t.loading ? el('span', { className: 'spinner' }) : favicon(t.favicon))
    tab.append(el('span', { className: 'title', textContent: t.title }))
    if (t.audible || t.muted) tab.append(button(t.muted ? 'muted' : 'sound', t.muted ? 'Unmute tab' : 'Mute tab', () => send('mute', t.id)))
    tab.append(button('close', 'Close tab (Ctrl+W)', () => send('close', t.id)))
    tab.onclick = () => { if (t.id !== state.activeId) send('select', t.id) }
    tab.onauxclick = (e) => { if (e.button === 1) send('close', t.id) }
    tab.ondragstart = () => { dragged = t.id }
    tab.ondragover = (e) => { if (dragged !== null) e.preventDefault() }
    tab.ondrop = (e) => { e.preventDefault(); if (dragged !== null && dragged !== t.id) send('move', { id: dragged, before: t.id }); dragged = null }
    tab.ondragend = () => { dragged = null }
    return tab
  })
  $('tabs').replaceChildren(...nodes, el('button', { id: 'newTab', textContent: '+', title: 'New tab (Ctrl+T)', onclick: () => send('new') }))
}

function drawBookmarks() {
  const nodes = state.bookmarks.map((b) => {
    if (renaming?.id === b.id) return renameBox()
    return el('button', {
      title: b.url || b.name,
      onclick: () => send('bookmark', b.id),
      oncontextmenu: (e) => { e.preventDefault(); send('manage', b.id) },
    }, b.type === 'folder' ? icon('folder') : favicon(b.icon), el('span', { textContent: b.name }))
  })
  // Items inside folders are renamed in a box at the start of the bar.
  if (renaming && !state.bookmarks.some((b) => b.id === renaming.id)) nodes.unshift(renameBox())
  if (!nodes.length) nodes.push(el('span', { className: 'hint', textContent: 'Star a page to keep it here, or import bookmarks from the menu.' }))
  $('bookmarks').replaceChildren(...nodes)
}

function renameBox() {
  if (renaming.input) return renaming.input
  const input = el('input', { value: renaming.name })
  const { id } = renaming
  const done = (save) => {
    if (renaming?.id !== id) return
    renaming = null
    send('renamed', { id, name: save ? input.value : '' })
  }
  input.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false) }
  input.onblur = () => done(true)
  renaming.input = input
  return input
}

function drawSecurity(url, failed) {
  const web = !failed && (url.startsWith('http:') || url.startsWith('https:'))
  $('searchIcon').toggleAttribute('hidden', web)
  $('lockIcon').toggleAttribute('hidden', !web || !url.startsWith('https:'))
  $('insecure').hidden = !web || !url.startsWith('http:')
}

window.browser.on('state', (s) => {
  const switched = state?.activeId !== s.activeId
  const navigated = state?.url !== s.url
  state = s
  // Redrawing mid-drag would cancel the drag.
  // Unchanged tabs keep their elements, so clicks and drags on them are not lost.
  const look = JSON.stringify([s.tabs, s.activeId])
  if (dragged === null && look !== drawn) { drawn = look; drawTabs() }
  if (!renaming?.input) drawBookmarks()
  // Leave the address bar alone while someone is typing in it.
  if (switched || navigated || document.activeElement !== $('address')) $('address').value = s.url
  drawSecurity(s.url, s.failed)
  $('back').disabled = !s.canBack
  $('forward').disabled = !s.canForward
  $('reloadIcon').toggleAttribute('hidden', s.loading)
  $('stopIcon').toggleAttribute('hidden', !s.loading)
  $('reload').title = s.loading ? 'Stop' : 'Reload (Ctrl+R)'
  $('star').classList.toggle('on', s.bookmarked)
  $('star').hidden = !s.url
  $('shield').hidden = !s.adblock
  $('addExtension').hidden = !s.canAddExtension
  $('history').replaceChildren(...s.history.map((h) => el('option', { value: h.url, textContent: h.title })))
  if (s.tabId) $('actions').setAttribute('tab', s.tabId)
})

window.browser.on('focus-address', () => { $('address').focus(); $('address').select() })
window.browser.on('rename', (r) => {
  renaming = r
  if (!state) return
  drawBookmarks()
  renaming.input.focus()
  renaming.input.select()
})
window.browser.on('show-find', () => { $('findBox').hidden = false; $('find').focus(); $('find').select() })
window.browser.on('found', (t) => { $('count').textContent = t })

for (const id of ['back', 'forward', 'reload', 'star', 'menu', 'addExtension']) $(id).onclick = () => send(id)
$('address').onfocus = () => $('address').select()
$('address').onkeydown = (e) => { if (e.key === 'Escape') { $('address').value = state.url; $('address').select() } }
$('addressForm').onsubmit = (e) => { e.preventDefault(); send('go', $('address').value); $('address').blur() }
$('find').oninput = () => { $('count').textContent = ''; send('find', { text: $('find').value, forward: true }) }
$('find').onkeydown = (e) => {
  if (e.key === 'Enter') send('find', { text: $('find').value, next: true, forward: !e.shiftKey })
  if (e.key === 'Escape') { $('findBox').hidden = true; send('find', { text: '' }) }
}
send('ready')
