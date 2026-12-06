const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

// Execute the real TypeScript modules with small platform adapters, without needing an Android runtime.
function loadModule(relative, mocks = {}, cache = new Map()) {
  const filename = path.resolve(__dirname, '..', relative)
  if (cache.has(filename)) return cache.get(filename).exports
  const module = { exports: {} }
  cache.set(filename, module)
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText
  const localRequire = name => {
    if (Object.prototype.hasOwnProperty.call(mocks, name)) return mocks[name]
    if (name.startsWith('.')) return loadModule(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(filename), name + '.ts')), mocks, cache)
    return require(name)
  }
  // Only repository source is compiled and executed here.
  new Function('require', 'module', 'exports', source)(localRequire, module, module.exports)
  return module.exports
}

const { DownloadManager } = loadModule('src/core/download/manager.ts')
const helpers = loadModule('src/core/download/helpers.ts')
const song = (id = '1', source = 'kw') => ({
  id, source, name: 'Song', singer: 'Artist', interval: '03:00',
  meta: { songId: id, albumName: 'Album', qualitys: [{ type: '128k', size: null }, { type: 'flac', size: null }], _qualitys: { '128k': { size: null }, flac: { size: null } } },
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const tick = async() => new Promise(resolve => setImmediate(resolve))
async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await tick()
  }
  assert.fail('Expected queue state was not reached')
}
function harness(options = {}) {
  const runs = [], saves = [], storageErrors = []
  const manager = new DownloadManager({
    load: options.load ?? (async() => options.saved ?? []),
    save: options.save ?? (async tasks => { saves.push(structuredClone(tasks)) }),
    qualities: info => helpers.availableDownloadQualities(info, ['128k', 'flac']),
    run: (task, session) => {
      const gate = deferred()
      runs.push({ task, session, ...gate })
      return gate.promise
    },
    onPersistenceError: error => { storageErrors.push(error) },
  }, options.concurrency ?? 2)
  const complete = index => runs[index].resolve({ fileName: 'Song.mp3', filePath: `/Music/Song-${index}.mp3`, bytesWritten: 512 })
  return { manager, runs, saves, storageErrors, complete }
}

test('only the intersection of song and source qualities is offered', () => {
  assert.deepEqual(helpers.availableDownloadQualities(song(), ['320k', '128k']), ['128k'])
  assert.deepEqual(helpers.availableDownloadQualities(song(), []), [])
})

test('deduplication includes source, song ID and quality', async() => {
  const h = harness()
  assert.deepEqual(await h.manager.add([song(), song(), song('1', 'tx')], '128k'), { added: 2, skipped: 1 })
  assert.deepEqual(await h.manager.add([song()], 'flac'), { added: 1, skipped: 0 })
  assert.deepEqual(await h.manager.add([song()], '320k'), { added: 0, skipped: 1 })
  assert.equal(h.manager.getSnapshot().length, 3)
  assert.equal(h.runs.length, 2)
})

test('queue starts at most two transfers and advances after completion', async() => {
  const h = harness()
  await h.manager.add([song('1'), song('2'), song('3')], '128k')
  assert.equal(h.runs.length, 2)
  assert.equal(h.manager.getSnapshot()[2].status, 'waiting')
  h.complete(0)
  await until(() => h.runs.length === 3)
  assert.equal(h.manager.getSnapshot()[0].status, 'completed')
  assert.equal(h.manager.getSnapshot()[0].bytesWritten, 512)
})

test('rapid pause and resume waits for the old writer and ignores old progress', async() => {
  const h = harness({ concurrency: 1 })
  await h.manager.add([song()], '128k')
  const id = h.manager.getSnapshot()[0].id
  const paused = h.manager.pause(id)
  await tick()
  assert.equal(h.runs[0].session.isCanceled(), true)
  await h.manager.resume(id)
  assert.equal(h.runs.length, 1)
  h.runs[0].session.update('downloading', 999, 1000)
  assert.equal(h.manager.getSnapshot()[0].bytesWritten, 0)
  h.runs[0].reject(new Error('aborted'))
  await paused
  await until(() => h.runs.length === 2)
  h.runs[0].session.update('downloading', 999, 1000)
  assert.equal(h.manager.getSnapshot()[0].bytesWritten, 0)
  h.complete(1)
  await until(() => h.manager.getSnapshot()[0].status === 'completed')
})

