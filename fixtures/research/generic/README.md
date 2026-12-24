# Generic research parser offline regression inputs (#151)

## Sanitized live HTTP 200 captures (2026-12-24)

Captured via single polite read-only requests on 2026-12-24 and sanitized by stripping scripts, cookies, CSRF tokens, and trackers while preserving `<title>`, Open Graph/canonical metadata, and `<script type="application/ld+json">` payloads:

- `humanitix.html` — `https://events.humanitix.com/ernest-aines-slow-roll-chicago` (`Event` JSON-LD)
- `tickettailor.html` — `https://www.tickettailor.com/events/minetymusicfestival/2297455` (`@graph` `Event` JSON-LD)
- `meetup-home.html` — `https://www.meetup.com/` (multi-`Event` homepage listing)

## Synthetic regression fixtures (`*.synthetic.html`)

- `vividseats.synthetic.html` — `SportsEvent` regression based on #151 (live Vivid Seats requests are bot-blocked).
- `songkick.synthetic.html` — `MusicEvent` regression based on #151 (live Songkick metro request returned HTTP 406).
- `fever.synthetic.html` — `Product` + top-level `Event` regression based on #151 (2026-12-24 live Fever probes returned `Product` + `FAQPage` without `Event`).
- `luma-city-itemlist.synthetic.html` — `ItemList` of `ListItem` `Event` nodes (listing refusal).
- `related-events-canonical.synthetic.html` — single-event page embedding related events alongside `<link rel="canonical">`.
- `festival.synthetic.html` — `@type: "Festival"` multi-day event regression.
