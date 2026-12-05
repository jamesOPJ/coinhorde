#!/usr/bin/env python3
"""Mutation check: remove one key check at a time, rebuild, run the LiteSVM suite, and record which tests fail.

Every mutant is built into target/mutant/ (target/deploy/ is never touched) and the original source is restored after
each mutant, also on error or Ctrl-C. A mutant that no test catches is a hole in the suite.

    python3 -I scripts/mutate.py            # all mutants, writes scripts/mutation-results.json
    python3 -I scripts/mutate.py M03 M07    # only these
"""
import json
import os
import re
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "programs/coinwar-cup/src/lib.rs")
OUT_DIR = os.path.join(ROOT, "target/mutant")
RESULTS = os.path.join(ROOT, "scripts/mutation-results.json")
ENV = dict(os.environ)
HOME = ENV.get("HOME", "/root")
ENV["PATH"] = f"{HOME}/.cargo/bin:{HOME}/.local/share/solana/install/active_release/bin:{HOME}/.avm/bin:" + ENV.get("PATH", "")

# (id, what the check protects, exact text in lib.rs, replacement)
MUTANTS = [
    ("M01", "settle: signer must be cup.referee (has_one)",
     "has_one = referee @ CupError::NotReferee,", ""),
    ("M02", "settle: only after end_ts",
     "require!(now >= cup.end_ts, CupError::CupNotOver);", ""),
    ("M03", "settle: only once",
     "require!(!cup.settled, CupError::AlreadySettled);", ""),
    ("M04", "settle: closes 7 days after end",
     "require!(now < deadline, CupError::SettleWindowClosed);", ""),
    ("M05", "claim: claimed flag checked",
     "require!(!cup.claimed[p], CupError::AlreadyClaimed);", ""),
    ("M06", "claim: claimed flag set",
     "cup.claimed[p] = true;", ""),
    ("M07", "claim: winners[place] == signer",
     "require_keys_eq!(cup.winners[p], winner, CupError::NotWinner);", ""),
    ("M08", "claim: destination owned by winner",
     "token::mint = prize_mint, token::authority = winner, token::token_program = token_program)]",
     "token::mint = prize_mint, token::token_program = token_program)]"),
    ("M09", "create: payout_bps sum == 10000",
     "require!(bps_sum == BPS_TOTAL, CupError::BadPayoutSplit);", ""),
    ("M10", "create: start >= now - 60s",
     "require!(start_ts >= earliest_start, CupError::StartInPast);", ""),
    ("M11", "create: fee paid to treasury",
     "if fee > 0 {", "if fee > 0 && fee == 0 {"),
    ("M12", "create: treasury == config.treasury (has_one)",
     "has_one = treasury @ CupError::WrongTreasury", ""),
    ("M13", "create: prize = amount the vault received",
     "cup.prize_amount = received;", "cup.prize_amount = prize_amount;"),
    ("M14", "cancel: only before start_ts",
     "require!(now < ctx.accounts.cup.start_ts, CupError::CupStarted);", ""),
    ("M15", "cancel/sweep: signer == cup.sponsor (has_one)",
     "has_one = sponsor @ CupError::NotSponsor,", ""),
    ("M16", "sweep (settled): all claimed or end + 30 days",
     "require!(all_claimed || now >= claim_deadline, CupError::SweepTooEarly);", ""),
    ("M17", "sweep (unsettled): end + 7 days",
     "require!(now >= settle_deadline, CupError::SweepTooEarly);", ""),
    ("M18", "sweep/cancel: harvest Token-2022 withheld fees before close",
     "if vault_withheld_fees(&a.vault.to_account_info())? > 0 {", "if vault_withheld_fees(&a.vault.to_account_info())? > u64::MAX - 1 {"),
    ("M19", "init_config: only the upgrade authority",
     "#[account(constraint = program_data.upgrade_authority_address == Some(admin.key()) @ CupError::NotUpgradeAuthority)]",
     ""),
    ("M20", "update_config: admin only (has_one)",
     "has_one = admin @ CupError::NotAdmin", ""),
]


def run(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, env=kw.pop("env", ENV), capture_output=True, text=True, **kw)


def build():
    r = run(["cargo", "build-sbf", "--manifest-path", "programs/coinwar-cup/Cargo.toml", "--sbf-out-dir", OUT_DIR])
    if r.returncode != 0:
        tail = (r.stdout + r.stderr)[-3000:]
        raise RuntimeError("build failed:\n" + tail)


def test():
    env = dict(ENV, COINWAR_CUP_SO=os.path.join(OUT_DIR, "coinwar_cup.so"))
    r = run(["cargo", "test", "--manifest-path", "tests-rs/Cargo.toml", "--test", "cup", "--", "--test-threads=4"], env=env)
    out = r.stdout + r.stderr
    failed = sorted(set(re.findall(r"^test (\S+) \.\.\. FAILED$", out, re.M)))
    passed = sorted(set(re.findall(r"^test (\S+) \.\.\. ok$", out, re.M)))
    return passed, failed, out


def main():
    only = set(sys.argv[1:])
    original = open(SRC).read()
    results = []
    try:
        print("baseline (unmutated source, same build path) ...", flush=True)
        build()
        passed, failed, out = test()
        if failed or not passed:
            print(out[-4000:])
            raise SystemExit("baseline is not green; fix that first")
        print(f"  baseline: {len(passed)} passed", flush=True)
        for mid, what, old, new in MUTANTS:
            if only and mid not in only:
                continue
            n = original.count(old)
            if n != 1:
                raise SystemExit(f"{mid}: expected exactly one match, found {n}: {old!r}")
            open(SRC, "w").write(original.replace(old, new))
            t = time.time()
            try:
                build()
                passed, failed, _ = test()
                verdict = "KILLED" if failed else "SURVIVED"
            except RuntimeError as e:
                passed, failed, verdict = [], [], "BUILD-FAILED"
                print(str(e)[-1500:])
            finally:
                open(SRC, "w").write(original)
            results.append({"id": mid, "check": what, "verdict": verdict, "failed_tests": failed})
            print(f"{mid} {verdict:9} {what}  ->  {', '.join(failed) or '-'}  ({time.time() - t:.0f}s)", flush=True)
    finally:
        open(SRC, "w").write(original)
    if not only:
        json.dump(results, open(RESULTS, "w"), indent=1)
    survived = [r["id"] for r in results if r["verdict"] != "KILLED"]
    print("all mutants killed" if not survived else f"NOT KILLED: {survived}")
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
