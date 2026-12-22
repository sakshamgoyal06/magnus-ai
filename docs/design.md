# How LifeOS looks, and why

The look is **block print**: Indian cotton printed by hand with carved wooden blocks. An undyed ground, one dark
ink, a few flat dyes, and simple shapes repeated. It fits because LifeOS is the same act every day: a few plain
blocks (four pillars, a handful of lists) printed again and again until they make a whole cloth.

Code: `app/src/lib/theme.ts` (colours, type), `app/src/components/ui.tsx` (parts), `app/src/components/Icon.tsx`
(icons, tiles, print), `app/src/lib/icons/` (the drawings and which one stands for what), `app/design/` (the scripts
that make the fonts, icons and app icon).

## The one colour rule

**A colour names a pillar of life, or it warns you. Nothing else is coloured.**

Before, amber was the button colour, the mic, your own chat bubble *and* Wealth, so it meant nothing. Now yellow only
ever means Wealth, and buttons, the mic and your messages are ink. Consequences worth knowing before adding anything:

- No accent colour, gradient, glow or coloured edge on a card.
- Success is not green (green is Health). Done is a tick.
- Mood is weather (storm to sun), never a colour: a bad day is not a red mark.
- `critical` is only for things that went wrong or slipped, and always has an icon beside it.
- Two exceptions, both somebody else's colour: a Google calendar's own dot in Settings, and your pictures.

| | Dye (flat fields, both themes) | On dark | On light | Stamp |
|---|---|---|---|---|
| Health | `#6FBF73` | same | `#28733A` | neem leaf |
| Wealth | `#EDB72F` | same | `#875C00` | rupee coin |
| Wisdom | `#8DA2F7` | same | `#3F51C4` | diya |
| Joy | `#F272B6` | same | `#B8286F` | kite |

Grounds are warm and nearly black (`#181416`) or nearly white (`#F6F5F2`), so the dyes look like cloth and not like
a dashboard. Text meets WCAG AA on every ground it is used on (lowest: 4.5 to 1 in light, 4.7 in dark; ink on a dye is
6.8 or more).

Some of the four are close for a colour-blind eye, so a pillar never relies on colour alone: it has its stamp, its
name, or both next to it wherever the pillar itself matters.

## Type

One family, **Anek Devanagari** (Ek Type, Mumbai, OFL), cut to five weights by `app/design/fonts.py`. Notes and
reminders mix Hindi and English in one line; one family draws both, so neither looks like a fallback. The two
heading cuts are wide, the text cuts are not.

- Digits use tabular numerals (`tabular`), so times and money line up. No monospace.
- Labels are sentence case. No tracked capitals.
- Nothing is smaller than 12, and only the weekday letters under the mood strip are that small.

## Icons

- **Solid means a thing, line means an action.** A bell is solid, "undo" is a line. You can tell what you can do
  from what something is without reading.
- The four stamps, and the Magnus mark made from their silhouettes, are drawn for LifeOS (`app/design/marks.py`).
  The rest are Phosphor (MIT), redrawn as one path each by `app/design/icons.mjs`.
- Lists get an icon from their name (`listIcon`): "Goa trip", "gym", "ration" each find their own. The emoji a list
  has on the server is only a hint.
- No emoji or typed symbols (✦ ● → ★) as icons. They look different on every phone and a screen reader reads them out.
- An icon has to say something the word beside it doesn't say faster. Sub-lines, paragraphs and plain settings have none.

## Parts

- `Tile`: an icon on a small block. `solid` leads a card or a list, `soft` sits in a row, no pillar is plain cloth.
- `Print`: one stamp in a half-drop repeat. Only where a picture is missing, never behind text.
- The next thing on Today is the one full block of colour on the screen, because it is the one thing to look at.
- `TapRow`: equal taps with icon over word, for a handful of answers to one question (Done, Tomorrow, Next week, Let go).
- `Notice`: something that wants you once. `NavRow`: somewhere to go.
- Cards have no outline in dark and a hairline in light, where white on white needs it.
- Radius: 20 for cards, 12 to 16 for things you tap. Targets are at least 36 high, 44 for bare icons.

## New Year

Always dark. Each step you finish prints one stamp along the top, so the border is complete when the year is. The
stamps fall as confetti once, when you lock the year in.

## Home screen

Widgets draw the same icon paths (`SvgWidget`) in the same font. The app icon is the four plain shapes on the dark ground, with
a one-colour version for Android's themed icons. Run `app/design/brand.mjs` after changing a mark or a dye.

Fonts, the app icon, the splash and the widgets are built into the app, so changes to them show up only in a new APK.
