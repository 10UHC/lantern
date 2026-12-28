const test = require('node:test')
const assert = require('node:assert')
const { topSites, errorScript } = require('../src/pages')

test('new tab tiles list bookmarks first, one per site, at most eight', () => {
  const history = [{ title: 'A again', url: 'https://www.a.test/x' }, ...Array.from({ length: 12 }, (_, i) => ({ title: `h${i}`, url: `https://h${i}.test/` }))]
  const sites = topSites([{ type: 'folder', children: [] }, { type: 'url', name: 'A', url: 'https://a.test/' }, { type: 'url', name: 'bad', url: 'javascript:alert(1)' }], history)
  assert.strictEqual(sites.length, 8)
  assert.deepStrictEqual(sites.slice(0, 2).map((s) => s.name), ['A', 'h0'])
})

test('error page script quotes the address safely', () => {
  assert.doesNotThrow(() => new Function(errorScript('https://x.test/\'"`${1}</script>', 'ERR_FAILED')))
})
