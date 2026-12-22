#!/usr/bin/env bash
# Gets Nym's SOCKS proxy client from its official release, checks it against the published hash,
# and sets it up. With it, the look only counter reaches the Zcash light server through the Nym
# mixnet, so that server cannot tie the counted causes to this computer's network address.
#   bash scripts/zcash/nym-proxy.sh setup <provider address>   once
#   bash scripts/zcash/nym-proxy.sh run                        keeps running; listens on 127.0.0.1:1080
# A provider is the Nym address of an exit gateway. Nym's API lists them.
set -euo pipefail
D="${HATFUL_NYM_DIR:-$HOME/bnb-practice/nym}"
TAG="nym-binaries-v2026.24-kyoto"
SHA="564222b18ca16450649fa9d5eaa0c9c98652df10baa794ffdf021aea03011fed"
mkdir -p "$D"
cd "$D"
case "${1:-}" in
  setup)
    [ -f nym-socks5-client ] || curl -fsSL -o nym-socks5-client "https://github.com/nymtech/nym/releases/download/$TAG/nym-socks5-client"
    echo "$SHA  nym-socks5-client" | sha256sum -c -
    chmod +x nym-socks5-client
    ./nym-socks5-client --version 2>&1 | grep -iE "version|build" | head -3
    if [ ! -d "$HOME/.nym/socks5-clients/hatful" ]; then
      ./nym-socks5-client init --id hatful --provider "$2" 2>&1 | grep -iE "address|saved|error|listening|gateway" | head -6
    fi
    ;;
  run)
    exec ./nym-socks5-client run --id hatful
    ;;
  *) echo "usage: nym-proxy.sh setup <provider address> | run" >&2; exit 2 ;;
esac
