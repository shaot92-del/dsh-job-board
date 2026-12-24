# Coverage / run-log pointers

Authoritative raw-output copies for this freeze live under the external evidence root (logical alias `<EVIDENCE_ROOT>`), not duplicated in the repository:

- `integration/final-72e653a/logs/prepublishOnly-prerun-72e653a.log` — sanitized full stdout/stderr of the preliminary `npm run prepublishOnly` run on frozen code 72e653a (exit 0); private roots and URI forms were replaced with logical aliases under hygiene rules v2.1 (file:/// schemes stripped together with the path).
- `integration/final-72e653a/logs/npm-pack-repro-72e653a.log` — independent pack reproduction.
- `integration/final-72e653a/logs/prepublishOnly-final-remediated.log` — sanitized final `npm run prepublishOnly` run on the docs-only remediation commit (see external manifest for exit code, counts, elapsed time and hash). Raw output exists only at runtime and is not evidence.
- Per-step records in commands.json are extracted from that output. A PASS/WARN/SKIP distinction is kept explicit.
