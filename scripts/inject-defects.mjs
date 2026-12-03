/**
 * Mutation harness: does the suite actually depend on each rule?
 *
 * Every arm rewrites one line of `src/`, rebuilds `lib/`, runs the suite, and
 * requires it to fail. An arm that the suite passes is a rule the tests do not
 * check — a comment about behaviour rather than a check of it.
 *
 * The arms are anchored on the **source prose**, so editing that prose breaks
 * an arm loudly (`SKIP`) rather than silently turning it into a no-op. An
 * anchor that no longer matches is reported as `SKIP` and is NOT counted as
 * `CAUGHT`: a killed arm proves nothing, and a stale anchor is a maintenance
 * signal, not a defect in the product.
 *
 * @module scripts/inject-defects
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'src')
const BACKUP = join(ROOT, 'tmp', 'inject-backup')

/** Files the arms edit, all backed up before the first arm and restored at the end. */
const FILES = ['cache.ts', 'config.ts', 'stamps.ts', 'index.ts']

/**
 * One arm: `edits` is a list of `{ file, old_string, new_string }`, each
 * `old_string` required to appear exactly once — a flat object, or an edits
 * array whose entries are not that shape, silently mutates nothing.
 */
const ARMS = [
  // ---- cache.ts: the three questions a hit has to survive ----
  {
    name: 'cache: serves a value under a different key',
    edits: [{ file: 'cache.ts', old_string: "    if (cached.key !== key) return this.#miss('key-changed')", new_string: '' }],
  },
  {
    name: 'cache: serves an entry past the staleness bound',
    edits: [{ file: 'cache.ts', old_string: "    if (this.#options.now() - cached.storedAt > this.#options.maxStaleMs) return this.#miss('too-old')", new_string: '' }],
  },
  {
    name: 'cache: serves an entry whose files changed',
    edits: [{ file: 'cache.ts', old_string: '    if (!this.#options.holdStamps(cached.stamps)) return this.#miss(\'files-changed\')', new_string: '' }],
  },
  {
    name: 'cache: checks the stamps before the staleness bound',
    // The ordering is a cost rule, and this arm is the only thing that keeps it:
    // a hit pays for the half of the check it did not need.
    edits: [
      {
        file: 'cache.ts',
        old_string: "    if (this.#options.now() - cached.storedAt > this.#options.maxStaleMs) return this.#miss('too-old')\n    if (!this.#options.holdStamps(cached.stamps)) return this.#miss('files-changed')",
        new_string: "    if (!this.#options.holdStamps(cached.stamps)) return this.#miss('files-changed')\n    if (this.#options.now() - cached.storedAt > this.#options.maxStaleMs) return this.#miss('too-old')",
      },
    ],
  },
  {
    name: 'cache: does not count a hit',
    edits: [{ file: 'cache.ts', old_string: '    this.#hits += 1', new_string: '    /* mutated */' }],
  },
  {
    name: 'cache: leaves the last-miss reason set after a hit',
    edits: [{ file: 'cache.ts', old_string: '    this.#lastMiss = undefined', new_string: '    /* mutated */' }],
  },
  {
    name: 'cache: clear() keeps the entry',
    edits: [{ file: 'cache.ts', old_string: '    this.#cached = undefined\n  }\n\n  /** Hit, miss', new_string: '    /* mutated */\n  }\n\n  /** Hit, miss' }],
  },
  {
    name: 'cache: stores no timestamp',
    edits: [{ file: 'cache.ts', old_string: 'stamps, storedAt: this.#options.now() }', new_string: 'stamps, storedAt: 0 }' }],
  },
  {
    name: 'cache: stores no input set',
    edits: [{ file: 'cache.ts', old_string: '    this.#cached = { key, value, stamps, storedAt: this.#options.now() }', new_string: '    this.#cached = { key, value, stamps: [], storedAt: this.#options.now() }' }],
  },

  // ---- stamps.ts: what "the same file" means ----
  {
    name: 'stamps: ignores the inode',
    edits: [{ file: 'stamps.ts', old_string: '    && recorded.ino === current.ino\n', new_string: '' }],
  },
  {
    name: 'stamps: ignores the size',
    edits: [{ file: 'stamps.ts', old_string: '    && recorded.size === current.size\n', new_string: '' }],
  },
  {
    name: 'stamps: ignores the modification time',
    edits: [{ file: 'stamps.ts', old_string: 'recorded.mtimeMs === current.mtimeMs', new_string: 'true' }],
  },
  {
    name: 'stamps: ignores the archive entry length',
    // The one field that catches a rebuild which preserved the archive's whole
    // identity, so it is the field an asar stamp exists to carry.
    edits: [{ file: 'stamps.ts', old_string: 'recorded.entrySize === current.entrySize', new_string: 'true' }],
  },
  {
    name: 'stamps: records duplicate paths twice',
    edits: [{ file: 'stamps.ts', old_string: '    if (seen.has(path)) continue', new_string: '    if (false as boolean && seen.has(path)) continue' }],
  },
  {
    name: 'stamps: treats a file that appeared as unchanged',
    edits: [{ file: 'stamps.ts', old_string: '      if (current !== undefined) return false', new_string: '      if (false as boolean && current !== undefined) return false' }],
  },
  {
    name: 'stamps: treats a file that vanished as unchanged',
    // `continue` rather than deleting the line: the next statement reads
    // `current.mtimeMs`, and without the guard TypeScript has narrowed nothing,
    // so an arm that merely drops the `return` does not build and measures
    // nothing. Skipping the file is the behaviour the rule forbids.
    edits: [{ file: 'stamps.ts', old_string: '    if (current === undefined) return false', new_string: '    if (current === undefined) continue' }],
  },
  {
    name: 'stamps: reads an unreadable file as unchanged',
    edits: [{ file: 'stamps.ts', old_string: '    } catch {\n      return false\n    }', new_string: '    } catch {\n      return true\n    }' }],
  },
  {
    name: 'stamps: records an unreadable file as absent',
    // The rule the `.asar` work has to leave alone on real paths: absorbing the
    // error here turns a permission denial into an absence that then holds
    // forever. It is the mutation the widened `direct` reader made silent.
    edits: [{ file: 'stamps.ts', old_string: '  const stats = statSync(path, { throwIfNoEntry: false }) as { mtimeMs: number, size: number, ino: number } | null | undefined\n  return stats == null ? undefined', new_string: '  let stats\n  try {\n    stats = statSync(path, { throwIfNoEntry: false }) as { mtimeMs: number, size: number, ino: number } | null | undefined\n  } catch {\n    return undefined\n  }\n  return stats == null ? undefined' }],
  },
  {
    name: 'stamps: reports an absent file as a stamp rather than undefined',
    edits: [{ file: 'stamps.ts', old_string: '  if (stats === undefined) return undefined', new_string: '  if (stats === undefined) return { path, mtimeMs: 0, size: 0, ino: 0 }' }],
  },

  // ---- config.ts: the refusals ----
  {
    name: 'config: accepts an unknown key',
    edits: [{ file: 'config.ts', old_string: '    if (!CONFIG_KEYS.has(key)) {', new_string: '    if (false && !CONFIG_KEYS.has(key)) {' }],
  },
  {
    name: 'config: accepts a non-boolean enabled',
    edits: [{ file: 'config.ts', old_string: "  if (typeof enabled !== 'boolean') {", new_string: '  if (false) {' }],
  },
  {
    name: 'config: accepts a non-positive maxStaleMs',
    edits: [{ file: 'config.ts', old_string: '  if (!Number.isSafeInteger(maxStaleMs) || maxStaleMs <= 0) {', new_string: '  if (false) {' }],
  },
  {
    name: 'config: ships mutable defaults',
    // Balanced on purpose: replacing only the opening would leave a dangling
    // `)`, and an arm that fails to build measures nothing.
    edits: [{
      file: 'config.ts',
      old_string: 'export const DEFAULTS: ResolvedConfig = Object.freeze({\n  enabled: true,\n  maxStaleMs: 60_000,\n})',
      new_string: 'export const DEFAULTS: ResolvedConfig = {\n  enabled: true,\n  maxStaleMs: 60_000,\n}',
    }],
  },
  {
    name: 'config: returns a mutable resolved config',
    edits: [{ file: 'config.ts', old_string: '  return Object.freeze({ enabled, maxStaleMs })', new_string: '  return { enabled, maxStaleMs }' }],
  },

  // ---- index.ts: the mount ----
  {
    name: 'mount: serves the cached rows without detaching them',
    edits: [{ file: 'index.ts', old_string: '        if (cached !== undefined) return detach(cached)', new_string: '        if (cached !== undefined) return cached' }],
  },
  {
    name: 'mount: returns the miss rows without detaching them',
    edits: [{ file: 'index.ts', old_string: '      return detach(rows)\n    },\n  })', new_string: '      return rows\n    },\n  })' }],
  },
  {
    name: 'mount: wraps an already-shadowed service again',
    edits: [{ file: 'index.ts', old_string: '  if (marks(service)[INSTALLED] === true) {', new_string: '  if (false) {' }],
  },
  {
    name: 'mount: leaves the shadow installed after unload',
    edits: [{ file: 'index.ts', old_string: "    Reflect.deleteProperty(service, 'configuration')", new_string: '    /* mutated */' }],
  },
  {
    name: 'mount: caches a composition that skipped a bundle',
    edits: [{ file: 'index.ts', old_string: '  if (loaded.skippedBundles.length > 0) return undefined', new_string: '  /* mutated */' }],
  },
  {
    name: 'mount: ignores the profile-reload generation',
    edits: [{ file: 'index.ts', old_string: "  ctx.on('app-boot/config-reload', () => { generation += 1 })", new_string: '  /* mutated */' }],
  },
  {
    name: 'mount: keys on ids only, not on the entry objects',
    edits: [{
      file: 'index.ts',
      old_string: "  const rows = entries.map(entry => `${entry.options.id}\\u0000${String(entry.fiber?.uid ?? '')}`)",
      new_string: '  const rows = entries.map(entry => entry.options.id)',
    }],
  },
  {
    name: 'mount: installs even when disabled by configuration',
    edits: [{ file: 'index.ts', old_string: '  if (!settings.enabled) {', new_string: '  if (false) {' }],
  },
  {
    name: 'mount: composes twice on a miss',
    edits: [{ file: 'index.ts', old_string: '      const rows = shipped.call(service)', new_string: '      shipped.call(service)\n      const rows = shipped.call(service)' }],
  },
  {
    name: 'mount: lets a failing read path escape the call',
    // The whole guarded block, unwrapped: both `keyFor()` (which reads the live
    // Loader entries) and `observe()` (which runs the shipped loader) can throw,
    // and neither may reach the caller.
    edits: [
      { file: 'index.ts', old_string: '      try {\n        key = keyFor()', new_string: '      {\n        key = keyFor()' },
      { file: 'index.ts', old_string: '        stamps = observe(ctx)\n      } catch (error) {\n        ctx.logger.warn(`${LOG_PREFIX} cache lookup failed, composing as shipped: ${String(error)}`)\n        key = undefined\n        stamps = undefined\n      }', new_string: '        stamps = observe(ctx)\n      }' },
    ],
  },
  {
    name: 'mount: observes the profile outside the guarded read',
    edits: [
      { file: 'index.ts', old_string: '        stamps = observe(ctx)\n      } catch (error) {', new_string: '      } catch (error) {' },
      { file: 'index.ts', old_string: '      const rows = shipped.call(service)', new_string: '      stamps = observe(ctx)\n      const rows = shipped.call(service)' },
    ],
  },
  {
    name: 'mount: observes the profile on every call, hit included',
    edits: [{ file: 'index.ts', old_string: '        const cached = cache.get(key)', new_string: '        const cached = (observe(ctx), cache.get(key))' }],
  },
  {
    name: 'mount: records the inputs after the composition instead of before',
    // The soundness argument in one line: the rows are a function of the disk as
    // it looked *while they were being read*, so that is the identity they must
    // be filed under. Recording the after-set means a rewrite that landed
    // mid-composition matches the disk and is served as current until something
    // else moves.
    //
    // Written as an *extra* capture after the composition, not as a move: the
    // before-capture has to stay so that `stamps` is still assigned inside the
    // guard, and the mutation therefore measures one property — which set wins.
    edits: [{
      file: 'index.ts',
      old_string: '      const rows = shipped.call(service)',
      new_string: '      const rows = shipped.call(service)\n      stamps = observe(ctx)',
    }],
  },
  {
    name: 'exports: publishes Config as a runtime value',
    // The Loader reads a `Config` value as the plugin's schema; a plain object
    // has no `validate`, so the mount throws `reading 'validate'` and the plugin
    // never activates. `Config` must stay type-only.
    edits: [{ file: 'index.ts', old_string: 'export default { name, inject, apply }', new_string: 'export default { name, inject, apply, Config: {} }' }],
  },
]

