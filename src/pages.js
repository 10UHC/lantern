// Content the browser puts into its own new tab and error pages.

// Up to eight tiles: bookmarks first, then recently visited sites, one per host.
function topSites(bookmarks, history) {
  const seen = new Set()
  const sites = []
  for (const { name, title, url, icon } of [...bookmarks.filter((b) => b.type === 'url'), ...history]) {
    if (sites.length === 8 || !/^https?:/i.test(url)) continue
    let host
    try { host = new URL(url).hostname.replace(/^www\./, '') } catch { continue }
    if (seen.has(host)) continue
    seen.add(host)
    sites.push({ name: name || title || host, url, icon })
  }
  return sites
}

// Script that turns Chromium's blank failure page into a readable one.
function errorScript(url, description) {
  return `(() => {
    const add = (tag, text, style) => Object.assign(document.body.appendChild(document.createElement(tag)), { textContent: text, style })
    document.head.innerHTML = '<meta name="color-scheme" content="light dark">'
    document.body.textContent = ''
    document.body.style = 'font: 15px Segoe UI, sans-serif; max-width: 520px; margin: 18vh auto; padding: 0 24px'
    add('h1', "This page can't be reached", 'font-weight: 400')
    add('p', ${JSON.stringify(url)}, 'overflow-wrap: anywhere')
    add('p', ${JSON.stringify(description)}, 'opacity: .6; font-size: 13px')
    add('button', 'Try again', 'padding: 8px 20px; font: inherit').onclick = () => location.reload()
  })()`
}

module.exports = { topSites, errorScript }
