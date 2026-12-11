# LifeOS Android app

Expo (SDK 58) app, built as a native APK. Tabs: Today · Chat · Lists · Week, with the capture bar on every tab.

- `src/app/` screens (Expo Router). `onboarding.tsx` connects to the server, asks permissions and runs the 7-step season setup.
- `src/lib/sync.ts` the offline outbox: every capture and change is saved on the phone first, then sent.
- `src/lib/notify.ts` local reminders (Done, Snooze 1h, Tonight, Tomorrow), morning brief, shutdown, Sunday review, Pomodoro bell.
- `src/lib/background.ts` handles reminder buttons with the app closed. `src/lib/places.ts` place reminders (geofences).
- `src/lib/calendar.ts` reads the phone's calendars (read-only).
- `src/widgets/` home-screen widgets (capture bar, Talk to Magnus, Today card). Talking, typing or a photo from a widget opens `QuickCaptureActivity` (`plugins/quick-capture/`, added by `plugins/withQuickCapture.js`) over the home screen, not the app; the result comes back to `src/widgets/handler.tsx` headless, is sent like any capture, and Magnus's answer shows on the widget for 5 s.

## Build

No local Android SDK needed: `.github/workflows/android.yml` builds the APK on GitHub Actions. Pull requests get the APK as a
workflow artifact; merges to `main` publish a pre-release with the APK attached.

Locally: `npm ci`, `npx tsc --noEmit`, `npm test`, then `npx expo prebuild --platform android` and `cd android && ./gradlew assembleRelease`.
