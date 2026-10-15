/**
 * The cache's own validity rules, with no filesystem and no clock of its own.
 *
 * Both arrive as dependencies, so every reason a call misses can be produced
 * exactly and every boundary can be set to a value a filesystem could not reach.
 *
 * @module test/cache.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CompositionCache } from '../lib/index.js'

/** A clock a test can move, and a stamp check a test can answer. */
function rig(options = {}) {
  let now = options.start ?? 1_000
  let hold = options.hold ?? true
  const checks = []
  const cache = new CompositionCache({
    maxStaleMs: options.maxStaleMs ?? 60_000,
    now: () => now,
    holdStamps: stamps => { checks.push(stamps); return hold },
  })
  return {
    cache,
    checks,
    advance: ms => { now += ms },
    setHold: value => { hold = value },
    now: () => now,
  }
}

const STAMPS = [{ path: '/a', stamp: { path: '/a', mtimeMs: 1, size: 2, ino: 3 } }]
const OTHER_STAMPS = [{ path: '/b', stamp: undefined }]

test('a cold cache misses, and names why', () => {
  const { cache } = rig()
  assert.equal(cache.get('k'), undefined)
  assert.deepEqual({ ...cache.stats }, { hits: 0, misses: 1, lastMiss: 'cold' })
})

test('a stored value is served under the same key while the stamps hold', () => {
  const { cache, checks } = rig()
  cache.store('k', 'value', STAMPS)
  assert.equal(cache.get('k'), 'value')
  assert.deepEqual({ ...cache.stats }, { hits: 1, misses: 0, lastMiss: undefined })
  assert.deepEqual(checks, [STAMPS], 'the stamps are checked on a hit, not only on a miss')
})

test('a different key misses, and names why', () => {
  const { cache } = rig()
  cache.store('k', 'value', STAMPS)
  assert.equal(cache.get('other'), undefined)
  assert.equal(cache.stats.lastMiss, 'key-changed')
})

test('changed files miss, and name why', () => {
  const { cache, setHold } = rig()
  cache.store('k', 'value', STAMPS)
  setHold(false)
  assert.equal(cache.get('k'), undefined)
  assert.equal(cache.stats.lastMiss, 'files-changed')
})

test('an entry older than the bound misses even when the stamps hold', () => {
  const { cache, advance } = rig({ maxStaleMs: 100 })
  cache.store('k', 'value', STAMPS)
  advance(101)
  assert.equal(cache.get('k'), undefined)
  assert.equal(cache.stats.lastMiss, 'too-old')
})

test('the staleness bound is inclusive at its own value', () => {
  const { cache, advance } = rig({ maxStaleMs: 100 })
  cache.store('k', 'value', STAMPS)
  advance(100)
  assert.equal(cache.get('k'), 'value', 'exactly maxStaleMs is still served')
  advance(1)
  assert.equal(cache.get('k'), undefined)
})

test('an expired entry is not re-read from the disk at all', () => {
  // The ordering is a cost decision, not a style one: the stamps are the
  // expensive half of the check, and an expired entry is a miss whatever the
  // disk says — so a miss must not pay for the half it did not need.
  const { cache, checks, advance } = rig({ maxStaleMs: 10 })
  cache.store('k', 'value', STAMPS)
  advance(50)
  assert.equal(cache.get('k'), undefined)
  assert.deepEqual(checks, [], 'the stamp check was skipped')
})

test('a miss stores a fresh entry that is served again', () => {
  const { cache, advance } = rig({ maxStaleMs: 100 })
  cache.store('k', 'first', STAMPS)
  advance(200)
  assert.equal(cache.get('k'), undefined)
  cache.store('k', 'second', OTHER_STAMPS)
  assert.equal(cache.get('k'), 'second')
  assert.equal(cache.stats.hits, 1)
})

test('the last-miss reason is cleared by a hit', () => {
  const { cache, setHold } = rig()
  cache.store('k', 'value', STAMPS)
  setHold(false)
  cache.get('k')
  assert.equal(cache.stats.lastMiss, 'files-changed')
  setHold(true)
  cache.get('k')
  assert.equal(cache.stats.lastMiss, undefined)
})

test('the counters accumulate across calls', () => {
  const { cache, setHold } = rig()
  cache.store('k', 'value', STAMPS)
  cache.get('k')
  setHold(false)
  cache.get('k')
  cache.get('k')
  assert.deepEqual({ ...cache.stats }, { hits: 1, misses: 2, lastMiss: 'files-changed' })
})

test('clear forgets the entry and the next call is cold', () => {
  const { cache } = rig()
  cache.store('k', 'value', STAMPS)
  cache.clear()
  assert.equal(cache.get('k'), undefined)
  assert.equal(cache.stats.lastMiss, 'cold')
})

test('a value is stored by reference: detaching is the caller\'s job, and the cache says so', () => {
  // The contract is written down here because it is the one thing a future
  // change could break silently: `get` hands out the stored object, and the
  // plugin detaches it before any caller sees it.
  const { cache } = rig()
  const rows = [{ inherited: { a: 1 } }]
  cache.store('k', rows, STAMPS)
  assert.equal(cache.get('k'), rows)
})

test('an undefined value is served as a hit, which is why the caller checks it', () => {
  // Not a defect — `configuration()` returns an array, never undefined — but
  // the shape is worth pinning, because it is the reason the plugin tests
  // `cached !== undefined` rather than trusting the cache's own answer: a hit
  // whose value is undefined must recompose, not hand back undefined.
  const { cache } = rig()
  cache.store('k', undefined, STAMPS)
  assert.equal(cache.get('k'), undefined)
  assert.deepEqual({ ...cache.stats }, { hits: 1, misses: 0, lastMiss: undefined })
})
