# DDS
Domino Diagnostic Suites

## Audit Trail

The app records `app_access`, `tool_access`, and `file_selected` events in browser `localStorage`. Each browser profile receives a persistent anonymous user ID and can set a display name from the Feedback & Support tab. File contents are never stored in the audit trail; only file name, size, and count are recorded. Use Export JSON to download the local trail.

This is a client-side audit trail. For organization-wide user accountability, connect `recordAuditEvent` in `script.js` to an authenticated backend audit endpoint.
