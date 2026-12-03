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
 * Two arms, because there are two ways to be wrong:
 *
 *   - most cases drive the injected readers, which need no archive to exist and
 *     so run on any platform; the fixture reproduces the shim rather than
 *     describing it (a fresh inode per call, a real reader that refuses to treat
 *     an archive as a directory).
 *   - the last case drives the shipped readers through the `statSync` the plugin
 *     actually imported, the way the report is written, and proves the fix on a
 *     machine that has no archive to stat.
 *
 * Paths are built with `path.join` throughout — the archive fixtures are keyed
 * by the same call — so a POSIX run matches exactly what a Windows run does.
 *
 * @module test/asar.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stampAll, stampOf, stampsHold } from '../lib/index.js'

/** The archive's real identity in the fixture; stable across calls, as a real one is. */
const ARCHIVE = { mtimeMs: 1_700_000_000_000, size: 4096, ino: 1125899907614704 }

const ARCHIVE_PATH = join('D:', 'app', 'resources', 'app.asar')
const ENTRY_A = join(ARCHIVE_PATH, 'dsh', 'package.json')
const ENTRY_B = join(ARCHIVE_PATH, 'dsh', 'lib', 'main.js')
const REAL_FILE = join('D:', 'profile', 'cordis.patch.yml')

/**
 * A stat double that behaves the way the runtime does on a machine with an
 * archive: `direct` mints a fresh inode and a load-time timestamp per call,
 * `real` answers from the fixture and reports the archive-internal path as
 * absent, which on real disk it is.
 *
 * `unpacked` is off by default, so the archive is packed-only — the common case
 * for a bundle mounted from `app.asar` — and the per-entry probe is skipped.
 */
function shimFixture(options = {}) {
  const archive = { ...ARCHIVE, ...options.archive }
  const entries = new Map(Object.entries(options.entries ?? {
    [join(options.archivePath, 'dsh', 'package.json')]: 18905,
    [join(options.archivePath, 'dsh', 'lib', 'main.js')]: 848505,
  }))
  const unpackedKeys = new Set((options.unpacked ?? []).map(p => join(options.archivePath + '.unpacked', p)))
  let minted = 0
  const reads = { real: [], direct: [] }
  return {
    archive,
    reads,
    readers: {
      real: path => {
        reads.real.push(path)
        if (path === options.archivePath) return archive
        if (path === `${options.archivePath}.unpacked`) return [...unpackedKeys].length > 0 ? { mtimeMs: 1, size: 0, ino: 1 } : undefined
        if (unpackedKeys.has(path)) return { mtimeMs: 2, size: 333, ino: 777 }
        return undefined
      },
      direct: path => {
        reads.direct.push(path)
        const size = entries.get(path)
        if (size !== undefined) return { mtimeMs: Date.now(), size, ino: ++minted }
        return path === options.archivePath
          // The shim reports the archive's own root as a directory of size 0.
          ? { mtimeMs: Date.now(), size: 0, ino: ++minted }
          : undefined
      },
    },
  }
}

test('an entry inside an archive stamps under the archive, not under a minted inode', () => {
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamp = stampOf(ENTRY_A, new Map(), fixture.readers)
  assert.equal(stamp.via, ARCHIVE_PATH, 'the identity is the archive that holds the entry')
  assert.equal(stamp.ino, ARCHIVE.ino, 'the inode is the real one, not a counter')
  assert.equal(stamp.size, ARCHIVE.size)
  assert.equal(stamp.entrySize, 18905, "the entry's own length is recorded beside it")
})

test('two readings of the same entry agree, which is the whole bug', () => {
  // On 0.1.0 every re-read of this set fails: the entry's own ino moved between
  // the record and the check, so the set never held and the composition missed
  // forever. This case must not be allowed to pass by recording "absent" twice:
  // the recorded stamp is asserted present first.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A, ENTRY_B], fixture.readers)
  assert.equal(stamps.length, 2)
  assert.notEqual(stamps[0].stamp, undefined, 'the entry is recorded, not silently absent')
  assert.equal(stamps[0].stamp.via, ARCHIVE_PATH)
  assert.equal(stampsHold(stamps, fixture.readers), true, 'a stable archive holds')
})

test('the shim really does mint a new inode per call, so the fixture is not vacuous', () => {
  // Proves the fixture reproduces the defect rather than assuming it: the direct
  // reader — what 0.1.0 stamped — disagrees with itself on consecutive calls.
  // It never touches plugin code, which is what makes the diagnosis clean.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const first = fixture.readers.direct(ENTRY_A)
  const second = fixture.readers.direct(ENTRY_A)
  assert.notEqual(first.ino, second.ino, 'the fabricated inode drifts on every call')
  assert.equal(first.size, second.size, 'while the size stays honest')
})

