# Projects Map — design rules

A work tool: people find projects, read details and edit the sheet. Clarity beats decoration. Every value below is
what `index.html` uses today; change the code and this file together.

## Colors

Pins use the Okabe-Ito palette so color-blind viewers can tell tiers apart. The tier is also named in words in the
list, so color is never the only signal.

| Layer | Pin | Icon/text on it |
|---|---|---|
| Tier 1 ($1B+) | `#D55E00` vermillion | `#fff` |
| Tier 2 ($500M–1B) | `#E69F00` amber | `#212121` |
| Tier 3 ($100–500M) | `#009E73` green | `#fff` |
| Tier 4 / No Value | `#0072B2` blue | `#fff` |
| Facility Accounts | `#CC79A7` pink | `#212121` |
| Contractors | `#212121` near-black | `#fff` |
| Completed/Cancelled | `#B0BEC5` gray | `#37474F` |

- **Cluster bubbles** are white with a `#455A64` ring and `#263238` numbers. No pin is white, so a bubble never
  reads as a tier or as a Contractors pin. Keep it that way when adding layers.
- **New/changed in the last 30 days:** `#FFD600` dot on the pin; `#FFF3C4` / `#5D4300` "New" chip in the list.
- **Starred:** gold `#8D6E00` (dark mode `#F2C94C`); off `#757575`.

Interface, light / dark. Dark follows the device setting unless the gear menu's **Theme** button (Auto → Light → Dark, remembered per device) picks one:

| Role | Light | Dark |
|---|---|---|
| Panel | `#fff` | `#1E2327` |
| Inputs, floating controls, edit popup | `#fff` | `#262C31` |
| Borders | `#ccc` / `#ddd` | `#3B444B` |
| Text | `#222` | `#E8EAED` |
| Secondary text | `#666` | `#A7B0B7` |
| Links and text buttons | `#0277BD` | `#5CC2F5` |
| Focus ring | `#0288D1`, 2px | `#5CC2F5`, 2px |
| Selected row / active filter | `#e3f0fa` | `#1C3A50` |
| Delete, errors | `#C62828` | `#EF9A9A` |
| Primary button (Save) | `#0277BD` with white text | same |

Text pairs meet 4.5:1. The street map is desaturated in light mode and inverted and dimmed in dark mode;
satellite is never filtered.

## Type

System font (`system-ui`). Body 14px/1.4; list meta and labels 12px; secondary 13px; project details title 18px, the value line 15px semibold.
On touch screens every text field and dropdown is at least 16px, or iPhones zoom the page when it is tapped.
Counts use tabular numbers.

## Sizes and touch

- On touch screens (`pointer: coarse`) every control is at least 44×44px: map buttons, project-details actions, list stars,
  the filter fold and Save/Cancel. With a mouse, map buttons are 30px.
- Tier rows are 40px tall on phones.
- Side panel 340px. Below 701px wide it becomes a sliding drawer opened by the List/Map button.
- Full-screen phones: map controls, the panel, the List button and the status message stay inside the
  safe area (notch and home bar).

## Behavior

- Filters fold away with "Hide filters"; folded, the link counts active filters ("Show filters (2 on)").
- Desktop: a tab on the panel's edge hides the panel; the color Key appears while it's hidden.
- Project details (from a pin or a list row): desktop shows them over the side panel, 340px, with "← Back to the list".
  Phones show a bottom sheet (12px top corners): a short card with name, tier and status chips, value, Directions
  (filled #0277BD) and Star (outlined); swipe up or "Show all details" for the rest, swipe down or tap the map to close.
  The tapped pin is panned to 30% from the top so the sheet doesn't cover it.
- Both choices are remembered on the device.
- Motion: 0.1–0.2s ease-out, nothing decorative. With reduced motion turned on, nothing slides or scales, and the
  picked pin gets an outline instead of bouncing.

## Icons

Material Symbols Outlined only, from Google Fonts. The stylesheet link downloads just the icons it lists, so a new
icon must be added to that list (alphabetical) or it shows as text. No emoji or text glyphs as icons.
