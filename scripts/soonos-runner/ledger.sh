#!/usr/bin/env bash
# Durable memory for the SOONOS runner across ephemeral cloud sessions.
# State dir (SOONOS_RUNNER_STATE) is a git checkout of branch `runner-state` of soonos-company (never the default branch).
# Usage: ledger.sh pull <remote-url> <dir>   | ledger.sh note <dir> "<text>" | ledger.sh push <dir>
# Contains only operation state + a journal: no secrets (do not put any in missions/receipts).
set -euo pipefail
BR=runner-state
cmd=${1:?}; shift
case "$cmd" in
  pull)
    url=${1:?}; dir=${2:?}
    if [ -d "$dir/.git" ]; then git -C "$dir" fetch -q origin "$BR" 2>/dev/null && git -C "$dir" reset -q --hard FETCH_HEAD || true; exit 0; fi
    mkdir -p "$dir"
    if git ls-remote --exit-code --heads "$url" "$BR" >/dev/null 2>&1; then
      git clone -q --depth 1 -b "$BR" "$url" "$dir"
    else
      git -C "$dir" init -q -b "$BR"; git -C "$dir" remote add origin "$url"
      printf '# runner-state journal\n' > "$dir/JOURNAL.md"
      printf '*.mutex\n*.tmp\n' > "$dir/.gitignore"
    fi ;;
  note)
    dir=${1:?}; printf -- '- %s %s\n' "$(date -u +%FT%TZ)" "${2:?}" >> "$dir/JOURNAL.md" ;;
  push)
    dir=${1:?}; cd "$dir"
    git add -A
    git diff --cached --quiet && { echo "ledger: nothing to push"; exit 0; }
    git -c user.name="soonos-runner" -c user.email="runner@users.noreply.github.com" commit -q -m "runner-state: $(date -u +%FT%TZ)"
    for i in 1 2 3 4; do
      git push -q origin "HEAD:$BR" && { echo "ledger: pushed"; exit 0; }
      git fetch -q origin "$BR" && git -c user.name=x -c user.email=x@x rebase -q FETCH_HEAD || { git rebase --abort 2>/dev/null; echo "ledger: conflict"; exit 5; }
      sleep $((i*2))
    done
    echo "ledger: push failed"; exit 4 ;;
  *) echo "unknown $cmd"; exit 2 ;;
esac
