# DDS
Domino Diagnostic Suites

## NSD Analyzer

The browser-based NSD analyzer detects the incident type and platform after upload, then dispatches through the Windows, Linux/UNIX, Solaris, AIX, or IBM i analyzer scripts. Users choose which sections appear before starting analysis; results use the existing Thread & Process, Client or Server, and Recommendation tabs. Platform-specific data is shown in those primary tabs rather than duplicated in separate platform-detail accordions. Optional sections are tolerated when absent in partial or batch NSDs. Log parsing and rendering remain client-side.

The Recommendation tab tailors diagnostic steps and parameter paths to the detected platform and affected process, and includes memory-pool, handle-table, and filesystem findings when available. For a Windows virtual thread mapped to the affected native thread, it also correlates referenced databases with unique `NoteID` values and any agent explicitly identified in that virtual-thread data. These are investigation leads, not proof of database corruption; recommendations advise confirming the agent and database state before repair. Enabling deeper AI recommendations requires Local API mode connected to a loopback Ollama-compatible endpoint; NSD report details are sent only to that local endpoint. Selecting a GGUF file currently enables the AI setting but does not provide browser-side inference, so it must not be presented as an AI-generated recommendation.

Large NSD uploads are read in full, with streaming reads above 8 MiB and periodic UI yields while the file is being read. Detection and parsing run in a Web Worker when available; long raw-text sections and high-volume result tables use page controls so the browser does not need to render every line or row at once. Pagination limits display size only; it does not truncate the NSD input.

### IBM i backend parser and dashboard

`nsdParser.js` is a dependency-free CommonJS parser for IBM i NSD text. It splits top-level sections at angle-bracketed runs of at least ten `@` characters, then uses the `<@@ ... @@>` subsection markers to locate `notes.ini`, `pid.nbf`, the current process/job log, system status and values, LOTUS_SERVERS information, and PTF groups. Its fatal-error locator scans the whole input for `fatal_error` and correlates the nearest IBM i job/thread details. Missing optional sections are represented by empty values/arrays. Input is limited to 50 million characters; parser errors are thrown rather than silently converted into partial success.

The existing browser analyzer applies IBM i-specific extractors only when the detected platform is IBM i. It includes a Joblog accordion, maps System Status Information to Disk Information, displays System Values and LOTUS_SERVERS Information, shows the console section through Summary, and labels the PTF group section instead of Memory. In Thread & Process, OS Process Table -> Processes and the Job Locks subsection are shown as tables; the Job Locks table replaces Process Memory for IBM i.

`nsdExpressRoute.js` exports `registerAnalyzeNsdRoute(app, uploadMiddleware)`. Mount it after `express.json()` and `express.text()` middleware, and pass an upload middleware such as `multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } }).single('file')`:

The static tools repository does not include an Express server. In a backend project, install `express` and `multer` there before using this route.

```js
const express = require('express');
const multer = require('multer');
const { registerAnalyzeNsdRoute } = require('./nsdExpressRoute');

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
}).single('file');

app.use(express.json({ limit: '50mb' }));
app.use(express.text({ type: 'text/plain', limit: '50mb' }));
registerAnalyzeNsdRoute(app, upload);
```

Open `ibmi_nsd_dashboard.html` from the same origin as that endpoint to use the standalone three-column upload dashboard. The dashboard renders parsed output using text nodes (not injected NSD HTML). Recommendations are evidence-based starting points, not a confirmed root-cause analysis; verify against the complete NSD, job log, Domino maintenance, and IBM i PTF level. The parser does not claim to interpret undocumented PID.NBF columns: it presents the section's raw lines.

Run the focused Node.js tests with `npm test`.

## Audit Trail

The app records `app_access`, `tool_access`, and `file_selected` events in browser `localStorage`. Each browser profile receives a persistent anonymous user ID and can set a display name from the Feedback & Support tab. File contents are never stored in the audit trail; only file name, size, and count are recorded. Use Export JSON to download the local trail.

This is a client-side audit trail. For organization-wide user accountability, connect `recordAuditEvent` in `script.js` to an authenticated backend audit endpoint.
