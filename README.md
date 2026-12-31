# Personal Workspace — Dashboard 2.0 V1.6

## Changes
- Added a compact Today Overview widget with counts for today's events, due tasks, and documents expiring within 30 days.
- Added a monthly Finance Overview widget with income, expense, balance, and top three expense categories, using the existing finance transaction records.
- Added an optional seven-day calendar-at-a-glance chart.
- Added all new widgets to Dashboard customization, including show/hide, ordering, and Standard/Compact density controls.
- Existing V1.5 dashboards receive the new Today Overview and Finance Overview widgets once, without removing or reordering existing widgets. The migration is recorded in encrypted app data; users can later hide either widget in Dashboard settings. The seven-day chart remains optional.
- Updated backup validation to recognize the new widget identifiers.
- Preserved existing data schemas, encrypted storage, Owner PIN, Session Unlock, Archive/Recycle Bin, and backup behavior. No new personal data fields are required.

## Deployment
1. Export a fresh encrypted JSON backup before replacing files.
2. Replace the eight root files in the GitHub Pages repository.
3. Wait for deployment, then fully close/reopen the PWA or refresh it to activate Service Worker cache `workbench-v18-dashboard-2`.

## Validation
- `node --check app.js`
- `node --check sw.js`
- Static assertions for new widget rendering, finance data source, customization IDs, legacy dashboard migration, and backup validation.
- ZIP integrity check.

Phone/tablet visual and end-to-end acceptance is still required after deployment.
