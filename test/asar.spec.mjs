/**
 * The case that made the cache miss on the desktop build: an input that lives
 * inside an `.asar`.
 *
 * Electron's shim fabricates two of the three stamp fields for such a path —
 * `ino` is `++nextInode`, a process-local counter, and `mtimeMs` comes from a
 * `Date` captured once at load — so a stamp taken from the entry can never hold
 * for even one re-check. 26 of 135 watched paths are inside `app.asar` on a
 * packaged desktop install, which pins the whole composition to a miss.
 *
 * The fixture reproduces the shim rather than describing it: a stat double that
 * increments a counter **per call** for `.asar` paths, and a real-disk reader
 * that refuses to pretend an archive is a directory, exactly as the shim does.
 * Neither is the shim; both behave like it in the only two ways the stamp can
 * observe.
 *
 * @module test/asar.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stampAll, stampOf, stampsHold } from '../lib/index.js'

/** The archive's real identity in the fixture; stable across calls, as a real one is. */
const ARCHIVE = { mtimeMs: 1_700_000_000_000, size: 4096, ino: 1125899907614704 }

/**
 * A stat double that behaves the way the runtime does on a machine with an
 * archive: `direct` mints a fresh inode and a load-time timestamp per call,
 * `real` answers from the fixture and refuses the archive-internal path, which
 * on real disk does not exist.
 */
function shimFixture(options = {}) {
  const archive = { ...ARCHIVE, ...options.archive }
  const entries = new Map(Object.entries(options.entries ?? {
    [`${options.archivePath}\\dsh\\package.json`]: 18905,
    [`${options.archivePath}\\dsh\\lib\\main.js`]: 848505,
  }))
  let minted = 0
  const stats = []
  return {
    archive,
    stats,
    readers: {
      real: path => {
        if (path === options.archivePath) return archive
        const size = entries.get(path)
        return size === undefined ? undefined : { mtimeMs: archive.mtimeMs, size, ino: ARCHIVE.ino }
      },
      direct: path => {
        stats.push(path)
        const size = entries.get(path)
        if (size !== undefined) return { mtimeMs: (minted += 0, Date.now()), size, ino: ++minted }
        return path === options.archivePath
          // The shim reports the archive's own root as a directory of size 0.
          ? { mtimeMs: Date.now(), size: 0, ino: ++minted }
          : undefined
      },
    },
  }
}

const ARCHIVE_PATH = join('D:', 'app', 'resources', 'app.asar')
const ENTRY_A = join(ARCHIVE_PATH, 'dsh', 'package.json')
const ENTRY_B = join(ARCHIVE_PATH, 'dsh', 'lib', 'main.js')
const REAL_FILE = join('D:', 'profile', 'cordis.patch.yml')

test('an entry inside an archive stamps under the archive, not under a minted inode', () => {
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamp = stampOf(ENTRY_A, new Map(), fixture.readers)
  assert.equal(stamp.via, ARCHIVE_PATH, 'the identity is the archive that holds the entry')
  assert.equal(stamp.ino, ARCHIVE.ino, 'the inode is the real one, not a counter')
  assert.equal(stamp.size, ARCHIVE.size)
  assert.equal(stamp.entrySize, 18905, "the entry's own length is recorded beside it")
})

test('two readings of the same entry agree, which is the whole bug', () => {
  // Against 0.1.0 this is the failing assertion: the entry's own ino moved
  // between the two calls, so the set never held and the composition missed
  // forever.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A, ENTRY_B], fixture.readers)
  assert.equal(stampsHold(stamps, fixture.readers), true, 'a stable archive holds')
})

test('the shim really does mint a new inode per call, so the fixture is not vacuous', () => {
  // Proves the fixture reproduces the defect rather than assuming it: the direct
  // reader — what 0.1.0 stamped — disagrees with itself on consecutive calls.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const first = fixture.readers.direct(ENTRY_A)
  const second = fixture.readers.direct(ENTRY_A)
  assert.notEqual(first.ino, second.ino, 'the fabricated inode drifts on every call')
  assert.equal(first.size, second.size, 'while the size stays honest')
})

