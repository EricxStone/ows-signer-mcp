#!/bin/sh
# Needs zenity, libsecret-tools, gnome-keyring, dbus, xvfb, xauth, openbox and xdotool, and a build.
# Starts a throwaway display, D-Bus session and keyring, then runs desktop.mjs in them.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
if [ "${1:-}" != inside ]; then
  home=$(mktemp -d)
  exec env -u WAYLAND_DISPLAY -u DBUS_SESSION_BUS_ADDRESS HOME="$home" XDG_RUNTIME_DIR="$home" \
    dbus-run-session -- xvfb-run -a -s "-screen 0 1000x800x24" sh "$0" inside
fi
openbox >/dev/null 2>&1 &
printf throwaway | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
sleep 1
OWS_THROWAWAY_DESKTOP=1 node --test "$here/desktop.mjs"
