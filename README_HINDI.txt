SB 360 — TEAM & TASK MANAGER (BROWSER VERSION)

LIVE APP
https://sb360-office.github.io/sb360/

FEATURES
- Team Dashboard: team size, tasks, completion, overdue, due today.
- Team Members: add, edit and remove Managers and Employees.
- Task Management: individual or group assignment, start date, deadline, priority, status and progress.
- Daily Work: due today, overdue, pending and in-progress task lists.
- Performance: member-wise workload and completion summaries.
- Progress history and comments.
- Backup and Restore: export all local records to JSON and restore them later.
- Installable PWA support for compatible browsers and mobile devices.
- Responsive saffron-themed interface.

IMPORTANT DATA LIMITATIONS
- This browser build stores records in localStorage on the current browser/device only.
- It does not yet include user login, cloud database, invitations, server-side access control or multi-device synchronization.
- A member added in Team Members is a local team record, not a registered login account.
- Each device/browser has its own separate data until Supabase cloud integration is implemented.
- Export backups regularly. Clearing browser/site data can erase locally stored records.
- Do not store passwords, bank credentials, identity numbers or highly confidential information.

INSTALL
1. Open the live app in Chrome.
2. Open the browser menu (⋮).
3. Choose Install app or Add to Home screen when offered.
4. The service worker caches the app shell for basic offline opening after the first successful online visit. Cloud sync is not included in this build.
