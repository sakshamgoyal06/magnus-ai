# How LifeOS looks, and why

The look is **block print**: Indian cotton printed by hand with carved wooden blocks. An undyed ground, one dark
ink, a few flat dyes, and simple shapes repeated. It fits because LifeOS is the same act every day: a few plain
blocks (four pillars, a handful of lists) printed again and again until they make a whole cloth.

Code: `app/src/lib/theme.ts` (colours, type), `app/src/components/ui.tsx` (parts), `app/src/components/Icon.tsx`
(icons, tiles, print), `app/src/lib/icons/` (the drawings and which one stands for what), `app/design/` (the scripts
that make the fonts, icons and app icon).

## The one colour rule

**A colour says which section you are in. Nothing else is coloured.**

The first version let only the four pillars and warnings have colour. With a real day in it every page became one
long column of the same dark cards, and you couldn't see where one thing ended and the next began (Saksham, 28 Dec
2026). So every section now has a colour of its own, and it always means the same thing (`tone` in `theme.ts`):

| Tone | Colour | What it holds |
|---|---|---|
| the four pillars | below | goals, focus, money, lists |
| `time` | teal `#4CC3C4` | your day, dates, places, what's ahead |
| `mind` | violet `#C49BF5` | journal, moments, people, what Magnus says |
| `alert` | coral `#FF7A5C` | what slipped or needs a look, never a decoration |
| `plain` | the surface itself | everything else, and the page's quieter half |

Consequences worth knowing before adding anything:

- Buttons, the mic and your own messages are ink. No accent colour, gradient or glow.
- Success is not green (green is Health). Done is a tick.
- Mood is weather (storm to sun), never a colour: a bad day is not a red mark.
- If nothing slipped, there is no coral on the page.
- Inside a panel, quiet buttons and blocks use `wash`, which is see-through, so they take the panel's colour.
- Two exceptions, both somebody else's colour: a Google calendar's own dot in Settings, and your pictures.

| | Dye (flat fields, both themes) | On dark | On light | Stamp |
|---|---|---|---|---|
| Health | `#6FBF73` | same | `#28733A` | neem leaf |
| Wealth | `#EDB72F` | same | `#875C00` | rupee coin |
| Wisdom | `#8DA2F7` | same | `#3F51C4` | diya |
| Joy | `#F272B6` | same | `#B8286F` | kite |

Grounds are warm and nearly black (`#181416`) or nearly white (`#F6F5F2`), so the dyes look like cloth and not like
a dashboard. Text meets WCAG AA on every ground it is used on (lowest: 4.5 to 1 in light, 4.7 in dark; ink on a dye is
6.8 or more). The same holds for text on every tinted panel.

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
- **On a page of many equal things, icons are small and bare.** On Lists every list had its own solid tile, and a dozen
  side by side only shouted (Saksham, 29 Dec 2026). There a list is one line, two to a row: an 18px icon in the
  group's colour with no tile, its name and a count. The groups have no icon. The page should fit about one screen.

## A page

- **One section, one `Panel`.** Its name sits inside its edge, with an icon in its colour. Rows go inside; never a
  Card in a Panel, and never a heading floating between two cards.
- **A section stays the same size however much is in it.** `Few` shows the first few and folds the rest behind "Show 8
  more". `Segments` shows one view at a time (Today, Tomorrow, Week) with a count on each.
- **Open things where they are.** A category in Money shows its spends under it; an older journal day opens in the list.
- **Nothing twice.** A focus step without a time is in Focus, not in the day as well.
- **One date per thing.** Due and Remind me were two sets of choices, and setting only one didn't show (Saksham, 30 Dec
  2026). Now there is one short list, each answer says the time it will ring, and every date change moves the due day and
  the reminder together (`app/src/lib/when.ts`, `rescheduled` on the server).
- **No sentence that repeats the title.** A line under a title says something you don't know yet, or isn't there.

The order on Today is: your day (plan it, see if it fits, follow it; What now?, Pomodoro and Route), close the day in the
evening, needs you, focus, journal, then On my mind,
Routines and Modes. Preferences, usage, data and the version live on Account (`account.tsx`), away from the You menu.

## Parts

- `Tile`: an icon on a small block. `solid` leads a card or a list, `soft` sits in a row, no pillar is plain cloth.
- `Print`: one stamp in a half-drop repeat. Only where a picture is missing, never behind text.
- The next thing on Today is the one full block of colour on the screen, because it is the one thing to look at.
- `TapRow`: equal taps with icon over word, for a handful of answers to one question (Done, Tomorrow, Next week, Let go).
- `Notice`: something that wants you once. `NavRow`: somewhere to go.
- `Panel` has a hairline in its own colour in both themes. A plain `Card` is for a page with a single thing on it.
- Radius: 24 for panels, 20 for cards, 12 to 16 for things you tap. Targets are at least 36 high, 44 for bare icons.

## New Year

Always dark. Each step you finish prints one stamp along the top, so the border is complete when the year is. The
stamps fall as confetti once, when you lock the year in.

## Home screen

Widgets draw the same icon paths (`SvgWidget`) in the same font. The app icon is the four plain shapes on the dark ground, with
a one-colour version for Android's themed icons. Run `app/design/brand.mjs` after changing a mark or a dye.

Fonts, the app icon, the splash and the widgets are built into the app, so changes to them show up only in a new APK.

## Writing saves itself

A box on something that already exists (Notes on an item, a person, a trip, a journal entry, what Magnus knows) never needs a tap to save. Use `useAutosave` with `saveText`: words are saved after a short pause, when the box is left, when the page closes and when the app goes to the background. They go into the phone's send queue first, so it works with no signal, and an older version can't land on top of a newer one. The box says "Saves as you write", then "Saved".

A Save or Add button stays only where a half-typed value would do harm or nothing exists yet: money amounts, a payment's place, account name and time zone, renaming a thread, and forms that create something.
