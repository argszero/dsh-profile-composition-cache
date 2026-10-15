/**
 * Configuration resolution for the profile-composition cache.
 *
 * Two keys, both about how much risk the operator is willing to trade for the
 * work: whether to install at all, and how long a composition may be served
 * without a fresh look at the disk.
 *
 * @module @argszero/dsh-profile-composition-cache/config
 */

import type { Config, ResolvedConfig } from './types.ts'

/**
 * The defaults, chosen so that an unconfigured mount is the safe one.
 *
 * A minute of staleness is short enough that a hand-edited profile is picked up
 * while the user is still looking at the screen, and long enough that the
 * startup storm the cache exists for (about eighty seconds, measured in
 * #9710) finishes inside a single window — so an unconfigured mount buys the
 * whole win without ever serving a composition older than a minute.
 */
export const DEFAULTS: ResolvedConfig = Object.freeze({
  enabled: true,
  maxStaleMs: 60_000,
})

/** The keys a mount may carry. Anything else is a typo, and a typo that silently does nothing is worse than a refusal. */
const CONFIG_KEYS: ReadonlySet<string> = new Set([
  'enabled',
  'maxStaleMs',
])

/**
 * Resolve, validate and detach a mount's configuration.
 * @param config - the configuration as mounted; every key is optional.
 * @returns the resolved configuration.
 * @throws when an unknown key is present, `enabled` is not a boolean, or
 *   `maxStaleMs` is not a positive integer — the plugin refuses to mount rather
 *   than policing a cache with bounds it cannot honour.
 */
export function resolveConfig(config: Config = {}): ResolvedConfig {
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new Error(
        `profile-composition-cache config: unknown key ${JSON.stringify(key)}; expected one of ${[...CONFIG_KEYS].join(', ')}`,
      )
    }
  }
  const enabled = config.enabled ?? DEFAULTS.enabled
  if (typeof enabled !== 'boolean') {
    throw new Error('profile-composition-cache config: enabled must be a boolean')
  }
  const maxStaleMs = config.maxStaleMs ?? DEFAULTS.maxStaleMs
  if (!Number.isSafeInteger(maxStaleMs) || maxStaleMs <= 0) {
    throw new Error('profile-composition-cache config: maxStaleMs must be a positive integer')
  }
  return Object.freeze({ enabled, maxStaleMs })
}
