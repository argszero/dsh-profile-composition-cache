/**
 * File stamping: the cache's fast trigger.
 *
 * A composition is a pure function of the files it read, so "has any of them
 * changed?" is the whole validity question the disk can answer. Fields are
 * compared rather than the content, because content means re-reading the very
 * files the cache exists to stop re-reading: the modification time, the size,
 * and the inode.
 *
 * The inode is not decoration. A writer that replaces a file by rename (which
 * is how every atomic writer works, including the harness's own) publishes a
 * new inode, so the change is visible even if the replacement happens to carry
 * the same length and the timestamp has not moved on.
 *
 * **Inside an `.asar` there is no such file to stamp.** Electron's node-side
 * shim mints an entry's `ino` as `++nextInode` — a process-local counter — and
 * its `mtimeMs` from a `Date` captured once when the shim loaded. The same entry
 * therefore reports ino 1, then 2, then 3 on consecutive calls and never agrees
 * with itself, so a stamp taken from an entry path cannot hold for a single
 * re-check. On the desktop build, where 26 of 135 watched paths live inside
 * `app.asar`, that pins the whole composition to a miss on every call.
 *
 * The identity moves to where the file actually is: the archive. Its real
 * `mtimeMs`/`size`/`ino` are stable across calls and move when the archive is
 * rebuilt, so the rename rationale survives in the only place it can still mean
 * anything — nothing publishes *into* a sealed archive, but the archive itself
 * is republished whenever the application updates. The entry's own byte length
 * is recorded beside it, because that is a fact the archive's stat does not
 * carry: a rebuild that preserved the timestamp and the total size would
 * otherwise be invisible.
 *
 * An unpacked entry (`<archive>.unpacked/<path>`) is a real file and is stamped
 * as one. Whether an archive has an unpacked side is a property of the archive,
 * so it is asked once per call — see {@link ArchiveMemo}.
 *
 * @module @argszero/dsh-profile-composition-cache/stamps
 */
import type { FileStamp, RealIdentity, StampReaders, Stamps } from './types.ts';
/**
 * What one call learns about one archive, so it is paid for once instead of per
 * entry.
 *
 * Two facts are per-archive: the archive's own identity (the thing every entry
 * inside it stamps under), and whether `<archive>.unpacked` exists at all. A
 * packed-only archive — the shape of a bundle mounted from `app.asar` — answers
 * both with two stats no matter how many of its entries are watched.
 */
interface ArchiveMemo {
    /** The archive file's real identity, or `undefined` when it is not on disk. */
    identity: RealIdentity | undefined;
    /**
     * Whether `<archive>.unpacked` exists: `undefined` until asked, then a
     * boolean. When `false` no entry in this archive can be unpacked, so the
     * per-entry probe is skipped; when `true` each entry still has to be probed,
     * because a single archive can hold both packed and unpacked entries.
     */
    unpackedDir: boolean | undefined;
}
/**
 * Read one file's identity.
 *
 * For a path inside an archive the identity is the archive's, plus the entry's
 * own byte length as the archive header records it: the archive cannot be
 * rebuilt without moving at least one of those four, so the comparison stays
 * exact without ever consulting a counter that resets per call.
 * @param path - absolute path of the file.
 * @param memos - an optional per-call memo, so every entry of one archive shares
 *   that archive's identity and its unpacked-dir answer instead of re-reading
 *   both.
 * @param readers - how to read a real file and how to read a path as the
 *   runtime reports it; injected only so a test can supply the shim's own
 *   behaviour on a host that has no archive to stat.
 * @returns its stamp, or `undefined` when the file does not exist.
 */
export declare function stampOf(path: string, memos?: Map<string, ArchiveMemo>, readers?: StampReaders): FileStamp | undefined;
/**
 * Record the identity of every file in an input set, in first-seen order.
 *
 * Paths repeat in practice — a bundle's patch file listed twice, the profile
 * manifest also reachable as a bundle's — and a stamp set is a set: duplicates
 * are dropped so that a call validates each file exactly once.
 * @param paths - absolute paths of the files the composition read.
 * @param readers - how to read a real file; see {@link stampOf}.
 * @returns the recorded set.
 */
export declare function stampAll(paths: readonly string[], readers?: StampReaders): Stamps;
/**
 * Whether every recorded file still has the identity it had when the
 * composition was built.
 *
 * A file that cannot be stat-ed at all — removed between the record and the
 * check, or made unreadable — counts as changed. Over-invalidating costs one
 * recomposition; under-invalidating serves a configuration the user has already
 * replaced.
 * @param stamps - the recorded input set.
 * @param readers - how to read a real file; see {@link stampOf}.
 * @returns `true` when nothing moved.
 */
export declare function stampsHold(stamps: Stamps, readers?: StampReaders): boolean;
export {};
//# sourceMappingURL=stamps.d.ts.map