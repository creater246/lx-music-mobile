import { downloadTaskId, restoreDownloadTasks } from './helpers'
import type { DownloadResult, DownloadSession, DownloadTask } from './types'

export interface DownloadDependencies {
  load: () => Promise<unknown>
  save: (tasks: DownloadTask[]) => Promise<void>
  qualities: (musicInfo: LX.Music.MusicInfoOnline) => LX.Quality[]
  run: (task: DownloadTask, session: DownloadSession) => Promise<DownloadResult>
  onPersistenceError: (error: unknown) => void
}

interface Attempt {
  canceled: boolean
  cancelHandlers: Set<() => void>
  done: Promise<void>
  finish: () => void
}

/** The queue is independent of React Native so lifecycle and cancellation races can be tested. */
export class DownloadManager {
  private tasks: DownloadTask[] = []
  private readonly listeners = new Set<() => void>()
  private readonly attempts = new Map<string, Attempt>()
  private readonly removing = new Set<string>()
  private readonly pendingAdditions = new Set<string>()
  private initPromise?: Promise<void>
  private writeTail = Promise.resolve()

  constructor(private readonly dependencies: DownloadDependencies, private readonly concurrency = 2) {}

  getSnapshot = () => this.tasks

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  init = async(): Promise<void> => {
    if (!this.initPromise) {
      this.initPromise = this.dependencies.load().then(value => {
        this.tasks = restoreDownloadTasks(value)
        this.notify()
      }).catch((error: unknown) => {
        // A transient read failure must never turn into overwriting the saved queue with an empty one.
        this.initPromise = undefined
        throw error
      })
    }
    return this.initPromise
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  private find(id: string) {
    return this.tasks.find(task => task.id === id)
  }

  private update(id: string, patch: Partial<DownloadTask>) {
    this.tasks = this.tasks.map(task => task.id === id ? { ...task, ...patch } : task)
    this.notify()
  }

  private async enqueueWrite(write: () => Promise<void>) {
    const result = this.writeTail.catch(() => {}).then(write)
    this.writeTail = result
    return result
  }

  private async persist() {
    // Read at execution time, so a queued write cannot resurrect an older list after an add/remove.
    return this.enqueueWrite(async() => this.dependencies.save(this.tasks))
  }

  private persistStatus() {
    void this.persist().catch(this.dependencies.onPersistenceError)
  }

  add = async(musicInfos: LX.Music.MusicInfoOnline[], quality: LX.Quality, directory?: string) => {
    await this.init()
    const additions: DownloadTask[] = []
    const ids = new Set(this.tasks.map(task => task.id))
    let skipped = 0
    for (const musicInfo of musicInfos) {
      const id = downloadTaskId(musicInfo, quality)
      if (ids.has(id) || this.pendingAdditions.has(id) || this.removing.has(id) || !this.dependencies.qualities(musicInfo).includes(quality)) {
        skipped++
        continue
      }
      ids.add(id)
      additions.push({
        id,
        // Library metadata can be modified by playback. Keep a separate serializable copy.
        musicInfo: JSON.parse(JSON.stringify(musicInfo)) as LX.Music.MusicInfoOnline,
        quality,
        directory: directory === '' ? undefined : directory,
        status: 'waiting',
        bytesWritten: 0,
        contentLength: 0,
        createdAt: Date.now(),
      })
    }
    if (additions.length) {
      for (const task of additions) this.pendingAdditions.add(task.id)
      try {
        // Keep uncommitted additions out of the schedulable list. A concurrent resume/completion
        // may pump the queue while this write waits, but cannot start an unsaved task.
        await this.enqueueWrite(async() => {
          await this.dependencies.save([...this.tasks, ...additions])
          this.tasks = [...this.tasks, ...additions]
          this.notify()
        })
      } finally {
        for (const task of additions) this.pendingAdditions.delete(task.id)
      }
      this.pump()
    }
    return { added: additions.length, skipped }
  }

  private pump() {
    for (const task of this.tasks) {
      if (this.attempts.size >= this.concurrency) break
      if (task.status !== 'waiting' || this.attempts.has(task.id) || this.removing.has(task.id)) continue
      this.start(task)
    }
  }

  private start(task: DownloadTask) {
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    const attempt: Attempt = { canceled: false, cancelHandlers: new Set(), done, finish }
    this.attempts.set(task.id, attempt)
    this.update(task.id, { status: 'resolving', bytesWritten: 0, contentLength: 0, error: undefined })
    this.persistStatus()
    const isLive = () => this.attempts.get(task.id) === attempt && !attempt.canceled &&
      ['resolving', 'downloading', 'saving'].includes(this.find(task.id)?.status ?? '')
    const session: DownloadSession = {
      isCanceled: () => !isLive(),
      onCancel: handler => {
        if (attempt.canceled) handler()
        else attempt.cancelHandlers.add(handler)
        return () => { attempt.cancelHandlers.delete(handler) }
      },
      update: (status, bytesWritten, contentLength) => {
        if (!isLive()) return
        const previous = this.find(task.id)!
        if (previous.status === 'saving' && status !== 'saving') return
        const patch: Partial<DownloadTask> = { status }
        if (bytesWritten != null) patch.bytesWritten = Math.max(0, bytesWritten)
        if (contentLength != null) patch.contentLength = Math.max(0, contentLength)
        this.update(task.id, patch)
        // Progress is UI-only; persist state changes, not every network event.
        if (previous.status !== status) this.persistStatus()
      },
    }
    void this.execute(task, attempt, session).finally(() => {
      attempt.cancelHandlers.clear()
      if (this.attempts.get(task.id) === attempt) this.attempts.delete(task.id)
      attempt.finish()
      this.pump()
    })
  }

  private async execute(task: DownloadTask, attempt: Attempt, session: DownloadSession) {
    try {
      const result = await this.dependencies.run(task, session)
      if (session.isCanceled()) return
      this.update(task.id, {
        status: 'completed',
        fileName: result.fileName,
        filePath: result.filePath,
        bytesWritten: result.bytesWritten,
        contentLength: result.bytesWritten,
        error: undefined,
      })
    } catch (error: unknown) {
      if (attempt.canceled || this.attempts.get(task.id) !== attempt) return
      this.update(task.id, {
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    }
    // A disk error after a successful export must not mark the audio as failed and cause a duplicate retry.
    await this.persist().catch(this.dependencies.onPersistenceError)
  }

  private cancel(attempt?: Attempt) {
    if (!attempt || attempt.canceled) return
    attempt.canceled = true
    for (const handler of attempt.cancelHandlers) {
      try { handler() } catch {}
    }
    attempt.cancelHandlers.clear()
  }

  pause = async(id: string) => {
    await this.init()
    const task = this.find(id)
    if (!task || this.removing.has(id) || ['completed', 'saving', 'error', 'paused'].includes(task.status)) return
    const attempt = this.attempts.get(id)
    this.cancel(attempt)
    this.update(id, { status: 'paused' })
    await this.persist()
    // Wait for the writer to close before allowing its temporary file to be cleaned up.
    await attempt?.done
  }

  resume = async(id: string) => {
    await this.init()
    await this.enqueueWrite(async() => {
      const task = this.find(id)
      if (!task || this.removing.has(id) || !['paused', 'error'].includes(task.status)) return
      if (!this.dependencies.qualities(task.musicInfo).includes(task.quality)) throw new Error('The current music source does not support this quality')
      const resumed: DownloadTask = { ...task, status: 'waiting', bytesWritten: 0, contentLength: 0, error: undefined }
      await this.dependencies.save(this.tasks.map(item => item === task ? resumed : item))
      // Removal may have finished while saving. Never recreate its record or overwrite a newer task.
      if (this.find(id) === task && !this.removing.has(id)) {
        this.tasks = this.tasks.map(item => item === task ? resumed : item)
        this.notify()
      }
    })
    this.pump()
  }

  remove = async(id: string) => {
    await this.init()
    if (this.removing.has(id)) return
    this.removing.add(id)
    try {
      const attempt = this.attempts.get(id)
      // Saving is an indivisible export. Let it finish, retain the file, then remove its record.
      if (this.find(id)?.status !== 'saving') this.cancel(attempt)
      await attempt?.done
      this.tasks = this.tasks.filter(task => task.id !== id)
      this.notify()
      await this.persist()
    } finally {
      this.removing.delete(id)
      this.pump()
    }
  }

  pauseAll = async() => {
    await this.init()
    await Promise.all(this.tasks.map(async task => this.pause(task.id)))
  }

  resumeAll = async() => {
    await this.init()
    // Failed tasks need individual review/retry; resuming everything should not repeat permanent errors.
    await Promise.all(this.tasks.filter(task => task.status === 'paused').map(async task => this.resume(task.id)))
  }
}
