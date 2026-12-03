/**
 * Shared types for the profile-composition cache.
 *
 * `Config` is the mounted shape. It is deliberately not exported as a *value*:
 * the Loader reads a `Config` export as a schema, so a plugin that exports a
 * plain object under that name is refused at mount time (`reading 'validate'`).
 * Defaults therefore live in {@link ./config.ts} and are applied in `apply`,
 * never in an exported object.
 *
 * @module @argszero/dsh-profile-composition-cache/types
 */
export {};
