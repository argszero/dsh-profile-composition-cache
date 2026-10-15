/**
 * Configuration resolution: the two knobs and the refusals around them.
 *
 * @module test/config.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, resolveConfig } from '../lib/index.js'

test('an unconfigured mount takes the defaults', () => {
  assert.deepEqual({ ...resolveConfig() }, { ...DEFAULTS })
  assert.equal(DEFAULTS.enabled, true)
  assert.equal(DEFAULTS.maxStaleMs, 60_000)
})

test('the defaults are frozen, so one mount cannot edit them for the next', () => {
  assert.throws(() => { DEFAULTS.maxStaleMs = 1 }, TypeError)
})

test('explicit values win over the defaults', () => {
  assert.deepEqual({ ...resolveConfig({ enabled: false, maxStaleMs: 5 }) }, { enabled: false, maxStaleMs: 5 })
})

test('the resolved object is frozen', () => {
  const resolved = resolveConfig()
  assert.throws(() => { resolved.maxStaleMs = 1 }, TypeError)
})

test('an unknown key is refused rather than silently ignored', () => {
  assert.throws(
    () => resolveConfig({ maxStale: 1000 }),
    /unknown key "maxStale"; expected one of enabled, maxStaleMs/,
  )
})

test('a non-boolean enabled is refused', () => {
  assert.throws(() => resolveConfig({ enabled: 'yes' }), /enabled must be a boolean/)
})

test('a non-positive or non-integer maxStaleMs is refused', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '60000']) {
    assert.throws(() => resolveConfig({ maxStaleMs: bad }), /maxStaleMs must be a positive integer/, `accepted ${String(bad)}`)
  }
})

test('the boundary values a caller could reasonably pick are accepted', () => {
  assert.equal(resolveConfig({ maxStaleMs: 1 }).maxStaleMs, 1)
  assert.equal(resolveConfig({ maxStaleMs: Number.MAX_SAFE_INTEGER }).maxStaleMs, Number.MAX_SAFE_INTEGER)
})
