# LifeOS

A small Android app with Magnus inside it. Talk to it, show it a photo, or share something into it, and it files things for you: todos, reminders, events, moments, shopping, and the Joy lists (watch, songs, read, ideas, poetry, stories, travel, food, wishlist). It always has one answer to "what now?", and a Pomodoro timer to protect it.

It is built for one person, on Android first. Health is a pillar here only as a daily score; diet and workout tracking live in the separate health app, which this repo never touches.

## Layout

```
app/        Expo (React Native) Android app
server/     Node + TypeScript API on Railway: capture, Claude tool calls, speech to text, jobs
supabase/   LifeOS database schema (its own Supabase project)
docs/       Product and engineering docs
archive/    Earlier work, kept for reference (see archive/README.md)
```

## Docs

| Doc | Where |
|---|---|
| Design doc | https://claude.ai/artifact/C4wGPnZV8DwTmVyoqAMkYq |
| Screen mockups | https://claude.ai/artifact/7SETbes4DniQrmimYrRQrf |
| User journeys | https://claude.ai/artifact/Vhp6zK91AbZZ27ckDFzFG3 |
| Architecture and build plan | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |

## Ground rules

1. **Never touch the health app.** Its repository, its Supabase project (`uktsxijrewbqjcjnrfdv`) and its Railway service are off limits. LifeOS has its own database and its own server. The server refuses to start if its database URL points at the health app's project.
2. **No personal data in git.** This repository is public. Notion exports, journal text and keys stay outside it.
3. **Capture never fails.** Every input is saved on the phone first and synced later.
