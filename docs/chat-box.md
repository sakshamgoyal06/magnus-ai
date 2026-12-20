# Chat box (capture bar)

The conversation itself (streaming, stop, copy, edit, retry, versions) is in [chat.md](chat.md).

How the Magnus composer behaves, and why. It sits on every tab except Journal.

## What good chat inputs do

Patterns shared by ChatGPT, Claude, WhatsApp and iMessage, and by chat SDKs (Stream), that we copy:

- **Grow, then scroll.** The field grows line by line up to a cap (about six lines), then scrolls inside. The caret, or the newest words, stay in view.
- **Dictation types into the box.** ChatGPT's Live Dictation (Nov 2026) shows words as you speak and leaves them in the box to edit before sending. Old behaviour here showed two truncated lines, stuck at the start, which is the bug Saksham hit.
- **One main button that changes role.** Mic when the box is empty, send (arrow) when there is something to send, stop (square) while listening. The thumb never has to move. The mic stays reachable after typing (ChatGPT on Android keeps it), here as a small mic inside the field.
- **Attachments as thumbnails.** A row of small previews above the field, each with a remove button and a spinner while it's being prepared. No fake progress bars: an honest spinner while busy, and a named reason plus one action when something goes wrong.
- **States are named.** Starting, listening (timer and a ring that follows your voice), finishing, error (with "Open settings" when it's a permission), queued ("Saved on phone", reason, Try now), failed (Retry).
- **Light haptics and short motion.** A tick on selection, a firmer tap when the mic starts, success on send, warning when nothing was heard. Animations are 100–200 ms and Reanimated follows the phone's reduce-motion setting.

## How LifeOS does it

| Moment | Behaviour |
| --- | --- |
| Empty box | `+` · field · mic |
| Typing | Field grows to 6 lines then scrolls; small mic inside the field adds by voice; main button is send |
| Tap mic | Haptic, red border, status line "● 0:04 Listening · ■ when you're done, then Send". Words appear in the field (final words in ink, guesses in grey) and the view follows the newest words |
| Tap ■ | Waits for the last words ("Finishing…"), then leaves them in the box (after anything typed first) to read or edit; nothing is sent until you press Send, like Claude's box (Saksham, 20 Dec). Sent untouched, they go as a voice note so the server still tidies mishearings |
| Tap the words | Stops listening and leaves the text in the box, caret at the end, keyboard up, to edit |
| Tap X | Throws away what was said; anything typed before stays |
| Mic blocked / no Google speech / no network for voice | Inline note with the reason, and "Open settings" for permissions (no pop-ups) |
| `+` | Camera and Photos buttons slide up above the field |
| Photo added | 64 px thumbnail with ×, spinner while it's shrunk to 1600 px JPEG; up to 4; dashed + tile to add more |
| Sent with photos | Bubble shows the photos dimmed with a spinner until the server answers |
| Offline / server unreachable | "Saved on phone · sends when online", the actual reason, and Try now |
| Leaving the tab | Draft text is kept |

## The photo that didn't send (3 Dec)

The server never received it: no photo upload reached Railway, and there is no photo capture in the database. So it was lost on the phone. Two likely causes, both fixed:

1. **Android closed LifeOS while the camera was open** (it frees memory for the camera app). When LifeOS came back the photo was never attached. The bar now asks the picker for the pending photo on start (`getPendingResultAsync`) and puts it back in the tray.
2. **Full-size camera photos** (often 4–12 MB, 50 MP on newer phones) are slow on mobile data and can be over the model's 8000 px / 5 MB limit. Photos are now shrunk on the phone first.

A queued bubble now shows the real reason, so if it happens again we know which one.
