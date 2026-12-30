# The journal gives back

Write once at night; LifeOS counts it, puts the week together, and Magnus knows it.

## Counted, with Undo

- After an entry is saved, `countables` (`server/src/domain/counting.ts`) lists what it could count: routines not yet ticked that day, to-dos that are due or serve a focus goal, and books on the go that haven't moved that day. That list goes to Claude in the same call that reads the entry, so counting costs no extra call.
- Claude only points at things on the list and quotes the words that say it was done. `sure` drops anything not on the list, any quote that isn't in the entry, and page counts past the end of the book.
- A routine is ticked for the entry's day, also after midnight. A goal's daily step is its routine, so the tick moves the goal on (`syncPathOfItem`).
- What was counted is on the entry (`structured.counted`) with what it takes to put it back. `POST /v1/journal/entries/:id/uncount` undoes one or all. Undoing the entry, or the chat message it came from, takes the counts back too.
- Counts happen only when the app says it can show them (`x-lifeos-features: counts`). An entry read later by the hourly job remembers that it may count.
- Books aren't counted from entries that came from Chat: Magnus may have moved the book on while answering.

## Your week

- `weekToWrite` says which week can be written: this one once Sunday is closed, or last week from Monday 4 am. It catches up until Wednesday. Before, the note ran at 6 pm on Sunday, before anything was written.
- Everything on the page is gathered by code when it opens (`book` in `server/src/domain/weekBook.ts`). Claude (the stronger model, once a week) adds a short note, picks lines and says whether there was a trip.
- A line is shown only if it is word for word in what was written, and never from a day with a low mood. Until the week is written, code picks one line a day.
- Kept in `app_meta` under `journal_week:<sunday>`. In the export, and gone with "delete my journal".
- In the Journal it is one quiet row under today (30 Dec: the card with words and photos "is popping too much"). All weeks and trips are in `/weeks`, under Previous days.
- Your lines are at normal reading size. Everything under What moved opens: a goal's steps its goal, a to-do or book its page, a plain routine a sheet with the days it was done.

## Trips

- A trip is a name and its days. Magnus makes one when the week's writing says they were away two days or more, vacation mode makes one, and they can make one for any days.
- A trip that carries on into the next week gets longer. One they changed or removed is never touched by Magnus again.

## In Chat

- Magnus sees the week's moments next to the journal entries; words kept in both show once.
- Something heavy goes straight into the journal with a card and Undo, also when they asked to "note" it. The same words aren't saved a second time as a moment.

Journal words never appear in notifications, widgets or shares.
