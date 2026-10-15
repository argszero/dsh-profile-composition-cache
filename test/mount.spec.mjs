/**
 * The mounted plugin, against a real profile directory.
 *
 * The rig is deliberately asymmetric: the profile files are real (so
 * `observe()` runs the shipped `loadProfileDirectory`, and a change to a real
 * file is a real change), while `configEditor` is a counter over rows the test
 * supplies (so "did the shipped implementation run?" is directly observable —
 * it is the only number this plugin exists to move).
 *
 * @module test/mount.spec
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUNDLE_NAME,
  FakeConfigEditor,
  makeProfile,
  mount,
  row,
  unload,
  withEntries,
} from './harness.mjs'

/** Force a file's identity to move, without caring which way. */
function touch(path) {
  const when = new Date(Date.now() + 2000)
  utimesSync(path, when, when)
}

test('the first call composes and the second is served from the cache', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a', { x: 1 })])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    configEditor.configuration()
    configEditor.configuration()

    assert.equal(editor.calls, 1, 'the shipped implementation ran exactly once')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('the cached answer is the same composition, row for row', async () => {
  const profile = makeProfile()
  try {
    const rows = [row('a', { x: 1 }, { y: 2 }), row('b', { z: [1, 2, 3] })]
    const editor = new FakeConfigEditor(rows)
    withEntries(editor, ['a', 'b'])
    const { fiber, configEditor } = await mount({ editor, profile })

    const first = configEditor.configuration()
    const second = configEditor.configuration()

    assert.deepEqual(second, first)
    assert.equal(second.length, 2)
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('two callers of the same cached composition do not share the config objects', async () => {
  // The shipped implementation builds fresh payloads per call, so a caller may
  // hold a row while another caller edits one. On a hit the *stored* composition
  // is the shared thing, and detaching is what keeps it out of the callers'
  // hands: two consecutive hits must not hand out the same object twice.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a', { nested: { deep: 1 } })])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()           // the miss, which fills the cache
    const first = configEditor.configuration()   // a hit
    const second = configEditor.configuration()  // another hit

    assert.notEqual(first[0].inherited, second[0].inherited, 'a hit does not hand out the stored payload')
    assert.notEqual(first[0].override, second[0].override)
    assert.deepEqual(first, second, 'and the two callers still see the same values')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a caller mutating a returned row cannot reach the next caller', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a', { nested: { deep: 1 } })])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    const first = configEditor.configuration()
    first[0].inherited.nested.deep = 999
    first[0].override.added = true

    const second = configEditor.configuration()
    assert.equal(second[0].inherited.nested.deep, 1, 'the cached composition is not the caller\'s object')
    assert.deepEqual(second[0].override, {})
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('the entry object itself is shared, not cloned', async () => {
  // A row's `entry` is a live Loader entry: rebuilding it would describe a
  // plugin that is not mounted. The detach covers the two config payloads only.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    assert.equal(configEditor.configuration()[0].entry, configEditor.configuration()[0].entry)
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('editing the profile patch recomposes on the next call', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    writeFileSync(profile.patchPath, '[]\n# edited by the user\n')

    configEditor.configuration()
    assert.equal(editor.calls, 2, 'a user-layer edit is visible without a reload')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a rewrite that preserves size and content is still caught by the timestamp', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    const before = readFileSync(profile.patchPath, 'utf8')
    writeFileSync(profile.patchPath, before)
    touch(profile.patchPath)

    configEditor.configuration()
    assert.equal(editor.calls, 2)
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a bundle manifest edit recomposes, and the bundle\'s own patch file too', async () => {
  const profile = makeProfile({ bundles: true })
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    configEditor.configuration()
    assert.equal(editor.calls, 1, 'the fixture is otherwise inert')

    touch(profile.bundleManifestPath)
    configEditor.configuration()
    assert.equal(editor.calls, 2, 'a bundle package.json is an input')

    touch(profile.bundlePatchPath)
    configEditor.configuration()
    assert.equal(editor.calls, 3, 'a bundle patch file is an input')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('the compatibility file is an input when the profile has bundles', async () => {
  const profile = makeProfile({ bundles: true })
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    writeFileSync(profile.compatibilityPath, JSON.stringify({ exemptions: {} }))
    configEditor.configuration()
    assert.equal(editor.calls, 2, 'a file that appears is a change')

    touch(profile.compatibilityPath)
    configEditor.configuration()
    assert.equal(editor.calls, 3)
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a rewrite landing during the composition never serves a stale hit', async () => {
  // The recorded identity is the one the inputs had *before* the files were
  // read. So a rewrite that lands mid-composition is a difference the next call
  // notices: the rows were built from the old content, and the disk no longer
  // matches the identity those rows are filed under. Recording the *after*-set
  // would be the unsound half — the disk would match it, and a composition of
  // one state would be served as the current one until something else moved.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    // The shipped implementation is the thing that reads the files, so a rewrite
    // *inside* it is a rewrite during the composition. It is installed as an own
    // property before the mount, which is what makes the plugin capture it as the
    // implementation to call.
    let writing = true
    const asShipped = editor.configuration.bind(editor)
    editor.configuration = () => {
      const rows = asShipped()
      if (writing) writeFileSync(profile.patchPath, '[]\n# written during the composition\n')
      return rows
    }
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    configEditor.configuration()
    assert.equal(editor.calls, 2, 'the second call did not serve the mid-composition value')

    // And the cache recovers on its own once the disk is stable.
    writing = false
    configEditor.configuration()
    assert.equal(editor.calls, 3, 'the stable call recomposed')
    configEditor.configuration()
    assert.equal(editor.calls, 3, 'and that one is cached')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a hit does not re-read the profile at all', async () => {
  // The whole point of the cache is that the cached path touches the disk only
  // to `stat` the recorded inputs. So: compose once, then make the profile
  // manifest unreadable — a `stat` still succeeds (the parent directory is
  // untouched), a *read* throws. A call that hits must not notice.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    chmodSync(profile.manifestPath, 0o000)
    try {
      const rows = configEditor.configuration()
      assert.equal(rows.length, 1, 'the cached composition is still served')
      assert.equal(editor.calls, 1, 'a hit never re-reads or re-composes the profile')
    } finally {
      chmodSync(profile.manifestPath, 0o644)
    }
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a changed entry list recomposes', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a'), row('b')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    withEntries(editor, ['a', 'b'])
    configEditor.configuration()
    assert.equal(editor.calls, 2, 'a new entry is a different composition')

    withEntries(editor, ['b', 'a'])
    configEditor.configuration()
    assert.equal(editor.calls, 3, 'the order is part of the identity, as it is part of the rows')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a replaced entry object recomposes even under the same id', async () => {
  // A Loader reconciliation can build a fresh entry carrying the same
  // `options.id`; the rows hand that object back to the caller, so the identity
  // of the object is part of the cache key.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    editor.entriesValue = [{ options: { id: 'a' }, fiber: { uid: 2 } }]
    configEditor.configuration()
    assert.equal(editor.calls, 2)
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a profile reload recomposes even when no file moved', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { ctx, fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    ctx.emit('app-boot/config-reload')
    configEditor.configuration()
    assert.equal(editor.calls, 2, 'the reload generation is part of the key')

    configEditor.configuration()
    assert.equal(editor.calls, 2, 'and the new generation caches again')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a skipped bundle is composed as shipped on every call, never cached', async () => {
  // The manifest lists a bundle that cannot be resolved. `observe()` cannot
  // enumerate the files that decide that (the bundle's own manifest may be
  // unreadable), and caching the degraded state would mean never noticing the
  // repair — so the plugin declines to cache it.
  const profile = makeProfile({ bundles: true })
  try {
    rmSync(join(profile.dir, 'node_modules'), { recursive: true, force: true })
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    configEditor.configuration()
    assert.equal(editor.calls, 2, 'a degraded composition is not memoized')

    // Repair the profile: the next call recomposes and is cached from then on.
    const bundleDir = join(profile.dir, 'node_modules', BUNDLE_NAME)
    mkdirSync(bundleDir, { recursive: true })
    writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({
      name: BUNDLE_NAME,
      version: '1.0.0',
      dsh: { bundle: { patch: './bundle.patch.yml' } },
    }))
    writeFileSync(join(bundleDir, 'bundle.patch.yml'), '[]\n')

    configEditor.configuration()
    assert.equal(editor.calls, 3, 'the repair is picked up')
    configEditor.configuration()
    assert.equal(editor.calls, 3, 'and the healthy composition is cached')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('enabled: false leaves configuration() as shipped', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile, config: { enabled: false } })

    configEditor.configuration()
    configEditor.configuration()
    assert.equal(editor.calls, 2)
    assert.equal(Object.prototype.hasOwnProperty.call(editor, 'configuration'), false, 'no shadow was installed')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a second mount on the same service declines instead of wrapping the wrapper', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const first = await mount({ editor, profile })
    const shadowBefore = Object.getOwnPropertyDescriptor(editor, 'configuration').value

    await mountSecond(first.ctx, profile, editor)

    assert.equal(
      Object.getOwnPropertyDescriptor(editor, 'configuration').value,
      shadowBefore,
      'the second mount left the first shadow in place rather than nesting a second one',
    )

    first.configEditor.configuration()
    first.configEditor.configuration()
    assert.equal(editor.calls, 1, 'the one shadow still answers, twice')

    await unload(first.fiber)
    assert.equal(Object.prototype.hasOwnProperty.call(editor, 'configuration'), false, 'unloading the first mount restores the shipped method')
  } finally {
    profile.remove()
  }
})

/** Mount the plugin a second time on an existing context (services are already provided). */
async function mountSecond(ctx, profile, editor) {
  const { default: plugin } = await import('../lib/index.js')
  const fiber = ctx.plugin(plugin, {})
  await fiber.await?.()
  return { fiber, editor }
}

test('unloading restores configuration() exactly as shipped', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile })

    configEditor.configuration()
    assert.equal(Object.prototype.hasOwnProperty.call(editor, 'configuration'), true)
    await unload(fiber)

    assert.equal(Object.prototype.hasOwnProperty.call(editor, 'configuration'), false, 'the own shadow is gone')
    configEditor.configuration()
    configEditor.configuration()
    assert.equal(editor.calls, 3, 'and every call now reaches the shipped implementation')
  } finally {
    profile.remove()
  }
})

