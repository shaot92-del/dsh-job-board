# Scope ledger — v2.10.3 at frozen code head 72e653a

- Release range: v2.10.1 (7ffb147e) .. 72e653a2 — 168 paths.
- Last code delta: 14fc1107 .. 72e653a2 — 8 paths (see final-delta-files.txt / final-delta.stat.txt).
- The 8-path last delta is the final redaction/test/maintenance-doc change set for which the freeze evidence was rebuilt.
- This evidence rebuild did not edit lib/, tools/, scripts/, test/, or package.json. The evidence baseline is 1cf340a153213b14c7c8f5c67beb1d117352d837 on top of 72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a; the later remediation/carryover-approval commits recorded in the external manifest are docs/audit-2.10.3-only.
- H4 (docs-only) records the user's written confirmation that the 2026-12-20 approvals of CC-01..CC-08 carry over to frozen code 72e653a2c5c05809d35e4aaed5f6010fc1a8fc3a and its R2 behavior changes (USER-CC-2.10.3-CARRYOVER-72E653A-20261221), plus a limited desktop-walkthrough carryover record only; complete real GUI/UX/a11y acceptance and six other human signoff categories remain PENDING. H4 changes no code, package, or distribution artifact.
- Prior frozen technical evidence was run on H3 docs-only head 94b0a5d0079b14b881051116df7afafdbfff795e; H4 adds no new full prepublishOnly run because code/package/share are byte-identical. The final docs-only commit hash is recorded in the external manifest.
- Historical audit snapshots for earlier candidates are intentionally not carried into this directory; they are not evidence for 72e653a.
- Full raw diff is reproducible with git; this rebuild keeps stat/name ledgers rather than duplicating a multi-megabyte generated diff.
