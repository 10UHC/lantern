// Bookmark tree: folder {id,type:'folder',name,children} / link {id,type:'url',name,url}
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const folder = (name, children = []) => ({ id: crypto.randomUUID(), type: 'folder', name, children })
const link = (name, url) => ({ id: crypto.randomUUID(), type: 'url', name: name || url, url })

const BROWSERS = [
  ['Google Chrome', 'LOCALAPPDATA', 'Google/Chrome/User Data'],
  ['Microsoft Edge', 'LOCALAPPDATA', 'Microsoft/Edge/User Data'],
  ['Brave', 'LOCALAPPDATA', 'BraveSoftware/Brave-Browser/User Data'],
  ['Vivaldi', 'LOCALAPPDATA', 'Vivaldi/User Data'],
  ['Opera', 'APPDATA', 'Opera Software/Opera Stable'],
  ['Opera GX', 'APPDATA', 'Opera Software/Opera GX Stable'],
]

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

function findSources(env = process.env) {
  const found = []
  for (const [browser, base, rel] of BROWSERS) {
    if (!env[base]) continue
    const root = path.join(env[base], rel)
    let dirs
    try { dirs = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    let names = {}
    try { names = readJson(path.join(root, 'Local State')).profile.info_cache } catch {}
    const profiles = ['', ...dirs.filter((d) => d.isDirectory() && /^(Default|Profile \d+)$/.test(d.name)).map((d) => d.name)]
    for (const p of profiles) {
      const file = path.join(root, p, 'Bookmarks')
      if (fs.existsSync(file)) found.push({ label: p ? `${browser} (${names[p]?.name || p})` : browser, file })
    }
  }
  return found
}

function fromChromiumNode(n) {
  if (n.type === 'folder') return folder(n.name, (n.children || []).map(fromChromiumNode))
  return link(n.name, n.url)
}

// Returns the items to import. The source's bookmarks bar is unpacked at the top level.
function readChromium(file) {
  const { roots } = readJson(file)
  const items = (roots.bookmark_bar?.children || []).map(fromChromiumNode)
  for (const key of ['other', 'synced']) {
    const r = roots[key]
    if (r?.children?.length) items.push(fromChromiumNode(r))
  }
  return items
}

const decode = (s) => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()]
  const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
  return code <= 0x10ffff ? String.fromCodePoint(code) : m
})
const encode = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// Netscape bookmark file, the HTML format every browser exports.
function parseHtml(html) {
  const root = folder('root')
  const stack = [root]
  let pending = null
  const re = /<h3[^>]*>([\s\S]*?)<\/h3>|<a\s([^>]*)>([\s\S]*?)<\/a>|<dl[^>]*>|<\/dl>/gi
  let m
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) {
      pending = folder(decode(m[1].trim()))
      top.children.push(pending)
    } else if (m[2] !== undefined) {
      const href = /href\s*=\s*"([^"]*)"/i.exec(m[2])
      if (href) top.children.push(link(decode(m[3].trim()), decode(href[1])))
    } else if (m[0][1] === '/') {
      if (stack.length > 1) stack.pop()
    } else {
      stack.push(pending || top)
      pending = null
    }
  }
  return root.children
}

function toHtml(items) {
  const walk = (list, pad) => list.map((n) => n.type === 'folder'
    ? `${pad}<DT><H3>${encode(n.name)}</H3>\n${pad}<DL><p>\n${walk(n.children, pad + '    ')}${pad}</DL><p>\n`
    : `${pad}<DT><A HREF="${encode(n.url)}">${encode(n.name)}</A>\n`).join('')
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${walk(items, '    ')}</DL><p>\n`
}

function find(list, id) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return { list, index: i, node: list[i] }
    const hit = list[i].children && find(list[i].children, id)
    if (hit) return hit
  }
  return null
}

const count = (list) => list.reduce((n, x) => n + (x.type === 'url' ? 1 : count(x.children)), 0)

module.exports = { folder, link, findSources, readChromium, parseHtml, toHtml, find, count }
