#!/usr/bin/env bash
# Build the program and run the LiteSVM suite. No validator and no network (after the first cargo fetch).
set -euo pipefail
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.avm/bin:$PATH"
cd "$(dirname "$0")/.."
mkdir -p target/deploy
# anchor build signs nothing, but it expects the program keypair here (declare_id! must match it)
[ -f target/deploy/coinwar_cup-keypair.json ] || install -m 600 keys/coinwar_cup-keypair.json target/deploy/coinwar_cup-keypair.json
anchor build
cp target/idl/coinwar_cup.json client/coinwar_cup.json   # the JS client reads discriminators/layouts from here
cargo test --locked --manifest-path tests-rs/Cargo.toml "$@"