test('remove waits for cancellation; old callbacks cannot modify a re-added task', async() => {
  const h = harness()
  await h.manager.add([song()], '128k')
  const id = h.manager.getSnapshot()[0].id
  const removal = h.manager.remove(id)
  await tick()
  assert.deepEqual(await h.manager.add([song()], '128k'), { added: 0, skipped: 1 })
  h.runs[0].reject(new Error('aborted'))
  await removal
  assert.equal(h.manager.getSnapshot().length, 0)
  await h.manager.add([song()], '128k')
  h.runs[0].session.update('downloading', 1000, 1000)
  assert.equal(h.manager.getSnapshot()[0].bytesWritten, 0)
  assert.equal(h.manager.getSnapshot()[0].status, 'resolving')
})

test('saving cannot be paused or regressed by progress; removing keeps the completed file', async() => {
  const h = harness()
  await h.manager.add([song()], '128k')
  const id = h.manager.getSnapshot()[0].id
  h.runs[0].session.update('saving', 512, 512)
  h.runs[0].session.update('downloading', 10, 512)
  await h.manager.pause(id)
  assert.equal(h.manager.getSnapshot()[0].status, 'saving')
  assert.equal(h.runs[0].session.isCanceled(), false)
  const removal = h.manager.remove(id)
  await tick()
  assert.equal(h.runs[0].session.isCanceled(), false)
  h.complete(0)
  await removal
  assert.equal(h.manager.getSnapshot().length, 0)
  // There is deliberately no deletion dependency in the queue: completed audio is retained.
})

test('persisted interrupted jobs restore paused; completed and failed jobs retain their state', async() => {
  const info = song()
  const base = { id: helpers.downloadTaskId(info, '128k'), musicInfo: info, quality: '128k', status: 'downloading', bytesWritten: 10, contentLength: 100, createdAt: 1 }
  const h = harness({ saved: [base, { ...base, id: helpers.downloadTaskId(song('2'), '128k'), musicInfo: song('2'), status: 'completed', filePath: '/Music/completed.mp3' }, { ...base, id: helpers.downloadTaskId(song('3'), '128k'), musicInfo: song('3'), status: 'error', error: 'HTTP 403' }] })
  await h.manager.init()
  assert.deepEqual(h.manager.getSnapshot().map(task => task.status), ['paused', 'completed', 'error'])
  assert.equal(h.manager.getSnapshot()[0].bytesWritten, 0)
  assert.equal(h.runs.length, 0)
  await h.manager.resumeAll()
  assert.equal(h.runs.length, 1)
  assert.equal(h.manager.getSnapshot()[2].error, 'HTTP 403')
})

test('failed storage reads can be retried and never overwrite the saved list', async() => {
  let reads = 0
  const h = harness({ load: async() => { if (++reads === 1) throw new Error('disk unavailable'); return [] } })
  await assert.rejects(h.manager.init(), /disk unavailable/)
  assert.equal(h.saves.length, 0)
  await h.manager.init()
  assert.equal(reads, 2)
})

test('queue additions do not start network requests if saving the queue fails', async() => {
  const h = harness({ save: async() => { throw new Error('disk full') } })
  await assert.rejects(h.manager.add([song()], '128k'), /disk full/)
  assert.equal(h.runs.length, 0)
  assert.equal(h.manager.getSnapshot().length, 0)
})

test('a persistence failure after exporting audio does not trigger duplicate downloads', async() => {
  let fail = false
  const h = harness({ save: async() => { if (fail) throw new Error('disk full') } })
  await h.manager.add([song()], '128k')
  await tick()
  fail = true
  h.complete(0)
  await until(() => h.storageErrors.length > 0)
  assert.equal(h.manager.getSnapshot()[0].status, 'completed')
  await h.manager.resume(h.manager.getSnapshot()[0].id)
  assert.equal(h.runs.length, 1)
})

test('concurrent resume cannot start an addition whose snapshot has not committed', async() => {
  const info = song('A')
  const saved = [{ id: helpers.downloadTaskId(info, '128k'), musicInfo: info, quality: '128k', status: 'paused', bytesWritten: 0, contentLength: 0, createdAt: 1 }]
  const firstWrite = deferred(), secondWrite = deferred()
  const writes = []
  const h = harness({ saved, save: async tasks => {
    writes.push(structuredClone(tasks))
    if (writes.length === 1) await firstWrite.promise
    if (writes.length === 2) await secondWrite.promise
  } })
  const resuming = h.manager.resume(saved[0].id)
  await until(() => writes.length === 1)
  const adding = h.manager.add([song('B')], '128k')
  const rejectedAdd = assert.rejects(adding, /disk full/)
  await tick()
  firstWrite.resolve()
  await resuming
  await until(() => writes.length >= 2)
  assert.deepEqual(h.runs.map(run => run.task.musicInfo.id), ['A'])
  assert.equal(h.manager.getSnapshot().some(task => task.musicInfo.id === 'B'), false)
  secondWrite.reject(new Error('disk full'))
  await rejectedAdd
  await tick()
  assert.equal(writes.at(-1).some(task => task.musicInfo.id === 'B'), false)
})

