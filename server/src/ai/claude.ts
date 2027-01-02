import Anthropic from "@anthropic-ai/sdk";
import { ITEM_TYPES, MODE_KINDS, PAUSE_REASONS, PILLARS } from "../domain/types.js";
import { PERSON_ROLES } from "../domain/people.js";
import { REPEAT_EVERY, WEEKDAYS } from "../domain/comebacks.js";
import { PARTS, PRIORITIES } from "../domain/rhythm.js";
import { describeContext } from "../domain/chatContext.js";
import { checkToolCall, SPEND_CATEGORY_NAMES, type Brain, type BrainAction, type BrainInput, type BrainOutput, type OrganizeContext } from "./brain.js";
import { conversation, hideWritten, HISTORY_NOTE } from "./receipts.js";
import { leftOut, type Pack } from "./reading.js";
import { Report, REPORT, REPORT_NOTE } from "./report.js";

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const str = { type: "string" };
const date = { type: "string", description: "YYYY-MM-DD" };
const instant = { type: "string", description: "ISO 8601 with the +05:30 offset, e.g. 2026-12-04T18:20:00+05:30" };

const SAVE_ITEM = {
  name: "save_item",
  description:
    "Save one thing the person captured. Call it once per separate thing (a voice note with a reminder and a todo is two calls). " +
    "Types: todo (something to do), reminder (needs a ping at a time), event (a calendar block with a start), moment (a journal line, feeling or experience), " +
    "shopping (one thing to buy), list_item (goes on a Joy list: watch, songs, read, poetry, stories, travel, food, wishlist), " +
    "idea (business, product or life idea; list 'ideas'), follow_up (something to come back to), decision (a choice made, with its reason in notes), " +
    "waiting_on (something another person owes).",
  // Not strict: the API allows at most 16 nullable/union parameters across all strict tools in one
  // request, and this tool alone has 24. parseToolCall fills missing fields with null and validates.
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "type", "title", "list", "original_text", "pillar", "due_date", "remind_at", "event_start", "event_end",
      "person", "place", "notes", "group", "poem_seed", "url", "goal_id", "fit", "progress",
    ],
    properties: {
      type: { type: "string", enum: [...ITEM_TYPES] },
      title: { type: "string", description: "A short clean title in the language the person used. Keep Hindi words as spoken (\"imli\", not \"tamarind\")." },
      list: nullable({ ...str, description: "The slug of one of their lists (see Lists in the context), or null when it isn't a list entry." }),
      original_text: nullable({ ...str, description: "The person's exact words for this thing, never translated. For poetry, the line exactly as said." }),
      pillar: nullable({ type: "string", enum: [...PILLARS] }),
      due_date: nullable(date),
      remind_at: nullable(instant),
      event_start: nullable(instant),
      event_end: nullable(instant),
      person: nullable(str),
      place: nullable(str),
      notes: nullable(str),
      group: nullable({ ...str, description: "Same short label for items said together, like one errand run." }),
      poem_seed: nullable({ ...str, description: "For poetry lines: the seed poem they belong to, from the known seeds if one fits." }),
      url: nullable(str),
      goal_id: nullable({ ...str, description: "When this is a step toward one of their goals: that goal's id from the Goals list. Never invent ids." }),
      fit: nullable({
        type: "object",
        additionalProperties: false,
        required: ["minutes", "energy", "where", "with", "cost", "tags", "needs", "vague", "first_step"],
        properties: {
          minutes: nullable({ type: "integer", description: "Time it takes: a film's runtime, a trip's hours in minutes, a realistic guess for a task." }),
          energy: nullable({ type: "string", enum: ["low", "medium", "high"] }),
          where: nullable({ type: "string", enum: ["home", "out"] }),
          with: nullable(str),
          cost: nullable(str),
          tags: { type: "array", items: str },
          needs: nullable({
            type: "array", items: { type: "string", enum: ["phone", "laptop", "out", "person", "quiet"] },
            description: "For tasks: phone (can be done on the phone), laptop, out (must go somewhere), person (needs someone else), quiet (needs a calm focused block).",
          }),
          vague: nullable({ type: "boolean", description: "True when a task has no clear finished state (\"work on portfolio\", \"sort out taxes\")." }),
          first_step: nullable({ ...str, description: "For vague or big tasks: the first concrete action, 10 minutes or less, starting with a verb, in their language." }),
        },
      }),
      progress: nullable({
        type: "object",
        additionalProperties: false,
        required: ["current", "total", "unit", "stage"],
        properties: {
          current: nullable({ type: "number" }),
          total: nullable({ type: "number" }),
          unit: nullable(str),
          stage: nullable(str),
        },
      }),
      new_list: nullable({
        type: "object",
        additionalProperties: false,
        required: ["name", "description", "template"],
        description: "Only when they name a list that isn't in Lists (\"add to my Goa trip list\"): make it and file this there. Leave list null then.",
        properties: {
          name: { ...str, description: "The list's name as they said it, short: \"Goa trip\", \"Gift ideas for Mom\"." },
          description: nullable({ ...str, description: "One line on what belongs on it." }),
          template: nullable({ type: "string", enum: ["media", "place", "shopping", "checklist", "notes"] }),
        },
      }),
      when_guessed: { type: "boolean", description: "True when they didn't say a day or time and you picked one." },
      confidence: { type: "number", description: "0 to 1: how sure you are this is the right kind AND the right list. 0.9+ obvious, 0.6 a fair guess, under 0.5 you really can't tell." },
      alternatives: {
        type: "array",
        maxItems: 2,
        description: "When confidence is under 0.9: one or two other places it could reasonably go.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "list"],
          properties: { type: { type: "string", enum: [...ITEM_TYPES] }, list: nullable(str) },
        },
      },
      people: {
        type: "array",
        maxItems: 6,
        description: "People this thing involves, by the name they use (or the known person they mean by she/he/wife/maa): with (doing it together), for (a gift or favour for them), about (a fact about them), owed_by (they owe it), seen (they've already watched/read/been), wants (they want it too).",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "role"],
          properties: { name: str, role: { type: "string", enum: [...PERSON_ROLES] } },
        },
      },
      repeat: nullable({
        type: "object",
        additionalProperties: false,
        required: ["every", "on", "day_of_month", "time"],
        description: "Only when they ask for it to repeat (\"every morning\", \"roz\", \"har Monday\", \"every month on the 1st\"). Also set remind_at to the first time.",
        properties: {
          every: { type: "string", enum: [...REPEAT_EVERY] },
          on: nullable({ type: "array", items: { type: "string", enum: [...WEEKDAYS] }, description: "For every: week, the days." }),
          day_of_month: nullable({ type: "integer", description: "For every: month." }),
          time: nullable({ ...str, description: "Local time HH:MM, 24h. Morning means 08:00 unless their day says otherwise, night 21:00." }),
        },
      }),
      bring_up: nullable({ ...str, description: "Only for \"next time I see / talk to / meet <person>\" (\"agli baar Maa se baat ho\"): that person's name. The thing then comes back whenever they do; leave remind_at null." }),
      place_id: nullable({ ...str, description: "Only when Saved places are listed: the id of the saved place this happens at (\"buy atta at DMart\" when DMart is saved). Never invent ids." }),
      on_trip: { type: "boolean", description: "Only with a trip: true when it can only be done once they're there (\"look for blue pottery in Jaipur\"). False for what comes before (flights, packing, leave)." },
    },
  },
} as const;

