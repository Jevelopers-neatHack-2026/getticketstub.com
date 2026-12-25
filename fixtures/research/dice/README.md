# DICE offline test fixtures (#147)

## Sanitized live HTTP 200 captures (2026-12-24)
- `free-single-artist.html` — `https://dice.fm/event/6b249f71c26bea00019dd01a` (resolved 308 1-hop to `2ow7bp-fat-evil-children-solo-acoustic-set-8th-jan-the-elephants-head-london-tickets`: `MusicEvent`, single artist `Fat, Evil Children`, `The Elephants Head`, `London`, `doorTime`, `Free`)
- `browse-london.html` — `https://dice.fm/browse/london-54d8a23438fe5d27d500001c` (browse directory, non-event)

## Synthetic edge-case fixtures (2026-12-25)
- `multi-artist-paid.synthetic.html` — headliner + supporting artists, `£18–£32`, `Doors 20:00`
- `sold-out.synthetic.html` — `SoldOut` availability + status
- `cancelled.synthetic.html` — `EventCancelled` show
