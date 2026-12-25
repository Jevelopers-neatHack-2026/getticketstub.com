# Partiful offline test fixtures (#156)

## Sanitized live HTTP 200 captures (2026-12-24)
- `home.html` — `https://partiful.com/` (marketing homepage, non-event)

## Synthetic edge-case & privacy fixtures (2026-12-25)
- `pacific-evening.synthetic.html` — US Pacific evening UTC timestamp (`2026-11-15T03:00:00.000Z` -> local `2026-11-14`) with private street address (`742 Evergreen Terrace`) redacted while `Los Angeles, CA` is kept
- `multi-day-named-venue.synthetic.html` — multi-day NYC event preserving non-address venue `Rooftop Conservatory` while redacting `streetAddress`
- `cancelled-unknown-tz.synthetic.html` — `EventCancelled` with UTC timestamp and unknown timezone emitting adjacent-day confirmation `alternatives`
- `private-invite.synthetic.html` — invite-only private event fixture (real private links remain unverified without host-provided test link)
