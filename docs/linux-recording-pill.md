# Linux: opt-in X11 recording controls

On Wayland, Electron's [alwaysOnTop](https://www.electronjs.org/docs/latest/api/structures/base-window-options) is unsupported. Instead of [running the whole app on XWayland](https://www.electronjs.org/docs/latest/api/browser-window#platform-notices), you can put **only the in-recording controls** in a small X11 window. The editor, source picker, capture backend and camera permissions do not change.

With an X server available (`DISPLAY` set), fully quit Recordly and start it with:

```sh
RECORDLY_X11_RECORDING_PILL=1 ./Recordly-linux-x64.AppImage
```

For development, install a C++17 compiler and the X11, Xext and Xrandr development packages (`libx11-dev libxext-dev libxrandr-dev` on Debian/Ubuntu), then:

```sh
RECORDLY_X11_RECORDING_PILL=1 npm run build:x11-pill
RECORDLY_X11_RECORDING_PILL=1 npm run dev
```

- Start recording as usual. Drag the timer to move the pill. The square stops recording; pause and resume use the same recorder actions as the standard HUD.
- Click **…** or choose **Show Controls** from the tray to return to the full HUD, including Discard, for the rest of that recording.
- A visible webcam preview keeps the standard HUD. If the helper cannot open the display, exits, or never maps its window, the standard HUD remains available.
- Restart without the environment variable to disable the feature. Linux can include the controls in a screen recording. This is not a capture-exclusion feature.

The helper requests [`_NET_WM_STATE_ABOVE`](https://specifications.freedesktop.org/wm/latest/ar01s05.html) without requesting keyboard focus. Window managers and Wayland compositors decide whether to honor it, especially over fullscreen windows. On a tiling desktop, use the `RecordlyPill` window class for floating rules if needed. Pure Wayland without XWayland is not supported by this option.

## Verification

Run `npm test -- electron/x11RecordingPill.test.ts electron/hudCaptureProtection.test.ts`. On an isolated X11 desktop or a Wayland desktop with XWayland, start a screen recording without the webcam preview. In another terminal, run:

```sh
xprop -name 'Recordly recording controls' WM_CLASS WM_HINTS _NET_WM_STATE
```

Check for `RecordlyPill`, no input focus and `_NET_WM_STATE_ABOVE`. Focus another application, pause and resume from the pill, and verify that application keeps focus. Stop and play back the resulting recording. Repeat with **…**, the webcam preview and the option unset; in each case verify that the original controls remain usable.