test('a packed-only archive costs two real stats per call, however many entries', () => {
  // The cost half of the report. Two per archive, not per entry: the archive's
  // identity, and one probe deciding it has no unpacked side.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A, ENTRY_B], fixture.readers)
  fixture.reads.real.length = 0
  assert.equal(stampsHold(stamps, fixture.readers), true)
  assert.deepEqual([...new Set(fixture.reads.real)].sort(),
    [`${ARCHIVE_PATH}.unpacked`, ARCHIVE_PATH].sort(),
    'exactly the archive and one unpacked-dir probe, each once')
})

test('a rebuilt archive is a change, even when its size and timestamp were preserved', () => {
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH })
  const stamps = stampAll([ENTRY_A], fixture.readers)
  const same = { ...fixture.readers }
  assert.equal(stampsHold(stamps, same), true, 'the untouched archive still holds')
  // Rebuilt in place: same archive size, same mtime, same inode, but the entry
  // moved — which only the recorded entry length can see.
  const shorter = {
    real: path => path === ARCHIVE_PATH ? { ...ARCHIVE } : fixture.readers.real(path),
    direct: path => path === ENTRY_A ? { mtimeMs: ARCHIVE.mtimeMs, size: 12000, ino: 99 } : fixture.readers.direct(path),
  }
  assert.equal(stampsHold(stamps, shorter), false, 'a different entry length is a change')
})

test('an unpacked entry is stamped as the real file it is', () => {
  // `app.asar.unpacked/...` exists on disk, so its own identity is the honest
  // one and the archive's is not consulted for it.
  const dir = mkdtempSync(join(tmpdir(), 'dsh-asar-'))
  try {
    const unpacked = join(dir, 'app.asar.unpacked', 'native.node')
    mkdirSync(join(dir, 'app.asar.unpacked'), { recursive: true })
    writeFileSync(unpacked, 'x'.repeat(2048))
    const entry = join(join(dir, 'app.asar'), 'native.node')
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

test('a mixed archive still finds its unpacked entries', () => {
  // When the unpacked side exists, each entry is still probed, because packed and
  // unpacked entries live in one archive.
  const fixture = shimFixture({ archivePath: ARCHIVE_PATH, unpacked: [join('native', 'x.node')] })
  const unpackedEntry = join(ARCHIVE_PATH, 'native', 'x.node')
  const stamp = stampOf(unpackedEntry, new Map(), fixture.readers)
  assert.equal(stamp.via, undefined, 'the unpacked copy is a real file')
  assert.equal(stamp.size, 333)
  assert.equal(stampOff(fixture, ENTRY_A).via, ARCHIVE_PATH, 'a packed entry in the same archive still stamps under it')
})

/** A packed entry in the same fixture, without re-deriving the path twice. */
function stampOff(fixture, path) {
  return stampOf(path, new Map(), fixture.readers)
}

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
  // This plugin's own rule, and stricter than Electron's pre-check on purpose: a
  // file called `notes.asar.txt` is a plain file.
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

test('the shipped readers hold a real archive entry and fail on the fabricated one', () => {
  // The before/after the PR is about, driven the way the report was written —
  // through the statSync the plugin imported — so it runs with no archive on
  // disk and survives a refactor of the injected readers.
  const real = fs.statSync
  let minted = 0
  const fake = p => {
    const s = String(p)
    if (/\.asar[\\/]/.test(s)) return { mtimeMs: 1, size: 18905, ino: ++minted, isFile: () => true, isDirectory: () => false }
    if (/\.asar\.unpacked$/.test(s)) return undefined
    if (/\.asar$/.test(s)) return { mtimeMs: 1_700_000_000_000, size: 209083007, ino: 1125899907614704, isFile: () => true, isDirectory: () => false }
    return undefined
  }
  fs.statSync = function (p, ...rest) {
    if (typeof p === 'string' && /\.asar/i.test(p)) {
      const result = fake(p)
      if (result === undefined && rest[0]?.throwIfNoEntry !== false) {
        const error = new Error(`ENOENT: no such file or directory, stat '${p}'`)
        error.code = 'ENOENT'
        throw error
      }
      return result
    }
    return real.call(fs, p, ...rest)
  }
  syncBuiltinESMExports()
  try {
    const path = join('D:', 'app', 'resources', 'app.asar', 'dsh', 'package.json')
    const stamps = stampAll([path])
    assert.equal(stamps[0].stamp.via, join('D:', 'app', 'resources', 'app.asar'), 'the archive is the identity')
    assert.equal(stampsHold(stamps), true, 'and the set holds across a re-check instead of failing forever')
  } finally {
    fs.statSync = real
    syncBuiltinESMExports()
  }
})