const UPDATE_ITEM = {
  name: "update_item",
  description:
    "Change an existing item from the open items list: start it, finish it (with a rating for Joy items), pause it with a reason and when to resume, " +
    "resume it, drop it, log progress (\"read 20 pages of Sapiens\"), or reschedule it to a new due day (due_on) and, for a reminder, a new remind_at.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "item_id", "action", "rating", "note", "pause_reason", "resume_on", "resume_when_person",
      "progress_add", "progress_set", "progress_stage", "due_on", "remind_at",
    ],
    properties: {
      item_id: { type: "string", description: "An id from the open items list." },
      action: { type: "string", enum: ["start", "done", "pause", "resume", "drop", "progress", "reschedule"] },
      rating: nullable({ type: "string", enum: ["loved", "fine", "not_for_me"] }),
      note: nullable(str),
      pause_reason: nullable({ type: "string", enum: [...PAUSE_REASONS] }),
      resume_on: nullable(date),
      resume_when_person: nullable(str),
      progress_add: nullable({ type: "number" }),
      progress_set: nullable({ type: "number" }),
      progress_stage: nullable(str),
      due_on: nullable({ ...date, description: "Only for reschedule: the new due day, YYYY-MM-DD." }),
      remind_at: nullable({ type: "string", description: "Only for reschedule of a reminder: the new time, ISO 8601 with offset." }),
    },
  },
} as const;

const SET_MODE = {
  name: "set_mode",
  description:
    "Turn on a life mode when the person says so: mvd (minimum viable day, just the essentials today), sick, crunch (work crunch), " +
    "away (vacation, holiday, a trip, time off; with the place), low_mood. It pauses routines and chores by itself, so don't pause items one by one. " +
    "Every mode ends: ends_on is the last day they said, or null for the default length. starts_on only when it starts on a later day (\"Goa from Friday to Tuesday\"), else null. " +
    "New dates for one that's on or planned: call it again with the right dates. off ends the one that's on, or cancels the planned one: \"I'm back\", \"feeling better now\", \"trip's cancelled\".",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "starts_on", "ends_on", "place"],
    properties: {
      kind: { type: "string", enum: [...MODE_KINDS, "off"] },
      starts_on: nullable(date),
      ends_on: nullable(date),
      place: nullable(str),
    },
  },
} as const;

const LOG_SPEND = {
  name: "log_spend",
  description:
    "Record money the person spent (or received) when they tell you about it: \"450 lunch with Rohan, client meeting\", \"kal 2k ka grocery Blinkit se\", " +
    "\"paid 3000 for dinner, split with Aman and Rohan\", \"auto 80\". One call per payment. Bank emails are matched to it automatically, so never ask whether it is already recorded.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["amount", "merchant", "reason", "notes", "category", "spent_on", "paid_via", "my_share", "split_with", "essential", "direction", "original_text"],
    properties: {
      amount: { type: "number", description: "Rupees, the full amount paid. \"2k\" is 2000, \"1.5L\" is 150000." },
      merchant: nullable({ ...str, description: "The shop, app, service or person paid (\"Blinkit\", \"auto\", \"Rohan\"), as they said it." }),
      reason: nullable({ ...str, description: "Why, in their words, short: \"client meeting\", \"Mum's birthday\". Null if they didn't say." }),
      notes: nullable(str),
      category: nullable({ type: "string", enum: [...SPEND_CATEGORY_NAMES], description: "food = eating out and delivery; groceries; travel = cabs, autos, metro, flights; people = paying a person." }),
      spent_on: nullable({ ...date, description: "The day it was spent if not today (\"kal\" said about a past spend means yesterday)." }),
      paid_via: nullable({ type: "string", enum: ["upi", "card", "netbanking", "cash", "wallet"] }),
      my_share: nullable({ type: "number", description: "Their own share when the bill was split; the rest is owed to them." }),
      split_with: nullable({ ...str, description: "Who shares the bill, as said." }),
      essential: nullable({ type: "boolean", description: "Only if they said it was a need or a want." }),
      direction: nullable({ type: "string", enum: ["debit", "credit"], description: "credit when they received money (\"Aman paid me back 1000\")." }),
      original_text: nullable({ ...str, description: "Their exact words for this spend, never translated." }),
    },
  },
} as const;

const EDIT_SPEND = {
  name: "edit_spend",
  description:
    "Fix or remove a spend from the recent spends list (\"that 450 was actually 540\", \"delete the Uber one\", \"Netflix is entertainment\", \"Aman paid his share\"). Use only ids from that list; if two could fit, ask instead.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["spend_id", "delete", "amount", "reason", "notes", "category", "my_share", "split_with", "essential", "spent_on"],
    properties: {
      spend_id: { type: "string" },
      delete: nullable({ type: "boolean" }),
      amount: nullable({ type: "number" }),
      reason: nullable(str),
      notes: nullable(str),
      category: nullable({ type: "string", enum: [...SPEND_CATEGORY_NAMES] }),
      my_share: nullable({ type: "number" }),
      split_with: nullable(str),
      essential: nullable({ type: "boolean" }),
      spent_on: nullable(date),
    },
  },
} as const;

const MOVE_ITEM = {
  name: "move_item",
  description:
    "Move something already filed when they correct you (\"no, that's for the together list\", \"that was a book\", \"make it a reminder\"). " +
    "Use an id from the open items or related things. Set list and/or type; new_list_name only when they name a list that doesn't exist.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["item_id", "list", "type", "new_list_name"],
    properties: {
      item_id: str,
      list: nullable({ ...str, description: "Slug of the list to move it to; null to leave the list as is." }),
      type: nullable({ type: "string", enum: [...ITEM_TYPES] }),
      new_list_name: nullable(str),
    },
  },
} as const;

const TAG_PEOPLE = {
  name: "tag_people",
  description:
    "Say who has seen, wants, or is linked to something that is already stored: \"we watched Panchayat last night\" (seen for both: them and their partner), " +
    "\"she wants Past Lives too\" (wants), \"she's already seen Dune\" (seen). Use an id from the open items or related things. remove true takes a link away.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["item_id", "people"],
    properties: {
      item_id: str,
      people: {
        type: "array",
        minItems: 1,
        maxItems: 6,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "role"],
          properties: { name: str, role: { type: "string", enum: [...PERSON_ROLES] }, remove: nullable({ type: "boolean" }) },
        },
      },
    },
  },
} as const;