test('failed resume keeps a paused task directly retryable', async() => {
  const info = song()
  const saved = [{ id: helpers.downloadTaskId(info, '128k'), musicInfo: info, quality: '128k', status: 'paused', bytesWritten: 0, contentLength: 0, createdAt: 1 }]
  let fail = true
  const h = harness({ saved, save: async() => { if (fail) throw new Error('disk full') } })
  await assert.rejects(h.manager.resume(saved[0].id), /disk full/)
  assert.equal(h.manager.getSnapshot()[0].status, 'paused')
  assert.equal(h.runs.length, 0)
  fail = false
  await h.manager.resume(saved[0].id)
  assert.equal(h.runs.length, 1)
})

test('concurrent additions deduplicate pending IDs and keep only committed tasks', async() => {
  const firstWrite = deferred()
  let writes = 0
  const h = harness({ save: async() => { if (++writes === 1) await firstWrite.promise } })
  const first = h.manager.add([song('A')], '128k')
  const rejectedFirst = assert.rejects(first, /disk full/)
  await until(() => writes === 1)
  const second = h.manager.add([song('B')], '128k')
  assert.deepEqual(await h.manager.add([song('A')], '128k'), { added: 0, skipped: 1 })
  firstWrite.reject(new Error('disk full'))
  await rejectedFirst
  await second
  assert.deepEqual(h.manager.getSnapshot().map(task => task.musicInfo.id), ['B'])
  assert.deepEqual(h.runs.map(run => run.task.musicInfo.id), ['B'])
})

test('snapshot commits retain the previous queue if the new pointer cannot be saved', async() => {
  const key = '@download_tasks_v1'
  const values = new Map([[key, 'a'], [`${key}:a`, [1]]])
  let fail = true
  const mocks = {
    '@react-native-async-storage/async-storage': {
      getItem: async name => values.get(name) ?? null,
      setItem: async(name, value) => { if (fail) throw new Error('disk full'); values.set(name, value) },
    },
    '@/config/constant': { storageDataPrefix: { downloadTasks: key } },
    '@/plugins/storage': { getData: async name => values.get(name) ?? null, saveData: async(name, data) => { values.set(name, data) } },
  }
  const store = loadModule('src/core/download/storage.ts', mocks)
  assert.deepEqual(await store.loadDownloadTasks(), [1])
  await assert.rejects(store.saveDownloadTasks([2]), /disk full/)
  assert.deepEqual(await loadModule('src/core/download/storage.ts', mocks).loadDownloadTasks(), [1])
  fail = false
  await store.saveDownloadTasks([3])
  assert.deepEqual(await loadModule('src/core/download/storage.ts', mocks).loadDownloadTasks(), [3])
})

test('audio detection uses bytes, rejects error pages and checks lossless containers', () => {
  assert.equal(helpers.detectAudioFormat(Buffer.from('fLaC')).extension, 'flac')
  assert.equal(helpers.detectAudioFormat(Buffer.from('RIFFxxxxWAVE')).extension, 'wav')
  assert.equal(helpers.detectAudioFormat(Buffer.from([0xff, 0xfb, 0x90, 0])).extension, 'mp3')
  assert.equal(helpers.detectAudioFormat(Buffer.from('<html>Error</html>')), null)
  assert.equal(helpers.detectAudioFormat(Buffer.from('{"error":"not found"}')), null)
  assert.equal(helpers.isRejectedContentType('application/json; charset=utf-8'), true)
  assert.equal(helpers.matchesLosslessQuality('flac', { extension: 'mp3' }), false)
  assert.equal(helpers.matchesLosslessQuality('flac24bit', { extension: 'flac' }), true)
  assert.doesNotMatch(helpers.downloadFileName({ ...song(), name: '../Music/Bad\u0000Title', singer: '\\file' }, 'flac'), /[/\\\u0000]/)
})

