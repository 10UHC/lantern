const fs = require('fs')
const path = require('path')
const { app } = require('electron')

// Small JSON files in the profile folder, written via a temp file so a crash cannot truncate them.
function store(name, fallback) {
  const file = path.join(app.getPath('userData'), name)
  let data = fallback
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') try { fs.copyFileSync(file, file + '.broken') } catch {}
  }
  return {
    get data() { return data },
    set data(v) { data = v },
    save() {
      fs.writeFileSync(file + '.tmp', JSON.stringify(data))
      fs.renameSync(file + '.tmp', file)
    },
  }
}
module.exports = store
