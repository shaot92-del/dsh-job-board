# Coverage / run-log pointers

Authoritative raw-output copies for this freeze live under the external evidence root (logical alias `<EVIDENCE_ROOT>`), not duplicated in the repository:

- `integration/final-72e653a/logs/prepublishOnly-prerun-72e653a.log` — normalized full stdout/stderr of the preliminary `npm run prepublishOnly` run on frozen code 72e653a (exit 0); absolute paths replaced with logical aliases.
- `integration/final-72e653a/logs/npm-pack-repro-72e653a.log` — independent pack reproduction.
- `integration/final-72e653a/logs/prepublishOnly.log` and `integration/final-72e653a/logs/final-prepublishOnly.json` — final run on docs-only HEAD H (see external manifest for hashes).
- Per-step records in commands.json are extracted from that output. A PASS/WARN/SKIP distinction is kept explicit.
