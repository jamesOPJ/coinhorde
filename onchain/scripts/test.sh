#!/usr/bin/env bash
# Build the program and run the LiteSVM suite. No validator and no network (after the first cargo fetch).
set -euo pipefail
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
cd "$(dirname "$0")/.."
mkdir -p target/deploy
# anchor build signs nothing; tests load the program at its declare_id! address, so any keypair builds.
# The real program keypair lives in keys/ (not in the public repo); without it anchor build makes a throwaway one.
if [ ! -f target/deploy/coinwar_cup-keypair.json ] && [ -f keys/coinwar_cup-keypair.json ]; then
  install -m 600 keys/coinwar_cup-keypair.json target/deploy/coinwar_cup-keypair.json
fi
anchor build
cp target/idl/coinwar_cup.json client/coinwar_cup.json   # the JS client reads discriminators/layouts from here
cargo test --locked --manifest-path tests-rs/Cargo.toml "$@"
