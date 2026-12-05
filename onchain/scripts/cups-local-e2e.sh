#!/usr/bin/env bash
# Cups end to end on a throwaway local validator + a separate game server instance (port 5063, its own data dir).
set -euo pipefail
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
cd "$(dirname "$0")/.."
PROGRAM_ID=$(solana-keygen pubkey keys/coinwar_cup-keypair.json)
ADMIN=$(solana-keygen pubkey keys/devnet-deployer.json)
FAUCET=$(solana-keygen pubkey keys/faucet.json)
RPC=http://127.0.0.1:28899
LEDGER=.ledger-cups
DATA=/tmp/cw-e2e-data
rm -rf "$LEDGER" "$DATA"; mkdir -p logs "$DATA"
solana-test-validator --reset --quiet --ledger "$LEDGER" --mint "$FAUCET" \
  --rpc-port 28899 --faucet-port 29900 --gossip-port 28001 --dynamic-port-range 28002-28030 \
  --upgradeable-program "$PROGRAM_ID" target/deploy/coinwar_cup.so "$ADMIN" > logs/validator-cups.log 2>&1 &
VPID=$!
SPID=""
trap 'kill $VPID ${SPID:-} 2>/dev/null; wait $VPID 2>/dev/null || true; rm -rf "$LEDGER"' EXIT
for _ in $(seq 1 60); do solana -u $RPC cluster-version >/dev/null 2>&1 && break; sleep 1; done
for k in devnet-deployer referee treasury; do solana airdrop -u $RPC 10 "$(solana-keygen pubkey keys/$k.json)" >/dev/null; done
RPC_URL=$RPC ADMIN_KEY=devnet-deployer node scripts/setup-cups.mjs --cups --short-cup-secs ${CUP_SECS:-150} --out "$DATA/test-coins.json"
if ss -ltn | grep -q ':5063 '; then echo "port 5063 is busy (old test server?)"; exit 1; fi
CW_DATA="$DATA" CUP_RPC=$RPC CUP_PUBLIC_RPC=$RPC CUP_KEYS="$PWD/keys" PORT=5063 HOST=127.0.0.1 node ../server/index.mjs > /tmp/cw-e2e-server.log 2>&1 &
SPID=$!
for _ in $(seq 1 30); do curl -s 127.0.0.1:5063/api/health >/dev/null && break; sleep 1; done
sleep 3
CW_DATA="$DATA" RPC_URL=$RPC node ../test/cups.e2e.mjs
if [ -n "${KEEP_SECS:-}" ]; then
  # leave everything running for UI checks: a fresh live cup plus the settled one
  RPC_URL=$RPC ADMIN_KEY=devnet-deployer node scripts/setup-cups.mjs --cups --out "$DATA/test-coins.json" > /dev/null
  echo "KEEPING validator + server on :5063 for $KEEP_SECS s"; sleep "$KEEP_SECS"
fi
