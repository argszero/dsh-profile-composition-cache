/**
 * File stamping: the cache's fast trigger.
 *
 * A composition is a pure function of the files it read, so "has any of them
 * changed?" is the whole validity question the disk can answer. Fields are
 * compared rather than the content, because content means re-reading the very
 * files the cache exists to stop re-reading: the modification time, the size,
 * and the inode.
 *
 * The inode is not decoration. A writer that replaces a file by rename (which
 * is how every atomic writer works, including the harness's own) publishes a
 * new inode, so the change is visible even if the replacement happens to carry
 * the same length and the timestamp has not moved on.
 *
 * **Inside an `.asar` there is no such file to stamp.** Electron's node-side
 * shim mints an entry's `ino` as `++nextInode` — a process-local counter — and
 * its `mtimeMs` from a `Date` captured once when the shim loaded. The same entry
 * therefore reports ino 1, then 2, then 3 on consecutive calls and never agrees
 * with itself, so a stamp taken from an entry path cannot hold for a single
 * re-check. On the desktop build, where 26 of 135 watched paths live inside
 * `app.asar`, that pins the whole composition to a miss on every call.
 *
 * The identity moves to where the file actually is: the archive. Its real
 * `mtimeMs`/`size`/`ino` are stable across calls and move when the archive is
 * rebuilt, so the rename rationale survives in the only place it can still mean
 * anything — nothing publishes *into* a sealed archive, but the archive itself
 * is republished whenever the application updates. The entry's own byte length
 * is recorded beside it, because that is a fact the archive's stat does not
 * carry: a rebuild that preserved the timestamp and the total size would
 * otherwise be invisible.
 *
 * An unpacked entry (`<archive>.unpacked/<path>`) is a real file and is stamped
 * as one. Whether an archive has an unpacked side is a property of the archive,
 * so it is asked once per call — see {@link ArchiveMemo}.
 *
 * @module @argszero/dsh-profile-composition-cache/stamps
 */

import { statSync } from 'node:fs'
import type { FileStamp, RealIdentity, RecordedFile, StampReader, StampReaders, Stamps } from './types.ts'

/**
 * This plugin's rule for what counts as a path inside an archive: the `.asar`
 * extension followed by a separator or the end of the string.
 *
 * Deliberately stricter than Electron's own pre-check (`/\.asar/i`), which then
 * hands the split to native code. This plugin treats `notes.asar.txt` as a plain
 * file because that is what it is; on an archive path the two agree.
 */
const ARCHIVE_SEGMENT = /\.asar(?=[\\/]|$)/i

/**
 * What one call learns about one archive, so it is paid for once instead of per
 * entry.
 *
 * Two facts are per-archive: the archive's own identity (the thing every entry
 * inside it stamps under), and whether `<archive>.unpacked` exists at all. A
 * packed-only archive — the shape of a bundle mounted from `app.asar` — answers
 * both with two stats no matter how many of its entries are watched.
 */
interface ArchiveMemo {
  /** The archive file's real identity, or `undefined` when it is not on disk. */
  identity: RealIdentity | undefined
  /**
   * Whether `<archive>.unpacked` exists: `undefined` until asked, then a
   * boolean. When `false` no entry in this archive can be unpacked, so the
   * per-entry probe is skipped; when `true` each entry still has to be probed,
   * because a single archive can hold both packed and unpacked entries.
   */
  unpackedDir: boolean | undefined
}

/**
 * The identity of a real file, read the way the platform reports it.
 *
 * `process.noAsar` is Electron's own escape hatch: the shim tests it on every
 * call (`isAsarDisabled()`) and steps aside, so the stat that comes back is the
 * one the filesystem holds rather than the one the shim fabricates. It is set
 * for the duration of one synchronous stat and restored at once — no `await`
 * runs inside, so nothing else in the process can observe the change.
 * @param path - a path that exists on real disk.
 * @returns its identity, or `undefined` when the file is not there.
 */
const readReal: StampReader = path => {
  const holder = process as unknown as { noAsar?: boolean | undefined }
  const previous = holder.noAsar
  holder.noAsar = true
  try {
    const stats = statSync(path, { throwIfNoEntry: false })
    return stats === undefined ? undefined : { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino }
  } finally {
    holder.noAsar = previous
  }
}

/**
 * The identity of one path, as the runtime's own `statSync` reports it —
 * Electron's shim included, so an entry inside an archive answers with a minted
 * inode. Used for the entry's byte length, which the shim does report honestly,
 * and for paths that are not inside an archive at all.
 *
 * Absence and unreadability stay two different answers here: `ENOENT` and
 * `ENOTDIR` come back as `undefined`, and every other error — a permission
 * denial on a path component, for instance — still throws. That distinction is
 * the plugin's, not this reader's convenience: a set recorded as "absent" holds
 * forever, because the next check reads the same absence.
 */
const readDirect: StampReader = path => {
  // The shim answers `null` rather than `undefined` for a missing path under
  // `throwIfNoEntry: false`; that is the same absence `undefined` reports.
  const stats = statSync(path, { throwIfNoEntry: false }) as { mtimeMs: number, size: number, ino: number } | null | undefined
  return stats == null ? undefined : { mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino }
}

/** The readings the plugin uses: the shipped `fs.statSync`, with the shim stepped around for real files. */
const DEFAULT_READERS: StampReaders = { real: readReal, direct: readDirect }

/**
 * Where Electron keeps an entry that was written beside the archive instead of
 * packed into it.
 * @param path - the entry's path inside the archive.
 * @param at - the index just past the `.asar` segment.
 * @returns the path the same entry would have on real disk.
 */
