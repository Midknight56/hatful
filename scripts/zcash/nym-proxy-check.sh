#!/usr/bin/env bash
# Proves that the look only counter reaches the Zcash light server through the Nym mixnet.
# It prints one line of JSON. This computer's own network address is never printed.
# Run it inside Linux while `nym-proxy.sh run` is running.
set -uo pipefail
D="${HATFUL_ZECD_DIR:-$HOME/bnb-practice/zecd}"
Z="${HATFUL_ZECD_BIN:-$D/zecd-0.12.0-rc4-linux-amd64/zecd}"
PROXY="${HATFUL_NYM_PROXY:-socks5://127.0.0.1:1080}"
cd "$D"
ms() { date +%s%3N; }
clean() { sed 's/\x1b\[[0-9;]*m//g'; }
DIRECT=$(curl -s -m 15 https://api.ipify.org || true)
T=$(ms); EXIT=$(curl -s -m 60 --socks5-hostname "${PROXY#socks5://}" https://api.ipify.org || true); ECHO_MS=$(( $(ms) - T ))
T=$(ms); VIA=$(timeout 120 "$Z" --conf counter.toml --proxy "$PROXY" chain-info 2>&1 | clean); VIA_MS=$(( $(ms) - T ))
T=$(ms); DIR=$(timeout 60 "$Z" --conf counter.toml chain-info 2>&1 | clean); DIR_MS=$(( $(ms) - T ))
# The control: a proxy address where nothing listens. The wallet server must fail, not go direct.
DEAD=$(timeout 60 "$Z" --conf counter.toml --proxy socks5://127.0.0.1:1 chain-info 2>&1 | clean)
SERVER=$(echo "$VIA" | awk '/^server/ {print $3}')
TIP_VIA=$(echo "$VIA" | awk '/^tip height/ {print $3}')
TIP_DIR=$(echo "$DIR" | awk '/^tip height/ {print $3}')
DIFF=no; [ -n "$EXIT" ] && [ -n "$DIRECT" ] && [ "$EXIT" != "$DIRECT" ] && DIFF=yes
CLOSED=yes; echo "$DEAD" | grep -q "^tip height" && CLOSED=no
printf '{"date":"%s","lightServer":"%s","tipThroughMixnet":%s,"tipDirect":%s,"throughMixnetMs":%s,"directMs":%s,"echoThroughMixnet":"%s","echoMs":%s,"addressDiffers":"%s","failsClosedWithoutProxy":"%s"}\n' \
  "$(date -u +%Y-%m-%d)" "$SERVER" "${TIP_VIA:-0}" "${TIP_DIR:-0}" "$VIA_MS" "$DIR_MS" "$EXIT" "$ECHO_MS" "$DIFF" "$CLOSED"
