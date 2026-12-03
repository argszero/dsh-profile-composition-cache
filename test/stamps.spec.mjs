/**
 * File stamping: what counts as "the same file", and what counts as changed.
 *
 * These are the tests that need a filesystem; the cache's own tests do not.
 *
 * @module test/stamps.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stampAll, stampOf, stampsHold } from '../lib/index.js'

function scratch() {
  return mkdtempSync(join(tmpdir(), 'dsh-stamps-'))
}

/** Write a file and force a modification time, so two writes can be made to look identical. */
function write(path, content, when) {
  writeFileSync(path, content)
  utimesSync(path, when, when)
}

test('stampOf reads the three fields the comparison uses', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a.yml')
    writeFileSync(path, 'x')
    const stamp = stampOf(path)
    const stats = statSync(path)
    assert.deepEqual(stamp, { path, mtimeMs: stats.mtimeMs, size: stats.size, ino: stats.ino })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stampOf reports an absent file as undefined rather than throwing', () => {
  const dir = scratch()
  try {
    assert.equal(stampOf(join(dir, 'missing.yml')), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stampAll keeps first-seen order and drops duplicate paths', () => {
  const dir = scratch()
  try {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    writeFileSync(a, 'a')
    writeFileSync(b, 'b')
    const stamps = stampAll([b, a, b, a])
    assert.deepEqual(stamps.map(entry => entry.path), [b, a])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stamps hold while nothing moves', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a')
    writeFileSync(path, 'a')
    assert.equal(stampsHold(stampAll([path])), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a changed modification time is a change', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a')
    write(path, 'a', new Date(Date.now() - 5000))
    const stamps = stampAll([path])
    write(path, 'a', new Date())
    assert.equal(stampsHold(stamps), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a changed size is a change even when the timestamp is restored', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a')
    const when = new Date(Date.now() - 5000)
    write(path, 'aaaa', when)
    const stamps = stampAll([path])
    write(path, 'aaaaa', when)
    assert.equal(stampsHold(stamps), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a replacement carrying the same size and timestamp is caught by the inode', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a')
    const staging = join(dir, 'staging')
    const when = new Date(Date.now() - 5000)
    write(path, 'same', when)
    const stamps = stampAll([path])
    // The atomic-writer shape: publish by rename, so the content is new but the
    // size and the timestamp are whatever the writer chose to preserve.
    write(staging, 'same', when)
    renameSync(staging, path)
    assert.notEqual(stampOf(path).ino, stamps[0].stamp.ino, 'the fixture must really change the inode')
    assert.equal(stampsHold(stamps), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a file that appears where the composition found none is a change', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'cordis.patch.yml')
    const stamps = stampAll([path])
    assert.equal(stamps[0].stamp, undefined)
    assert.equal(stampsHold(stamps), true, 'absent then absent is unchanged')
    writeFileSync(path, '[]')
    assert.equal(stampsHold(stamps), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a file that disappears is a change', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a')
    writeFileSync(path, 'a')
    const stamps = stampAll([path])
    rmSync(path)
    assert.equal(stampsHold(stamps), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a stamp that cannot be read at all counts as changed', () => {
  // The path this plugin records is always a file path, so the error that can
  // only occur *later* is a permission denial on a path component. Measured
  // here rather than assumed: `statSync(path, { throwIfNoEntry: false })`
  // returns undefined for ENOENT **and** for ENOTDIR, but still throws EACCES —
  // so "absent" and "unreadable" are not the same shape, and only the second
  // one reaches the `catch` below.
  const dir = scratch()
  try {
    const sealed = join(dir, 'sealed')
    const path = join(sealed, 'cordis.patch.yml')
    mkdirSync(sealed)
    writeFileSync(path, '[]')
    const stamps = stampAll([path])
    assert.equal(stampsHold(stamps), true)
    chmodSync(sealed, 0o000)
    try {
      assert.equal(stampsHold(stamps), false, 'an unreadable input set is a change')
    } finally {
      chmodSync(sealed, 0o755)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unreadable path is unreadable at record time too, never recorded as absent', () => {
  // The other half of the case above, and the half a cache can get wrong quietly:
  // if a permission denial were recorded as absence, the set would hold forever —
  // every later check reads the same absence — and the composition would be served
  // from a profile the plugin never managed to observe.
  const dir = scratch()
  try {
    const sealed = join(dir, 'sealed-at-record')
    const path = join(sealed, 'cordis.patch.yml')
    mkdirSync(sealed)
    writeFileSync(path, '[]')
    chmodSync(sealed, 0o000)
    try {
      assert.throws(() => stampAll([path]), /EACCES|EPERM/, 'recording throws instead of inventing an absence')
      assert.throws(() => stampOf(path), /EACCES|EPERM/)
    } finally {
      chmodSync(sealed, 0o755)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a path whose parent is a file is read as absent, not as an error', () => {
  const dir = scratch()
  try {
    const file = join(dir, 'not-a-directory')
    writeFileSync(file, 'x')
    assert.equal(stampOf(join(file, 'child')), undefined, 'ENOTDIR is not a throw')
    assert.equal(stampsHold(stampAll([join(file, 'child')])), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