function transferHarness(options = {}) {
  const files = new Map()
  const saves = [], stops = [], transfers = [], phases = []
  const bytes = options.bytes ?? Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(252)])
  const urlGate = options.urlGate
  let canceled = false
  const cancelHandlers = new Set()
  const session = {
    isCanceled: () => canceled,
    onCancel: handler => { cancelHandlers.add(handler); return () => cancelHandlers.delete(handler) },
    update: status => phases.push(status),
  }
  const nativeGate = options.nativeGate
  const mockFs = {
    mkdir: async() => {}, readDir: async() => [],
    exists: async file => files.has(file), unlink: async file => { if (options.cleanupFails) throw new Error('cache unavailable'); files.delete(file) },
    stat: async file => ({ size: files.get(file).length }),
    read: async(file, count, start) => files.get(file).subarray(start, start + count).toString('base64'),
  }
  const mocks = {
    'react-native-fs': mockFs,
    'react-native-quick-base64': { toByteArray: text => new Uint8Array(Buffer.from(text, 'base64')) },
    '@/core/music/utils': { handleGetOnlineMusicUrl: async() => urlGate ? urlGate.promise : { url: 'https://music.example/song' } },
    '@/utils/downloadFiles': { saveDownloadFile: async(...args) => { saves.push(args); if (nativeGate) await nativeGate.promise; return { path: '/Music/Song.mp3', fileName: 'Song.mp3' } } },
    '@/utils/fs': {
      temporaryDirectoryPath: '/cache',
      stopDownload: id => stops.push(id),
      downloadFile: (url, file, settings) => {
        const gate = deferred()
        transfers.push({ gate, file, settings })
        queueMicrotask(() => {
          if ((options.status ?? 200) < 300) {
            settings.begin({ statusCode: options.status ?? 200, contentLength: options.length ?? bytes.length, headers: { 'Content-Type': options.type ?? 'audio/mpeg' } })
            files.set(file, bytes)
          }
          if (!options.manual) gate.resolve({ statusCode: options.status ?? 200, bytesWritten: bytes.length })
        })
        return { jobId: transfers.length, promise: gate.promise }
      },
    },
  }
  const { runDownload } = loadModule('src/core/download/transfer.ts', mocks)
  return { run: () => runDownload({ musicInfo: song(), quality: options.quality ?? '128k' }, session), files, saves, stops, transfers, phases, cancel: () => { canceled = true; for (const handler of cancelHandlers) handler() } }
}

global.i18n = { t: key => key }

test('valid audio is saved with its detected extension and the temporary file is removed', async() => {
  const h = transferHarness({ bytes: Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(252)]), quality: 'flac' })
  assert.equal((await h.run()).bytesWritten, 256)
  assert.match(h.saves[0][1], /\.flac$/)
  assert.equal(h.files.size, 0)
})

test('HTTP errors, non-media responses, truncated files and mismatched lossless formats never export', async() => {
  for (const [options, message] of [
    [{ status: 403 }, /HTTP 403/],
    [{ type: 'text/html' }, /download_error_content/],
    [{ length: 999 }, /download_error_incomplete/],
    [{ bytes: Buffer.alloc(256, 123) }, /download_error_content/],
    [{ quality: 'flac' }, /download_error_quality/],
  ]) {
    const h = transferHarness(options)
    await assert.rejects(h.run(), message)
    assert.equal(h.saves.length, 0)
    assert.equal(h.files.size, 0)
  }
})

test('canceling URL resolution cannot start a late network transfer', async() => {
  const urlGate = deferred()
  const h = transferHarness({ urlGate })
  const running = h.run()
  h.cancel()
  await assert.rejects(running, /canceled/)
  urlGate.resolve({ url: 'https://music.example/late' })
  await tick()
  assert.equal(h.transfers.length, 0)
})

test('canceling a transfer stops its RNFS job and cleans the closed temporary file', async() => {
  const h = transferHarness({ manual: true })
  const running = h.run()
  await until(() => h.transfers.length === 1)
  h.cancel()
  h.transfers[0].gate.reject(new Error('aborted'))
  await assert.rejects(running, /aborted/)
  assert.deepEqual(h.stops, [1])
  assert.equal(h.files.size, 0)
  assert.equal(h.saves.length, 0)
})

test('cache cleanup failure cannot turn a successful export into a retryable error', async() => {
  const h = transferHarness({ cleanupFails: true })
  assert.equal((await h.run()).filePath, '/Music/Song.mp3')
  assert.equal(h.saves.length, 1)
})

test('the RNFS redirect timeout patch is narrow and idempotent', () => {
  const { patchRedirectTimeout } = require('./patch-rnfs-download.cjs')
  const input = 'connection.setConnectTimeout(5000);\n        connection.connect();'
  const output = patchRedirectTimeout(input)
  assert.match(output, /connection\.setReadTimeout\(param\.readTimeout\)/)
  assert.equal(patchRedirectTimeout(output), output)
  assert.throws(() => patchRedirectTimeout('unknown upstream implementation'), /implementation changed/)
})

test('late native progress cannot revert an export back to downloading', async() => {
  const nativeGate = deferred()
  const h = transferHarness({ nativeGate })
  const running = h.run()
  await until(() => h.saves.length === 1)
  assert.equal(h.phases.at(-1), 'saving')
  h.transfers[0].settings.progress({ bytesWritten: 10, contentLength: 256 })
  assert.equal(h.phases.at(-1), 'saving')
  nativeGate.resolve()
  await running
})