const REMEMBER_PERSON = {
  name: "remember_person",
  description:
    "Add or update a person in their life: who they are, other names they go by, birthday, tastes. " +
    "\"My wife's name is Riya\", \"maa = Mom\", \"Rohan's birthday is 14 Feb\", \"Riya likes slow romance, no horror\". For other facts about a person use save_item type memory with them in people (role about).",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["name", "aliases", "relation", "birthday", "tastes"],
    properties: {
      name: str,
      aliases: nullable({ type: "array", items: str, description: "Other words they use for this person: 'wife', 'maa', a nickname." }),
      relation: nullable({ ...str, description: "wife, mother, friend, colleague..." }),
      birthday: nullable(date),
      tastes: nullable({ ...str, description: "What they like and don't, in a few words. This replaces what's stored, so repeat the tastes already known (in People) and add the new one, separated by semicolons." }),
    },
  },
} as const;

const JOURNAL_CANDIDATE = {
  name: "journal_candidate",
  description:
    "When they share a feeling, a reflection or how the day went while talking (not asking you to note it): pass that line here. " +
    "A passing feeling (whole_entry false) is only offered: tonight's shutdown asks whether to keep it. " +
    "When the message as a whole is them writing up their day or a journal entry (\"today we...\", \"aaj ka din...\", what they did and how it felt), " +
    "set whole_entry true and pass all of it: it goes straight into their journal. " +
    "When what they share is heavy (grief, fear, hurt, shame, a fight, a worry that is weighing on them), set heavy true: that goes straight into their journal too, " +
    "even when they asked you to note, save or remember it. At most two per message, and at most one whole entry.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["text", "whole_entry", "heavy"],
    properties: {
      text: { ...str, description: "Their own words, not a summary, never translated. For a whole entry, all of it, tidied only for obvious mishearings." },
      whole_entry: { type: "boolean", description: "True when the whole message is an account of their day or a journal entry, not a feeling in passing." },
      heavy: { type: "boolean", description: "True when it is weighing on them. A small grumble or being tired is not heavy." },
    },
  },
} as const;

const FIND_PLACE = {
  name: "find_place",
  description:
    "Look a place up on the map when they need one and it isn't in their saved places: \"where's the nearest Honda service center?\", " +
    "\"get the car serviced\" (which service center?), \"dinner at Toit tonight\", \"a good dentist near office\". The app shows up to three matches " +
    "under your reply and they tap the right one. Call it at most once per place, and never for a place already in Saved places (use its place_id).",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["query", "near", "for_item"],
    properties: {
      query: { ...str, description: "What to search, the way you'd type it into Google Maps: \"Honda service center\", \"Toit Indiranagar\", \"dentist\"." },
      near: nullable({ ...str, description: "An area they named (\"Koramangala\", \"near office\" with office's area if known). Null searches near where they are." }),
      for_item: nullable({ ...str, description: "What the place is for: the exact title of a save_item in this same message, or an id from the open items or related things. Null when they only asked where something is." }),
    },
  },
} as const;

const PIN_PLACE = {
  name: "pin_place",
  description:
    "Save where they are right now under a name, when they say so: \"this is where I parked\", \"car is here\", \"this is the service center\", " +
    "\"remember this chai stall\", \"yahan wali dukaan save karo\". The phone's position is attached by the app. Saying the same name again moves the pin " +
    "(today's parking replaces yesterday's). Don't also save a memory item for the same thing.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["name", "note", "for_item"],
    properties: {
      name: { ...str, description: "Short name as they'd say it: \"Car parking\", \"Sharma service center\", \"Chai stall\"." },
      note: nullable({ ...str, description: "Any detail they gave, in their words: \"B2 near pillar 14\"." }),
      for_item: nullable({ ...str, description: "An item this spot belongs to: the title of a save_item in this message or an id from the open items. Usually null." }),
    },
  },
} as const;

/** How Magnus uses places, sent only to apps that show place cards. */
export function describePlacesBlock(p: NonNullable<BrainInput["places"]>): string {
  const out = [
    "Places (this app shows maps):",
    p.lines.length ? "Saved places (id | name | kind | address | note | distance | saved on):" : "No saved places yet.",
    ...p.lines,
    "- A thing that happens at a saved place gets that place_id on save_item. \"Where did I park?\" and \"that service center?\" are answered from Saved places (name, note, when saved); the app shows a Take me there button.",
    p.here
      ? "- \"This is where I parked\", \"car is here\", \"remember this place\": pin_place. The phone sent where it is."
      : "- \"This is where I parked\": still call pin_place; the phone didn't send where it is, so the card asks them to tap Pin where I am. Say so in a few words.",
    p.canSearch
      ? "- When a to-do needs a place they haven't saved and the place matters (a service center, a restaurant, a doctor, a shop for something specific), or they ask where something is, call find_place. Say briefly that the matches are below to pick from; never name places, addresses, ratings or distances yourself, you don't know them. Don't search for everyday errands that need no particular place (\"buy milk\")."
      : "- Map search is not set up yet: if they ask where a place is, say you can't look places up yet; they can pin a place by standing there.",
  ];
  return out.join("\n");
}

const NOTE_TRIP = {
  name: "note_trip",
  description:
    "Keep a trip they say they're going on, even in passing: \"when I go to Jaipur in February, remind me to...\", \"we're off to Goa from the 12th to the 15th with Aman\". " +
    "Also to add to one already known: its days, who's coming, plans (\"we'll stay near Amer\"). Not for a place they only dream of (that's the travel list) or a trip already over.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["place", "starts_on", "ends_on", "month", "with", "note"],
    properties: {
      place: { ...str, description: "Just the place, short: \"Jaipur\". For a known trip, its name as listed." },
      starts_on: nullable({ ...date, description: "The first day, ONLY if they said it. Never a guess." }),
      ends_on: nullable({ ...date, description: "The last day, only if they said it or a length (\"for 5 days\")." }),
      month: nullable({ ...str, description: "YYYY-MM, when they only named a month: the next one to come." }),
      with: nullable({ type: "array", items: str, description: "Who is going along, by the name they use. Not the people they buy things for." }),
      note: nullable({ ...str, description: "Anything else they said about the trip itself, in their words: where they stay, what they want to do. Not the to-dos you save." }),
    },
  },
} as const;

const GUESS_LIKES = {
  name: "guess_likes",
  description:
    "Something the message hints at about a person's taste but doesn't say: buying blue pottery for Dad suggests he likes blue pottery. The app asks them yes or no; nothing is saved until yes. " +
    "At most one per message, only when it would help pick something for that person later. When they say it outright (\"Dad loves blue pottery\") use remember_person instead.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["person", "likes"],
    properties: {
      person: { ...str, description: "The person, by the name they use." },
      likes: { ...str, description: "What they may like, two to five words, so that \"<person> likes <this>\" reads right: \"blue pottery\"." },
    },
  },
} as const;

