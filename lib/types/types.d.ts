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
/**
 * The configuration as written in the profile patch. Every key is optional;
 * an omitted key takes its default.
 */
export interface Config {
    /**
     * Whether the cache installs at all. Default `true`.
     *
     * A kill switch for bisecting a configuration-editing problem without
     * unloading the plugin and restarting the application: set it to `false` in
     * the profile patch, and `configuration()` is the shipped one again.
     */
    enabled?: boolean;
    /**
     * The longest a cached composition may be served, in milliseconds.
     * Default `60000`.
     *
     * The file stamps are the fast trigger — a composition is recomputed the
     * moment any file it was built from changes. This bound covers the change the
     * stamps cannot see (a rewrite that preserved `mtimeMs`, `size` and `ino`,
     * which is what a build tool that only touches content does). It is a
     * *ceiling on staleness*, not a validation interval: within the window the
     * stamps are still checked on every call, so the two are independent.
     *
     * A positive integer. To disable caching entirely, set `enabled: false`.
     */
    maxStaleMs?: number;
}
/** The configuration after defaults and validation; every key present. */
export interface ResolvedConfig {
    readonly enabled: boolean;
    readonly maxStaleMs: number;
}
/** One file's identity as the cache read it, with the path beside it. */
export interface FileStamp {
    /** Absolute path of the file. */
    readonly path: string;
    /** Modification time in milliseconds, as `fs.Stats` reports it. */
    readonly mtimeMs: number;
    /** Size in bytes. */
    readonly size: number;
    /** Inode number: a rename-replace that preserves size and mtime still moves it. */
    readonly ino: number;
    /**
     * The archive this stamp was taken from, when the file lives inside an
     * `.asar` rather than on disk.
     *
     * Present means `mtimeMs`, `size` and `ino` describe that archive, not the
     * entry: Electron's shim mints an entry's `ino` from a per-call counter, so
     * an entry's own inode never repeats and could not hold for one re-check.
     * Absent means the three fields describe the file named by `path`, as before.
     *
     * Recorded for diagnosis only: `stampsHold` deliberately does not compare it,
     * because it is derived from the path — for one recorded path it can never
     * disagree with itself, so comparing it would be a check that cannot fail.
     */
    readonly via?: string;
    /**
     * The entry's byte length as the archive header records it, present exactly
     * when {@link FileStamp.via} is: the one fact about the entry itself that is
     * stable across calls, and the one that still moves if an archive is rebuilt
     * with a preserved timestamp and an unchanged total size.
     */
    readonly entrySize?: number;
}
/**
 * The three numbers that identify a real file, with no path attached.
 *
 * Separate from {@link FileStamp} because an archive's identity is used for
 * every entry inside it: the same three numbers answer for all of them.
 */
export type RealIdentity = Pick<FileStamp, 'mtimeMs' | 'size' | 'ino'>;
/**
 * How to read one real file.
 *
 * `fs.statSync` with the asar shim stepped around is the shipped reading; it is
 * a parameter so the archive-hostile behaviour can be reproduced on a machine
 * that has no archive to stat.
 */
export type StampReader = (path: string) => RealIdentity | undefined;
/**
 * The two readings a stamp can need.
 *
 * They differ only for paths inside an archive: `real` gives the archive's own
 * identity, `direct` gives whatever the runtime says about the entry — which on
 * the desktop build is Electron's fabricated one.
 */
export interface StampReaders {
    /** A real file's identity, with any archive shim stepped around. */
    readonly real: StampReader;
    /** A path's identity exactly as the runtime reports it, shim included. */
    readonly direct: StampReader;
}
/**
 * One file the composition was built from.
 *
 * `stamp: undefined` records "the file was absent when this composition was
 * built", which is not the same as any stamp: a file that appears later is a
 * change, exactly as a file that disappears is.
 */
export interface RecordedFile {
    /** Absolute path of the file. */
    readonly path: string;
    /** Its identity when the composition was built, or `undefined` when it did not exist. */
    readonly stamp: FileStamp | undefined;
}
/** The input set of a composition, as the cache recorded it. */
export type Stamps = readonly RecordedFile[];
/** Hit and miss counters, for the diagnostic line and for tests. */
export interface CacheStats {
    /** Calls answered from the cache. */
    readonly hits: number;
    /** Calls that recomposed. */
    readonly misses: number;
    /** Why the most recent call missed; `undefined` after a hit. */
    readonly lastMiss: string | undefined;
}
//# sourceMappingURL=types.d.ts.map