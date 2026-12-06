#!/bin/sh
set -e

# Capture runtime UID/GID from environment variables, defaulting to 1000
PUID=${USER_UID:-1000}
PGID=${USER_GID:-1000}

# Adjust the node user's UID/GID if they differ from the runtime request.
changed=0

if [ "$(id -u node)" -ne "$PUID" ]; then
    echo "Updating node UID to $PUID"
    usermod -o -u "$PUID" node
    changed=1
fi

if [ "$(id -g node)" -ne "$PGID" ]; then
    echo "Updating node GID to $PGID"
    groupmod -o -g "$PGID" node
    usermod -g "$PGID" node
    changed=1
fi

if [ "$changed" = "1" ]; then
    chown -R node:node /paperclip
elif [ -d /paperclip ] && [ ! -L /paperclip ] \
    && ! gosu node test -w /paperclip \
    && [ "$(stat -c %u /paperclip)" = "0" ] \
    && [ -z "$(find /paperclip -mindepth 1 -maxdepth 1 -print -quit)" ]; then
    # A fresh mount can hide the image's node-owned directory.
    chown node:node /paperclip
fi

exec gosu node "$@"