/** A source file the arms mutate, restored verbatim. */
function restore() {
  for (const file of FILES) copyFileSync(join(BACKUP, file), join(SRC, file))
}

rmSync(BACKUP, { recursive: true, force: true })
mkdirSync(BACKUP, { recursive: true })
for (const file of FILES) copyFileSync(join(SRC, file), join(BACKUP, file))

const results = []
let caught = 0
let silent = 0
let skipped = 0

try {
  for (const arm of ARMS) {
    let stale = false
    for (const edit of arm.edits) {
      const path = join(SRC, edit.file)
      const source = readFileSync(path, 'utf8')
      const first = source.indexOf(edit.old_string)
      if (first === -1 || source.indexOf(edit.old_string, first + 1) !== -1) {
        stale = true
        continue
      }
      writeFileSync(path, `${source.slice(0, first)}${edit.new_string}${source.slice(first + edit.old_string.length)}`)
    }
    if (stale) {
      skipped += 1
      results.push(`SKIP  ${arm.name} — an anchor no longer matches src/ (the prose moved; the arm needs updating)`)
      restore()
      continue
    }

    let buildFailed = false
    try {
      execFileSync(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')], { cwd: ROOT, stdio: 'pipe' })
    } catch {
      buildFailed = true
    }

    if (buildFailed) {
      // An arm that does not compile proves nothing about the suite, and is not
      // the product's fault: it is a badly written arm.
      silent += 1
      results.push(`UNBUILDABLE  ${arm.name} — the mutation does not typecheck; rewrite it as a type-safe equivalent`)
      restore()
      continue
    }

    let failed = false
    let output = ''
    try {
      output = execFileSync(process.execPath, ['--test', 'test/*.spec.mjs'], { cwd: ROOT, encoding: 'utf8' })
    } catch (error) {
      failed = true
      output = String(error.stdout ?? '') + String(error.stderr ?? '')
    }
    restore()

    if (failed) {
      caught += 1
      const names = [...output.matchAll(/^✖ (.+?) \(\d/gm)].map(match => match[1])
      results.push(`CAUGHT  ${arm.name} — ${names.length} test(s) failed: ${[...new Set(names)].slice(0, 3).join('; ')}`)
    } else {
      silent += 1
      results.push(`SILENT  ${arm.name} — the suite passes with this rule removed, so it does not check it`)
    }
  }
} finally {
  restore()
  // `lib/` is rebuilt from the restored source: a run that ends in the middle
  // must not leave a published-shaped build of mutated code behind.
  execFileSync(process.execPath, [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')], { cwd: ROOT, stdio: 'inherit' })
}

console.log(results.join('\n'))
console.log(`\nARMS: ${ARMS.length} | CAUGHT ${caught} | SILENT ${silent} | SKIP ${skipped}`)
process.exit(silent === 0 && skipped === 0 ? 0 : 1)
