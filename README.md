# Personal Workspace — Reminder Center 1.0 V1.8

## Changes
- Added a bell entry in the app header with a count of active reminders.
- Added a dedicated Reminder Center page, also accessible from Tools & Settings.
- Aggregates reminders from existing data without changing the existing record models:
  - Tasks: overdue, due today, or due within 7 days; completed tasks are excluded.
  - Events: occurrences today and over the next 7 days, including supported repeating events.
  - Important dates: uses each date's existing reminder lead time and existing monthly/yearly recurrence behavior.
  - Document Vault: uses each document's existing expiry date and `remindDays` setting; overdue documents remain visible.
  - Habits: prompts once per day when the habit has not been checked in today.
- Reminder actions: mark read, snooze for one day, mark handled, and mark all active reminders as read.
- Reminder state is stored in `reminderStates` inside the encrypted application payload and therefore follows the existing encrypted backup/restore flow.
- Marking a reminder handled does not modify or delete the underlying record. The reminder is keyed to its occurrence, so a later recurring occurrence can appear again.
- Archived and Recycle Bin records are excluded.

## Scope notes
- V1.8 is an in-app Reminder Center. It does not request OS notification permission and does not send push notifications while the PWA is closed.
- The current finance transaction model has no recurring-payment schedule or payment due-date field, so recurring finance payment reminders are not generated in this version.
- Health records are historical measurements/logs and do not contain a reminder schedule. Habit check-ins are included as daily reminders; scheduled health reminders are not inferred.
- No OCR, cloud service, or remote reminder delivery is used.

## Compatibility and privacy
- Preserves the existing IndexedDB vault, AES-256-GCM encrypted payload, Owner Password/Recovery Key, Owner PIN, Session Unlock, local-first behavior, and 14-backup retention.
- Existing data is compatible. `reminderStates` is added as an optional top-level payload property with an empty default; no IndexedDB schema migration is required.
- Reminder calculations run locally against the decrypted in-memory database.

## Deployment
1. Export a fresh encrypted JSON backup from Tools & Settings.
2. Replace the eight root files in the GitHub Pages repository with the files in this ZIP.
3. Wait for GitHub Pages to finish deploying, then reopen/refresh the PWA. Service Worker cache is now `workbench-v20-reminder-center-1`.
4. Do not clear site data; it contains the encrypted local vault.

## Validation
- `node --check app.js` — passed.
- `node --check sw.js` — passed.
- Reminder logic fixture test — passed for overdue task, today's event, upcoming important date, expired document, and uncompleted daily habit.
- Static checks — passed for header entry, Tools entry, view routing, reminder action handlers, encrypted payload state, and Service Worker cache bump.
- ZIP integrity check — passed.
- Phone/PWA visual and end-to-end acceptance remains to be performed after deployment.
