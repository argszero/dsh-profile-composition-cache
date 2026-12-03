# @argszero/dsh-profile-composition-cache

A Cordis plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) that caches the profile composition `dsh-settings` recomputes on every call.

Opening the settings page in the desktop app pegs one core for about eighty seconds. [Discussion #9710](https://github.com/deepseek-ai/deepseek-harness/discussions/9710) is the measurement: **905.9 MB read, the profile's own `cordis.patch.yml` opened 852 times, one bundle's `package.json` read 30,468 times** — for a profile that does not change during any of it.

This plugin adds the cache that path never had. It does not compose a profile: the value a caller receives is always one the harness itself produced, so this plugin can change **how often** a configuration is computed, never **what it means**.

## Install

```sh
dsh plugin --profile <profile> add @argszero/dsh-profile-composition-cache
```

Or add the bundle to your profile's `package.json` under `dsh.profile.bundles`. Mounting needs no further configuration — the bundle patch inserts the entry.

The registry is not the only channel, and the package carries its own build: `lib/` is committed, so a tag installs with no build step and no permission to run one.

```sh
npm install github:argszero/dsh-profile-composition-cache#v0.1.3
```

Two earlier tags do not install from git, for two different reasons, and both are worth knowing before you pick one:

- **`v0.1.1`** predates the committed build and declares no install-time script, so the clone arrives with `main` pointing at a `lib/` that was never built — `ERR_MODULE_NOT_FOUND`. It is not on the registry either, so it installs through neither channel.
- **`v0.1.2`** asks the installer to build it instead (`prepare`). An installer that gates build scripts refuses that outright — pnpm answers `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` and installs nothing — and `dsh plugin add` installs with pnpm.

Use `v0.1.3` or later.

Then restart the app. The first `configuration()` call composes as shipped and records the files it read; every later call is served from that composition while those files are unchanged.

## What the gap is, in the code

`SettingsForms#describe()` calls `ConfigEditor#configuration()` once per form (`packages/settings/settings/src/index.ts:304`), and `configuration()` calls `loadProfileDirectory()` **with no options** (`packages/boot/config-editor/src/index.ts:49-51`). That function re-reads and re-parses, on every pass:

| file | why it is read |
|---|---|
| the profile's `package.json` | the bundle list (`dsh.profile.bundles`) |
| the profile's `cordis.patch.yml` | the user layer — parsed with js-yaml each time |
| the profile's `compatibility.json` | the version exemptions the load consults |
| each bundle's `package.json` | the compatibility gate and the `dsh.bundle` declaration |
| each bundle's declared patch files | the bundle contributions themselves |

Nothing on that path is memoized, and the neighbouring caller (`readBundlePatches`, `packages/boot/app-boot/src/profile-context.ts:64`) already knows the load is expensive enough to pass `{ userLayer: false }`.

The reporter's own table is the arithmetic: `30,468 ÷ 852 ≈ 35.8` bundle-manifest reads per profile-patch read, which is what a profile of ~35 bundles costs, and `65.06 MB ÷ 30,468 ≈ 2.1 KB` says the 905.9 MB is ~36 small reads repeated ~850 times.

## What this plugin does

It shadows `configuration()` on the live `configEditor` instance:

- **a hit** answers from the composition the harness produced last time, after checking that every file that composition was built from still has the same `mtimeMs`, `size` and `ino` (and, for a file inside an `.asar`, the archive's identity plus that entry's own length — see below);
- **a miss** calls the shipped implementation **exactly once** and records what it read.

Two inputs are not files, and both are part of the identity:

- the entry list the call is about to describe — a Loader reconciliation can replace an entry object with an identically named one, and the rows carry the entry itself;
- a profile-reload generation, bumped by `app-boot/config-reload`, which the harness emits after every successful recomposition.

The rows are detached on every call, hit or miss, exactly as the shipped implementation detaches them: a settings form that mutates a returned `inherited` object cannot reach the cache, and cannot reach the next caller.

The identity recorded is the one the inputs had **before** the composition ran,
not after it. A rewrite landing during the composition — another process running
`dsh plugin add`, an editor saving the patch — would match an after-set and be
served as current until something else moved; against a before-set it is already
a difference the next call notices. There is no second check after the
composition, because it would decline to cache something that would have missed
anyway: the same number of recompositions, one fewer reachable branch.

The inode is not decoration. A writer that publishes by rename — which is how every atomic writer works, including the harness's own `writeFileAtomic` — leaves a replacement with the same length and a timestamp the writer chose, and the inode is what moves.

### Inside an `.asar`, the inode does not exist

On the packaged desktop build the harness's own bundle lives in `app.asar`, and a
profile can mount bundles from inside it. Electron's asar layer is not a
filesystem: it has no inode to report, so it fabricates one. `ino` is
`++nextInode` — a process-local counter incremented on **every** stat call — and
`mtimeMs` comes from a `Date` captured once when the shim loaded. The same entry
therefore answers `ino` 1, then 2, then 3 for consecutive calls and never agrees
with itself, while its `size` stays honest.

A stamp taken from the entry's path can therefore never hold, and 26 of the 135
paths a desktop profile watches are inside the archive — enough to pin every
composition to a miss, which makes the plugin slower than not installing it.

The stamp for such a path is the **archive's** real identity instead, read with
`process.noAsar` set for the duration of one synchronous `stat`: the `.asar` file
on disk has a genuine `mtimeMs`, `size` and `ino`, all three stable across calls
and all three moving when the archive is rebuilt. The rename rationale survives
exactly where it can still mean something — nothing publishes *into* a sealed
archive, but the archive itself is republished by every application update.

Because the archive's stat says nothing about an individual entry, the entry's
own byte length is recorded beside it. That is the one fact about the entry that
is stable per call, and it is also the one that catches a rebuild which preserved
the timestamp and the total archive size.

An unpacked entry (`app.asar.unpacked/<path>`) is a real file and is stamped as
one. Whether an archive has an unpacked side at all is asked once per call, and
a packed-only archive — the shape of a bundle mounted from `app.asar` — then
costs **two** real stats for all of its entries: the archive's identity and that
one probe, not two per entry. An archive that does have an unpacked side costs
one probe per entry on top, because packed and unpacked entries live together in
one archive and only a per-entry read can tell them apart.

Failing to read an entry is the one error this path absorbs: an archive that will
not open, or an entry the header does not describe, is treated as a file the
composition did not read. Every real file keeps the rule it always had — absence
is `undefined`, and a permission denial still throws — because the two are not
interchangeable here: an absent stamp holds on the next check, so recording an
unreadable input as absent would cache a composition the plugin never managed to
observe and then never invalidate it.

## Configuration

Optional; every key may be omitted.

```yaml
- set:
    - id: profile-composition-cache
      config:
        maxStaleMs: 60000
        enabled: true
```

| key | default | meaning |
|---|---|---|
| `maxStaleMs` | `60000` | The longest a composition is served. This is the ceiling for the change the stamps cannot see — a rewrite that preserved `mtimeMs`, `size` **and** `ino`, which is what a build tool that only touches content produces. Inside an archive the same bound covers a rebuild that preserved the archive's identity and every recorded entry length. It is **not** a validation interval: the stamps are checked on every call, inside the window and after it, so the two bounds are independent. |
| `enabled` | `true` | Set `false` to leave `configuration()` exactly as shipped without unloading the plugin. Useful for bisecting a configuration-editing problem in a running app. |

An unknown key, a non-boolean `enabled`, or a `maxStaleMs` that is not a positive integer **refuses the mount**. A cache whose bounds cannot be honoured is worse than no cache.

## What it does not cover

Stated plainly, because a cache that is silent about its own staleness is a bug report waiting to happen:

- **A bundle patch rewritten in place is noticed** (its stamps move), but a profile recomposed for a reason no file records is only noticed through `app-boot/config-reload`. If something emits a reload-free recomposition, that is a bug in this plugin's premise and worth an issue.
- **A composition that skipped a bundle is never cached.** The files that decide a skip are exactly the ones this plugin cannot enumerate — a skipped bundle's `package.json` may be the unreadable file. Caching that state would mean never noticing the repair, so a degraded profile is composed as shipped on every call until it loads cleanly.
- **The durable fix is upstream.** A memoization inside `ConfigEditor#configuration()` (or inside `loadProfileDirectory`) would serve every consumer of that path, not only the settings forms, and would not need a shadow. This plugin is the seal that can be applied today, from outside, without waiting.

## Diagnostics

At `info`, once per mount:

```
profile-composition-cache: installed on configEditor; a composition is served for up to 60000 ms while every file it was built from is unchanged, and recomposed the moment one changes
```

At `debug`, per recomposition, with the reason: `cold`, `key-changed`, `files-changed` or `too-old`. Naming *which* of the four it was is the difference between "the cache stopped working" and "the cache is working and your profile is being edited". At `warn` if a cache lookup throws — a failure of this plugin's own bookkeeping costs a recomposition, never a value.

## Performance

| | before | after |
|---|---|---|
| `configuration()` calls that read the profile | every call | the first call in each window |
| files **read and parsed** per hit | the whole profile | none |
| files `stat`-ed per hit | — | one per recorded input (microseconds each) |
| shipped implementation runs per hit | 1 | 0 |

The `stat`-on-a-hit cost is deliberate: a few microseconds per input against the parse-and-compose the hit replaces. A hit never re-reads the profile — there is a test for exactly that, and it is the one assertion that separates this design from "cache forever".

## Tests

```sh
npm ci --legacy-peer-deps
npm test            # 67 tests
npm run test:inject # 36 mutation arms, all required to be caught
npm run probe:lines # the suite once per released harness line, plus the peer-range check
```

`test/mount.spec.mjs` runs the plugin against a **real** temporary profile directory, so `observe()` exercises the shipped `loadProfileDirectory` rather than a stub of it. The only stand-in is `configEditor`, whose `configuration()` is the number this plugin exists to move.

`scripts/inject-defects.mjs` rewrites one rule of the source at a time, rebuilds, and requires the suite to fail. An arm the suite *passes* is a rule the tests do not check — a comment about behaviour rather than a check of it. All 36 arms are currently caught.

## Supported harness lines

Measured by `npm run probe:lines`, not asserted:

| line | `@deepseek-ai/cordis` |
|---|---|
| `0.1.7-rc.2` | `4.0.4` |
| `0.2.0-rc.2` | `4.0.4` |
| `0.2.1-alpha.3` | `~4.0.5-alpha.2` |

The `peerDependencies` ranges are written as one explicit segment per line, because npm and pnpm resolve a range with prerelease boundaries differently and a range that one accepts and the other refuses breaks whichever package manager the consumer happened to use.

## Relationship to the harness

This plugin touches no session data, calls no model, and changes no configuration value. It replaces one method on one service with a version that sometimes does not run the original. Unloading the plugin restores `configEditor` to exactly the shipped object — the shadow is an own property, removed on unload, and there is a test for that too.

## Related

- [Discussion #9710](https://github.com/deepseek-ai/deepseek-harness/discussions/9710) — the measurement this plugin is a response to.
- `@argszero/dsh-upload-index-cache` — same family ("read one, pay for everything"), same shape: shadow one method, cache its result, watch the file identity.

## License

MIT
