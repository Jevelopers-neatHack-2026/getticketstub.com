# ThaiTicketMajor research fixtures (#205)

Live probes on 2026-12-24 to both `www.thaiticketmajor.com/concert/...` and `booking.thaiticketmajor.com/search/?q=Bangkok` returned HTTP `403` (`Access Denied`).

- `bigbang-bangkok.synthetic.html` — synthetic regression fixture based on #205 verified facts (2026-10-14): multi-day Bangkok concert (`2026-11-07`..`2026-11-08`) with Thai venue name and Buddhist-era (`2569`) text guard.
- `be-year-text-only.synthetic.html` — synthetic page containing Buddhist-era (`2569`) text without Event JSON-LD (must never emit a year 2569 date).
- `access-denied.synthetic.html` — synthetic HTTP 403 `Access Denied` response matching the 2026-12-24 probe outcome.
