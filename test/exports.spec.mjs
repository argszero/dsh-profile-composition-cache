/**
 * The two exported pure helpers: the key a call is identified by, and the
 * detach every call's rows go through.
 *
 * @module test/exports.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as module from '../lib/index.js'
import plugin, { detach, entryKey } from '../lib/index.js'

test('the mount surface is the loader contract: name, inject, apply', () => {
  assert.equal(plugin.name, 'profile-composition-cache')
  assert.deepEqual(plugin.inject, ['configEditor', 'profileContext'])
  assert.equal(typeof plugin.apply, 'function')
})

test('no plain object is exported under the name Config', () => {
  // The Loader reads a `Config` **value** as the plugin's schema, and a plain
  // object has no `validate`, so a package that exports one is refused at mount
  // time with `reading 'validate'` and never activates. `Config` here is a
  // type-only export, which means it must not appear in the runtime surface.
  assert.equal(Object.keys(module).includes('Config'), false)
  assert.equal('Config' in plugin, false)
})

const entry = (id, uid = 1) => ({ options: { id }, fiber: { uid } })

test('entryKey is stable for the same list and generation', () => {
  assert.equal(entryKey([entry('a'), entry('b')], 0), entryKey([entry('a'), entry('b')], 0))
})

test('entryKey separates a generation from an entry list', () => {
  assert.notEqual(entryKey([entry('a')], 0), entryKey([entry('a')], 1))
})

test('entryKey separates ids by generation, so a rename cannot collide', () => {
  // `['a', 'b']` against `['ab']` would join to the same string if the separator
  // were absent or appeared inside an id: ids are free text a user chose.
  assert.notEqual(entryKey([entry('a'), entry('b')], 0), entryKey([entry('ab')], 0))
})

test('entryKey separates the id from the fiber uid inside one row', () => {
  // Without the inner separator, ('a', '1b') and ('a1', 'b') would produce the
  // same row string — an id is free text a user chose, and a uid is whatever the
  // Fiber happened to hold.
  assert.notEqual(entryKey([{ options: { id: 'a' }, fiber: { uid: '1b' } }], 0),
    entryKey([{ options: { id: 'a1' }, fiber: { uid: 'b' } }], 0))
})

test('entryKey notices a replaced entry object under the same id', () => {
  assert.notEqual(entryKey([entry('a', 1)], 0), entryKey([entry('a', 2)], 0))
})

test('entryKey tolerates an entry with no fiber', () => {
  assert.equal(entryKey([{ options: { id: 'a' } }], 0), entryKey([entry('a', '')], 0))
  assert.notEqual(entryKey([{ options: { id: 'a' } }], 0), entryKey([entry('a')], 0))
})

test('an empty entry list still produces a key', () => {
  assert.equal(typeof entryKey([], 3), 'string')
  assert.notEqual(entryKey([], 3), entryKey([], 4))
})

test('detach clones the two config payloads and keeps the entry', () => {
  const source = { entry: { options: { id: 'a' } }, inherited: { deep: { x: 1 } }, override: { y: [2] } }
  const [row] = detach([source])

  assert.equal(row.entry, source.entry, 'the entry is the live Loader entry, not a copy')
  assert.deepEqual(row.inherited, source.inherited)
  assert.notEqual(row.inherited, source.inherited)
  assert.notEqual(row.inherited.deep, source.inherited.deep)
  assert.notEqual(row.override.y, source.override.y)
})

test('detach preserves order and length', () => {
  const rows = detach([
    { entry: entry('a'), inherited: {}, override: {} },
    { entry: entry('b'), inherited: {}, override: {} },
  ])
  assert.deepEqual(rows.map(row => row.entry.options.id), ['a', 'b'])
})

test('detach on an empty composition is empty, not undefined', () => {
  assert.deepEqual(detach([]), [])
})
