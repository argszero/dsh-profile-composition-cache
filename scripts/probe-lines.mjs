/**
 * Cross-line calibration: run the suite once per released harness line, each in
 * its own scratch tree with every harness package pinned to that line.
 *
 * The supported-lines list in the README is the CLAIM; this script is where the
 * claim is measured. A line that fails here must be dropped from that list and
 * from the peer ranges — a plugin that names a line it does not work on is a
 * plugin whose install breaks for the consumer who picks it.
 *
 * The scratch tree is a copy of `src/`, `test/` and the build config with only
 * the dependency versions rewritten, so the suite that runs is the suite that
 * ships.
 *
 * The pins are spelled per line rather than derived from a single version,
 * because the two series move separately: the harness packages share the line
 * number, while `@deepseek-ai/cordis-plugin-*` carries its own (1.0.x) and
 * Cordis itself carries 4.0.x. Deriving one from the other would install a tree
 * no consumer can build.
 *
 * @module scripts/probe-lines
 */

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

/** The harness lines this plugin claims, each with the exact pins that line uses. */
const LINES = {
  '0.1.7-rc.2': {
    '@deepseek-ai/cordis': '4.0.4',
    '@deepseek-ai/dsh-app-boot': '0.1.7-rc.2',
    '@deepseek-ai/dsh-config-editor': '0.1.7-rc.2',
    '@deepseek-ai/dsh-home-paths': '0.1.7-rc.2',
    '@deepseek-ai/dsh-launch-environment': '0.1.7-rc.2',
    '@deepseek-ai/cordis-plugin-loader': '~1.0.5',
    '@deepseek-ai/cordis-plugin-include': '~1.0.9',
    '@deepseek-ai/cordis-plugin-group': '~1.0.4',
  },
  '0.2.0-rc.2': {
    '@deepseek-ai/cordis': '4.0.4',
    '@deepseek-ai/dsh-app-boot': '0.2.0-rc.2',
    '@deepseek-ai/dsh-config-editor': '0.2.0-rc.2',
    '@deepseek-ai/dsh-home-paths': '0.2.0-rc.2',
    '@deepseek-ai/dsh-launch-environment': '0.2.0-rc.2',
    '@deepseek-ai/cordis-plugin-loader': '~1.0.5',
    '@deepseek-ai/cordis-plugin-include': '~1.0.9',
    '@deepseek-ai/cordis-plugin-group': '~1.0.4',
  },
  '0.2.1-alpha.3': {
    '@deepseek-ai/cordis': '~4.0.5-alpha.2',
    '@deepseek-ai/dsh-app-boot': '0.2.1-alpha.3',
    '@deepseek-ai/dsh-config-editor': '0.2.1-alpha.3',
    '@deepseek-ai/dsh-home-paths': '0.2.1-alpha.3',
    '@deepseek-ai/dsh-launch-environment': '0.2.1-alpha.3',
    '@deepseek-ai/cordis-plugin-loader': '~1.0.6-alpha.2',
    '@deepseek-ai/cordis-plugin-include': '~1.0.10-alpha.2',
    '@deepseek-ai/cordis-plugin-group': '~1.0.5-alpha.2',
  },
}

/** The packages every line rewrites: anything under the harness scope. */
const HARNESS_PACKAGES = Object.keys(manifest.devDependencies).filter(name => name.startsWith('@deepseek-ai/'))

const SCRATCH = join(ROOT, 'tmp', 'lines')
rmSync(SCRATCH, { recursive: true, force: true })

let failed = 0
for (const [line, pins] of Object.entries(LINES)) {
  const missing = HARNESS_PACKAGES.filter(name => !(name in pins))
  if (missing.length > 0) {
    failed += 1
    console.log(`FAIL ${line}: the pin table does not cover ${missing.join(', ')}`)
    continue
  }
  const dir = join(SCRATCH, line)
  mkdirSync(dir, { recursive: true })
  for (const entry of ['src', 'test', 'scripts', 'tsconfig.json', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
    cpSync(join(ROOT, entry), join(dir, entry), { recursive: true })
  }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
    ...manifest,
    peerDependencies: {
      ...manifest.peerDependencies,
      '@deepseek-ai/cordis': pins['@deepseek-ai/cordis'],
    },
    devDependencies: { ...manifest.devDependencies, ...pins },
  }, null, 2)}\n`)

  process.stdout.write(`\n===== ${line} (cordis ${pins['@deepseek-ai/cordis']}) =====\n`)
  try {
    // A clean `node_modules` is part of the measurement: an install that has to
    // resolve against an already-populated tree reports a peer failure the
    // consumer would never see, and vice versa.
    execFileSync('npm', ['install', '--legacy-peer-deps', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'pipe' })
    execFileSync(process.execPath, [join(dir, 'node_modules', 'typescript', 'bin', 'tsc')], { cwd: dir, stdio: 'pipe' })
    const output = execFileSync(process.execPath, ['--test', 'test/*.spec.mjs'], { cwd: dir, encoding: 'utf8' })
    const summary = output.split('\n').filter(l => /^ℹ (tests|pass|fail)/.test(l)).join(' | ')
    console.log(`PASS ${line}: ${summary}`)
    if (!/fail 0/.test(output)) failed += 1
  } catch (error) {
    failed += 1
    console.log(`FAIL ${line}:`)
    console.log(String(error.stdout ?? '').split('\n').slice(-40).join('\n'))
    console.log(String(error.stderr ?? '').split('\n').slice(-10).join('\n'))
  }
}

/**
 * The peer-range check, measured rather than reasoned about.
 *
 * For each line, install **this** package's published `peerDependencies` (the
 * ranges the consumer's package manager sees) with that line's harness packages
 * requested, and report whether the ranges admit the line. npm resolves ranges
 * without `includePrerelease`, so a range that a Cordis-version gate inside the
 * harness accepts can still be one npm refuses to install — and that difference
 * is exactly what breaks a consumer's install.
 */
let rangeFailures = 0
for (const [line, pins] of Object.entries(LINES)) {
  const dir = join(SCRATCH, 'ranges', line)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
    name: 'range-probe',
    private: true,
    version: '0.0.0',
    dependencies: {
      // The package under its own published ranges, beside the line's packages.
      '@argszero/dsh-profile-composition-cache': `file:${ROOT}`,
      '@deepseek-ai/cordis': pins['@deepseek-ai/cordis'],
      '@deepseek-ai/dsh-app-boot': pins['@deepseek-ai/dsh-app-boot'],
      '@deepseek-ai/dsh-config-editor': pins['@deepseek-ai/dsh-config-editor'],
    },
  }, null, 2)}\n`)
  try {
    execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'pipe' })
    console.log(`RANGES OK   ${line}: npm admits this package's peer ranges`)
  } catch (error) {
    rangeFailures += 1
    console.log(`RANGES FAIL ${line}: npm refuses the published peer ranges`)
    console.log(String(error.stdout ?? '').split('\n').slice(-25).join('\n'))
  }
}

console.log(`\nLINES FAILED: ${failed === 0 ? 'none' : String(failed)} | RANGE FAILURES: ${rangeFailures === 0 ? 'none' : String(rangeFailures)}`)
process.exit(failed === 0 && rangeFailures === 0 ? 0 : 1)
