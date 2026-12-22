#!/usr/bin/env bash
# Stops the practice wallet servers and the Nym proxy client that run in this Linux, by their own
# process numbers. Usage: stop-practice-servers.sh [counter|house|nym|all]
what="${1:-all}"
stop() { for p in $(pgrep -f "$1"); do kill "$p" 2>/dev/null && echo "stopped $2 ($p)"; done; }
case "$what" in counter|all) stop 'zecd --conf counter.toml' 'the counter';; esac
case "$what" in house|all) stop 'zecd --conf zecd.toml' 'the house wallet';; esac
case "$what" in nym|all) stop 'nym-socks5-client run' 'the Nym proxy';; esac
sleep 2
pgrep -af 'zecd --conf|nym-socks5-client run' | cut -c1-110 || true
