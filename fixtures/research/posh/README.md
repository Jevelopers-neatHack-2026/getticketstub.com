# Posh offline test fixtures (#149)

## Sanitized live HTTP 200 captures (2026-12-24)
- `impact-nye.html` — `https://posh.vip/e/impact-nye` (`IMPACT NYE | ELEVENTH HOUSE | Thu, Dec 31, 2026 | Building 64`, 0 JSON-LD)
- `explore.html` — `https://posh.vip/explore` (explore non-event directory)

## Synthetic edge-case fixtures (2026-12-25)
- `no-address-year-boundary.synthetic.html` — missing address segment + Jan 1 year-boundary date
- `extra-pipes.synthetic.html` — event title containing `|` pipe separators + full comma-separated address
- `private.synthetic.html` — private/password-protected failure
- `unrecognized-title.synthetic.html` — changed title format falling back cleanly to generic title parse
