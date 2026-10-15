/**
 * Profile-composition cache — `dsh-settings`'s `describe()` recomposes the whole
 * profile on every call, and caches nothing.
 *
 * `SettingsForms#describe()` calls `ConfigEditor#configuration()`
 * (`packages/settings/settings/src/index.ts:304`), and `configuration()` calls
 * `loadProfileDirectory()` with no options
 * (`packages/boot/config-editor/src/index.ts:49-51`) — so every pass re-reads
 * and re-parses the profile's own `cordis.patch.yml`, re-resolves and re-reads
 * each bundle's `package.json`, and re-parses every bundle patch the profile
 * mounts. A pass costs tens of milliseconds; a cold desktop start performs about
 * 1,500 of them.
 *
 * Discussion #9710 is the measurement: one core at 100% for about 80 seconds,
 * 905.9 MB read, `profiles/<p>/cordis.patch.yml` opened 852 times, one bundle's
 * `package.json` read 30,468 times — for a profile whose content does not change
 * during any of it.
 *
 * This plugin leaves the composition alone and caches its result. It shadows
 * `configuration()` on the live `configEditor` instance with a version that
 * answers from a cached composition while the disk still describes the same
 * inputs, and otherwise records the inputs it is about to read, calls the
 * shipped implementation, and files its value under that identity. The value is
 * therefore always one the harness itself produced — the plugin never composes a
 * profile, it only decides whether it has to.
 *
 * What it watches, and why each is needed:
 *
 *   - the profile's `package.json`          — the bundle list and its own edits
 *   - the profile's `cordis.patch.yml`      — the user layer, parsed with js-yaml
 *   - the profile's `compatibility.json`    — version exemptions the load reads
 *   - each layer's `package.json`           — the compatibility gate and `dsh.bundle`
 *   - each layer's declared patch files     — the bundle contributions themselves
 *
 * plus two things that are not files: the profile-reload generation (bumped by
 * `app-boot/config-reload`, emitted after every successful recomposition) and
 * the entry list the call is about to describe.
 *
 * @module @argszero/dsh-profile-composition-cache
 */

