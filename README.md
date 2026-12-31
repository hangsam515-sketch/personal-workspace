# Personal Workspace — Integrated Release V1.1

This release is built on the previously accepted Personal Workspace Secure Storage V1.0 and Health & Fitness V1.0.

## Included
- Document Vault navigation and document list.
- Categories: Personal, Identity, Vehicle, Insurance, Education, Employment, Financial, Medical, Travel, Other.
- Document metadata: name, issuer, reference number, issue date, expiry date, reminder lead time, notes.
- PDF and image attachments, maximum 8 MB per file.
- Encrypted attachment storage inside the existing AES-256-GCM encrypted application payload.
- Keep up to 3 previous attachment versions when replacing a file.
- Search and category filtering.
- Expiry alerts in Document Vault and optional Dashboard widget.
- Document expiry dates appear in Calendar.
- Quick Capture can create a document record.
- Encrypted JSON export/import includes document metadata and attachments.
- Existing tasks, notes, lists, dates, habits, events, calendar and health records retained.

## Storage and security notes
- The application continues to use the existing Owner password and Recovery Key vault.
- Document metadata and attachment bytes are encrypted together using the existing AES-GCM data key before being written to IndexedDB.
- Attachments are stored as base64 inside the encrypted payload. Base64 increases storage size; keep individual files at or below 8 MB and avoid storing many large scans. Browser storage quotas vary by device and browser.
- No files are uploaded to a cloud service.
- The app provides attachment download. It does not currently provide an in-app PDF annotation or OCR feature.
- Keep encrypted backups in a separate safe location. A local backup in the same browser profile is not protection against device loss.

## Deployment
1. Export a fresh encrypted backup from the current working version.
2. Replace the repository files with the contents of this ZIP.
3. Deploy over HTTPS / GitHub Pages.
4. Open the PWA, unlock with the existing Owner password, and verify existing data.
5. Create a test document with a small PDF or image, set an expiry date, and verify download, Dashboard alert, Calendar entry, and encrypted backup/restore.

## Release notes
- Service Worker cache name: `workbench-v8-document-vault`.
- Existing encrypted vault database schema is unchanged; the new `documents` collection is stored inside the encrypted application payload. Existing records are preserved.


## Session Unlock V1.0

- Refreshing the current PWA/browser tab restores the unlocked session without asking for the Owner password again.
- App background timeout: 5 minutes.
- Inactivity timeout: 15 minutes.
- A manual Lock button is available in the app header.
- The session data key is held in tab-scoped `sessionStorage` only while the session is active; it is cleared on lock or timeout.
- Browsers do not expose a fully reliable "app closed" event. The app uses `pagehide`, `visibilitychange`, and elapsed-time checks. A closed/reopened app is expected to require unlock when its browser session is new or the 5-minute background threshold has elapsed.
- For security, do not run untrusted scripts or browser extensions on the same origin/profile. Any active same-origin script can access data available to the current unlocked session.
- Refreshing the same open PWA/browser tab restores the unlocked session without asking for the Owner password again.
- Background timeout: 5 minutes, measured from `visibilitychange`/`pagehide`; the elapsed time is checked again when the app becomes visible or is reopened.
- Inactivity timeout: 15 minutes without pointer, keyboard, touch, wheel, or scroll activity.
- The app header includes a manual Lock control.
- The session data key is kept in tab-scoped `sessionStorage` only for the active browser session and is removed when the vault locks or a timeout expires. The Owner password is never stored.
- Browser/PWA lifecycle events are not perfectly reliable across all mobile operating systems. The implementation uses `visibilitychange`, `pagehide`, and timestamp checks rather than assuming a guaranteed app-close event.
- Session restoration is limited to the same browser tab/session. Opening the PWA in a separate new tab/session requires the Owner password.
- As with any unlocked web app, same-origin injected scripts or untrusted extensions running in the browser profile could access data available to the active session.


## Quick Capture V2.0
- One-step text capture for Note, Task, and Event records.
- Task and Event quick entries support a date; Event also supports an optional start time.
- Quick Capture includes direct shortcuts to the existing Health record selector and Document Vault form.
- New records use the same encrypted application database and are included in encrypted backups.

## Dashboard V2.0
- Added optional Upcoming 7 Days Events and Recent Notes widgets.
- Widget visibility can be configured independently.
- Widget order can be changed with accessible up/down controls.
- Each widget supports Standard or Compact display density.
- Existing dashboard settings are preserved; newly added widgets are available but are not automatically forced on for existing users.
- Widget preferences are stored in the encrypted application data.


