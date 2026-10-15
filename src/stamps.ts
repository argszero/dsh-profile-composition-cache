/**
 * File stamping: the cache's fast trigger.
 *
 * A composition is a pure function of the files it read, so "has any of them
 * changed?" is the whole validity question the disk can answer. Three fields
 * are compared rather than the content, because content means re-reading the
 * very files the cache exists to stop re-reading: the modification time, the
 * size, and the inode.
 *
 * The inode is not decoration. A writer that replaces a file by rename (which
 * is how every atomic writer works, including the harness's own) publishes a
 * new inode, so the change is visible even if the replacement happens to carry
 * the same length and the timestamp has not moved on.
 *
 * @module @argszero/dsh-profile-composition-cache/stamps
 */

import { statSync } from 'node:fs'
import type { FileStamp, RecordedFile, Stamps } from './types.ts'

/**
 * Read one file's identity.
 * @param path - absolute path of the file.
 * @returns its stamp, or `undefined` when the file does not exist.
 */
export function stampOf(path: string): FileStamp | undefined {
  // `throwIfNoEntry: false` turns the absent case into `undefined`; every other
  // error (a permission denial, a path component that is not a directory) keeps
  // throwing, and `stampsHold` reads a throw as a change.
  const stats = statSync(path, { throwIfNoEntry: false })
  if (stats === undefined) return undefined
  return { path, mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino }
}

/**
 * Record the identity of every file in an input set, in first-seen order.
 *
 * Paths repeat in practice — a bundle's patch file listed twice, the profile
 * manifest also reachable as a bundle's — and a stamp set is a set: duplicates
 * are dropped so that a call validates each file exactly once.
 * @param paths - absolute paths of the files the composition read.
 * @returns the recorded set.
 */
export function stampAll(paths: readonly string[]): Stamps {
  const seen = new Set<string>()
  const recorded: RecordedFile[] = []
  for (const path of paths) {
    if (seen.has(path)) continue
    seen.add(path)
    recorded.push({ path, stamp: stampOf(path) })
  }
  return recorded
}

/**
 * Whether every recorded file still has the identity it had when the
 * composition was built.
 *
 * A file that cannot be stat-ed at all — removed between the record and the
 * check, or made unreadable — counts as changed. Over-invalidating costs one
 * recomposition; under-invalidating serves a configuration the user has already
 * replaced.
 * @param stamps - the recorded input set.
 * @returns `true` when nothing moved.
 */
export function stampsHold(stamps: Stamps): boolean {
  for (const { path, stamp } of stamps) {
    let current: FileStamp | undefined
    try {
      current = stampOf(path)
    } catch {
      return false
    }
    if (stamp === undefined) {
      if (current !== undefined) return false
      continue
    }
    if (current === undefined) return false
    if (current.mtimeMs !== stamp.mtimeMs || current.size !== stamp.size || current.ino !== stamp.ino) return false
  }
  return true
}
