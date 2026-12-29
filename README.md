# Personal Workspace — Document Vault V1.0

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