## Owner PIN Unlock V1.0
- Added a six-digit numeric keypad for daily local unlock.
- Existing Owner Master Password remains the primary credential and remains available as a fallback.
- Recovery Key remains available for emergency recovery.
- PIN is used to derive a PBKDF2-SHA-256 wrapping key (600,000 iterations) that protects the existing random AES-256-GCM data key. The application data encryption key and encrypted payload format are unchanged.
- PIN setup is offered after first-time vault creation/recovery or after an existing vault is first unlocked with its Owner Master Password. The owner can defer setup and continue using the Master Password.
- PIN can be changed from More → Security & Unlock after verifying the current Owner Master Password.
- Device-specific PIN wrapping credentials are intentionally excluded from exported encrypted backup metadata. Restoring a backup uses the Owner Master Password or Recovery Key; a PIN can then be configured on that device.
- The PIN is a convenience unlock credential, not a replacement for a strong Master Password. A six-digit PIN has limited entropy; PBKDF2 slows guessing but cannot eliminate offline guessing if an attacker obtains the local vault metadata. Protect the device and browser profile, and keep the Recovery Key separately.
- Existing encrypted data, Recovery Key wrapping, Session Unlock timeouts, and encrypted JSON backup payloads remain compatible.
- Service Worker cache name: `workbench-v11-owner-pin`.

## PIN release verification
1. Existing vault: unlock once with Owner Master Password and configure a PIN.
2. New vault: create Master Password, save Recovery Key, then configure a PIN.
3. Lock and unlock using the numeric keypad, including a PIN with leading zeroes.
4. Enter an incorrect PIN and confirm that no application data is shown.
5. Use Owner Master Password fallback and Recovery Key recovery.
6. Change PIN from More → Security & Unlock; verify old PIN fails and new PIN works.
7. Export encrypted backup and confirm the backup metadata does not contain a PIN wrapping credential.
8. Restore backup using Master Password or Recovery Key, then configure a local PIN if desired.
9. Verify refresh-safe session restore, 5-minute background lock, 15-minute idle lock, manual lock, and all existing modules.


## Integrated Regression Update V1.1

- Preserves Calendar & Schedule, Health & Fitness, Document Vault, Quick Capture V2.0, Dashboard V2.0, Session Unlock V1.0, and Owner PIN Unlock V1.0 in one integrated build.
- Fixed encrypted backup restore validation to accept the `upcomingEvents` and `recentNotes` Dashboard widgets introduced in Dashboard V2.0. Previously, a valid backup containing either widget could be rejected.
- Added validation for Dashboard widget density settings (`standard` / `compact`) and known widget identifiers.
- Updated Service Worker cache to `workbench-v12-integration-regression`.

### Regression acceptance checklist
1. Unlock with the existing six-digit PIN and with Owner Master Password fallback.
2. Confirm the same-tab refresh session and the 5-minute background / 15-minute inactivity lock rules.
3. Create, edit, and view calendar events; verify document expiry dates appear in Calendar.
4. Create and edit weight, workout, sleep, and water records; verify Dashboard health summary.
5. Create a document with a small PDF/image attachment; download it and verify expiry alerts.
6. Create a Note, Task, and Event through Quick Capture.
7. Enable, reorder, and resize Upcoming Events and Recent Notes Dashboard widgets.
8. Export an encrypted backup containing both new widgets, then restore it and verify the Dashboard configuration and all records.
9. Restore a backup on another browser profile using Master Password or Recovery Key, then configure a local PIN if desired.
10. Verify existing data remains available after deployment; do not clear IndexedDB or browser site data.

## V1.2 — Data Management (2026-12-31)

This release adds local encrypted data management while preserving the existing vault, PIN unlock, session lock, modules, and backup format.

### Added
- Central Data Management screen, accessible from More → Data Management.
- Cross-module search across tasks, notes, lists, list items, important dates, habits, events, health records, and documents.
- Archive and restore for primary records; archived records are hidden from normal module views and dashboard summaries.
- Recycle Bin with restore and permanent deletion.
- Deleting list items moves them to the Recycle Bin; completed list items cleared in bulk are also soft-deleted.
- Document attachments and previous attachment versions remain attached to the document while it is archived or in the Recycle Bin.
- Archive / deletion timestamps are stored inside the encrypted application data and are included in encrypted backups.

