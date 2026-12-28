const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const bm = require('../src/bookmarks')

const shape = (l) => l.map((n) => (n.type === 'folder' ? [n.name, shape(n.children)] : [n.name, n.url]))

test('HTML export then import keeps nested folders and special characters', () => {
  const tree = [bm.link('A & <B>', 'https://a.test/?x=1&y="2"'), bm.folder('Work', [bm.folder('Deep', [bm.link('C', 'https://c.test/')]), bm.folder('Empty')]), bm.link('D', 'https://d.test/')]
  assert.deepStrictEqual(shape(bm.parseHtml(bm.toHtml(tree))), shape(tree))
})

test('reads Chromium profiles with folders', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-'))
  const dir = path.join(root, 'Google/Chrome/User Data/Default')
  fs.mkdirSync(dir, { recursive: true })
  const url = (name) => ({ type: 'url', name, url: `https://${name}.test/` })
  fs.writeFileSync(path.join(dir, 'Bookmarks'), JSON.stringify({ roots: {
    bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [url('a'), { type: 'folder', name: 'F', children: [url('b')] }] },
    other: { type: 'folder', name: 'Other bookmarks', children: [url('c')] },
    synced: { type: 'folder', name: 'Mobile', children: [] },
  } }))
  const [source] = bm.findSources({ LOCALAPPDATA: root })
  const items = bm.readChromium(source.file)
  assert.strictEqual(bm.count(items), 3)
  assert.deepStrictEqual(items.map((n) => n.name), ['a', 'F', 'Other bookmarks'])
})