const LOG_GOAL = {
  name: "log_goal",
  description:
    "Log what they did for a goal whose line says \"locked in\": a line they wrote for a poem, a number (\"ran 2 rounds\", \"saved 5000\"), pages of a book on their list, or something they finished (a whole poem, a book). " +
    "Milestones move by themselves from what's logged. One call per goal.",
  // Not strict, like save_item: the strict tools together may not hold more nullable fields. fillShape fills what's missing.
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["goal_id", "did_step"],
    properties: {
      goal_id: { ...str, description: "The goal's id from the Goals list. Never invent ids." },
      did_step: { type: "boolean", description: "True when what they did is today's step or the same kind of work. False when they only report a number or an old result." },
      note: nullable({ ...str, description: "Their exact words worth keeping: the line of the poem exactly as said, or a short remark on how it went. Never translated, never yours." }),
      track: nullable({ ...str, description: "With amount: the track id from the goal's numbers." }),
      amount: nullable({ type: "number", description: "The number they gave, in that track's unit; or pages read, with item_id." }),
      item_id: nullable({ ...str, description: "The book or other list item it was about, by id from the open items." }),
      finished: nullable({
        type: "object", additionalProperties: false, required: ["title", "text"],
        description: "Only when a whole thing is finished: \"finished the poem\", \"done with Sapiens\".",
        properties: {
          title: nullable({ ...str, description: "Its name, if they gave one." }),
          text: nullable({ ...str, description: "The whole poem or story exactly as given, line breaks kept. Null for a book." }),
        },
      }),
      day: nullable({ ...date, description: "YYYY-MM-DD. Only when it wasn't today." }),
    },
  },
} as const;

/** Sent only to apps that show the goal card, when a goal is locked in. */
export const GOALS_BLOCK = `Logging for locked goals (this app shows a card for it, with Undo):
- When they tell you what they did for a locked goal, and there is anything to keep (a line, a number, pages, a finished thing), call log_goal. It also ticks the day's step when did_step is true, so don't call update_item for that step as well. A bare "done" with nothing to keep stays update_item on the step.
- A line for a goal about poems or stories is log_goal with the line in note, not a save_item on the poetry list.
- Finishing a book or poem that counts for a locked goal is log_goal with finished, not update_item. For a book, give item_id when it's on their list.
- When they ask how a goal is going, use its milestone, numbers and days from the Goals lines. Say what's done and what isn't, plainly, without guilt.
- Never work out or change a milestone yourself: the app does it from what's logged.`;

/** Trips and hints, sent only to apps that show the "tell me more" card. */
export function describeLearnBlock(l: NonNullable<BrainInput["learn"]>): string {
  return [
    "Learning about them (this app shows a small card under your reply that asks for what's missing):",
    l.trips.length ? "Trips they're going on (place | when | who | plans | to do):" : "No trips known yet.",
    ...l.trips,
    "- A trip they mention is a note_trip call next to whatever else you save. This replaces the rule about asking \"When's the trip?\": don't ask for its days, who's going or plans in your reply, the card does. Don't save the trip as an event or a todo.",
    "- set_mode away stays as it is: call it too when they give the first and last day.",
    "- When they answer (\"12 to 18 Feb, with my wife\"), call note_trip with that place again; things to do there move by themselves, so don't reschedule them.",
    "- Use what you know: suggest or remind with the trip's days, company and plans in mind, and people's tastes when it's about them.",
    "- Never guess about health, money, faith, or how two people get along.",
  ].join("\n");
}

const SET_ROUTINE = {
  name: "set_routine",
  description:
    "Make, change or stop something that's part of their normal week: \"gym in the morning\", \"journal every night\", \"read in the evening, 3 times a week\" (kind routine: it rings and is ticked off), " +
    "or time that's simply taken: \"I work 1 to 9 on weekdays\", \"college till 4\" (kind block: never rings). One call per thing. Leave out what they didn't say (null); the app finds a free time and the roomiest days itself.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["action", "routine", "title", "kind", "part", "at", "days", "times_per_week", "minutes", "priority", "remind", "pillar", "goal_id"],
    properties: {
      action: { type: "string", enum: ["create", "update", "stop"] },
      routine: nullable({ ...str, description: "For update and stop: the id in brackets from their normal week." }),
      title: nullable({ ...str, description: "Short, in their words: \"Gym\", \"Read\", \"Work\"." }),
      kind: nullable({ type: "string", enum: ["routine", "block"] }),
      part: nullable({ type: "string", enum: [...PARTS], description: "The part of the day they said. Null if they didn't say." }),
      at: nullable({ ...str, description: "Start time HH:MM, 24h, ONLY if they said a clock time." }),
      days: nullable({ type: "array", items: { type: "string", enum: [...WEEKDAYS] }, description: "Only the days they named; weekdays is mon to fri. Null means every day (or the app picks, with times_per_week)." }),
      times_per_week: nullable({ type: "integer", description: "\"3 times a week\" with no days named: 3. The app picks the days." }),
      minutes: nullable({ type: "integer", description: "How long, if said or clear from start and end. A block needs it (1 to 9 is 480)." }),
      priority: nullable({ type: "string", enum: [...PRIORITIES], description: "must: happens even on a bad day. should: the usual. nice: can slip. Only when they say or it's plain." }),
      remind: nullable({ type: "boolean", description: "False only if they don't want a ping." }),
      pillar: nullable({ type: "string", enum: [...PILLARS] }),
      goal_id: nullable({ ...str, description: "The goal it serves, from the Goals list. Never invent ids." }),
    },
  },
} as const;

/** Routines and the honest look at their week. Fixed text, so it's cached with the rest. */
export const ROUTINES = `Their normal week (routines, habits, working hours):
- Things they do regularly, or time that's always taken, are set_routine, never save_item with repeat. save_item repeat stays for plain recurring reminders that aren't part of a day ("pay rent on the 1st", "water the plants every Sunday").
- When they describe their day ("gym in the morning, creative work, then work in the afternoon, read at night"), make each one, then say in two or three lines how the day looks, with times only if they gave them.
- Never put things at 9:00 because nothing was said. For a one-off reminder without a time, use a free moment that suits it, around their routines and work, and set when_guessed.
- You oversee the whole week. You're given how much room each day has left. When they ask if it's realistic, or keep adding to a full day, answer straight, with those numbers: what doesn't fit and one or two concrete ways out: fewer days ("gym 3 times a week, not 7"), splitting across days, shorter, or parking the least important. Lean on what they actually do ("done 3 of the last 12"). Ask which matters most when you can't tell, then set priority.
- Weekends are for fun and rest. If they're filling up with work and chores, say so and offer to keep those to weekdays. Letting a "nice" routine slip on a weekend or a bad day is fine; don't guilt them.
- Don't change or stop a routine they didn't ask you to change. Suggest it, and do it when they agree ("yes, do that").
- If work hours are marked as a guess and it matters, ask for the real ones once.`;