import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  loadProfileDirectory,
  PROFILE_COMPATIBILITY_FILENAME,
} from '@deepseek-ai/dsh-app-boot'
// Type-only: the `ctx.configEditor` Context merge, the service this plugin shadows.
import type { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import { CompositionCache } from './cache.ts'
import { resolveConfig } from './config.ts'
import { stampAll, stampsHold } from './stamps.ts'
import type { Config, Stamps } from './types.ts'

export { CompositionCache } from './cache.ts'
export type { CacheOptions, MissReason } from './cache.ts'
export { DEFAULTS, resolveConfig } from './config.ts'
export { stampOf, stampAll, stampsHold } from './stamps.ts'
export type { CacheStats, Config, FileStamp, RecordedFile, ResolvedConfig, Stamps } from './types.ts'

/** Cordis plugin name, used by loader diagnostics. */
export const name = 'profile-composition-cache'

/**
 * The service this plugin shadows, and the profile facts its observation needs.
 *
 * `profileContext` is declared because the plugin reads it as a property, and a
 * property access on a Cordis context requires the declaration; it is also the
 * honest statement — a context without a profile is not one this plugin can do
 * anything for.
 */
export const inject: readonly string[] = ['configEditor', 'profileContext']

/** The prefix of every diagnostic this plugin logs. */
const LOG_PREFIX = 'profile-composition-cache:'

/** One call's worth of `configuration()` rows, as the shipped service produces them. */
type Rows = ReturnType<ConfigEditor['configuration']>

/**
 * The symbol Cordis hangs the unwrapped object on ({@link getTraceable}): the
 * traceable view forwards reads, but a property *write* through it is not
 * dependable, so the shadow is defined on the instance the context resolves to.
 */
const ORIGINAL = Symbol.for('cordis.original')

/**
 * Marks a service this plugin already shadows, so a second mount declines
 * instead of wrapping the wrapper.
 */
const INSTALLED = Symbol.for('argszero.dsh-profile-composition-cache.installed')

/**
 * Read and write the symbol-keyed marks on a service.
 *
 * TypeScript has no way to say "this class instance may carry symbol-keyed
 * properties", so the conversion goes through `unknown`: the marks are the
 * plugin's own, added at mount and removed at unload.
 * @param value - the instance.
 * @returns the same object, viewed as a symbol-keyed bag.
 */
function marks(value: object): Record<symbol, unknown> {
  return value as unknown as Record<symbol, unknown>
}

/**
 * The instance behind a Cordis view.
 * @param value - a service as `ctx.<name>` returns it, view or instance.
 * @returns the instance the view forwards to.
 */
function instanceOf<T extends object>(value: T): T {
  const original: unknown = marks(value)[ORIGINAL]
  return typeof original === 'object' && original !== null ? original as T : value
}

/**
 * Detach one call's rows from the cached ones.
 *
 * The shipped `configuration()` builds fresh `inherited` and `override` objects
 * on every call, and a caller that mutates one — a settings form filling in a
 * default before it submits — must not be able to change what the next caller
 * sees. The `entry` is deliberately the same live Loader entry: it is not data,
 * and rebuilding it would describe a plugin that is not mounted.
 * @param rows - the composed rows.
 * @returns rows whose config payloads are new objects.
 */
export function detach(rows: Rows): Rows {
  return rows.map(row => ({
    entry: row.entry,
    inherited: structuredClone(row.inherited),
    override: structuredClone(row.override),
  }))
}

/**
 * The files a composition pass read, as an identity to validate against.
 *
 * The set is read back through the same function the composition uses, so it is
 * the same set: whatever resolution decides — the installation anchor before
 * the profile directory, a bundle's own patch list, a retired-bundle rewrite —
 * is the shipped `loadProfileDirectory`'s decision, not a second implementation
 * of it that can drift.
 *
 * This runs on a **miss**, never on a hit: a hit only re-`stat`s the paths
 * recorded here, which is a few microseconds each against the parse and compose
 * the miss is replacing.
 * @param ctx - the context carrying the profile facts.
 * @returns the recorded input set, or `undefined` when the composition skipped a
 *   bundle — a skipped bundle's own files are exactly the ones this cannot
 *   enumerate (its `package.json` may not even be readable), so a profile in
 *   that state is composed as shipped on every call until it loads cleanly.
 *   Caching it would mean never noticing the repair.
 */
function observe(ctx: Context): Stamps | undefined {
  const profile = ctx.profileContext
  const loaded = loadProfileDirectory('dsh', profile.dir, profile.installAnchor)
  if (loaded.skippedBundles.length > 0) return undefined
  const paths: string[] = [
    join(profile.dir, 'package.json'),
    loaded.patchPath,
    join(profile.dir, PROFILE_COMPATIBILITY_FILENAME),
  ]
  for (const layer of loaded.layers) {
    paths.push(join(layer.packageDir, 'package.json'))
    paths.push(...layer.patchPaths)
  }
  return stampAll(paths)
}

/**
 * The identity of a call among its non-file inputs: which entries it is about to
 * describe, and which reload generation produced them.
 *
 * `fiber.uid` is part of it because a Loader reconciliation can replace an entry
 * object with an identically named one, and the rows carry the entry itself.
 * @param entries - the addressable entries, in the order the rows will follow.
 * @param generation - the process's profile-reload counter.
 * @returns the key.
 */
export function entryKey(entries: readonly { options: { id: string, name?: string }, fiber?: { uid?: unknown } | undefined }[], generation: number): string {
  const rows = entries.map(entry => `${entry.options.id}\u0000${String(entry.fiber?.uid ?? '')}`)
  return `${String(generation)}\u0001${rows.join('\u0002')}`
}

/**
 * Install the plugin.
 * @param ctx - the plugin context; the shadow and the subscription go with it.
 * @param config - the configuration as mounted, possibly empty. Defaults are
 *   applied here rather than in an exported `Config` object, because a plain
 *   object under that name is read as a schema by the Loader and makes the
 *   plugin unmountable.
 * @throws when the configuration names an unknown key or an unusable bound;
 *   the plugin refuses to mount rather than caching with rules it cannot state.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const settings = resolveConfig(config)
  if (!settings.enabled) {
    ctx.logger.info(`${LOG_PREFIX} disabled by configuration; configuration() is the shipped one`)
    return
  }

  const service = instanceOf(ctx.configEditor)
  if (marks(service)[INSTALLED] === true) {
    ctx.logger.warn(`${LOG_PREFIX} already installed on this configEditor; the second mount declines`)
    return
  }
  const shipped = service.configuration
  if (typeof shipped !== 'function') {
    throw new Error(`${LOG_PREFIX} configEditor.configuration is not a function; refusing to install`)
  }

  const cache = new CompositionCache<Rows>({
    maxStaleMs: settings.maxStaleMs,
    now: () => Date.now(),
    holdStamps: stampsHold,
  })

  let generation = 0
  // The generation is what makes a reload visible even when the file stamps are
  // not: a reconciliation can rebuild the profile from the same files.
  ctx.on('app-boot/config-reload', () => { generation += 1 })

  /** This call's non-file identity: which entries, from which reload generation. */
  const keyFor = (): string => entryKey(service.entries(), generation)

  Object.defineProperty(service, INSTALLED, { value: true, configurable: true })
  Object.defineProperty(service, 'configuration', {
    configurable: true,
    writable: true,
    /**
     * Answer from the cache when the disk still describes the same inputs, and
     * otherwise record what the inputs are, run the shipped implementation, and
     * hand back its value filed under that record.
     *
     * Every cache operation is inside a `try`: a failure of this plugin's own
     * bookkeeping costs a recomposition, never a value — the only paths out of
     * here are a cached composition and a shipped one.
     */
    value: function configuration(): Rows {
      let key: string | undefined
      let stamps: Stamps | undefined
      try {
        key = keyFor()
        const cached = cache.get(key)
        if (cached !== undefined) return detach(cached)
        // The inputs are captured **before** the composition, not after it: a
        // set read afterwards would describe the disk as it looks now, while
        // the rows describe the disk as it looked when each file was read. A
        // rewrite that lands in between — another process running `dsh plugin
        // add`, an editor saving the patch, or the loader's own repair of a
        // retired bundle — would then be cached as though it had produced those
        // rows, and stay stale until something else moved.
        stamps = observe(ctx)
      } catch (error) {
        ctx.logger.warn(`${LOG_PREFIX} cache lookup failed, composing as shipped: ${String(error)}`)
        key = undefined
        stamps = undefined
      }
      const rows = shipped.call(service)
      if (key !== undefined) {
        if (stamps === undefined) {
          ctx.logger.debug(`${LOG_PREFIX} not cached: the composition skipped a bundle`)
        } else {
          // Storing the *before*-set is what makes this sound, and there is no
          // re-check here on purpose: a file that moved during the composition is
          // already a difference the next call's stamp check will see, so a
          // second check would decline to cache something that would have missed
          // anyway — the same number of recompositions, one fewer reachable
          // branch.
          cache.store(key, rows, stamps)
        }
      }
      ctx.logger.debug(`${LOG_PREFIX} recomposed ${String(rows.length)} entries (${cache.stats.lastMiss ?? 'unknown'})`)
      return detach(rows)
    },
  })

  // The shadow is an own property of a live service, so it has to be taken back
  // when the plugin unloads: a reload that unmounts this plugin must leave a
  // `configEditor` that behaves exactly as the shipped one.
  ctx.effect(() => () => {
    Reflect.deleteProperty(service, 'configuration')
    Reflect.deleteProperty(service, INSTALLED)
  }, 'profile-composition-cache: restore configEditor.configuration')

  ctx.logger.info(
    `${LOG_PREFIX} installed on configEditor; a composition is served for up to ${String(settings.maxStaleMs)} ms `
    + 'while every file it was built from is unchanged, and recomposed the moment one changes',
  )
}

export default { name, inject, apply }
