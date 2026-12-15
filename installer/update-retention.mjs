import {lstat, readdir, realpath, rm} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {absolute, below, guard, pathKey} from '../src/deployment-bundle/lib/fs.mjs'

async function checkTree(directory) {
  const pending = [directory]
  while (pending.length) {
    const root = pending.pop()
    if (pathKey(await realpath(root)) !== pathKey(root)) throw Error('UPDATE_CLEANUP_LINK')
    for (const entry of await readdir(root, {withFileTypes:true})) {
      if (entry.isDirectory()) pending.push(join(root, entry.name))
      else if (!entry.isFile()) throw Error('UPDATE_CLEANUP_LINK')
    }
  }
}

/** Callers supply owned directories from their verified receipts. */
export async function pruneUpdateDirectories(entries, protectedPaths) {
  const removed = [], pending = []
  for (const entry of entries) {
    try {
      const path = absolute(entry.path), parent = absolute(entry.parent)
      if (pathKey(dirname(path)) !== pathKey(parent) || protectedPaths.some(raw => {
        const keep = absolute(raw)
        return pathKey(path) === pathKey(keep) || below(keep, path) || below(path, keep)
      })) throw Error('UPDATE_CLEANUP_OUT_OF_SCOPE')
      await guard(path)
      const info = await lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (!info) continue
      if (!info.isDirectory()) throw Error('UPDATE_CLEANUP_NOT_DIRECTORY')
      await checkTree(path)
      await entry.check?.()
      await guard(path, {allowMissing:false})
      const current = await lstat(path)
      if (current.ino !== info.ino || current.dev !== info.dev || !current.isDirectory()) throw Error('UPDATE_CLEANUP_CHANGED')
      await rm(path, {recursive:true,force:false,maxRetries:2})
      removed.push(path)
    } catch (error) {
      const reason = error.code ?? error.message
      pending.push({path:entry.path,code:/^[A-Z][A-Z0-9_]{2,100}$/u.test(reason) ? reason : 'UPDATE_CLEANUP_FAILED'})
    }
  }
  return {status:pending.length ? 'deferred' : 'completed', removed, pending}
}
