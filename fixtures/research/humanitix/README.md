# Humanitix offline test fixtures (#161)

## Sanitized live HTTP 200 captures (2026-12-24)
- `ernest-aines.html` — `https://events.humanitix.com/ernest-aines-slow-roll-chicago` (in-person Chicago `Event`, meta `hosted by Concerts In America.`, `AggregateOffer`/`Offer`)
- `landing-us.html` — `https://humanitix.com/us` (country landing page)

## Synthetic edge-case fixtures (2026-12-25)
- `counsellor-midnight.synthetic.html` — Sydney UTC midnight crossing (`2026-10-13T23:00:00.000Z` in `Australia/Sydney` -> `2026-10-14`, not 13)
- `unknown-tz.synthetic.html` — UTC event with no determinable timezone emitting confirmation `alternatives`
- `online.synthetic.html` — `VirtualLocation` / `OnlineEventAttendanceMode` event (no weather lookup)
