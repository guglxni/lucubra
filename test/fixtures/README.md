# Test fixtures

- `osv/target-app.json`: hand-built in the output shape of OSV-Scanner v2.8.0 (`pkg/models/results.go` and `internal/output/testdata/` in google/osv-scanner). Advisory ids, aliases and fixed versions match the osv.dev records checked on 18 Dec 2026 (see docs/VERIFICATION-LOG.md); records are trimmed to the fields Lucubra reads. Replace with a real scanner run on target-app once T-005 lands.
- `kev/known_exploited_vulnerabilities.json` and `epss/epss_scores.csv`: small hand-built files in the published formats of the CISA KEV JSON feed and the FIRST EPSS daily CSV. The scores are made up for ranking tests and are not real EPSS values.
