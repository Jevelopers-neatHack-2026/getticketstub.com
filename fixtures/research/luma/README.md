# Luma offline test fixtures (#142)

## Sanitized live HTTP 200 captures (2026-12-24)
- `online-neathack.html` — `https://luma.com/s5blr882` (multi-day online hackathon, `location.name = "Online"`, `organizer[]`, `offers[]` `SoldOut`)
- `discover.html` — `https://luma.com/discover` (directory page, non-event)

## Synthetic edge-case fixtures (2026-12-25)
- `in-person.synthetic.html` — in-person Luma event (`Place`/`PostalAddress`, paid `$25`, `Hosted by`, `· Luma` title suffix)
- `cancelled.synthetic.html` — `EventCancelled` status mapping
- `hidden-venue.synthetic.html` — registration-gated location (`Register to see address` -> pending venue)
- `title-only.synthetic.html` — page missing valid JSON-LD falling back cleanly to low-confidence title parsing
