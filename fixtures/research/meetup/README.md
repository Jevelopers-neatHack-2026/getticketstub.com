# Meetup offline test fixtures (#148)

## Sanitized live HTTP 200 captures (2026-12-24)
- `american-sign-museum.html` — `https://www.meetup.com/55-fun-friends/events/317878038/` (`FoodEvent` JSON-LD, venue, Cincinnati OH, organizer `55+ Fun and Friends`)
- `homepage-listing.html` — `https://www.meetup.com/` (multi-`Event` homepage listing regression)
- `cities.html` — `https://www.meetup.com/cities/` (directory non-event)

## Synthetic edge-case fixtures (2026-12-25)
- `online.synthetic.html` — `OnlineEventAttendanceMode` event (no weather lookup)
- `cancelled.synthetic.html` — `EventCancelled` event
