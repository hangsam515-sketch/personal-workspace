# Personal Workspace — Navigation & UI Refinement V1.5

## Changes
- Fixed bottom navigation layout: four equal-width, centered destinations with larger touch targets.
- Fixed active navigation state so Plan and its child pages (Calendar, Tasks, Lists, Life, Finance, Health, Document Vault) highlight Plan rather than Tools.
- Moved Simple Finance, Health & Fitness, and Document Vault shortcuts into Plan → Life, grouping personal-life features in one contextual area.
- Simplified Tools into Data Management and Security & Backup only.
- Refined typography, spacing, card hierarchy, navigation surface, and responsive layouts for a cleaner professional interface.
- Preserved existing data model, encrypted storage, PIN unlock, session unlock, and backup behavior.

## Deployment
1. Export a fresh encrypted JSON backup before replacing files.
2. Replace the eight root files in the GitHub Pages repository.
3. Wait for deployment, then fully close/reopen the PWA or refresh it to activate Service Worker cache `workbench-v17-navigation-polish`.

## Validation
- `node --check app.js`
- `node --check sw.js`
- ZIP integrity check
- Static assertions for four-column navigation, corrected active-tab mapping, Life shortcuts, and simplified Tools layout.

Phone/tablet visual acceptance is still required after deployment.