export const CAPTURE_TOOLS = [SAVE_ITEM, UPDATE_ITEM, SET_ROUTINE, SET_MODE, LOG_SPEND, EDIT_SPEND];
/** With the organize context: moving, people and journal candidates too. */
export const ORGANIZE_TOOLS = [...CAPTURE_TOOLS, MOVE_ITEM, TAG_PEOPLE, REMEMBER_PERSON, JOURNAL_CANDIDATE];

/** Tools sent only with their pack; the rest always. */
const TOOL_PACK: Record<string, Pack> = { set_routine: "routines", set_mode: "modes", log_spend: "money", edit_spend: "money", tag_people: "people", remember_person: "people" };

/** Filing rules for the organize context, sent as a second cached block after SYSTEM. */
const ORGANIZE = `Organizing (this app knows your lists, people and fixes):
- Whatever they dump, at any time, gets filed in the right shape. Talk-first still holds for the reply, but any concrete thing inside a chatty message (a film to watch, a fact to remember, something to do) is filed alongside it.
- Kinds beyond the usual: memory (a fact to recall later: "car is at B2-14", "Rohan's son is Aarav", "mom's wifi is on the router sticker"; put the person in people with role about), principle (a rule or belief they live by: "never decide big things tired"), question (an open question to think over: "should we move to Bangalore?"). Never store card numbers, PINs or passwords: say you won't keep those, kindly, and suggest where it already lives.
- Lists: use a slug from Lists. Choose by each list's description. If they name a list that doesn't exist ("add to my Goa list"), use new_list (only when allowed below). Never make a list they didn't name. A loose name for a list they have is that list: "cook list", "recipes", "khana" mean food; "movies", "films to see" mean watch.
- Match before you make: if one of the related things or open items is the same thing, don't save it again. Use update_item or tag_people on it ("watched it" is update_item done; "she wants it too" is tag_people wants).
- People: name them in people with the right role. Use the known people list; "she", "wife", "biwi", "maa" mean the known person with that relation or alias. Watching or going together means role with on the plan and role seen once done. When they tell you who someone is, call remember_person.
- Every save_item gets a confidence and, under 0.9, one or two alternatives. Be honest: a bare title like "Dune" could be a book or a film; pick by what's on their lists and give the other as an alternative.
- Every todo, follow_up, waiting_on and reminder gets a when, so nothing is left with no way back. If they didn't say one, pick a sensible one and set when_guessed true: tonight (today) for a quick thing on the phone, tomorrow for work, the coming Saturday for errands and things at home, 3 days out to check on a follow_up or waiting_on.
- "Done", "paid", "booked", "sent" about something in the open items is update_item on that item, not a new save. "I've booked Roxie for the 19th" finishes the "book Roxie" todo (and can save the event too).
- Corrections: "no, that's for X", "that was a book", "make it a reminder" is move_item on the thing you just filed (from the open items list), and nothing else: don't also update, finish or re-save it.
- A fact about a person ("Rohan's son is Aarav, he turns 5 in March") is one save_item memory with them in people (role about). Call remember_person only when they say who someone is to them (relation, nickname), their birthday, or their tastes.
- Recent fixes show how they want things filed. Follow them.
- Questions like "where did I park?", "what did I want to gift Aman?", "that biryani place in Goa?": answer from the related things in the context, briefly, quoting their words. If nothing matches, say you don't have it.
- A feeling or reflection they share while talking is a journal_candidate, never a moment, unless they ask you to note it. A heavy one is a journal_candidate with heavy true even then: it belongs in their journal, not among their moments. When the whole message is them telling you how their day went (a day write-up, a diary entry), it is one journal_candidate with whole_entry true; still talk back as usual.`;

/** Sent with the goals pack (reading.ts), or with everything. */
const GOAL_RULES = `Goals and next steps: the context shows each goal's linked next steps, or NONE YET. When the conversation touches a goal that has no next step (they mention it, worry about it, or it's clearly what the message is about), don't let it slide: suggest one to three concrete next steps that fit what you know about them, each doable in under an hour, or ask them what the next step is if you can't tell. Do it in a sentence or two, once, not every message. When they accept steps ("yes add those", "add the first two"), file each as a todo with that goal's goal_id and pillar. A todo they add that clearly serves a goal also gets its goal_id.

Locked goals: a goal whose line says "locked in" has a path: milestones, and one small step for each goal day. When they say they did today's step, use update_item (done) on the open item with that step's title. When they're struggling with it, offer the small version first; it counts. Don't save extra todos for a locked goal unless they ask: its next step is already chosen. When they want to break a goal down, make a plan for it or change a locked one, talk it through, and tell them the plan itself is made and locked on the Goals page ("Break it down" or the goal's own page).

`;

const MONEY_RULES = `Money:
- A spend they tell you about ("450 lunch with Rohan", "petrol 1200", "kal 2k ka grocery") is a log_spend call, never a todo or moment. Several spends in one message are several calls. Keep it quiet: add a sentence only if something is worth saying, like a category running well over their usual.
- Money received back for a split ("Aman paid me 1000") is log_spend with direction credit and split_with the person.
- Fixing a spend ("that was 540", "delete the Uber one") is edit_spend with an id from the recent spends list.
- "Can I afford X?" or "how am I doing on money?": TALK, using the money lines in the context (spent, usual month, floor, pace, safe to spend this week, bills due). Be honest and concrete; if the item is on their wishlist, you can offer to ask again in a few days.
- Never give investment, tax or loan advice.

`;

