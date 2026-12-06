#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    echo "Usage: $0 <local image built from the root Dockerfile base stage>" >&2
    exit 2
fi

image=$1
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
docker image inspect "$image" >/dev/null
fresh_volume=$(docker volume create)
existing_volume=
recovery_volume=
cleanup() {
    docker volume rm "$fresh_volume" >/dev/null
    if [ -n "$recovery_volume" ]; then
        docker volume rm "$recovery_volume" >/dev/null
    fi
    if [ -n "$existing_volume" ]; then
        docker volume rm "$existing_volume" >/dev/null
    fi
}
trap cleanup EXIT
existing_volume=$(docker volume create)
recovery_volume=$(docker volume create)

run_entrypoint() {
    volume=$1
    shift
    docker run --rm -i --network none --entrypoint sh \
        --mount "type=volume,source=$volume,target=/paperclip,volume-nocopy" \
        "$@" "$image" -s -- sh -c 'test "$(id -u)" = 1000 && touch /paperclip/probe' \
        < "$script_dir/docker-entrypoint.sh"
}

run_entrypoint "$fresh_volume"
echo "Fresh root-owned volume is writable by the default node user."

docker run --rm --network none --entrypoint sh \
    --mount "type=volume,source=$recovery_volume,target=/paperclip,volume-nocopy" \
    "$image" -c 'mkdir -m 700 /paperclip/lost+found'
run_entrypoint "$recovery_volume"
docker run --rm --network none --entrypoint sh \
    --mount "type=volume,source=$recovery_volume,target=/paperclip,volume-nocopy" \
    "$image" -c 'test "$(stat -c %u:%g /paperclip/lost+found)" = 0:0 &&
        test "$(stat -c %a /paperclip/lost+found)" = 700'
echo "Fresh filesystem recovery directory is preserved."

docker run --rm --network none --entrypoint sh \
    --mount "type=volume,source=$existing_volume,target=/paperclip,volume-nocopy" \
    "$image" -c 'printf preserve > /paperclip/.existing'

if output=$(run_entrypoint "$existing_volume" -e USER_UID=1001 -e USER_GID=1001 2>&1); then
    echo "UID/GID remapping unexpectedly succeeded on a nonempty mount." >&2
    exit 1
fi
case "$output" in
    *"Cannot remap node UID/GID"*) ;;
    *) printf '%s\n' "$output" >&2; exit 1 ;;
esac

docker run --rm --network none --entrypoint sh \
    --mount "type=volume,source=$existing_volume,target=/paperclip,volume-nocopy" \
    "$image" -c 'test "$(stat -c %u:%g /paperclip)" = 0:0 &&
        test "$(stat -c %u:%g /paperclip/.existing)" = 0:0 &&
        test "$(cat /paperclip/.existing)" = preserve &&
        test ! -e /paperclip/probe'
echo "UID/GID remapping was rejected and existing content and ownership were preserved."

# A writable symbolic link is not a valid mount, even at the default UID/GID.
# This uses a fresh disposable container, not the persistent volume fixtures.
if output=$(docker run --rm -i --network none --entrypoint sh \
    "$image" -c '
        set -eu
        test ! -e /paperclip && test ! -L /paperclip
        mkdir /tmp/paperclip-target
        chown node:node /tmp/paperclip-target
        ln -s /tmp/paperclip-target /paperclip
        exec sh -s -- sh -c "touch /paperclip/probe"
    ' < "$script_dir/docker-entrypoint.sh" 2>&1); then
    echo "Writable symbolic-link mount unexpectedly accepted." >&2
    exit 1
fi
case "$output" in
    *"Paperclip mount must be a real directory"*) ;;
    *) printf '%s\n' "$output" >&2; exit 1 ;;
esac
echo "Writable symbolic-link mount was rejected."