function unpackedOf(path: string, at: number): string {
  const extension = path.slice(at - 5, at)
  return `${path.slice(0, at - 5)}${extension}.unpacked${path.slice(at)}`
}

/**
 * One entry's length as the runtime reports it, with the shim's own failures
 * absorbed.
 *
 * This is the one place an error is turned into absence, and it is narrow on
 * purpose: a sealed archive can refuse to open, which says nothing about the
 * rest of the profile, and an entry that cannot be measured is an entry the
 * composition did not read. Every real file outside an archive keeps throwing,
 * so "unreadable" never becomes "absent" there.
 * @param readers - how to read a path as the runtime reports it.
 * @param path - the entry's path inside the archive.
 * @returns its identity, or `undefined` when the archive will not answer.
 */
function readEntry(readers: StampReaders, path: string): RealIdentity | undefined {
  try {
    return readers.direct(path)
  } catch {
    return undefined
  }
}

/**
 * Read one file's identity.
 *
 * For a path inside an archive the identity is the archive's, plus the entry's
 * own byte length as the archive header records it: the archive cannot be
 * rebuilt without moving at least one of those four, so the comparison stays
 * exact without ever consulting a counter that resets per call.
 * @param path - absolute path of the file.
 * @param memos - an optional per-call memo, so every entry of one archive shares
 *   that archive's identity and its unpacked-dir answer instead of re-reading
 *   both.
 * @param readers - how to read a real file and how to read a path as the
 *   runtime reports it; injected only so a test can supply the shim's own
 *   behaviour on a host that has no archive to stat.
 * @returns its stamp, or `undefined` when the file does not exist.
 */
export function stampOf(path: string, memos?: Map<string, ArchiveMemo>, readers: StampReaders = DEFAULT_READERS): FileStamp | undefined {
  const match = ARCHIVE_SEGMENT.exec(path)
  if (match === null) {
    // `throwIfNoEntry: false` turns the absent case into `undefined`; every
    // other error (a permission denial, a path component that is not a
    // directory) keeps throwing, and `stampsHold` reads a throw as a change.
    const stats = readers.direct(path)
    if (stats === undefined) return undefined
    return { path, mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino }
  }

  const at = match.index + match[0].length
  const archive = path.slice(0, at)

  let memo = memos?.get(archive)
  if (memo === undefined) {
    memo = { identity: undefined, unpackedDir: undefined }
    memos?.set(archive, memo)
  }

  // Whether this archive has an unpacked side is asked at most once per call. A
  // packed-only archive skips the per-entry probe entirely; a mixed one still
  // has to probe each entry, because packed and unpacked entries coexist.
  if (memo.unpackedDir === undefined) memo.unpackedDir = readers.real(`${archive}.unpacked`) !== undefined
  if (memo.unpackedDir) {
    // An unpacked entry is a real file beside the archive: its own identity is
    // the right one, and reading it never touches the archive.
    const unpacked = readers.real(unpackedOf(path, at))
    if (unpacked !== undefined) return { path, ...unpacked }
  }

  const entry = readEntry(readers, path)
  if (entry === undefined) return undefined

  if (memo.identity === undefined) memo.identity = readers.real(archive)
  if (memo.identity === undefined) return undefined
  // `via` names the archive the three fields describe; `sameIdentity` does not
  // compare it because the archive is derived from the path, so for one recorded
  // path it can never disagree with itself.
  return { path, ...memo.identity, via: archive, entrySize: entry.size }
}

/**
 * Whether two readings describe the same file.
 *
 * `path` is not compared: both readings are of the path the caller asked for.
 * `entrySize` is compared as one more field, so a reading that has it and one
 * that does not are different — which is right, because the two are talking
 * about different things.
 * @param recorded - the identity recorded when the composition was built.
 * @param current - the identity now.
 */
function sameIdentity(recorded: FileStamp, current: FileStamp): boolean {
  return recorded.mtimeMs === current.mtimeMs
    && recorded.size === current.size
    && recorded.ino === current.ino
    && recorded.entrySize === current.entrySize
}

/**
 * Record the identity of every file in an input set, in first-seen order.
 *
 * Paths repeat in practice — a bundle's patch file listed twice, the profile
 * manifest also reachable as a bundle's — and a stamp set is a set: duplicates
 * are dropped so that a call validates each file exactly once.
 * @param paths - absolute paths of the files the composition read.
 * @param readers - how to read a real file; see {@link stampOf}.
 * @returns the recorded set.
 */
export function stampAll(paths: readonly string[], readers: StampReaders = DEFAULT_READERS): Stamps {
  const seen = new Set<string>()
  const recorded: RecordedFile[] = []
  // Shared across every path in the set: entries of one archive share its
  // identity and its unpacked-dir answer, so one stat of each serves them all.
  const memos = new Map<string, ArchiveMemo>()
  for (const path of paths) {
    if (seen.has(path)) continue
    seen.add(path)
    recorded.push({ path, stamp: stampOf(path, memos, readers) })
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
 * @param readers - how to read a real file; see {@link stampOf}.
 * @returns `true` when nothing moved.
 */
export function stampsHold(stamps: Stamps, readers: StampReaders = DEFAULT_READERS): boolean {
  const memos = new Map<string, ArchiveMemo>()
  for (const { path, stamp } of stamps) {
    let current: FileStamp | undefined
    try {
      current = stampOf(path, memos, readers)
    } catch {
      return false
    }
    if (stamp === undefined) {
      if (current !== undefined) return false
      continue
    }
    if (current === undefined) return false
    if (!sameIdentity(stamp, current)) return false
  }
  return true
}
