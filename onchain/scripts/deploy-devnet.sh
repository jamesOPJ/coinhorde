#!/usr/bin/env bash
# Put the cup program and the demo setup on Solana devnet.
# Needs ~6 devnet SOL on keys/devnet-deployer.json (faucet.solana.com).
set -euo pipefail
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
cd "$(dirname "$0")/.."
D=keys/devnet-deployer.json
BAL=$(solana balance "$(solana-keygen pubkey $D)" -u devnet | awk '{print $1}')
echo "deployer balance: $BAL SOL"
awk "BEGIN{exit !($BAL >= 5)}" || { echo "need at least 5 devnet SOL"; exit 1; }
PROGRAM_ID=$(solana-keygen pubkey keys/coinwar_cup-keypair.json)
if ! solana program show "$PROGRAM_ID" -u devnet >/dev/null 2>&1; then
  SIZE=$(stat -c%s target/deploy/coinwar_cup.so)
  solana program deploy target/deploy/coinwar_cup.so --program-id keys/coinwar_cup-keypair.json --keypair $D -u devnet --max-len $((SIZE + 40000)) --with-compute-unit-price 1000
fi
# fees for the faucet (test tokens, a little SOL for players) and the referee (settle transactions)
solana transfer -u devnet --keypair $D --allow-unfunded-recipient "$(solana-keygen pubkey keys/faucet.json)" 1.2 >/dev/null
solana transfer -u devnet --keypair $D --allow-unfunded-recipient "$(solana-keygen pubkey keys/referee.json)" 0.2 >/dev/null
RPC_URL=https://api.devnet.solana.com ADMIN_KEY=devnet-deployer node scripts/setup-cups.mjs --cups --out ../data/test-coins.json
# then deploy the game server (private script, not in the repo)
