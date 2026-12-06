const fs = require('node:fs')
const path = require('node:path')

const before = 'connection.setConnectTimeout(5000);\n        connection.connect();'
const after = 'connection.setConnectTimeout(param.connectionTimeout);\n        connection.setReadTimeout(param.readTimeout);\n        connection.connect();'

function patchRedirectTimeout(source) {
  if (source.includes(after)) return source
  if (source.split(before).length !== 2) throw new Error('RNFS redirect implementation changed; review the download timeout patch before building')
  return source.replace(before, after)
}

if (require.main === module) {
  const moduleRoot = path.dirname(require.resolve('react-native-fs/package.json'))
  const target = path.join(moduleRoot, 'android/src/main/java/com/rnfs/Downloader.java')
  const source = fs.readFileSync(target, 'utf8')
  const patched = patchRedirectTimeout(source)
  if (patched !== source) fs.writeFileSync(target, patched)
  console.log('RNFS redirect connection and read timeouts verified')
}

module.exports = { patchRedirectTimeout }
