# Blocks — design system

Tokens live in `blocks/tokens.css`. Every colour, size and radius in
`styles.css` comes from there.

## Principles
- **Light lilac ground, one dark card.** The plum "now" card is the only dark
  surface; it holds the countdown and always sits at the top.
- **One meaning per colour.** Violet (`--act`) = tap me on light surfaces; lime
  (`--lime`) = tap me on plum. Block colours (`--b1`–`--b4`) are decoration only
  and rotate by position, so no block "means" anything by colour.
- **Faces carry state.** Sleepy = upcoming, awake = now, worried = ended and
  not checked in, happy = yes, so-so = partly, flat = no.

## Palette
| Token | Value | Use |
|---|---|---|
| `--bg` | #EEEAFB | page |
| `--bg-deep` | #E1D9F8 | week strip, tab track |
| `--surface` | #FFFFFF | inputs, edit cards |
| `--ink` / `--ink-2` / `--ink-3` | #1E1530 / #564C6E / #7C7396 | text tiers |
| `--plum` / `--plum-2` | #241A33 / #3A2D4E | now card / its track |
| `--act` | #6B4EE6 | actions on light (white text, 5.2:1) |
| `--lime` | #D7F25A | actions and progress on plum |
| `--b1..b4` | lilac, lime, pink, blue | block cards (ink text ≥ 9:1) |

## Type
System rounded face. Scale 12 / 14 / 16 / 20 / 28 / 56 (`--t-xs` … `--t-hero`).
The hero size is only for the countdown.

## Space & shape
4-pt spacing (`--s1`–`--s6`). Radii 12 / 20 / 28 / pill. Cards use `--r-lg`,
controls `--r-sm`, chips and day pills `--r-pill`.
