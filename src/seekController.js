import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import { calculateSeekPosition } from "./seekUtils.js";

export class SeekController {
    constructor(indicator) {
        this._indicator = indicator;
        this._positionSyncRequestId = 0;
        this._positionSyncInFlight = false;
        this._pendingPositionOffsetUs = 0;
    }

    handleSeekScroll(offsetUs) {
        const indicator = this._indicator;
        if (indicator._isDestroyed || !indicator._currentPlayerAddress) return;
        if (!indicator._mprisSeek(offsetUs)) return;

        if (!indicator._seekActive) this.enterSeekMode();

        if (indicator._seekPositionUnknown)
            this._pendingPositionOffsetUs += offsetUs;

        indicator._seekPosition = calculateSeekPosition(
            indicator._seekPosition,
            offsetUs,
            indicator._seekLength || 0,
        );
        indicator._panelProgressPosition = indicator._seekPosition;
        indicator._updatePanelProgressFill(
            indicator._panelProgressPosition,
            indicator._seekLength || 0,
        );
        indicator.seekOverlay.updateProgress(
            indicator._seekPosition,
            indicator._seekLength || 0,
        );
        this.syncSeekWidth();

        this.resetSeekHideTimer();

        if (indicator._seekPositionUnknown)
            this.syncSeekPosition(indicator._currentPlayerAddress);
    }

    enterSeekMode() {
        const indicator = this._indicator;
        indicator._seekActive = true;
        indicator._seekPositionUnknown = true;
        this._positionSyncRequestId++;
        this._positionSyncInFlight = false;
        this._pendingPositionOffsetUs = 0;
        indicator._seekPosition = Math.max(
            0,
            Number(indicator._panelProgressPosition) || 0,
        );

        indicator.seekOverlay.setColors(
            indicator._palette ? indicator._palette.background : null,
            indicator._palette ? indicator._palette.text : null,
        );

        indicator.trackLabel.remove_transition("opacity");
        indicator.trackLabel.ease({
            opacity: 0,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        indicator.seekOverlay.opacity = 0;
        indicator.seekOverlay.visible = true;
        indicator.seekOverlay.remove_all_transitions();
        indicator.seekOverlay.ease({
            opacity: 255,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });
    }

    exitSeekMode() {
        const indicator = this._indicator;
        if (!indicator._seekActive) return;
        indicator._seekActive = false;
        this._positionSyncRequestId++;
        this._positionSyncInFlight = false;
        this._pendingPositionOffsetUs = 0;
        indicator._pollPanelProgress();

        indicator.trackLabel.restoreNaturalWidth();

        indicator.seekOverlay.remove_all_transitions();
        indicator.seekOverlay.ease({
            opacity: 0,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!indicator._isDestroyed)
                    indicator.seekOverlay.visible = false;
            },
        });

        indicator.trackLabel.remove_transition("opacity");
        indicator.trackLabel.ease({
            opacity: 255,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
        });
    }

    resetSeekState() {
        const indicator = this._indicator;
        if (indicator._seekHideTimeoutId) {
            GLib.source_remove(indicator._seekHideTimeoutId);
            indicator._seekHideTimeoutId = null;
        }
        indicator._seekActive = false;
        this._positionSyncRequestId++;
        this._positionSyncInFlight = false;
        this._pendingPositionOffsetUs = 0;
        indicator._seekPositionUnknown = true;
        indicator._seekPosition = 0;
        indicator._playerManager?.cancelPendingSeek();

        if (indicator.seekOverlay) {
            indicator.seekOverlay.remove_all_transitions();
            indicator.seekOverlay.opacity = 0;
            indicator.seekOverlay.visible = false;
        }
        if (indicator.trackLabel) {
            indicator.trackLabel.remove_all_transitions();
            indicator.trackLabel.opacity = 255;
            indicator.trackLabel.set_width(-1);
        }
    }

    syncSeekWidth() {
        const indicator = this._indicator;
        if (
            indicator._isDestroyed ||
            !indicator.seekOverlay ||
            !indicator.trackLabel
        )
            return;
        indicator.trackLabel.growToFit(
            indicator.seekOverlay.getRequiredWidth(),
        );
    }

    resetSeekHideTimer() {
        const indicator = this._indicator;
        if (indicator._seekHideTimeoutId) {
            GLib.source_remove(indicator._seekHideTimeoutId);
        }
        const hideDelayMs = indicator._settings.get_int(
            "seek-timecode-duration",
        );
        indicator._seekHideTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            hideDelayMs,
            () => {
                indicator._seekHideTimeoutId = null;
                this.exitSeekMode();
                return GLib.SOURCE_REMOVE;
            },
        );
    }

    async syncSeekPosition(address) {
        const indicator = this._indicator;
        if (this._positionSyncInFlight) return;

        const requestId = ++this._positionSyncRequestId;
        const trackKey = indicator._currentTrackKey;
        this._positionSyncInFlight = true;

        try {
            const position = await indicator._playerManager.getPosition(address);

            if (
                this._positionSyncRequestId !== requestId ||
                indicator._isDestroyed ||
                !indicator._seekActive ||
                indicator._currentPlayerAddress !== address ||
                indicator._currentTrackKey !== trackKey
            )
                return;

            if (position === null || !Number.isFinite(Number(position))) {
                // Keep the optimistic position based on the last known panel
                // position; do not repeatedly overwrite it with stale data.
                indicator._seekPositionUnknown = false;
                this._pendingPositionOffsetUs = 0;
                return;
            }

            const pendingOffsetUs = this._pendingPositionOffsetUs;
            this._pendingPositionOffsetUs = 0;
            indicator._seekPositionUnknown = false;
            indicator._seekPosition = calculateSeekPosition(
                Number(position),
                pendingOffsetUs,
                indicator._seekLength || 0,
            );
            indicator._panelProgressPosition = indicator._seekPosition;
            indicator._updatePanelProgressFill(
                indicator._panelProgressPosition,
                indicator._seekLength,
            );
            indicator.seekOverlay.updateProgress(
                indicator._seekPosition,
                indicator._seekLength || 0,
            );
            this.syncSeekWidth();
        } catch (e) {
            if (this._positionSyncRequestId === requestId) {
                indicator._seekPositionUnknown = false;
                this._pendingPositionOffsetUs = 0;
            }
            log(`MPRIS Position query error: ${e.message}`);
        } finally {
            if (this._positionSyncRequestId === requestId)
                this._positionSyncInFlight = false;
        }
    }
}
