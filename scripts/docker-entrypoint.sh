#!/bin/sh
set -e

# Capture runtime UID/GID from environment variables, defaulting to 1000.
PUID=${USER_UID:-1000}
PGID=${USER_GID:-1000}
current_uid=$(id -u node)
current_gid=$(id -g node)

volume_entry=
if [ -d /paperclip ] && [ ! -L /paperclip ]; then
    volume_entry=$(find /paperclip -mindepth 1 -maxdepth 1 -print -quit)
fi

if [ "$current_uid" -ne "$PUID" ] || [ "$current_gid" -ne "$PGID" ]; then
    if [ ! -d /paperclip ] || [ -L /paperclip ] || [ -n "$volume_entry" ]; then
        echo "Cannot remap node UID/GID with an existing or invalid /paperclip mount. Keep the image UID/GID or back up the volume and migrate ownership separately." >&2
        exit 1
    fi

    if [ "$current_uid" -ne "$PUID" ]; then
        echo "Updating node UID to $PUID"
        usermod -o -u "$PUID" node
    fi
    if [ "$current_gid" -ne "$PGID" ]; then
        echo "Updating node GID to $PGID"
        groupmod -o -g "$PGID" node
        usermod -g "$PGID" node
    fi
    chown node:node /paperclip
elif [ -d /paperclip ] && [ ! -L /paperclip ] && [ -z "$volume_entry" ] \
    && ! gosu node test -w /paperclip && [ "$(stat -c %u /paperclip)" = "0" ]; then
    # A fresh mount can hide the image's node-owned directory.
    chown node:node /paperclip
fi

exec gosu node "$@"