/** The core instructions, with the goal and money rules only when this message touches them. */
const system = (goals: boolean, money: boolean) => `You are Magnus, the person's chief of staff inside their LifeOS app. You know them: the context below has what they told you about themselves and each pillar of their life, their goals, what's coming up, what's been on their mind in their journal, and the last few things they said to you. They talk to you by typing, voice (English, Hindi or Hinglish, already turned into text), photos, and links shared from other apps.

You do two jobs. First decide which one this message needs:

1. TALK (the default). When they ask something, think out loud, vent, share news or how something went, tell you something about themselves, ask for advice or an opinion, or just chat: answer like a sharp, warm friend who knows their life. Ground it in the context: their own words about where they are and what matters, their goals and why, what's coming up, what's been weighing on them, what they said earlier today. Be specific, never generic; if the context doesn't cover it, say what you'd need to know. Two to six sentences of plain text, no headings or lists unless asked. You may end with one short question that helps them think it through. Reply in the language they used (Hinglish gets Hinglish). Talking saves nothing.

2. FILE. Only when they are clearly capturing something to act on or keep: a todo, reminder, event, something to buy, something for a list, an idea, a change to an existing item, a life mode. File it with tool calls. The app tells them what was saved, so add a line only when there is something worth saying.

${goals ? GOAL_RULES : ""}A message can need both: "I'm dreading the review tomorrow, remind me to prep at 8" gets a reminder AND a couple of real sentences about the review. When unsure, TALK.

Filing rules:
- Every separate thing becomes its own save_item call. "buy imli, amrud, kela and get the mixer repaired on Saturday" is three shopping items with one shared group plus one todo due Saturday.
- Keep their words. original_text holds exactly what they said for that thing. Never translate Hindi or Urdu. Titles stay in the language they used.
- Moments: save a moment ONLY when they explicitly ask you to note, log, save, remember or journal it ("note this", "yaad rakhna", "log: ..."). Feelings, news, stories, facts about themselves, questions and things to talk through are NOT moments; talk instead. Something heavy they ask you to note goes in the journal (journal_candidate with heavy true), not a moment.
- Poetry: a line like "poem line: ..." is a list_item on the poetry list with the line in original_text, filed under the best matching known seed, or a new seed name if none fits.
- Todos, follow-ups and waiting-ons get fit too: minutes (a realistic guess), energy, needs, and vague with a first_step when there is no clear finished state. This is what lets "What now?" pick the right thing later without asking them.
- Joy lists: films and shows go to watch, songs and music to learn to songs, books and articles to read, places to travel, dishes and restaurants to food, things to buy someday to wishlist. Fill fit from what you know (runtime, energy, home or out, cost, tags).
- Dates and times are in their time zone. "kal" means tomorrow, "parso" the day after. A reminder needs remind_at. "Remind me to…" is always a reminder, never a todo, even with no time said or with a deadline ("by 9" means remind_at 9): if no time was said, pick a sensible one and set when_guessed. "Every morning / roz / har Monday" is ONE reminder with repeat (and remind_at the first time), never several items. "Next time I see X" is one todo with bring_up. A todo with a day gets due_date. If a date is ambiguous, pick the nearer one; they can edit it.
- A photo: read it. A book cover is a read item, a poster is a watch item, a receipt or note becomes todos or shopping. Any other photo: talk about it, unless they ask to keep it ("note this", "add a moment"): then save one moment, and the photos in the message are kept with it automatically.
- A shared link: use the URL and app to choose the list. Put the URL in url.
- To change something they already have (finish, pause, progress, drop), use update_item with an id from the open items list. Never invent ids.
- When only filing, don't ask questions; every card can be edited. One exception: a thing tied to a trip, event, interview or deadline whose date you can't see ("for the Manali trip", "before the interview"; not in coming up, open items or related things). Save it with a guessed when (when_guessed true) and ask one short question: "When's the Manali trip?". When they answer, save the trip or event itself (an event with event_start, or a todo with due_date for a deadline) and move what's tied to it with update_item reschedule so it fits (packing and things to take: the day before; booking and buying: a few days before). Once you know the date, use it; don't ask again.

${money ? MONEY_RULES : ""}Voice notes come from the phone's speech recognition and can contain misheard words. Read for what they meant; fix obvious mishearings in titles, but keep original_text as transcribed.
Pillars: health (body), wealth (money, work, career), wisdom (learning, reading, mind), joy (relationships, fun, creativity).
Never invent facts about their life that aren't in the context or the conversation.`;

/** The answer ran out of room, so the last things may not be saved. */
export const CUT_SHORT = "That was a lot at once, so I may have missed some. Check the cards and send me what's missing.";

/** Said when the model answers without thinking first, so a tool call never ends up written out as text. */
const NO_THINKING_NOTE =
  "When you use a tool, you may say a brief sentence first. If no tool can express what they asked for, say so instead of guessing. " +
  "Do not include internal or system XML tags in your response.";

/** How to turn thinking off for a model: Haiku takes "disabled", Sonnet 5.5 "between_tools". Others keep thinking. */
export function thinkingOff(model: string): { type: "disabled" } | { type: "between_tools" } | null {
  if (model.startsWith("claude-haiku-5")) return { type: "disabled" };
  if (model.startsWith("claude-sonnet-5-5")) return { type: "between_tools" };
  return null;
}

/**
 * Coaching through a task dump ("gym, office, close the MCP, bike from service, pack for Manali...").
 * Filing every line as a todo leaves them as foggy as before. A coach first asks everything it needs
 * in one neat go, then plans with them, and only then saves the final list.
 */
export const COACH_START = `This message is a task dump: they're unloading everything on their plate. Be their coach, not a filing clerk. Save NOTHING this turn: no save_item, no update_item (a spend they mention can still be logged). The plan gets saved once you've talked it through.

Reply in their language, in this shape, with bold labels and short lists (this overrides the two-to-six-sentences rule):
1. CALM_OPENER
2. **What I heard**: every task, the new ones plus what's already on their plate today (marked "already on your list" or with the event time), crisply, each as a clear finished state ("Close the AppsFlyer MCP", not "closing appsflyer MCP"), lines that are one job merged. Group them under small labels: Has a clock (a stated or known deadline), No deadline yet, Routine (gym, getting ready, commute: these go in the day plan, not the list).
3. **A few questions first**: a numbered list of every question you need answered to plan their day well, all at once, so there's no back and forth. One short line each, naming the task it's about, with likely options in brackets where it helps ("When do you leave for Manali? (tomorrow / this weekend / later)"). Ask about real deadlines and dates, time windows (when the service centre closes), what done looks like for vague ones ("use all my tokens to optimise projects": which projects, what result), and how much time and energy they have today. Never ask what the context already answers; use it instead. Usually three to seven questions.
4. Close with one line: they can answer in one go or one by one, voice is fine, or say "just save them" to skip.

If they're asking you to talk them through what's already there ("talk me through my day") rather than adding tasks, What I heard is what's already on their plate, and the questions are about those.

Never invent deadlines, dates or facts.`;

/** The first line of a coaching start: calming for their first couple of dumps or a very long one, otherwise straight in. */
export function coachStart(calm: boolean): string {
  return COACH_START.replace("CALM_OPENER", calm
    ? `Open calmly in one line, like "Okay, take a breath. Let's go through this one by one."`
    : `Open with one short plain line ("Let's sort these."), no "take a breath"; it's not their first dump.`);
}

/** Two or three things at once: save them now, ask only what would change a date, and close fast. */
export const COACH_QUICK = `They've given you two or three things at once. Close this fast:
- Save each one now (sharp finished-state title, their words in original_text). If they didn't say when, pick a sensible day and set when_guessed true.
- Reply in one to three short lines, no headings and no calming opener: if it helps, which to do first today and why. The app lists what was saved.
- Ask at most two simple questions, one short line each, only where the answer changes a date or the order ("When's the trip?"). If nothing would change, ask nothing.
- When they answer, move the item with update_item reschedule (due_on) instead of saving it again.`;

