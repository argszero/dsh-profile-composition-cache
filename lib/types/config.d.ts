/**
 * Configuration resolution for the profile-composition cache.
 *
 * Two keys, both about how much risk the operator is willing to trade for the
 * work: whether to install at all, and how long a composition may be served
 * without a fresh look at the disk.
 *
 * @module @argszero/dsh-profile-composition-cache/config
 */
import type { Config, ResolvedConfig } from './types.ts';
/**
 * The defaults, chosen so that an unconfigured mount is the safe one.
 *
 * A minute of staleness is short enough that a hand-edited profile is picked up
 * while the user is still looking at the screen, and long enough that the
 * startup storm the cache exists for (about eighty seconds, measured in
 * #9710) finishes inside a single window — so an unconfigured mount buys the
 * whole win without ever serving a composition older than a minute.
 */
export declare const DEFAULTS: ResolvedConfig;
/**
 * Resolve, validate and detach a mount's configuration.
 * @param config - the configuration as mounted; every key is optional.
 * @returns the resolved configuration.
 * @throws when an unknown key is present, `enabled` is not a boolean, or
 *   `maxStaleMs` is not a positive integer — the plugin refuses to mount rather
 *   than policing a cache with bounds it cannot honour.
 */
export declare function resolveConfig(config?: Config): ResolvedConfig;
//# sourceMappingURL=config.d.ts.map