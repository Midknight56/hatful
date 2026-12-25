#!/usr/bin/env bash
# Makes the Zcash side of a practice round, on the Zcash practice network (coins with no value):
# three cause accounts, each with its own wallet. The secret words stay in a private file.
# It prints one line of JSON with the public parts (names, viewing keys, addresses). Give that line
# to scripts/counting-key.mjs, which keeps only the part of each key that is counted.
# Run it inside Linux (WSL). It needs zecd, the open source Zcash wallet server.
#   setup-practice-round.sh          the three causes
#   setup-practice-round.sh second   also a wallet server that can only look. It gives the second
#                                    opinion for: node scripts/recount.mjs <network> --second
set -euo pipefail
D="${HATFUL_ZECD_DIR:-$HOME/bnb-practice/zecd}"
Z="${HATFUL_ZECD_BIN:-$D/zecd-0.12.0-rc4-linux-amd64/zecd}"
PORT="${HATFUL_COUNTER_PORT:-18900}"
SECOND="${1:-}"
cd "$D"
CAUSES="$D/causes"
COUNTER="$D/counter"
mkdir -p "$CAUSES" "$COUNTER"
chmod 700 "$CAUSES" "$COUNTER"
NAMES="cause1 cause2 cause3"

one_wallet_conf() { # file, datadir
  {
    echo 'network = "test"'
    echo "datadir = \"$2\""
    echo 'default_wallet = "default"'
    printf '\n[wallets.default]\ndir = "%s/default"\n' "$2"
    printf '\n[backend]\nserver = "zecrocks"\n'
    printf '\n[rpc]\nbind = "127.0.0.1"\nport = 18901\nuser = "practice"\npassword_file = "%s/rpc.password"\n' "$CAUSES"
  } > "$1"
}

counter_conf() { # file
  {
    echo 'network = "test"'
    echo "datadir = \"$COUNTER\""
    echo 'default_wallet = "cause1"'
    for n in $NAMES; do printf '\n[wallets.%s]\ndir = "%s/%s"\n' "$n" "$COUNTER" "$n"; done
    printf '\n[backend]\nserver = "zecrocks"\n'
    printf '\n[rpc]\nbind = "127.0.0.1"\nport = %s\nuser = "practice"\npassword_file = "%s/rpc.password"\n' "$PORT" "$COUNTER"
    printf '\n[sync]\ninterval_secs = 15\nfetch_memos = true\n'
  } > "$1"
}

[ -f "$CAUSES/rpc.password" ] || (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > "$CAUSES/rpc.password")
if [ "$SECOND" = second ]; then
  [ -f "$COUNTER/rpc.password" ] || (umask 077; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > "$COUNTER/rpc.password")
  counter_conf counter.toml
fi

BIRTHDAY=$("$Z" --conf zecd.toml chain-info 2>/dev/null | awk '/^birthday for new/ {print $4}')
[ -n "$BIRTHDAY" ] || { echo "cannot reach the Zcash practice network" >&2; exit 1; }

# The wallet server allows one spending wallet in each data folder, so each cause has its own.
OUT='['
for n in $NAMES; do
  CD="$CAUSES/$n"
  mkdir -p "$CD"
  chmod 700 "$CD"
  one_wallet_conf "$CAUSES/$n.toml" "$CD"
  if [ ! -f "$CD/default/keys.toml" ]; then
    (umask 077; "$Z" --conf "$CAUSES/$n.toml" init --wallet default > "$CD/init.private.log" 2>&1) || { echo "could not make wallet $n" >&2; exit 1; }
  fi
  KEY=$("$Z" --conf "$CAUSES/$n.toml" export-ufvk 2>/dev/null | grep -oE 'uviewtest1[0-9a-z]+' | head -1)
  ADDR=$("$Z" --conf "$CAUSES/$n.toml" derive-address --ufvk "$KEY" 2>/dev/null | grep -oE 'utest1[0-9a-z]+' | head -1)
  [ -n "$KEY" ] && [ -n "$ADDR" ] || { echo "no key or address for $n" >&2; exit 1; }
  if [ "$SECOND" = second ] && [ ! -d "$COUNTER/$n" ]; then
    "$Z" --conf counter.toml init --wallet "$n" --ufvk "$KEY" --birthday "$BIRTHDAY" > "$COUNTER/$n.init.log" 2>&1 || { echo "could not make the look-only wallet $n" >&2; exit 1; }
  fi
  OUT="$OUT{\"wallet\":\"$n\",\"key\":\"$KEY\",\"address\":\"$ADDR\"},"
done
echo "{\"network\":\"test\",\"birthday\":$BIRTHDAY,\"causes\":${OUT%,}]}"
