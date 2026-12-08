/**
 * Serializes MPRIS Seek calls and coalesces short wheel bursts.
 * The scheduler is injected so this module can be tested without GNOME Shell.
 */
export class MprisSeekQueue {
    constructor({
        sendSeek,
        isTargetCurrent,
        schedule,
        cancel,
        debounceMs = 100,
        onError = (error) => log(`MPRIS Seek error: ${error.message}`),
    }) {
        if (typeof sendSeek !== "function")
            throw new TypeError("sendSeek must be a function");
        if (typeof isTargetCurrent !== "function")
            throw new TypeError("isTargetCurrent must be a function");
        if (typeof schedule !== "function" || typeof cancel !== "function")
            throw new TypeError("schedule and cancel must be functions");

        this._sendSeek = sendSeek;
        this._isTargetCurrent = isTargetCurrent;
        this._schedule = schedule;
        this._cancel = cancel;
        this._debounceMs = Math.max(0, Math.trunc(debounceMs));
        this._onError = onError;

        this._timerId = null;
        this._pendingAddress = null;
        this._pendingTrackKey = null;
        this._pendingOffsetUs = 0;
        this._inFlight = false;
        this._destroyed = false;
    }

    enqueue(address, offsetUs, trackKey = null) {
        const offset = Number(offsetUs);
        if (
            this._destroyed ||
            !address ||
            !Number.isSafeInteger(offset) ||
            offset === 0
        )
            return false;

        const targetChanged =
            this._pendingOffsetUs !== 0 &&
            (this._pendingAddress !== address ||
                this._pendingTrackKey !== trackKey);

        if (targetChanged) this._clearPending();

        this._pendingAddress = address;
        this._pendingTrackKey = trackKey;
        this._pendingOffsetUs += offset;

        // Trailing debounce: wheel events within one burst become one Seek.
        this._scheduleFlush(this._debounceMs);
        return true;
    }

    cancelPending() {
        this._clearPending();
    }

    _clearPending() {
        if (this._timerId !== null) {
            this._cancel(this._timerId);
            this._timerId = null;
        }
        this._pendingAddress = null;
        this._pendingTrackKey = null;
        this._pendingOffsetUs = 0;
    }

    _scheduleFlush(delayMs) {
        if (this._destroyed || this._pendingOffsetUs === 0) return;

        if (this._timerId !== null) {
            this._cancel(this._timerId);
            this._timerId = null;
        }

        this._timerId = this._schedule(() => {
            this._timerId = null;
            void this._flush();
        }, delayMs);
    }

    async _flush() {
        if (
            this._destroyed ||
            this._inFlight ||
            this._pendingOffsetUs === 0
        )
            return;

        const request = {
            address: this._pendingAddress,
            trackKey: this._pendingTrackKey,
            offsetUs: this._pendingOffsetUs,
        };

        this._pendingAddress = null;
        this._pendingTrackKey = null;
        this._pendingOffsetUs = 0;

        if (!this._isTargetCurrent(request.address, request.trackKey)) {
            this._scheduleIfNeeded();
            return;
        }

        this._inFlight = true;
        try {
            await this._sendSeek(request.address, request.offsetUs);
        } catch (error) {
            try {
                this._onError(error);
            } catch (_loggingError) {
                // Logging must never break the queue lifecycle.
            }
        } finally {
            this._inFlight = false;
            this._scheduleIfNeeded();
        }
    }

    _scheduleIfNeeded() {
        // If the timer elapsed while a request was in flight, the pending
        // aggregate is sent immediately after that request has completed.
        if (
            !this._destroyed &&
            this._pendingOffsetUs !== 0 &&
            this._timerId === null
        )
            this._scheduleFlush(0);
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        this._clearPending();
    }
}