### Data safety
- Archive and Recycle Bin operations do not remove the record payload.
- Permanent deletion is available only from the Recycle Bin and requires confirmation.
- Existing backups remain compatible; records without archive/deletion timestamps are treated as active.
- The Recycle Bin is local to the encrypted vault and is not a separate unencrypted store.

### Validation performed
- JavaScript syntax checks for `app.js` and `sw.js`.
- Data lifecycle tests for archive, restore, recycle, list-item recycle/restore, and permanent deletion.
- Static checks for management controls, record status fields, and Service Worker cache version.

Real-device end-to-end testing is still required for navigation, search interaction, module visibility, and backup/restore in the target browser/PWA.

## V1.3 — Simple Finance V1.0 (2026-12-31)

This release adds a lightweight personal income and expense journal. It is intentionally not a full accounting or account-balance system.

### Added
- A Simple Finance screen accessible from More → Simple Finance.
- Income and expense entries with date, amount in MYR, category, and optional note.
- Default income categories: salary, side/business income, investment income, refund/subsidy, and other income.
- Default expense categories: food, transport, shopping, bills/utilities, insurance, entertainment, healthcare, education, travel, and other expenses.
- Monthly income, expense, and net balance summary.
- Monthly expense totals grouped by category.
- Transaction edit and soft-delete actions.
- Finance transactions are included in Data Management search, Archive, Recycle Bin, and encrypted JSON backup/restore.

### Scope boundaries
- No cash, bank, or e-wallet account balances.
- No transfers, credit cards, budgets, recurring transactions, or investment valuation.
- Amounts are stored as integer cents to avoid floating-point accumulation errors.
- This module is a simple cashflow journal and does not modify existing Pocket Ledger or any other accounting data.

### Data compatibility and security
- Finance records are stored inside the existing encrypted application payload using the existing AES-256-GCM data key.
- Existing data without a `financeTransactions` collection remains compatible; the collection is initialized as empty when loaded.
- Finance records are included in encrypted backups and are validated on restore.
- Deleting a transaction moves it to the existing encrypted Recycle Bin; permanent deletion remains available through Data Management.
- Service Worker cache name: `workbench-v14-simple-finance`.

### Validation performed
- JavaScript syntax checks for `app.js` and `sw.js`.
- Static checks for Finance navigation, entry validation, monthly summaries, archive/recycle integration, and backup validation.
- Functional logic checks for monthly totals, category totals, and legacy backup compatibility.
- Real-device end-to-end testing remains required for transaction entry/edit/delete, month filtering, and encrypted backup/restore.


## Navigation correction V1.0.1
- Added a clearly labelled「更多」button in the top app header.
- The button opens the existing More page, where Simple Finance, Data Management, Security & Unlock, and Backup & Export are available.
- Replaced the previous ambiguous unlabeled download icon.
- Service Worker cache name: `workbench-v15-more-navigation`.


## V1.4 — Professional UI & Navigation Refresh (2026-12-31)

### Navigation redesign
- Reduced the persistent bottom navigation from eight items to four: Today, Plan, Notes, and Tools.
- Removed the separate top-right More shortcut; Tools is now a primary bottom navigation destination.
- Added a Plan hub with four compact sub-sections: Calendar, Tasks, Lists, and Life (important dates and habits). Existing records and data models are unchanged.
- Grouped Simple Finance, Health & Fitness, Document Vault, and Data Management in the Tools hub.
- Grouped PIN settings, encrypted backup/restore, and automatic local snapshots in the Tools hub.
- Existing direct links to Calendar, Tasks, Lists, Life, Health, Vault, Finance, and Data Management remain functional. The selected bottom navigation item correctly reflects the Plan group for its sub-pages.

### Visual refresh
- Refined typography, spacing, surfaces, card hierarchy, focus states, and mobile-safe navigation.
- Added a two-column Tools grid that collapses to one column on very narrow screens.
- Kept the existing dark default and light theme support.
- Made the floating add action context-aware for Finance, Health, and Document Vault.

### Compatibility and validation
- No application data schema changes or data migration.
- Existing encrypted storage, PIN, Recovery Key, Session Unlock, backup/restore, and module logic are preserved.
- Service Worker cache name: `workbench-v16-professional-navigation`.
