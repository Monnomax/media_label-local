const LONG_PRESS_DURATION_MS = 500;

function clearGestureTimeout(indicator, GLib, gesture) {
    if (gesture?.timeoutId) {
        GLib.source_remove(gesture.timeoutId);
        if (indicator._longPressTimeoutId === gesture.timeoutId)
            indicator._longPressTimeoutId = null;
        gesture.timeoutId = 0;
    }
}

export function cancelPanelButtonGesture(area, GLib) {
    const gesture = this._pointerGesture;
    if (!gesture || (area && gesture.area !== area)) return;

    gesture.cancelled = true;
    clearGestureTimeout(this, GLib, gesture);
}

export function handlePanelButtonPress(event, Clutter, GLib, area) {
    if (this._isDestroyed) return Clutter.EVENT_STOP;

    const button = event.get_button();
    if (
        button !== Clutter.BUTTON_PRIMARY &&
        button !== Clutter.BUTTON_SECONDARY &&
        button !== Clutter.BUTTON_MIDDLE
    ) {
        return Clutter.EVENT_STOP;
    }

    if (this._pointerGesture)
        clearGestureTimeout(this, GLib, this._pointerGesture);

    const gesture = {
        button,
        area,
        consumed: false,
        cancelled: false,
        timeoutId: 0,
    };
    this._pointerGesture = gesture;

    this._visualState = "pressed";
    this._syncThemeButtonPseudoClasses();
    this._updateBackground();

    const opensArtworkPreview =
        button === Clutter.BUTTON_PRIMARY && area === "art";
    const opensMetadataPopup =
        button === Clutter.BUTTON_PRIMARY && area === "text";

    if (opensArtworkPreview || opensMetadataPopup) {
        gesture.timeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            LONG_PRESS_DURATION_MS,
            () => {
                if (
                    this._pointerGesture !== gesture ||
                    gesture.cancelled ||
                    this._isDestroyed
                ) {
                    return GLib.SOURCE_REMOVE;
                }

                gesture.timeoutId = 0;
                gesture.consumed = true;
                this._pointerGesture = null;
                this._longPressTimeoutId = null;

                if (opensArtworkPreview) {
                    this.albumArt?.openPreview?.();
                } else if (!this.menu.isOpen) {
                    this.menu.toggle();
                }

                return GLib.SOURCE_REMOVE;
            },
        );
        this._longPressTimeoutId = gesture.timeoutId;
    }

    return Clutter.EVENT_STOP;
}

export function handlePanelButtonRelease(event, Clutter, GLib) {
    if (this._isDestroyed) return Clutter.EVENT_STOP;

    if (!this.menu.isOpen) {
        this._visualState = "hover";
        this._syncThemeButtonPseudoClasses();
        this._updateBackground();
    }

    const button = event.get_button();
    const gesture = this._pointerGesture;

    if (!gesture || gesture.button !== button) {
        if (gesture) {
            clearGestureTimeout(this, GLib, gesture);
            this._pointerGesture = null;
        }
        return Clutter.EVENT_STOP;
    }

    clearGestureTimeout(this, GLib, gesture);
    this._pointerGesture = null;

    if (gesture.cancelled || gesture.consumed) return Clutter.EVENT_STOP;

    if (button === Clutter.BUTTON_PRIMARY) {
        this._mprisCall("Previous");
    } else if (button === Clutter.BUTTON_SECONDARY) {
        this._mprisCall("Next");
    } else if (button === Clutter.BUTTON_MIDDLE) {
        this._mprisCall("PlayPause");
    }

    return Clutter.EVENT_STOP;
}

export function handlePanelScroll(event, Clutter) {
    if (this._isDestroyed) return Clutter.EVENT_STOP;

    const direction = event.get_scroll_direction();
    const seekStepUs = this._settings.get_int("seek-step");
    let offsetUs = 0;
    if (direction === Clutter.ScrollDirection.UP) {
        offsetUs = seekStepUs;
    } else if (direction === Clutter.ScrollDirection.DOWN) {
        offsetUs = -seekStepUs;
    } else {
        return Clutter.EVENT_STOP;
    }
    this._handleSeekScroll(offsetUs);
    return Clutter.EVENT_STOP;
}

export function mprisCall(method) {
    if (!this._playerProxy || !this._currentPlayerAddress) return;
    this._playerManager.call(this._currentPlayerAddress, method);
}

export function mprisSeek(offsetUs) {
    if (!this._playerProxy || !this._currentPlayerAddress) return false;
    return this._playerManager.seek(
        this._currentPlayerAddress,
        offsetUs,
        this._currentTrackKey,
    );
}
