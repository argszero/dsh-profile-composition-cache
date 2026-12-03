/**
 * The cache itself: one composition, its input set, and the three questions a
 * call has to answer before the value may be served again.
 *
 * Nothing here touches the disk or the clock directly — both arrive as
 * dependencies — so the whole validity argument is testable without a
 * filesystem, and the tests that do use one are about stamping rather than
 * about this.
 *
 * @module @argszero/dsh-profile-composition-cache/cache
 */
/**
 * A single-entry cache of one composition.
 *
 * Single-entry, not keyed, because there is exactly one profile loaded in a
 * process and there is nothing to hold a second value against.
 */
export class CompositionCache {
    #options;
    #cached;
    #hits = 0;
    #misses = 0;
    #lastMiss;
    /**
     * @param options - the clock, the staleness bound and the stamp check.
     */
    constructor(options) {
        this.#options = options;
    }
    /**
     * The cached value, when it may still be served.
     * @param key - this call's identity among non-file inputs.
     * @returns the value, or `undefined` when the caller must recompose.
     */
    get(key) {
        const cached = this.#cached;
        if (cached === undefined)
            return this.#miss('cold');
        if (cached.key !== key)
            return this.#miss('key-changed');
        // The staleness bound is checked before the stamps on purpose: an expired
        // entry is a miss whatever the disk says, and the stamps are the expensive
        // half of the check.
        if (this.#options.now() - cached.storedAt > this.#options.maxStaleMs)
            return this.#miss('too-old');
        if (!this.#options.holdStamps(cached.stamps))
            return this.#miss('files-changed');
        this.#hits += 1;
        this.#lastMiss = undefined;
        return cached.value;
    }
    /**
     * Record a freshly composed value and the files it was built from.
     * @param key - this call's identity among non-file inputs.
     * @param value - the composition.
     * @param stamps - the input set, recorded before the value is served.
     */
    store(key, value, stamps) {
        this.#cached = { key, value, stamps, storedAt: this.#options.now() };
    }
    /**
     * Forget the cached composition; the next call recomposes.
     *
     * Not used by the plugin today — a reload is caught by the key — but it is
     * the operation a test needs to establish "a cold cache" without building a
     * second one.
     */
    clear() {
        this.#cached = undefined;
    }
    /** Hit, miss and last-miss-reason counters. */
    get stats() {
        return { hits: this.#hits, misses: this.#misses, lastMiss: this.#lastMiss };
    }
    #miss(reason) {
        this.#misses += 1;
        this.#lastMiss = reason;
        return undefined;
    }
}
