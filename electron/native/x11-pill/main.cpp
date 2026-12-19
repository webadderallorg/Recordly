// The recorder and all media stay in Electron. This process owns only the
// small X11/XWayland controls window. Stdin: "<seconds> <paused>\n".
// Stdout: "ready", "pause", "resume", "stop" or "controls", one per line.
#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/Xrandr.h>
#include <X11/extensions/shape.h>
#include <poll.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <string>

namespace {
constexpr int width = 228, height = 48;
constexpr unsigned long bg = 0x19191c, fg = 0xf6f6f7, red = 0xff5264;

enum class Part { outside, stop, timer, toggle, controls };
Part part(int x, int y) {
    if (y < 0 || y >= height || x < 0 || x >= width) return Part::outside;
    if (x < 48) return Part::stop;
    if (x < 136) return Part::timer;
    return x < 180 ? Part::toggle : Part::controls;
}

struct Pill {
    Display *d;
    Window win;
    int s;
    GC gc;
    Pixmap frame;
    unsigned seconds = 0;
    bool paused = false;
    Part hover = Part::outside;

    void fill(int x, int y, int w, int h, unsigned long color) {
        XSetForeground(d, gc, color);
        XFillRectangle(d, frame, gc, x*s, y*s, w*s, h*s);
    }

    // Fixed-width digits avoid depending on a server-side font catalogue.
    void draw() {
        fill(0, 0, width, height, bg);
        for (int x : {26, 158, 202}) {
            if (part(x, 24) == hover) {
                XSetForeground(d, gc, 0x39393f);
                XFillArc(d, frame, gc, (x-18)*s, 6*s, 36*s, 36*s, 0, 360*64);
            }
        }
        fill(18, 16, 16, 16, red);
        char time[16];
        std::snprintf(time, sizeof(time), "%u:%02u", seconds / 60, seconds % 60);
        constexpr unsigned mask[] = {0x3f, 6, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 7, 0x7f, 0x6f};
        constexpr int bars[][4] = {{1,0,8,2}, {8,1,2,7}, {8,9,2,7}, {1,15,8,2},
                                   {0,9,2,7}, {0,1,2,7}, {1,7,8,2}};
        int x = 49 + (7 - static_cast<int>(std::string(time).size()))*4;
        for (char c : std::string(time)) {
            if (c == ':') {
                fill(x+1, 19, 2, 2, red);
                fill(x+1, 27, 2, 2, red);
                x += 7;
            } else {
                for (int i = 0; i < 7; ++i) {
                    const auto &b = bars[i];
                    if (mask[c-'0'] & (1u << i)) fill(x+b[0], 15+b[1], b[2], b[3], red);
                }
                x += 13;
            }
        }
        fill(133, 12, 1, 24, 0x4a4a50);
        if (!paused) {
            fill(151, 16, 5, 16, fg);
            fill(160, 16, 5, 16, fg);
        } else {
            for (int i = -8; i <= 8; ++i)
                fill(153, 24+i, 15-std::abs(i)*7/4, 1, fg);
        }
        // Open the full HUD for destructive actions such as Discard.
        for (int i = -1; i <= 1; ++i) fill(200+i*7, 22, 4, 4, fg);
        XCopyArea(d, frame, win, gc, 0, 0, width*s, height*s, 0, 0);
        XFlush(d);
    }
};

XRectangle targetMonitor(Display *d, Window root) {
    XRectangle rect{0, 0, static_cast<unsigned short>(DisplayWidth(d, DefaultScreen(d))),
                         static_cast<unsigned short>(DisplayHeight(d, DefaultScreen(d)))};
    int major, minor, n = 0;
    if (!XRRQueryVersion(d, &major, &minor) || (major == 1 && minor < 5)) return rect;
    auto monitors = XRRGetMonitors(d, root, True, &n);
    for (int i = 0; i < n; ++i) {
        if (i == 0 || monitors[i].primary) {
            rect.x = monitors[i].x; rect.y = monitors[i].y;
            rect.width = monitors[i].width; rect.height = monitors[i].height;
        }
    }
    if (monitors) XRRFreeMonitors(monitors);
    return rect;
}

void configure(Display *d, Window w, int s, int x, int y) {
    XStoreName(d, w, "Recordly recording controls");
    char instanceName[] = "recordly-x11-pill";
    char className[] = "RecordlyPill";
    XClassHint identity{instanceName, className};
    XSetClassHint(d, w, &identity);
    XWMHints focus{};
    focus.flags = InputHint;
    focus.input = False;
    XSetWMHints(d, w, &focus);
    XSizeHints size{};
    size.flags = PMinSize | PMaxSize | USPosition;
    size.x = x; size.y = y;
    size.min_width = size.max_width = width*s;
    size.min_height = size.max_height = height*s;
    XSetWMNormalHints(d, w, &size);
    auto atom = [d](const char *name) { return XInternAtom(d, name, False); };
    Atom utility = atom("_NET_WM_WINDOW_TYPE_UTILITY");
    XChangeProperty(d, w, atom("_NET_WM_WINDOW_TYPE"), XA_ATOM, 32, PropModeReplace,
                    reinterpret_cast<unsigned char *>(&utility), 1);
    Atom states[] = {atom("_NET_WM_STATE_ABOVE"), atom("_NET_WM_STATE_SKIP_TASKBAR"),
                     atom("_NET_WM_STATE_SKIP_PAGER")};
    XChangeProperty(d, w, atom("_NET_WM_STATE"), XA_ATOM, 32, PropModeReplace,
                    reinterpret_cast<unsigned char *>(states), 3);
    const Atom motif = atom("_MOTIF_WM_HINTS");
    unsigned long undecorated[] = {2, 0, 0, 0, 0};
    XChangeProperty(d, w, motif, motif, 32, PropModeReplace,
                    reinterpret_cast<unsigned char *>(undecorated), 5);
    int event, error;
    if (!XShapeQueryExtension(d, &event, &error)) return;
    Pixmap mask = XCreatePixmap(d, w, width*s, height*s, 1);
    GC gc = XCreateGC(d, mask, 0, nullptr);
    XSetForeground(d, gc, 0);
    XFillRectangle(d, mask, gc, 0, 0, width*s, height*s);
    XSetForeground(d, gc, 1);
    XFillRectangle(d, mask, gc, 24*s, 0, (width-height)*s, height*s);
    for (int left : {0, width-height})
        XFillArc(d, mask, gc, left*s, 0, height*s, height*s, 0, 360*64);
    XShapeCombineMask(d, w, ShapeBounding, 0, 0, mask, ShapeSet);
    XFreeGC(d, gc);
    XFreePixmap(d, mask);
}
} // namespace

