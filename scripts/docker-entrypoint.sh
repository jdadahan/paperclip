#!/bin/sh
set -e

# Capture runtime UID/GID from environment variables, defaulting to 1000.
PUID=${USER_UID:-1000}
PGID=${USER_GID:-1000}
current_uid=$(id -u node)
current_gid=$(id -g node)

if [ ! -d /paperclip ] || [ -L /paperclip ]; then
    echo "Paperclip mount must be a real directory; refusing missing or symbolic-link /paperclip." >&2
    exit 1
fi

volume_entry=$(find /paperclip -mindepth 1 -maxdepth 1 -print -quit)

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
elif [ -d /paperclip ] && [ ! -L /paperclip ] && ! gosu node test -w /paperclip; then
    # Fresh ext filesystems can contain their root-owned recovery directory.
    # Never change ownership of existing application entries.
    app_entry=$volume_entry
    if [ -d /paperclip/lost+found ] && [ ! -L /paperclip/lost+found ] \
        && [ "$(stat -c %u /paperclip/lost+found)" = "0" ]; then
        app_entry=$(find /paperclip -mindepth 1 -maxdepth 1 ! -name lost+found -print -quit)
    fi
    if [ -z "$app_entry" ] && [ "$(stat -c %u /paperclip)" = "0" ]; then
        echo "Initializing fresh /paperclip mount root for node"
        chown node:node /paperclip
    else
        echo "Paperclip mount is not writable by node; existing application data or unexpected mount ownership requires operator review." >&2
        exit 1
    fi
fi

if ! gosu node test -w /paperclip; then
    echo "Paperclip mount is not writable by node after initialization." >&2
    exit 1
fi

exec gosu node "$@"
