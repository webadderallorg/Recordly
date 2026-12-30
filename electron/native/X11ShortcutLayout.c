// Observe keyboard configuration only. Never select key press or release events.
#include <X11/XKBlib.h>
#include <X11/keysym.h>
#include <poll.h>
#include <errno.h>
#include <stdio.h>

// X11 keycodes 9..104 correspond to libuiohook base scan codes 1..96.
static Bool read_letters(Display *display, int group, char letters[97]) {
    Bool found = False;
    for (int i = 0; i < 96; ++i) {
        KeySym symbol = XkbKeycodeToKeysym(display, (KeyCode)(i + 9), group, 0);
        if (symbol >= XK_A && symbol <= XK_Z) symbol += XK_a - XK_A;
        letters[i] = symbol >= XK_a && symbol <= XK_z ? (char)symbol : '-';
        if (letters[i] != '-') found = True;
    }
    return found;
}

static int publish_layout(Display *display) {
    XkbStateRec state;
    if (XkbGetState(display, XkbUseCoreKbd, &state) != Success) return 1;
    char letters[97] = {0};
    // Prefer the active layout. For non-Latin groups, use the first configured
    // Latin group, or send all dashes so the listener can use physical keys.
    if (!read_letters(display, state.group, letters)) {
        for (int group = 0; group < XkbNumKbdGroups; ++group) {
            if (group != state.group && read_letters(display, group, letters)) break;
        }
    }
    return puts(letters) == EOF || fflush(stdout) == EOF;
}

static int watch_layout(Display *display, int event_base) {
    unsigned int maps = XkbMapNotifyMask | XkbNewKeyboardNotifyMask;
    if (!XkbSelectEvents(display, XkbUseCoreKbd, maps, maps) ||
        !XkbSelectEventDetails(display, XkbUseCoreKbd, XkbStateNotify,
                               XkbAllStateComponentsMask, XkbGroupStateMask) ||
        publish_layout(display)) return 1;

    // The stdin pipe closes if the recording process exits unexpectedly.
    struct pollfd inputs[] = {{0, POLLIN, 0}, {ConnectionNumber(display), POLLIN, 0}};
    for (;;) {
        while (XPending(display)) {
            XkbEvent event;
            XNextEvent(display, &event.core);
            if (event.type != event_base) continue;
            if (event.any.xkb_type == XkbMapNotify) XkbRefreshKeyboardMapping(&event.map);
            if (publish_layout(display)) return 1;
        }
        if (poll(inputs, 2, -1) < 0) {
            if (errno == EINTR) continue;
            return 1;
        }
        if (inputs[0].revents) return 0;
        if (inputs[1].revents & (POLLHUP | POLLERR | POLLNVAL)) return 1;
    }
}

int main(void) {
    int event_base, major = XkbMajorVersion, minor = XkbMinorVersion;
    Display *display = XkbOpenDisplay(NULL, &event_base, NULL, &major, &minor, NULL);
    if (!display) return 1;
    int result = watch_layout(display, event_base);
    XCloseDisplay(display);
    return result;
}