int main(int argc, char **argv) {
    const int s = argc == 2 ? std::clamp(std::atoi(argv[1]), 1, 3) : 1;
    auto d = XOpenDisplay(nullptr);
    if (!d) return 1;
    const auto root = DefaultRootWindow(d);
    const auto monitor = targetMonitor(d, root);
    const int x = monitor.x + (monitor.width-width*s)/2;
    const int y = monitor.y + monitor.height - (height+72)*s;
    const auto w = XCreateSimpleWindow(d, root, x, y, width*s, height*s, 0, bg, bg);
    configure(d, w, s, x, y);
    const auto wmDelete = XInternAtom(d, "WM_DELETE_WINDOW", False);
    Atom protocols[] = {wmDelete};
    XSetWMProtocols(d, w, protocols, 1);
    XSelectInput(d, w, StructureNotifyMask | ExposureMask | ButtonPressMask |
                 ButtonReleaseMask | PointerMotionMask | LeaveWindowMask);
    XMapWindow(d, w);
    Pill pill{d, w, s, XCreateGC(d, w, 0, nullptr),
              XCreatePixmap(d, w, width*s, height*s, DefaultDepth(d, DefaultScreen(d)))};
    std::setvbuf(stdout, nullptr, _IOLBF, 0);
    Part down = Part::outside;
    int dx = 0, dy = 0;
    std::string input;
    pollfd fds[] = {{STDIN_FILENO, POLLIN, 0}, {ConnectionNumber(d), POLLIN, 0}};
    for (;;) {
        while (XPending(d)) {
            XEvent e;
            XNextEvent(d, &e);
            if (e.type == MapNotify) {
                pill.draw();
                std::puts("ready");
            } else if (e.type == UnmapNotify || e.type == DestroyNotify ||
                       (e.type == ClientMessage && Atom(e.xclient.data.l[0]) == wmDelete)) {
                return 0;
            } else if (e.type == Expose) {
                pill.draw();
            } else if (e.type == MotionNotify || e.type == LeaveNotify) {
                if (down == Part::timer && e.type == MotionNotify) {
                    XMoveWindow(d, w, e.xmotion.x_root-dx, e.xmotion.y_root-dy);
                }
                Part next = e.type == LeaveNotify ? Part::outside : part(e.xmotion.x/s, e.xmotion.y/s);
                if (pill.hover != next) { pill.hover = next; pill.draw(); }
            } else if (e.type == ButtonPress && e.xbutton.button == Button1) {
                dx = e.xbutton.x; dy = e.xbutton.y;
                down = part(dx/s, dy/s);
            } else if (e.type == ButtonRelease && e.xbutton.button == Button1) {
                if (down == part(e.xbutton.x/s, e.xbutton.y/s)) {
                    if (down == Part::stop) std::puts("stop");
                    if (down == Part::toggle) std::puts(pill.paused ? "resume" : "pause");
                    if (down == Part::controls) std::puts("controls");
                }
                down = Part::outside;
            }
        }
        if (poll(fds, 2, -1) == -1) {
            if (errno == EINTR) continue;
            return 1;
        }
        if ((fds[0].revents | fds[1].revents) & (POLLERR | POLLHUP | POLLNVAL)) return 0;
        if (!(fds[0].revents & POLLIN)) continue;
        char buf[128];
        const auto count = read(STDIN_FILENO, buf, sizeof(buf));
        if (count <= 0) return 0;
        input.append(buf, count);
        for (auto end = input.find('\n'); end != std::string::npos; end = input.find('\n')) {
            unsigned seconds, paused;
            if (std::sscanf(input.c_str(), "%u %u", &seconds, &paused) != 2 || seconds >= 600000 || paused > 1)
                return 1;
            pill.seconds = seconds;
            pill.paused = paused != 0;
            input.erase(0, end+1);
            pill.draw();
        }
        if (input.size() > 32) return 1;
    }
}
