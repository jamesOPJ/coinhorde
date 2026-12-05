#!/usr/bin/env bash
# client/cup.mjs end to end on a throwaway local validator (own ports and ledger; nothing is left running).
# Build first (scripts/test.sh or anchor build).
set -euo pipefail
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
cd "$(dirname "$0")/.."
PROGRAM_ID=$(solana-keygen pubkey keys/coinwar_cup-keypair.json)
WALLET=keys/localnet-wallet.json
WALLET_PUBKEY=$(solana-keygen pubkey "$WALLET")
LEDGER=.ledger-smoke
RPC_PORT=28899
mkdir -p logs
rm -rf "$LEDGER"
# the wallet is the genesis mint (funds) and the upgrade authority (init_config requires it)
solana-test-validator --reset --quiet --ledger "$LEDGER" --mint "$WALLET_PUBKEY" \
  --rpc-port "$RPC_PORT" --faucet-port 29900 --gossip-port 28001 --dynamic-port-range 28002-28030 \
  --upgradeable-program "$PROGRAM_ID" target/deploy/coinwar_cup.so "$WALLET_PUBKEY" > logs/validator-smoke.log 2>&1 &
VPID=$!
trap 'kill "$VPID" 2>/dev/null; wait "$VPID" 2>/dev/null || true; rm -rf "$LEDGER"' EXIT
for _ in $(seq 1 60); do
  solana -u "http://127.0.0.1:$RPC_PORT" cluster-version >/dev/null 2>&1 && break
  sleep 1
done
RPC_URL="http://127.0.0.1:$RPC_PORT" WALLET="$WALLET" node client/smoke-local.mjs