test('one archive costs one stat per call, however many entries are stamped', () => {
  // The other half of the report: 26 drifting paths meant 26 stats per check,
  // and the same 26 again on the next call. Entries of one archive share it.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A, ENTRY_B], fixture.readers)
  const counted = []
  const counting = {
    real: path => { if (path === ARCHIVE_PATH) counted.push(path); return fixture.readers.real(path) },
    direct: fixture.readers.direct,
  }
  assert.equal(stampsHold(stamps, counting), true)
  assert.equal(counted.length, 1, 'the archive is stat-ed once for both entries')
})

test('a rebuilt archive is a change, even when its size and timestamp were preserved', () => {
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A], fixture.readers)
  // Rebuilt: same total size, same mtime, same inode (an in-place rewrite), but
  // the entry moved — which only the recorded entry length can see.
  fixture.archive.size = ARCHIVE.size
  const rebuilt = { ...fixture.readers, real: path => path === ARCHIVE_PATH ? { ...ARCHIVE } : fixture.readers.real(path) }
  assert.equal(stampsHold(stamps, rebuilt), true, 'the untouched archive still holds')
  const shorter = { real: path => path === ARCHIVE_PATH ? { ...ARCHIVE } : undefined, direct: path => path === ENTRY_A ? { mtimeMs: ARCHIVE.mtimeMs, size: 12000, ino: 99 } : fixture.readers.direct(path) }
  assert.equal(stampsHold(stamps, shorter), false, 'a shorter entry is a change')
})

test('an unpacked entry is stamped as the real file it is', () => {
  // `app.asar.unpacked/...` exists on disk, so its own identity is the honest
  // one and the archive is not consulted at all.
  const dir = mkdtempSync(join(tmpdir(), 'dsh-asar-'))
  try {
    const unpacked = join(dir, 'app.asar.unpacked', 'native.node')
    mkdirSync(join(dir, 'app.asar.unpacked'), { recursive: true })
    writeFileSync(unpacked, 'x'.repeat(2048))
    const archivePath = join(dir, 'app.asar')
    const entry = join(archivePath, 'native.node')
    // The archive itself is absent; only the unpacked copy exists, which is the
    // shape a published archive with `unpacked: true` has.
    const stamp = stampOf(entry)
    assert.equal(stamp.via, undefined, 'a real file is stamped as itself')
    assert.equal(stamp.size, 2048)
    assert.equal(stampsHold(stampAll([entry])), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a path that is not inside an archive is stamped exactly as before', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-asar-'))
  try {
    const path = join(dir, 'cordis.patch.yml')
    writeFileSync(path, '[]\n')
    const stamp = stampOf(path)
    assert.equal(stamp.via, undefined)
    assert.equal(stamp.entrySize, undefined)
    assert.equal(stampsHold(stampAll([path])), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a file named like an archive is not treated as one', () => {
  // `notes.asar.txt` contains the extension but is a plain file: the shim's own
  // matcher requires a separator or the end of the string after it.
  const dir = mkdtempSync(join(tmpdir(), 'dsh-asar-'))
  try {
    const path = join(dir, 'notes.asar.txt')
    writeFileSync(path, 'plain')
    assert.equal(stampOf(path).via, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an entry in an archive that is gone is a change, not a crash', () => {
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A], fixture.readers)
  const gone = { real: () => undefined, direct: () => undefined }
  assert.equal(stampsHold(stamps, gone), false)
})

test('a real path is unaffected by the archive rules', () => {
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH, entries: { [REAL_FILE]: 12 } })
  const stamp = stampOf(REAL_FILE, new Map(), fixture.readers)
  assert.equal(stamp.via, undefined, 'a path with no .asar segment is never redirected')
})
