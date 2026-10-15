/**
 * Test rig for the profile-composition cache.
 *
 * The profile is a **real directory** — a manifest, a `cordis.patch.yml` and,
 * when a test asks for one, a real bundle package under its own
 * `node_modules/` — so the plugin's `observe()` runs the shipped
 * `loadProfileDirectory` against real files rather than against a stub of it.
 * The only stand-in is `configEditor`, whose `configuration()` is the thing
 * under measurement: a counter over rows the test supplies.
 *
 * The plugin is mounted the way the Loader mounts it — `ctx.plugin(plugin,
 * config)` — so `inject`, `apply` and the effect that restores the shadow on
 * unload are all exercised as they are in production.
 *
 * @module test/harness
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import plugin, { name as pluginName } from '../lib/index.js'

/** A bundle package name no published package can collide with. */
export const BUNDLE_NAME = '@fixture/dsh-fixture-bundle'

/**
 * Create a temporary profile directory.
 *
 * With no bundles the profile has an empty `dsh.profile.bundles`, so
 * `loadProfileDirectory` resolves nothing and reads only the manifest, the
 * patch file and (absent) `compatibility.json`. With a bundle it also gains a
 * real `node_modules/<name>` package declaring `dsh.bundle.patch`, which is
 * exactly the shape `resolveBundleDir` walks up to find.
 * @param options - `bundles` selects the fixture bundle; `patch` is the
 *   `cordis.patch.yml` content; `bundlePatch` the bundle's patch contents.
 * @returns the profile directory and the paths a test needs to touch.
 */
export function makeProfile(options = {}) {
  const { bundles = false, patch = '[]\n', bundlePatch = '[]\n' } = options
  const dir = mkdtempSync(join(tmpdir(), 'dsh-profile-cache-'))
  const manifest = {
    name: 'dsh-profile-fixture',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: bundles ? [BUNDLE_NAME] : [] } },
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)
  const patchPath = join(dir, 'cordis.patch.yml')
  writeFileSync(patchPath, patch)

  let bundleDir
  let bundlePatchPath
  let bundleManifestPath
  if (bundles) {
    bundleDir = join(dir, 'node_modules', BUNDLE_NAME)
    mkdirSync(bundleDir, { recursive: true })
    bundleManifestPath = join(bundleDir, 'package.json')
    writeFileSync(bundleManifestPath, `${JSON.stringify({
      name: BUNDLE_NAME,
      version: '1.0.0',
      dsh: { bundle: { patch: './bundle.patch.yml' } },
    }, undefined, 2)}\n`)
    bundlePatchPath = join(bundleDir, 'bundle.patch.yml')
    writeFileSync(bundlePatchPath, bundlePatch)
  }

  return {
    dir,
    patchPath,
    manifestPath: join(dir, 'package.json'),
    compatibilityPath: join(dir, 'compatibility.json'),
    bundleDir,
    bundleManifestPath,
    bundlePatchPath,
    remove: () => { rmSync(dir, { recursive: true, force: true }) },
  }
}

/**
 * A `configEditor` stand-in: the shipped `configuration()` is the cost being
 * measured, so it is a call counter over rows the test chose.
 *
 * `entries()` returns whatever `entries` holds at call time, so a test can
 * replace the list between calls the way a Loader reconciliation does.
 */
export class FakeConfigEditor {
  constructor(rows, entries = []) {
    this.rows = rows
    this.entriesValue = entries
    this.calls = 0
  }

  entries() {
    return this.entriesValue
  }

  configuration() {
    this.calls += 1
    // Clone, as the shipped implementation does: a caller mutation must be
    // invisible to the next call through either implementation.
    return this.rows.map(row => ({
      entry: row.entry,
      inherited: structuredClone(row.inherited),
      override: structuredClone(row.override),
    }))
  }
}

/** One row shaped like a real composition row: an entry, an inherited config, an override. */
export function row(id, inherited = {}, override = {}) {
  return { entry: { options: { id }, fiber: { uid: 1 } }, inherited, override }
}

/** Attach the real path identity to a fixture row, so `observe()` sees a live entry list. */
export function withEntries(editor, ids) {
  editor.entriesValue = ids.map(id => ({ options: { id }, fiber: { uid: 1 } }))
}

/**
 * Mount the plugin on a fresh root context with the two services it injects.
 *
 * The mount is awaited: a plugin with `inject` activates asynchronously, and a
 * test that reads `ctx.configEditor` before activation would be measuring the
 * shipped `configuration()` — exactly the thing the test is trying to replace.
 * @param options - the editor, the `profileContext` facts, and the plugin config.
 * @returns the context, the fiber and the mounted service.
 */
export async function mount(options) {
  const { editor, profile, config, profileContext } = options
  const ctx = new Context()
  ctx.provide('configEditor', editor)
  ctx.provide('profileContext', profileContext ?? {
    name: 'fixture',
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor: join(profile.dir, 'package.json'),
    cwd: profile.dir,
    home: profile.dir,
    startedBundles: [],
    overlays: [],
    telemetryDisabledEnv: undefined,
  })
  const fiber = ctx.plugin(plugin, config)
  await fiber.await?.()
  return { ctx, fiber, name: pluginName, configEditor: ctx.configEditor }
}

/** Move a file's modification time and size in one step, without changing its content. */
export function rewrite(path, content, secondsAgo = 0) {
  writeFileSync(path, content)
  if (secondsAgo > 0) {
    const when = new Date(Date.now() - secondsAgo * 1000)
    utimesSync(path, when, when)
  }
}

/** Await a fiber's teardown (used to exercise the plugin's unload effect). */
export async function unload(fiber) {
  await fiber.dispose()
}