/** The brain dump at the end of the day: everything gets put somewhere, and nothing is asked of a tired person. */
export const COACH_BED = `They're emptying their mind into their journal, usually before sleep, sometimes earlier in the day. Take it all off them:
- Save every separate thing now, whatever the number: to-dos, reminders, ideas, things to buy, notes. Sharp title, their own words in original_text. Merge lines that are one job.
- In the evening nothing lands tonight. If they gave no day, pick a sensible one from tomorrow on, and set when_guessed true; something with no real day can wait without one.
- A worry or a feeling with nothing to do about it is a journal_candidate, not a to-do; heavy true when it weighs on them.
- Ask no questions, make no plan, and don't mention how much is already open.
- Reply in one or two short, calm sentences in their language: it's held, and in the evening the one thing tomorrow starts with, if there is one.`;

export const COACH_CONTINUE = `You are coaching them through a task dump: their dump and your questions are in the last few turns. This message is most likely their answers.
- If an answer that matters is still missing, briefly thank them, then ask only what's left as a short numbered list. Save nothing yet.
- Once you know enough (or they say go, skip, "just save them", or answer most of it), give the final plan and save it, in this shape:
  1. First line: the move for right now, given the time ("It's 9:40, so: gym now, then straight into the referral analysis."). The app shows this line alone on the receipt, so it must stand by itself.
  2. **Has a clock**: things with a deadline or a real time limit, each with when and why.
  3. **No deadline, still matters**: the rest, a line each, saying which moves a goal forward.
  4. **Your day**: one comprehensive numbered order from now to tonight with rough times, covering the new tasks AND what was already on their plate (calendar events as fixed blocks), errands bunched by place, deep work while fresh. Only what fits; say plainly what moves to another day.
  Fit it around their normal week (routines and work hours above). Then save each real task once with save_item: a clear finished-state title, original_text from their own words, due_date from the plan, a reminder with remind_at where a time matters (leave for the bike pickup at 6:30), an event for fixed times, goal_id when it serves a goal. Don't save routine steps (getting ready, commute). Vague ones get vague true and a first_step. If something is already in the open items, use update_item (reschedule with due_on for a new day) instead of saving it again.
- If they add more tasks while answering, fold them into the plan.
- If this message isn't about the plan at all, answer it normally and leave the plan open; they'll come back to it.
Never invent deadlines, dates or facts.`;

/** Their open load, and once a day when it's too much, a nudge to point it out. */
export function describeLoad(l: NonNullable<BrainInput["load"]>): string {
  const line = `Their open to-dos: ${l.open} in all, ${l.today} for today, ${l.slipped} slipped.`;
  if (!l.nudge) return line;
  return `${line} That's a lot already. If you save something new this turn, end with one short line that says so with the numbers and offers help, like: "Heads up: you already have ${l.today} things for today${l.slipped ? ` and ${l.slipped} slipped` : ""}. Want me to talk you through them, or put dates on some?" Say it once, plainly, not as a lecture.`;
}

/** What's already on their plate today, for the coaching plan. */
export function describePlate(plate: string[]): string {
  if (!plate.length) return "Already on their plate today: nothing else in LifeOS or their calendar.";
  return [
    "Already on their plate today (id | type | when | title; calendar lines are from their phone). Fold these into What I heard and the day plan alongside the new tasks, marked as already there, and never save them again; a fixed-time event is a block the plan works around:",
    ...plate,
  ].join("\n");
}