test('a bad config refuses the mount rather than caching with rules it cannot honour', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    await assert.rejects(
      () => mount({ editor, profile, config: { maxStaleMs: 0 } }),
      /maxStaleMs must be a positive integer/,
    )
    assert.equal(Object.prototype.hasOwnProperty.call(editor, 'configuration'), false)
  } finally {
    profile.remove()
  }
})

test('a throwing entry list costs the cache, never the call', async () => {
  // `entries()` is the first thing the shadow touches. If reading it throws, the
  // caller must still get the shipped composition — a failure of this plugin's
  // own bookkeeping is allowed to cost a recomposition and nothing else.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    editor.entries = () => { throw new Error('loader is mid-reconciliation') }
    const { fiber, configEditor } = await mount({ editor, profile })

    assert.equal(configEditor.configuration().length, 1, 'the call still answered')
    assert.equal(configEditor.configuration().length, 1)
    assert.equal(editor.calls, 2, 'and every call reached the shipped implementation')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('a profile this plugin cannot observe is composed as shipped, and never cached', async () => {
  // `observe()` runs the shipped loader, so a profile directory that no longer
  // resolves is a throw here rather than in the caller. The shadow must swallow
  // it, decline to cache, and hand back the shipped rows.
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({
      editor,
      profile,
      profileContext: {
        name: 'fixture',
        dir: join(profile.dir, 'removed-later'),
        patchPath: join(profile.dir, 'removed-later', 'cordis.patch.yml'),
        installAnchor: join(profile.dir, 'removed-later', 'package.json'),
        cwd: profile.dir,
        home: profile.dir,
        startedBundles: [],
        overlays: [],
        telemetryDisabledEnv: undefined,
      },
    })

    assert.equal(configEditor.configuration().length, 1, 'the call still answered')
    assert.equal(configEditor.configuration().length, 1)
    assert.equal(editor.calls, 2, 'nothing was cached, because nothing could be validated')
    await unload(fiber)
  } finally {
    profile.remove()
  }
})

test('maxStaleMs bounds a composition the stamps cannot see', async () => {
  const profile = makeProfile()
  try {
    const editor = new FakeConfigEditor([row('a')])
    withEntries(editor, ['a'])
    const { fiber, configEditor } = await mount({ editor, profile, config: { maxStaleMs: 1 } })

    configEditor.configuration()
    await new Promise(resolve => setTimeout(resolve, 20))
    // Nothing on disk moved; only the ceiling can be the reason this recomposes.
    configEditor.configuration()
    assert.equal(editor.calls, 2)
    await unload(fiber)
  } finally {
    profile.remove()
  }
})
