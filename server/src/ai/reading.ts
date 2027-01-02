import { looksLikeQuestion } from "../domain/ask.js";
import type { BrainInput } from "./brain.js";

/**
 * What Magnus reads for one message. He once read everything every time (about 25,000 tokens by January 2027),
 * most of it about things the message had nothing to do with. Now plain code picks: a short core always, and a
 * pack only when the words touch it. The words decide, so this costs nothing and takes no time. When it picks
 * wrong, Magnus says he needs more (report.ts) and the message goes to Sonnet with everything.
 */
export const PACKS = ["money", "places", "trips", "routines", "goals", "life", "modes", "day", "people"] as const;
export type Pack = (typeof PACKS)[number];

/** What each pack is called when Magnus is told it was left out. */
const SAID: Record<Pack, string> = {
  money: "money and spends", places: "saved places and map search", trips: "trips", routines: "their normal week and routines",
  goals: "goal plans and next steps", life: "journal, moments, health and what they told you about themselves",
  modes: "life modes (sick, away, work crunch)", day: "the phone's calendar and later plans", people: "saving who someone is and who has seen or wants what",
};

const WORDS: Record<Pack, RegExp> = {
  money: /₹|\b(rs|inr|rupees?|paid|pay|spen[dt]s?|cost|costs|price|afford|budget|money|bills?|salary|refund|split|owes?|upi|cash|kharch\w*|paise|paisa|expensive|cheap|emi|rent)\b|\b\d+(\.\d+)?\s?(k|l|lakh)\b/i,
  places: /\b(where|kahan|kidhar|near|nearest|nearby|paas|park|parked|parking|here|yahan|yahaan|address|map|directions?|locat\w+|restaurants?|cafe|clinic|hospital|dentist|doctor|service cent\w+|servic\w+|garage|showroom|salon|gym near|dinner at|lunch at|dukaan|dukan|stall|pin this|this place|spot)\b/i,
  trips: /\b(trips?|travel\w*|flights?|hotels?|vacations?|holidays?|visa|itinerary|pack|packing|luggage|airport|train|stay(ing)? (at|in|near)|go(ing)? to|off to|visit\w*|ghoomne|ja (rahe|raha|rahi))\b/i,
  routines: /\b(routines?|habits?|every|daily|weekly|weekdays?|weekends?|roz|rozana|har|gym|workout|work hours|schedule|realistic|times a week|free time|busy)\b/i,
  goals: /\b(goals?|milestones?|targets?|progress|next steps?|plan|poems?|poetry|stor(y|ies)|wrote|written|pages?|chapters?|finished|done with|streak|lock(ed)?|north star|today's step|season)\b/i,
  life: /\b(feel\w*|felt|anxious|stress\w*|sad|happy|angry|tired|low|lonely|scared|worr\w+|upset|proud|grateful|dread\w*|journal|diary|moments?|mood|sleep|slept|health|weight|steps|exercise|today was|aaj ka din|i am|i'm|my life|my job|should i|what do you think|advice|suggest|recommend|help me|why|how am i|how do i|about me|know me|hi|hello|hey|thanks|thank you|woke)\b/i,
  modes: /\b(sick|unwell|ill|fever|bimar|crunch|away|vacation|holiday|off work|leave|i'm back|back home|feeling better|recovered|low|minimum|mvd|exhausted|burnt? out|trip|goa|cancel\w*)\b/i,
  day: /\b(today|tonight|tomorrow|kal|aaj|parso|this week|next week|calendar|meetings?|events?|free|busy|remaining|left|schedule|when|plan|day)\b/i,
  people: /\b(she|he|her|his|him|they|we|us|our|wife|husband|biwi|pati|mom|mum|maa|mummy|dad|papa|brother|sister|bhai|behen|son|daughter|friend|colleague|boss|uncle|aunt|cousin|birthday|bday|anniversary|name is|called|likes?|loves?|hates?|prefers?|together)\b/i,
};

/** Small talk, a question or a thought: nothing in it to file. Then what he knows about them matters most. */
export const FILES = /\b(add|save|put|remind\w*|buy|get|book|call|note|list|move|change|make it|drop|remove|delete|done|watched|finished|paid|log|track)\b/i;

const wordsOf = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];

/** The name as whole words: "Ali" is not in "really". */
const hasName = (text: string, name: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The packs these words touch. A short message ("yes, the second one") is read with the turn before it. */
export function packsFor(input: BrainInput): Set<Pack> {
  const own = [input.text, input.sharedPreview].filter(Boolean).join("\n");
  const last = input.context?.turns.at(-1);
  const short = own.split(/\s+/).filter(Boolean).length <= 8;
  const text = short && last ? `${own}\n${last.said}\n${last.answered}` : own;
  const out = new Set<Pack>(PACKS.filter((p) => WORDS[p].test(text)));
  // "450 lunch with Rohan": an amount nobody called money.
  if (/^\W*\d{2,}\b(?!\s*(:|am|pm|baje|min|hours?|days?|th|st|nd|rd)\b)/i.test(own)) out.add("money");
  if (own && !FILES.test(own) && !input.images.length && !input.sharedUrl) out.add("life");
  const said = new Set(wordsOf(text));
  const names = (lines: string[]) => lines.some((l) => wordsOf(l.split("|").slice(0, 2).join(" ")).some((w) => said.has(w)));
  if (input.learn && names(input.learn.trips)) out.add("trips");
  if (input.places && input.places.lines.some((l) => wordsOf(l.split("|")[1] ?? "").some((w) => said.has(w)))) out.add("places");
  if (input.organize?.people.some((p) => [p.name, ...p.aliases].some((n) => n.length > 2 && hasName(text, n)))) out.add("people");
  if (input.context?.goals.some((g) => wordsOf(g.title).some((w) => said.has(w)))) out.add("goals");
  return out;
}

/** "Finished that Italian one": about something stored, when searching by its words found nothing. */
const ABOUT_STORED = /\b(done|finished|watched|read|tried|visited|paid|booked|sent|move|change|drop|remove|delete|cancel|that|those|wo|woh|wahi)\b/i;

/** The whole index is read for questions, and when a message seems to be about something the word search missed. */
export function needsIndex(input: BrainInput): boolean {
  return looksLikeQuestion(input.text) || (ABOUT_STORED.test(input.text ?? "") && !input.organize?.related.length);
}

/** The same message with only the core and the packs it touches. */
export function trimmed(input: BrainInput): BrainInput {
  const packs = packsFor(input);
  const has = (p: Pack) => packs.has(p);
  const c = input.context;
  const text = (input.text ?? "").toLowerCase();
  return {
    ...input,
    packs,
    index: input.index && needsIndex(input) ? { things: input.index.things, chat: [] } : null,
    near: has("life") || looksLikeQuestion(input.text) ? input.near : null,
    money: has("money") ? input.money : null,
    rhythm: has("routines") ? input.rhythm : null,
    places: has("places") ? input.places : null,
    learn: has("trips") ? input.learn : null,
    goals: has("goals") ? input.goals : false,
    mood: has("life") ? input.mood : null,
    poemSeeds: has("goals") ? input.poemSeeds : [],
    ...(c ? {
      context: {
        ...c,
        turns: c.turns.slice(-4),
        profile: has("life") || has("goals") ? c.profile : [],
        northStar: has("life") || has("goals") ? c.northStar : null,
        // Titles and ids always, so a step toward a goal still gets linked to it.
        goals: has("goals") ? c.goals : c.goals.map(({ id, pillar, title, status }) => ({ id, pillar, title, status })),
        review: has("goals") ? c.review : null,
        health: has("life") ? c.health : null,
        journal: has("life") ? c.journal : [],
        threads: has("life") ? c.threads : [],
        moments: has("life") ? c.moments : [],
        upcoming: has("day") || has("life") ? c.upcoming : c.upcoming.slice(0, 8),
        phone: has("day") ? c.phone : undefined,
        bringUps: c.bringUps?.filter((b) => text.includes(b.person.toLowerCase())),
      },
    } : {}),
  };
}

/** Tells Magnus what he wasn't given, so he asks for it instead of guessing. */
export function leftOut(packs: ReadonlySet<Pack>): string {
  const gone = PACKS.filter((p) => !packs.has(p)).map((p) => SAID[p]);
  return gone.length
    ? `You were given only what this message seems to need. Left out: ${gone.join("; ")}. If you can't answer or save this properly without one of those, call report with outcome need_more and do nothing else. Never say you have no record of something that was left out.`
    : "";
}
