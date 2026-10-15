/**
 * Smoke check for the rig itself: a mounted plugin answers from a composition,
 * and the second call does not run the shipped implementation again.
 *
 * @module test/smoke
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeConfigEditor, makeProfile, mount, row, unload, withEntries } from './harness.mjs'

test('rig: a mounted plugin serves the first composition twice', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a', { x: 1 })])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    const first = configEditor.configuration()
    const second = configEditor.configuration()

    assert.deepEqual(first, [{ entry: { options: { id: 'a' }, fiber: { uid: 1 } }, inherited: { x: 1 }, override: {} }])
    assert.deepEqual(second, first)
    assert.equal(editor.calls, 1, 'the shipped implementation ran once')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})
