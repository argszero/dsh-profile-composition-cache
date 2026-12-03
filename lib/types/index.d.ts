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
import { Context } from '@deepseek-ai/cordis';
import type { ConfigEditor } from '@deepseek-ai/dsh-config-editor';
import type { Config } from './types.ts';
export { CompositionCache } from './cache.ts';
export type { CacheOptions, MissReason } from './cache.ts';
export { DEFAULTS, resolveConfig } from './config.ts';
export { stampOf, stampAll, stampsHold } from './stamps.ts';
export type { CacheStats, Config, FileStamp, RecordedFile, ResolvedConfig, Stamps } from './types.ts';
/** Cordis plugin name, used by loader diagnostics. */
export declare const name = "profile-composition-cache";
/**
 * The service this plugin shadows, and the profile facts its observation needs.
 *
 * `profileContext` is declared because the plugin reads it as a property, and a
 * property access on a Cordis context requires the declaration; it is also the
 * honest statement — a context without a profile is not one this plugin can do
 * anything for.
 */
export declare const inject: readonly string[];
/** One call's worth of `configuration()` rows, as the shipped service produces them. */
type Rows = ReturnType<ConfigEditor['configuration']>;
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
export declare function detach(rows: Rows): Rows;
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
export declare function entryKey(entries: readonly {
    options: {
        id: string;
        name?: string;
    };
    fiber?: {
        uid?: unknown;
    } | undefined;
}[], generation: number): string;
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
export declare function apply(ctx: Context, config?: Config): void;
declare const _default: {
    name: string;
    inject: readonly string[];
    apply: typeof apply;
};
export default _default;
//# sourceMappingURL=index.d.ts.map