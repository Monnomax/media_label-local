import St from "gi://St";
import Clutter from "gi://Clutter";
import GObject from "gi://GObject";
import GLib from "gi://GLib";
import Gio from "gi://Gio";
import GdkPixbuf from "gi://GdkPixbuf";
import Gdk from "gi://Gdk";
import Cairo from "gi://cairo";
import Shell from "gi://Shell";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import {
    buildArtworkCandidates,
    fitArtworkToScreen,
    isArtworkResolutionEnough,
    getRequiredSourceWidth,
    findNextSuitableTmdbCandidate,
    getYouTubeMinimumWidth,
    escapeCssUrl,
} from "./artworkUtils.js";

export const ArtPreview = GObject.registerClass(
    { GTypeName: "ArtPreview" },
    class ArtPreview extends St.Widget {
        _init(artUrl, settings) {
            super._init({
                name: "art-preview-overlay",
                reactive: true,
                can_focus: true,
                visible: true,
            });

            this._settings = settings;
            this._closing = false;
            this._autocloseId = null;

            Main.uiGroup.add_child(this);

            this._backdropBlurLayer = new St.Widget({
                name: "art-preview-backdrop-blur-layer",
                reactive: false,
                x: 0,
                y: 0,
                width: Math.max(1, global.stage.width),
                height: Math.max(1, global.stage.height),
            });
            this._backdropBlurLayer.add_constraint(
                new Clutter.BindConstraint({
                    source: global.stage,
                    coordinate: Clutter.BindCoordinate.ALL,
                }),
            );

            this._backdropBlurEffect = new Shell.BlurEffect({
                brightness: 1.0,
                radius: this._settings
                    ? Math.max(
                          0,
                          Math.min(
                              100,
                              this._settings.get_int("preview-blur-radius"),
                          ),
                      )
                    : 30,
                mode: Shell.BlurMode.BACKGROUND,
            });
            this._backdropBlurLayer.add_effect_with_name(
                "art-preview-backdrop-blur",
                this._backdropBlurEffect,
            );
            Main.uiGroup.insert_child_below(this._backdropBlurLayer, this);

            this._previewBlurRadiusChangedId = this._settings
                ? this._settings.connect("changed::preview-blur-radius", () => {
                      if (!this._backdropBlurEffect) return;
                      this._backdropBlurEffect.radius = Math.max(
                          0,
                          Math.min(
                              100,
                              this._settings.get_int("preview-blur-radius"),
                          ),
                      );
                      this._backdropBlurEffect.queue_repaint();
                      this._backdropBlurLayer?.queue_redraw();
                  })
                : 0;

            this.add_constraint(
                new Clutter.BindConstraint({
                    source: global.stage,
                    coordinate: Clutter.BindCoordinate.ALL,
                }),
            );

            this.layout_manager = new Clutter.BinLayout();

            this._background = new St.Widget({
                style: "background-color: rgba(0,0,0,0.5);",
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.FILL,
                x_expand: true,
                y_expand: true,
            });
            this.add_child(this._background);

            this._previewBackgroundModeChangedId = this._settings
                ? this._settings.connect(
                      "changed::preview-background-mode",
                      () => this._applyBackgroundColor(),
                  )
                : 0;
            this._previewBackgroundOpacityChangedId = this._settings
                ? this._settings.connect(
                      "changed::preview-background-opacity",
                      () => this._applyBackgroundColor(),
                  )
                : 0;
            this._systemThemeSettings = St.Settings.get();
            this._systemThemeChangedId = this._systemThemeSettings.connect(
                "notify::color-scheme",
                () => this._applyBackgroundColor(),
            );
            this._applyBackgroundColor();
            // MEDIA_LABEL_PREVIEW_BACKGROUND_MODE_RUNTIME

            const grainTexturePath =
                "/home/monnomax/.cache/media-label/art-preview-grain.png";
            try {
                this._grainPixbuf =
                    GdkPixbuf.Pixbuf.new_from_file(grainTexturePath);
            } catch (error) {
                this._grainPixbuf = null;
                logError(
                    error,
                    "Media Label: не вдалося завантажити текстуру зернистості",
                );
            }

            this._grainLayer = new St.DrawingArea({
                name: "art-preview-grain-layer",
                reactive: false,
                x_align: Clutter.ActorAlign.FILL,
                y_align: Clutter.ActorAlign.FILL,
                x_expand: true,
                y_expand: true,
            });
            this._grainLayer.connect("repaint", (area) => {
                const cr = area.get_context();
                try {
                    const [width, height] = area.get_surface_size();
                    cr.setOperator(Cairo.Operator.CLEAR);
                    cr.paint();
                    cr.setOperator(Cairo.Operator.OVER);

                    const pixbuf = this._grainPixbuf;
                    if (!pixbuf || width <= 0 || height <= 0) return;

                    const tileWidth = pixbuf.get_width();
                    const tileHeight = pixbuf.get_height();
                    const grainPercent = Math.max(
                        0,
                        Math.min(
                            100,
                            this._settings
                                ? this._settings.get_int(
                                      "preview-grain-strength",
                                  )
                                : 24,
                        ),
                    );
                    const grainOpacity = (grainPercent / 100) * 0.2;
                    for (let y = 0; y < height; y += tileHeight) {
                        for (let x = 0; x < width; x += tileWidth) {
                            cr.save();
                            cr.rectangle(
                                x,
                                y,
                                Math.min(tileWidth, width - x),
                                Math.min(tileHeight, height - y),
                            );
                            cr.clip();
                            Gdk.cairo_set_source_pixbuf(cr, pixbuf, x, y);
                            cr.paintWithAlpha(grainOpacity);
                            cr.restore();
                        }
                    }
                } catch (error) {
                    if (!this._grainErrorLogged) {
                        this._grainErrorLogged = true;
                        logError(
                            error,
                            "Media Label: помилка малювання зернистості",
                        );
                    }
                } finally {
                    cr.$dispose();
                }
            });
            this.add_child(this._grainLayer);
            this._previewGrainStrengthChangedId = this._settings
                ? this._settings.connect(
                      "changed::preview-grain-strength",
                      () => this._grainLayer?.queue_repaint(),
                  )
                : 0;

            let imgW = 560;
            let imgH = 560;

            this._image = new St.Widget({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                width: imgW,
                height: imgH,
                style: `
                    background-image: none;
                    background-size: contain;
                    background-repeat: no-repeat;
                    background-position: center;
                    border-radius: ${
                        this._settings
                            ? this._settings.get_int("preview-corner-radius")
                            : 24
                    }px;
                `,
            });
            this.add_child(this._image);

            this._image.set_pivot_point(0.5, 0.5);

            this._image.scale_x = 0.5;
            this._image.scale_y = 0.5;

            this._loadDimensionsAsync(artUrl);

            this._handlerId = global.stage.connect(
                "captured-event",
                (stage, event) => {
                    const type = event.type();

                    if (
                        type === Clutter.EventType.BUTTON_PRESS ||
                        (type === Clutter.EventType.KEY_PRESS &&
                            event.get_key_symbol() === Clutter.KEY_Escape)
                    ) {
                        this.close();
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_PROPAGATE;
                },
            );

            if (
                this._settings &&
                this._settings.get_boolean("preview-autoclose")
            ) {
                const delay =
                    this._settings.get_int("preview-autoclose-delay") * 1000;
                this._autocloseId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    delay,
                    () => {
                        this.close();
                        this._autocloseId = null;
                        return GLib.SOURCE_REMOVE;
                    },
                );
            }

            this._panelBoxActor = Main.layoutManager?.panelBox ?? null;
            this._panelBoxDesiredVisible = Boolean(
                this._panelBoxActor?.visible,
            );
            this._panelBoxVisibilityGuardId = 0;
            this._panelBoxGuardChanging = false;

            if (this._panelBoxActor) {
                this._panelBoxVisibilityGuardId = this._panelBoxActor.connect(
                    "notify::visible",
                    () => {
                        if (this._panelBoxGuardChanging) return;

                        this._panelBoxDesiredVisible = Boolean(
                            this._panelBoxActor.visible,
                        );

                        if (this._panelBoxDesiredVisible) {
                            this._panelBoxGuardChanging = true;
                            try {
                                this._panelBoxActor.hide();
                            } finally {
                                this._panelBoxGuardChanging = false;
                            }
                        }
                    },
                );

                this._panelBoxGuardChanging = true;
                try {
                    this._panelBoxActor.hide();
                } finally {
                    this._panelBoxGuardChanging = false;
                }
            }

            this._initCursorAutoHide();

            const animData = this._getAnimationData();

            this.opacity = 0;
            this.ease({
                opacity: 255,
                duration: animData.showDur,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

            this._image.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                duration: animData.showDur,
                mode: animData.showMode,
            });
        }

        _initCursorAutoHide() {
            if (!this._settings) return;

            try {
                this._cursorTracker = global.backend.get_cursor_tracker();
                this._cursorSeat = global.stage.context
                    .get_backend()
                    .get_default_seat();

                if (!this._cursorTracker || !this._cursorSeat) return;

                this._cursorPositionChangedId = this._cursorTracker.connect(
                    "position-invalidated",
                    () => this._onCursorActivity(),
                );

                this._cursorAutoHideChangedId = this._settings.connect(
                    "changed::preview-auto-hide-cursor",
                    () => this._syncCursorAutoHide(),
                );

                this._cursorHideDelayChangedId = this._settings.connect(
                    "changed::preview-cursor-hide-delay",
                    () => {
                        if (!this._cursorVisibilityInhibitedByPreview)
                            this._scheduleCursorHide();
                    },
                );

                this._syncCursorAutoHide();
            } catch (error) {
                logError(
                    error,
                    "Media Label: не вдалося ініціалізувати автоматичне приховування курсора",
                );
                this._cleanupCursorAutoHide();
            }
        }

        _syncCursorAutoHide() {
            if (this._closing || !this._settings) return;

            if (!this._settings.get_boolean("preview-auto-hide-cursor")) {
                this._clearCursorHideTimeout();
                this._restoreCursor();
                return;
            }

            this._scheduleCursorHide();
        }

        _scheduleCursorHide() {
            this._clearCursorHideTimeout();

            if (
                this._closing ||
                !this._settings ||
                !this._cursorTracker ||
                !this._settings.get_boolean("preview-auto-hide-cursor") ||
                this._cursorVisibilityInhibitedByPreview
            ) {
                return;
            }

            const delay = Math.max(
                100,
                Math.min(
                    3000,
                    this._settings.get_int("preview-cursor-hide-delay"),
                ),
            );

            this._cursorHideTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                delay,
                () => {
                    this._cursorHideTimeoutId = null;
                    this._hideCursor();
                    return GLib.SOURCE_REMOVE;
                },
            );
        }

        _clearCursorHideTimeout() {
            if (
                this._cursorHideTimeoutId !== null &&
                this._cursorHideTimeoutId !== undefined
            ) {
                GLib.source_remove(this._cursorHideTimeoutId);
                this._cursorHideTimeoutId = null;
            }
        }

        _onCursorActivity() {
            if (this._closing) return;

            this._restoreCursor();

            if (this._settings?.get_boolean("preview-auto-hide-cursor")) {
                this._scheduleCursorHide();
            }
        }

        _hideCursor() {
            if (
                this._closing ||
                !this._cursorTracker ||
                !this._settings?.get_boolean("preview-auto-hide-cursor") ||
                this._cursorVisibilityInhibitedByPreview
            ) {
                return;
            }

            try {
                if (!this._cursorTracker.get_pointer_visible()) return;

                if (!this._cursorFocusInhibitedByPreview) {
                    this._cursorSeat.inhibit_unfocus();
                    this._cursorFocusInhibitedByPreview = true;
                }

                this._cursorTracker.inhibit_cursor_visibility();
                this._cursorVisibilityInhibitedByPreview = true;
            } catch (error) {
                this._restoreCursor();
                logError(error, "Media Label: не вдалося приховати курсор");
            }
        }

        _restoreCursor() {
            if (
                this._cursorVisibilityInhibitedByPreview &&
                this._cursorTracker
            ) {
                try {
                    if (!this._cursorTracker.get_pointer_visible())
                        this._cursorTracker.uninhibit_cursor_visibility();
                } catch (e) {}
                this._cursorVisibilityInhibitedByPreview = false;
            }

            if (this._cursorFocusInhibitedByPreview && this._cursorSeat) {
                try {
                    this._cursorSeat.uninhibit_unfocus();
                } catch (e) {}
                this._cursorFocusInhibitedByPreview = false;
            }
        }

        _cleanupCursorAutoHide() {
            this._clearCursorHideTimeout();
            this._restoreCursor();

            if (this._cursorTracker && this._cursorPositionChangedId) {
                try {
                    this._cursorTracker.disconnect(
                        this._cursorPositionChangedId,
                    );
                } catch (e) {}
                this._cursorPositionChangedId = 0;
            }

            if (this._settings && this._cursorAutoHideChangedId) {
                try {
                    this._settings.disconnect(this._cursorAutoHideChangedId);
                } catch (e) {}
                this._cursorAutoHideChangedId = 0;
            }

            if (this._settings && this._cursorHideDelayChangedId) {
                try {
                    this._settings.disconnect(this._cursorHideDelayChangedId);
                } catch (e) {}
                this._cursorHideDelayChangedId = 0;
            }

            this._cursorTracker = null;
            this._cursorSeat = null;
        }

        _applyBackgroundColor() {
            if (!this._background) return;

            const mode = this._settings
                ? this._settings.get_int("preview-background-mode")
                : 1;
            const opacity = this._settings
                ? Math.max(
                      0,
                      Math.min(
                          100,
                          this._settings.get_int("preview-background-opacity"),
                      ),
                  ) / 100
                : 0.5;
            const isLight =
                mode === 0 ||
                (mode === 2 && Main.getStyleVariant() === "light");
            const color = isLight
                ? `rgba(255, 255, 255, ${opacity})`
                : `rgba(0, 0, 0, ${opacity})`;

            this._background.set_style(`background-color: ${color};`);
        }

        _loadDimensionsAsync(artUrl) {
            if (!artUrl || !this._image) return;

            const { candidates, isYouTubeThumbnail, isTmdbArtwork } =
                buildArtworkCandidates(artUrl);

            const monitor = Main.layoutManager.primaryMonitor;
            const stageWidth = Math.max(
                1,
                (monitor && monitor.width) || global.stage.width || 1366,
            );
            const stageHeight = Math.max(
                1,
                (monitor && monitor.height) || global.stage.height || 768,
            );
            const previewEdgeMargin = this._settings
                ? this._settings.get_int("preview-edge-margin")
                : 50;
            const fitToScreen = (width, height) =>
                fitArtworkToScreen(
                    width,
                    height,
                    stageWidth,
                    stageHeight,
                    previewEdgeMargin,
                );

            const trimArtworkCache = (cacheDir, protectedPath) => {
                try {
                    const dir = Gio.File.new_for_path(cacheDir);
                    const enumerator = dir.enumerate_children(
                        "standard::name,time::modified",
                        Gio.FileQueryInfoFlags.NONE,
                        null,
                    );
                    const entries = [];
                    let info;
                    while ((info = enumerator.next_file(null)) !== null) {
                        const name = info.get_name();
                        if (!/^[a-f0-9]{64}\.[a-z0-9]+$/i.test(name)) continue;
                        entries.push({
                            file: dir.get_child(name),
                            path: GLib.build_filenamev([cacheDir, name]),
                            modified:
                                Number(
                                    info.get_attribute_uint64("time::modified"),
                                ) || 0,
                        });
                    }
                    enumerator.close(null);
                    entries.sort((a, b) => b.modified - a.modified);
                    for (const entry of entries.slice(64)) {
                        if (entry.path === protectedPath) continue;
                        try {
                            entry.file.delete(null);
                        } catch (e) {}
                    }
                } catch (e) {}
            };

            const cacheArtworkContents = (candidate, contents) => {
                const cacheDir = GLib.build_filenamev([
                    GLib.get_user_cache_dir(),
                    "media-label",
                    "artwork-preview",
                ]);
                GLib.mkdir_with_parents(cacheDir, 0o700);

                const checksum = GLib.compute_checksum_for_data(
                    GLib.ChecksumType.SHA256,
                    contents,
                );
                const withoutQuery = candidate.split(/[?#]/, 1)[0];
                const extensionMatch = withoutQuery.match(
                    /\.(jpe?g|png|webp|gif|avif)$/i,
                );
                let extension = extensionMatch
                    ? extensionMatch[1].toLowerCase().replace("jpeg", "jpg")
                    : null;

                if (!extension && contents && contents.length >= 12) {
                    if (
                        contents[0] === 0x89 &&
                        contents[1] === 0x50 &&
                        contents[2] === 0x4e &&
                        contents[3] === 0x47
                    )
                        extension = "png";
                    else if (
                        contents[0] === 0xff &&
                        contents[1] === 0xd8 &&
                        contents[2] === 0xff
                    )
                        extension = "jpg";
                    else if (
                        contents[0] === 0x52 &&
                        contents[1] === 0x49 &&
                        contents[2] === 0x46 &&
                        contents[3] === 0x46 &&
                        contents[8] === 0x57 &&
                        contents[9] === 0x45 &&
                        contents[10] === 0x42 &&
                        contents[11] === 0x50
                    )
                        extension = "webp";
                    else if (
                        contents[0] === 0x47 &&
                        contents[1] === 0x49 &&
                        contents[2] === 0x46 &&
                        contents[3] === 0x38
                    )
                        extension = "gif";
                }

                extension = extension || "img";
                const cachedPath = GLib.build_filenamev([
                    cacheDir,
                    `${checksum}.${extension}`,
                ]);
                const cachedFile = Gio.File.new_for_path(cachedPath);
                cachedFile.replace_contents(
                    contents,
                    null,
                    false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION |
                        Gio.FileCreateFlags.PRIVATE,
                    null,
                );
                trimArtworkCache(cacheDir, cachedPath);
                return cachedFile.get_uri();
            };

            const displayCandidate = (artwork) => {
                if (this._closing || !this._image || !artwork) return;

                let displayUrl = artwork.candidate;
                try {
                    displayUrl = cacheArtworkContents(
                        artwork.candidate,
                        artwork.contents,
                    );
                } catch (e) {
                    log(
                        `Media Label: could not cache preview image; using source URL: ${e.message}`,
                    );
                }

                const safeUrl = escapeCssUrl(displayUrl);
                this._image.set_style(`
                    background-image: url("${safeUrl}");
                    background-size: contain;
                    background-repeat: no-repeat;
                    background-position: center;
                    border-radius: ${
                        this._settings
                            ? this._settings.get_int("preview-corner-radius")
                            : 24
                    }px;
                `);
                const size = fitToScreen(artwork.width, artwork.height);
                this._image.set_size(size.width, size.height);
            };

            let bestAvailable = null;

            const tryCandidate = (index) => {
                if (this._closing || !this._image) return;
                if (index >= candidates.length) {
                    if (bestAvailable) displayCandidate(bestAvailable);
                    return;
                }

                const candidate = candidates[index];
                let file;
                try {
                    file = candidate.startsWith("/")
                        ? Gio.File.new_for_path(candidate)
                        : Gio.File.new_for_uri(candidate);
                    file.load_contents_async(null, (f, res) => {
                        if (this._closing || !this._image) return;
                        try {
                            const [success, contents] =
                                f.load_contents_finish(res);
                            if (
                                !success ||
                                !contents ||
                                contents.length === 0
                            ) {
                                tryCandidate(index + 1);
                                return;
                            }

                            const loader = new GdkPixbuf.PixbufLoader();
                            loader.write(contents);
                            loader.close();
                            const pixbuf = loader.get_pixbuf();
                            if (!pixbuf) {
                                tryCandidate(index + 1);
                                return;
                            }

                            const width = pixbuf.get_width();
                            const height = pixbuf.get_height();
                            if (!width || !height) {
                                tryCandidate(index + 1);
                                return;
                            }

                            const displaySize = fitToScreen(width, height);

                            if (isYouTubeThumbnail) {
                                const minimumWidth =
                                    getYouTubeMinimumWidth(candidate);
                                if (width < minimumWidth) {
                                    tryCandidate(index + 1);
                                    return;
                                }
                            }

                            const currentArtwork = {
                                candidate,
                                width,
                                height,
                                contents,
                            };

                            if (
                                !bestAvailable ||
                                width * height >
                                    bestAvailable.width * bestAvailable.height
                            ) {
                                bestAvailable = currentArtwork;
                            }

                            if (
                                isTmdbArtwork &&
                                !isArtworkResolutionEnough(
                                    width,
                                    height,
                                    displaySize,
                                    1.05,
                                )
                            ) {
                                const neededSourceWidth =
                                    getRequiredSourceWidth(
                                        width,
                                        height,
                                        displaySize,
                                        1.05,
                                    );
                                const nextSuitableIndex =
                                    findNextSuitableTmdbCandidate(
                                        candidates,
                                        index,
                                        neededSourceWidth,
                                    );

                                if (nextSuitableIndex >= 0) {
                                    tryCandidate(nextSuitableIndex);
                                    return;
                                }
                                displayCandidate(bestAvailable);
                                return;
                            }

                            displayCandidate(currentArtwork);
                        } catch (e) {
                            tryCandidate(index + 1);
                        }
                    });
                } catch (e) {
                    tryCandidate(index + 1);
                }
            };

            tryCandidate(0);
        }

        _getAnimationData() {
            const animName = this._settings
                ? this._settings.get_string("preview-animation")
                : "Ease Out Quad";
            const baseModes = {
                Back: {
                    show: Clutter.AnimationMode.EASE_OUT_BACK,
                    hide: Clutter.AnimationMode.EASE_IN_BACK,
                    def: 350,
                },
                Bounce: {
                    show: Clutter.AnimationMode.EASE_OUT_BOUNCE,
                    hide: Clutter.AnimationMode.EASE_IN_BOUNCE,
                    def: 500,
                },
                Circ: {
                    show: Clutter.AnimationMode.EASE_OUT_CIRC,
                    hide: Clutter.AnimationMode.EASE_IN_CIRC,
                    def: 300,
                },
                Cubic: {
                    show: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    hide: Clutter.AnimationMode.EASE_IN_CUBIC,
                    def: 300,
                },
                Elastic: {
                    show: Clutter.AnimationMode.EASE_OUT_ELASTIC,
                    hide: Clutter.AnimationMode.EASE_IN_ELASTIC,
                    def: 800,
                },
                Expo: {
                    show: Clutter.AnimationMode.EASE_OUT_EXPO,
                    hide: Clutter.AnimationMode.EASE_IN_EXPO,
                    def: 400,
                },
                Linear: {
                    show: Clutter.AnimationMode.LINEAR,
                    hide: Clutter.AnimationMode.LINEAR,
                    def: 300,
                },
                Quad: {
                    show: Clutter.AnimationMode.EASE_OUT_QUAD,
                    hide: Clutter.AnimationMode.EASE_IN_QUAD,
                    def: 250,
                },
                Quart: {
                    show: Clutter.AnimationMode.EASE_OUT_QUART,
                    hide: Clutter.AnimationMode.EASE_IN_QUART,
                    def: 300,
                },
                Quint: {
                    show: Clutter.AnimationMode.EASE_OUT_QUINT,
                    hide: Clutter.AnimationMode.EASE_IN_QUINT,
                    def: 350,
                },
                Sine: {
                    show: Clutter.AnimationMode.EASE_OUT_SINE,
                    hide: Clutter.AnimationMode.EASE_IN_SINE,
                    def: 200,
                },
            };

            const base = baseModes[animName] || baseModes["Ease Out Quad"];
            let customData = {};
            try {
                if (this._settings) {
                    customData = JSON.parse(
                        this._settings.get_string("preview-animation-custom") ||
                            "{}",
                    );
                }
            } catch (e) {
                customData = {};
            }

            const custom = customData[animName] || {
                show: base.def,
                hide: base.def,
            };

            return {
                showMode: base.show,
                hideMode: base.hide,
                showDur: custom.show,
                hideDur: custom.hide,
            };
        }

        close() {
            if (this._closing) return;
            this._closing = true;
            this._clearCursorHideTimeout();
            this._restoreCursor();

            if (this._autocloseId) {
                GLib.source_remove(this._autocloseId);
                this._autocloseId = null;
            }

            if (this._handlerId) {
                global.stage.disconnect(this._handlerId);
                this._handlerId = 0;
            }

            const animData = this._getAnimationData();

            this.ease({
                opacity: 0,
                duration: animData.hideDur,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this.destroy(),
            });

            this._image.ease({
                scale_x: 0.5,
                scale_y: 0.5,
                duration: animData.hideDur,
                mode: animData.hideMode,
            });
        }

        destroy() {
            this._cleanupCursorAutoHide();

            if (this._settings && this._previewBlurRadiusChangedId) {
                this._settings.disconnect(this._previewBlurRadiusChangedId);

                this._previewBlurRadiusChangedId = 0;
            }

            if (this._settings && this._previewGrainStrengthChangedId) {
                this._settings.disconnect(this._previewGrainStrengthChangedId);

                this._previewGrainStrengthChangedId = 0;
            }
            if (this._previewBackgroundModeChangedId && this._settings) {
                this._settings.disconnect(this._previewBackgroundModeChangedId);
                this._previewBackgroundModeChangedId = 0;
            }
            if (this._previewBackgroundOpacityChangedId && this._settings) {
                this._settings.disconnect(
                    this._previewBackgroundOpacityChangedId,
                );
                this._previewBackgroundOpacityChangedId = 0;
            }
            if (this._systemThemeSettings && this._systemThemeChangedId) {
                this._systemThemeSettings.disconnect(
                    this._systemThemeChangedId,
                );
                this._systemThemeChangedId = 0;
            }
            this._systemThemeSettings = null;

            if (this._grainLayer) {
                this._grainLayer.destroy();
                this._grainLayer = null;
            }
            this._grainPixbuf = null;
            this._grainErrorLogged = false;
            if (this._backdropBlurLayer) {
                if (this._backdropBlurEffect) {
                    this._backdropBlurLayer.remove_effect(
                        this._backdropBlurEffect,
                    );
                    this._backdropBlurEffect = null;
                }
                this._backdropBlurLayer.destroy();
                this._backdropBlurLayer = null;
            }
            if (this._handlerId) {
                global.stage.disconnect(this._handlerId);
            }
            if (this._autocloseId) {
                GLib.source_remove(this._autocloseId);
            }

            if (this._panelBoxActor) {
                const panelBox = this._panelBoxActor;

                if (this._panelBoxVisibilityGuardId) {
                    try {
                        panelBox.disconnect(this._panelBoxVisibilityGuardId);
                    } catch (e) {}
                    this._panelBoxVisibilityGuardId = 0;
                }

                try {
                    panelBox.visible = Boolean(this._panelBoxDesiredVisible);
                } catch (e) {}

                this._panelBoxActor = null;
            }

            this._panelBoxDesiredVisible = null;
            this._panelBoxGuardChanging = false;

            super.destroy();
        }
    },
);