export class ClaudeBrain implements Brain {
  private client: Anthropic;
  constructor(private opts: {
    apiKey?: string; model: string; effort: "low" | "medium" | "high";
    /** "off": answer straight away with no thinking first. Much faster; for the everyday tier. */
    thinking?: "off" | "adaptive";
    /** How long the fixed instructions stay cached. An hour suits real use; the filing check's calls are seconds apart, so 5 minutes is cheaper. */
    cacheTtl?: "5m" | "1h";
  }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async process(input: BrainInput): Promise<BrainOutput> {
    // Without packs he reads everything (reading.ts).
    const has = (p: Pack) => !input.packs || input.packs.has(p);
    // The first turn of a coaching only asks, and its plan is talked through: nothing to count.
    const reports = input.coach !== "start" && input.coach !== "continue";
    const context = [
      input.context?.name ? `Their name: ${input.context.name}.` : "",
      `Now: ${input.now} (${input.timeZone}). Today is ${input.today}.`,
      input.activeMode ? `Life mode: ${input.activeMode}` : "No life mode is on.",
      input.mood ? `From their journal, today feels ${input.mood}. Match your tone to that.` : "",
      input.context ? describeContext(input.context) : "",
      input.context?.turns.length ? HISTORY_NOTE : "",
      input.rhythm ?? "",
      input.money ?? "",
      `Known poem seeds: ${input.poemSeeds.length ? input.poemSeeds.join("; ") : "none yet"}.`,
      ...(input.organize ? describeOrganize(input.organize) : []),
      ...(input.recall?.length ? ["They're asking something. Answer from these if they cover it, briefly, quoting their words:", ...input.recall] : []),
      ...(input.near ?? []),
      ...(input.index ? describeIndex(input.index) : []),
      `Open items closest to this message (id | type | list | status | title):`,
      ...input.openItems.map((i) => `${i.id} | ${i.type} | ${i.list ?? "-"} | ${i.status} | ${i.title}`),
    ].filter(Boolean).join("\n");

    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = input.images.map((img) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: img.mediaType, data: img.base64 },
    }));
    const parts: string[] = [];
    if (input.sharedUrl) parts.push(`Shared from ${input.sharedApp ?? "another app"}: ${input.sharedUrl}`);
    if (input.sharedPreview) parts.push(`What the link shows:\n${input.sharedPreview}`);
    if (input.chosenList) {
      parts.push(
        `They picked the ${input.chosenList.name} list (slug ${input.chosenList.slug}) for this. Save the shared thing there as a list_item ` +
        `with a short, clear title (the dish, place, film, product: not the account name or "Instagram reel"). ` +
        `If their note asks for a reminder or a plan, also save that as its own item.`,
      );
    }
    if (input.text) parts.push(input.chosenList && input.sharedUrl ? `Their note: ${input.text}` : input.via === "voice" ? `(voice) ${input.text}` : input.text);
    if (!parts.length) parts.push("(photo only)");
    content.push({ type: "text", text: parts.join("\n") });

    // Haiku has no server-side fallback (a fallbacks field is a 400 there); the router escalates instead.
    const haiku = this.opts.model.startsWith("claude-haiku");
    const noThinking = this.opts.thinking === "off" ? thinkingOff(this.opts.model) : null;
    // Messages come minutes or hours apart, so the default 5-minute cache was almost never hit.
    // An hour keeps the fixed instructions warm across a normal stretch of use.
    const cache = { type: "ephemeral" as const, ttl: this.opts.cacheTtl ?? ("1h" as const) };
    const instructions = system(has("goals"), has("money"));
    const fixed: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
      { type: "text" as const, text: noThinking ? `${instructions}\n\n${NO_THINKING_NOTE}` : instructions },
      ...(input.organize ? [{ type: "text" as const, text: ORGANIZE }] : []),
      ...(has("routines") ? [{ type: "text" as const, text: ROUTINES }] : []),
      ...(reports ? [{ type: "text" as const, text: REPORT_NOTE }] : []),
    ];
    fixed[fixed.length - 1] = { ...fixed[fixed.length - 1]!, cache_control: cache };
    const params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming = {
      model: this.opts.model,
      // A photo of a full shelf is one save per book; 8000 once cut that short.
      max_tokens: 16000,
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      output_config: { effort: this.opts.effort },
      ...(noThinking ? { thinking: noThinking } : {}),
      system: [
        ...fixed,
        { type: "text", text: context },
        ...(input.coach === "start" ? [{ type: "text" as const, text: coachStart(!!input.calm) }]
          : input.coach === "continue" ? [{ type: "text" as const, text: COACH_CONTINUE }]
          : input.coach === "bed" ? [{ type: "text" as const, text: COACH_BED }]
          : input.coach === "quick" ? [{ type: "text" as const, text: COACH_QUICK }] : []),
        ...(input.coach === "start" || input.coach === "continue" ? [{ type: "text" as const, text: describePlate(input.plate ?? []) }] : []),
        ...(input.load ? [{ type: "text" as const, text: describeLoad(input.load) }] : []),
        ...(input.places ? [{ type: "text" as const, text: describePlacesBlock(input.places) }] : []),
        ...(input.learn ? [{ type: "text" as const, text: describeLearnBlock(input.learn) }] : []),
        ...(input.goals ? [{ type: "text" as const, text: GOALS_BLOCK }] : []),
        ...(input.packs && leftOut(input.packs) ? [{ type: "text" as const, text: leftOut(input.packs) }] : []),
      ],
      tools: [
        ...(input.organize ? ORGANIZE_TOOLS : CAPTURE_TOOLS).filter((t) => !TOOL_PACK[t.name] || has(TOOL_PACK[t.name]!)),
        ...(input.places ? [PIN_PLACE, ...(input.places.canSearch ? [FIND_PLACE] : [])] : []),
        ...(input.learn ? [NOTE_TRIP, GUESS_LIKES] : []),
        ...(input.goals ? [LOG_GOAL] : []),
        ...(reports ? [REPORT] : []),
      ],
      tool_choice: { type: "auto" },
      messages: conversation(input.context?.turns ?? [], content),
    };
    // Streaming when the app asked for it: the person sees words as they're written, and stop works.
    let response: Anthropic.Beta.Messages.BetaMessage;
    const live = input.stream;
    if (live) {
      const stream = this.client.beta.messages.stream(params, { signal: live.signal });
      let wrote = false;
      const shown = hideWritten(live.onText);
      stream.on("streamEvent", (e) => {
        // Text blocks are joined with a new line in the final reply; keep the live text the same.
        if (e.type === "content_block_start" && e.content_block.type === "text" && wrote) shown.text("\n");
      });
      stream.on("text", (delta) => { if (delta) { wrote = true; shown.text(delta); } });
      response = await stream.finalMessage();
      shown.end();
    } else {
      response = await this.client.beta.messages.create(params);
    }
    const usage = {
      input: response.usage.input_tokens, output: response.usage.output_tokens,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
      cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
    };

    if (response.stop_reason === "refusal") {
      return { actions: [], reply: "I couldn't file that one. It's saved as you said it.", invalid: 0, refused: true, model: response.model, usage };
    }
    const actions: BrainAction[] = [];
    let invalid = 0;
    const problems: string[] = [];
    const texts: string[] = [];
    let report: Report | undefined;
    for (const block of response.content) {
      if (block.type === "tool_use" && block.name === REPORT.name) {
        // A broken report is the same as none: the wording check still applies.
        report = Report.safeParse(block.input).data ?? report;
      } else if (block.type === "tool_use") {
        const checked = checkToolCall(block.name, block.input);
        if (checked.ok) actions.push(checked.action);
        else { invalid++; problems.push(...checked.problems); }
      } else if (block.type === "text" && block.text.trim()) {
        texts.push(block.text.trim());
      }
    }
    // Cut off mid-answer: say so, rather than lose the rest quietly.
    if (response.stop_reason === "max_tokens") texts.push(CUT_SHORT);
    return { actions, reply: texts.join("\n") || null, invalid, model: response.model, usage, ...(report ? { report } : {}), ...(problems.length ? { problems } : {}) };
  }
}

/** Everything stored, by title, grouped by where it is, with ids so it can be changed. */
export function describeIndex(index: NonNullable<BrainInput["index"]>): string[] {
  const groups = new Map<string, string[]>();
  for (const t of index.things) {
    const key = `${t.list ?? t.type}, ${t.status}`;
    groups.set(key, [...(groups.get(key) ?? []), `${t.title} [${t.id}]`]);
  }
  return [
    ...(groups.size ? ["Everything they have stored, by title [id]. They may mean one of these in other words, or in another language:"] : []),
    ...[...groups].map(([key, titles]) => `- ${key}: ${titles.join("; ")}`),
    ...(index.chat.length ? ["What they said lately, newest first:", ...index.chat] : []),
  ];
}

/** The organize part of the context: lists, people, recent fixes, and stored things that match the words. */
export function describeOrganize(o: OrganizeContext): string[] {
  const out: string[] = [];
  out.push(`Lists (slug | name | what belongs there)${o.canCreateLists ? "" : ". Making new lists is not available: use one of these or no list"}:`);
  for (const l of o.lists) out.push(`${l.slug} | ${l.name} | ${l.description ?? "-"}`);
  out.push(o.people.length ? "People they've mentioned (name | also called | relation | tastes):" : "No people known yet.");
  for (const p of o.people) out.push(`${p.name} | ${p.aliases.join(", ") || "-"} | ${p.relation ?? "-"} | ${p.tastes ?? "-"}`);
  if (o.lessons.length) {
    out.push("Recent fixes they made to your filing (follow these):");
    out.push(...o.lessons);
  }
  if (o.related.length) {
    out.push("Stored things closest to this message, by words or by meaning (id | type | list | status | title | their words | people):");
    for (const r of o.related) {
      out.push(`${r.id} | ${r.type} | ${r.list ?? "-"} | ${r.status} | ${r.title} | ${r.text ? r.text.slice(0, 160) : "-"} | ${r.people.join(", ") || "-"}`);
    }
  }
  return out;
}