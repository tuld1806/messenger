# Pattern comparison handoff

The K5 report consumes one `index.json` and four public run directories in the
fixed order **baseline, combined, combined, baseline**. Each directory must
contain `manifest.json`, `summary.json`, and `verification.json`. The manifests
must agree on `comparison-v1`, measurement version 3, profile and workload
checksums, core checksum, fixture checksum, toolchain, topology, and policy.
The variant is the only intentional difference.

`load.comparison.report.build_report(output_root)` writes `report.json`,
`report.csv`, `report.html`, and three SVG charts:

1. normal accepted ACK p95 and peer timely delivery by phase;
2. actual application and storage body bytes for upload workflows;
3. spam accepted, HTTP 429, timeout, unresolved, and other errors.

Every run and both paired deltas remain visible. Delivery and unsuccessful
attempt denominators are retained. Percentiles are computed per run and phase;
they are never averaged across runs. A 429 is never accepted. Missing evidence
is `null` and does not become zero.

The public export allowlist includes report JSON/HTML, SVG charts, and each
run's manifest, summary, and verification files. It excludes runtime JSON,
environment files, credentials, session IDs, signed URLs, and logs. A failed or
not-run run remains evidence in the report and cannot be promoted to a valid
performance result.

The Kaggle notebook is intentionally a one-file handoff. It clones a pinned
public commit into a new workspace and imports `load.comparison.bootstrap` only
after checkout. Its source SHA is a placeholder in the repository template;
run `python load/comparison/export-notebook.py ... --commit <40-char-sha>` after
the source commit is published. Until then, the notebook prints `NOT RUN` and
does not fabricate a benchmark result. No token or signed URL is embedded.
