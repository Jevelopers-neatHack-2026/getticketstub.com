# Eventbrite offline test fixtures (#146)

## Sanitized live HTTP 200 captures (2026-12-24)
- `brooklyn-tech-expo.html` — `https://www.eventbrite.com/e/brooklyn-tech-expo-tech4life-edition-feb-9-2027-tickets-2003529099470` (`BusinessEvent` JSON-LD, `$27.45–$195`, `Pulse NYC`)
- `discovery-ny.html` — `https://www.eventbrite.com/d/ny--new-york/events/` (city directory page)

## Synthetic edge-case fixtures (2026-12-25)
- `online.synthetic.html` — `OnlineEventAttendanceMode` event (no weather lookup)
- `multi-day-soldout.synthetic.html` — multi-day `SocialEvent` with `Free · Sold out` offers
- `cancelled.synthetic.html` — `EventCancelled` event
