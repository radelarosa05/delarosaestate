# Domino Diagnostic Suite (DDS)

DDS is a browser-based collection of diagnostic tools for Domino, web-server, JVM, network, certificate, and IBM i troubleshooting. Choose a tool from the navigation, provide a relevant log or diagnostic file (or paste text where supported), and use its filters, tables, reports, and copy/export actions to investigate the evidence.

The tools are intended to help organize and interpret diagnostic data. Treat generated recommendations as investigation guidance, verify them against the original evidence and your environment, and follow your organization's change and security procedures before taking action.

## Choosing a tool

| Tool | Use it when you need to… | Input and useful output |
| --- | --- | --- |
| **NSD Log Analyzer** | Investigate a Domino crash, hang, thread, process, or server/client configuration. | Analyze one or more `.nsd` files. Platform-aware sections include crash and thread details, recommendations, and captured directory listings. |
| **Console.log Analyzer** | Find Domino console errors, panics, problematic tasks, or related thread IDs in a large console log. | Upload `.log` or `.txt`; inspect grouped/searchable results and the automated diagnostic report. |
| **Semdebug Contention** | Find semaphore bottlenecks and the threads holding them, or relate holder thread IDs to an NSD. | Upload a semdebug log; inspect the most contended semaphores and top holders. Optionally cross-reference an NSD. |
| **HTTP Thread Analyzer** | Diagnose JVM/HTTP thread dumps, deadlocks, blocked threads, stalled I/O, or pool pressure. | Upload `.tdump`, `.txt`, `.log`, or `.zip`; review thread states, lock relationships, diagnostic findings, and the copyable audit report. |
| **Kubernetes Log Analyzer** | Triage container and workload logs for OOM kills, failed readiness probes, panics, errors, and warnings. | Upload `.log`, `.json`, or `.txt`; review event counts and diagnostic output. |
| **HAR File Analyzer** | Investigate browser request failures, slow requests, response codes, and network timing. | Upload a `.har` or JSON archive; use the waterfall, status/type filters, request details, and action plan. |
| **Fiddler (.saz) Analyzer** | Inspect captured Fiddler HTTP sessions, including CONNECT tunnels, headers, and response payloads. | Upload a `.saz` archive; review session status, host, URL path, process, and transfer size. |
| **PKI & Certificate Inspector** | Inspect a PEM-encoded X.509 certificate. | Paste PEM text or load a certificate file; review decoded identity, issuer, public-key details, and fingerprint. |
| **Key & Certificate Pair Matcher** | Check whether a certificate and private key are a matching pair. | Paste the certificate and key in the two fields and verify the pair. |
| **Certificate Format Converter** | Copy PEM certificate text into a downloadable file. | Paste PEM text; the current implementation mirrors it to the output and downloads it as `converted_cert.pem`. It does not currently convert PEM and DER formats. |
| **Semaphore Debug TIMEDATE Converter** | Make semdebug TIMEDATE values easier to read in a chosen timezone. | Upload a semdebug file for conversion, or enter the high and low DWORD values manually; copy or download the result. |
| **EBCDIC to ASCII Converter** | Read IBM i or mainframe diagnostic text that is encoded in EBCDIC. | Upload a supported text/binary/log/NSD file; copy or download the ASCII output. |
| **IBM i NSD Dashboard** | Explore supported IBM i NSD sections in a dedicated dashboard. | Run the optional dashboard and parser endpoint described below. |

### Common workflows

- **Domino crash or hang:** Start with the NSD Analyzer. Use the platform selector and section controls to focus on relevant evidence; use the recommendations and, for captured directory listings, search the table or copy its raw output.
- **Compare NSDs:** Select multiple NSD files in the analyzer. The standard tabs analyze the first file; the **Multi-NSD Review** tab appears after a successful multi-file analysis and groups matching findings across uploaded files while avoiding redundant entries. Use it to identify findings that are unique to one or more captures. For a meaningful comparison, select files that represent the same incident or comparable system state.
- **Large NSD:** The analyzer processes the full file, with parsing work moved to a Web Worker where available. Long text and tabular results are paginated; use the page controls to move through results rather than expecting the entire result set to render at once. Very large inputs still require browser memory and processing time.
- **Console error with an unknown task:** Analyze the console log, review the detected errors, suspect tasks, and thread IDs, then use an NSD or thread dump to investigate the related runtime state.
- **Semaphore waits:** Analyze the semdebug log first, then cross-reference holder thread IDs with an NSD when you have a matching capture.
- **Slow or failed browser request:** Use HAR for browser-exported network captures or SAZ for Fiddler captures. Filter by status, type, host, or URL, then inspect individual requests and responses.
- **Certificate issue:** Inspect the PEM certificate and compare it with the private key if needed. Use a separate trusted utility for PEM/DER conversion; the DDS format tool currently passes PEM text through unchanged.
- **IBM i text appears unreadable:** Convert EBCDIC to ASCII before using a text-oriented analyzer, when the input is actually EBCDIC.

## How to use the analyzers

### Console.log Analyzer

1. Open **Console.log Analyzer** and select a Domino `.log` or `.txt` console log.
2. Wait for processing to finish. The analyzer starts its diagnostic scan automatically; select **Analyze Console Issues** to run it again.
3. Review the diagnostic report: category counts summarize findings, and the dropdowns show detected errors/panics, likely faulting tasks, suspect thread IDs, and cited NSF databases. Select an item to see its preview.
4. Use **Copy Action Plan** to copy the generated report. Treat suggested causes and next actions as leads to validate in the source log.
5. To inspect thread context, filter the left-side thread list, select a thread, and optionally enter a keyword in **Highlight keyword**. The raw log pane displays 1,000 lines at a time; use **Prev 1k**, **Next 1k**, **Move to Start**, or **Move to End** to browse it.
6. Select **Clear** before loading another log.

Large console logs are read and processed in chunks to reduce UI blocking. The app may cap how many lines it retains for analysis; when that happens, its status message identifies the number of lines analyzed versus the total. Keep the original log for complete review.

### HTTP Thread Analyzer

1. Open **HTTP Thread Analyzer** and select one or more thread dumps (`.tdump`, `.txt`, `.log`, or `.dump`), or a `.zip` containing supported dump files. For ZIP input, the analyzer reads matching text/log/dump files inside the archive.
2. Wait for the progress indicator to finish. If an input is very large, check the warning because analysis may be limited to the first configured number of lines.
3. Start with the summary cards and automated findings for deadlocks, lock contention, pool capacity/starvation, and I/O or CPU hotspots. Click a summary card to filter the thread list to that state.
4. Search the thread list or choose a thread pool, then click a row to open its inspector and examine its stack and lock details. Expand **Raw Thread Dump Reference** when you need to compare a finding to the captured source.
5. Use **Copy Full Audit Report** to copy the full report. Select **New Dump** to start a fresh analysis.

Use dumps captured during the same incident window as the observed slowdown. A single thread dump is a snapshot: repeated dumps over time can help distinguish a persistent block from a transient wait.

### HAR File Analyzer

1. Export a `.har` network capture from the browser or tool used to reproduce the issue. Capture only the relevant time window where possible.
2. Review and sanitize the HAR before loading it. HAR files can contain cookies, authorization headers, tokens, request/response bodies, and personal data.
3. Open **HAR File Analyzer** and drop the `.har` file into the page or choose the file. The analyzer parses the requests and builds the summary and action plan.
4. Use the request search to filter by URL, HTTP method, or status code. Use the status and type dropdowns to narrow the request list further.
5. Compare status, latency, size, and timing values to find failures or slow requests. Click a request row to open its detail drawer and inspect available request/response details. Copy a cURL command or payload from the drawer when useful, taking care not to share secrets.
6. Use **Copy Full Action Plan** to copy the generated report. Select **New HAR** to load another capture.

## How to use the converters and certificate tools

### Semaphore Debug TIMEDATE Converter

1. Open **TIMEDATE Converter** and choose the **Target Timezone** before loading the semdebug file.
2. Select a `.log` or `.txt` semdebug file. The converter replaces recognized `ti="HIGH-LOW"` TIMEDATE fields with readable date/time text in the selected timezone and leaves other lines in the output.
3. Review **Converted Output**, then use **Copy** or **Download** to save the annotated text.
4. To convert one value instead, enter the high and low DWORD hexadecimal values in **Manual TIMEDATE Conversion** and select **Convert Manual Entry**. The result is added to the output; use Copy or Download to retain it.

Large inputs may be limited to the first configured number of lines; heed the warning shown after processing. If the timezone is changed, reload the file to regenerate its output in the new timezone.

### EBCDIC to ASCII Converter

1. Open **EBCDIC to ASCII** and load the EBCDIC `.txt`, `.bin`, `.nsd`, or `.log` file.
2. Review **Converted ASCII Output**. If the app identifies the input as already ASCII, it displays a notice and decodes the text without applying an EBCDIC translation.
3. Use **Copy** to copy the output or **Download** to save a text file. Check the result against a known sample if the source encoding is uncertain; a character mapping cannot recover data that was already decoded or transformed incorrectly.

### Certificate inspection, matching, and format tool

- **Inspect a certificate:** In **PKI & Certificate Inspector**, paste PEM certificate text or load a `.crt`, `.cer`, or `.pem` certificate file. Review the parsed certificate subject, issuer, public-key details, and SHA-256 fingerprint. Although the file picker also accepts `.csr` and `.key`, the current parser only parses X.509 certificates; it does not decode CSRs or private keys.
- **Check a key pair:** In **Key & Certificate Pair Matcher**, paste the PEM certificate in the first field and its PEM private key in the second. The tool compares the certificate's public key with the private key and reports whether they match. Do not paste or share private keys unless your security policy explicitly permits it.
- **Certificate Format Converter limitation:** The current **Certificate Format Converter** accepts pasted text only. Its output mirrors the input and **Download PEM** saves that same text as `converted_cert.pem`; it does not decode DER or perform a PEM/DER conversion yet. Do not use it as a format conversion step.

## NSD Analyzer details

The NSD Analyzer supports Windows, Linux, AIX, Unix, and IBM i platform analysis. Upload a single NSD for an incident investigation or select multiple files for comparison. Multi-file analysis runs sequentially and reports progress; the first successfully analyzed upload remains the source for the standard tabs.

The analyzer presents platform and section controls so you can select the NSD areas to inspect. Large sections use paging controls such as next, previous, and last page where applicable. Directory listings are extracted only when present in the uploaded NSD: this feature does **not** inspect the live computer's filesystem. Select the listing type, search the results, and use the raw output for copying.

Windows virtual-thread findings may correlate database names, possible agent evidence, and NoteIDs from the captured diagnostic text. If multiple NoteID occurrences resolve to the same database, the recommendation view reports the unique NoteIDs associated with that database. These are parser-derived clues, not proof of causation.

When the NSD contains memory pressure, high-use memory blocks, process working-set values, progressive-growth markers, or corruption indicators, the Recommendation tab can show a separate **Memory Failure Assessment**. It quotes captured evidence and groups it as suspected exhaustion/fragmentation, leak, or overwrite/corruption. A single NSD cannot establish progressive leak behavior; compare periodic memory dumps before concluding that memory use grows over time. Review all suggested settings and collection steps with the Domino administrator and HCL support before applying them in production.

For an NSD identified as an abnormal process termination (**Abterm**), the Recommendation tab also provides a dedicated report with the MM/OS termination record, available Process Monitor stack frames, console clues, mitigation, diagnostic capture options, a must-gather checklist, and HCL links. The report treats the missing child process as the observed event and the reason it exited as a hypothesis unless supported by evidence. Windows `nsd -monitor` instructions are limited to a dedicated interactive reproduction; debug parameters require review for release/platform support and production impact.

When a crash or hang is associated with Agent Manager (`nAMgr`) and agent-runtime frames or matched agent VThread evidence, the Recommendation tab provides a **Background Agent Crash Assessment**. It correlates the available database, agent and document NoteIDs, fatal stack frames, and Agent Manager console messages. Use this to identify a suspect agent and plan controlled isolation/code review; it does not prove that the agent or database is the root cause. Database repair, schedule changes, signer restrictions, and verbose Agent Manager tracing should be reviewed with the Domino administrator and HCL Support first.

## Privacy and AI-assisted diagnostics

The application is designed to process uploaded diagnostic data in the browser. Diagnostic files can contain usernames, hostnames, file paths, URLs, session identifiers, certificate details, or other sensitive information; review and sanitize files according to your organization's policies before loading or sharing them.

AI assistance is optional. Its settings are available from the AI controls (Ctrl+T):

- **Local endpoint mode** sends selected diagnostic context to the configured local Ollama-compatible or llama.cpp endpoint. This requires a running local service and a compatible model. Endpoint behavior and any network exposure depend on your local runtime configuration.
- **GGUF file selection** reads model metadata and shows the selected file's details; selecting a GGUF file alone does not run inference in the browser.
- Disable AI assistance when it is not needed. Do not configure a remote endpoint for sensitive diagnostics unless that use is explicitly approved.

AI output is advisory and may be incorrect or incomplete. Validate any diagnosis or remediation against the original log and authoritative product documentation.

## IBM i NSD Dashboard (optional backend)

`ibmi_nsd_dashboard.html` is a standalone dashboard, and `nsdParser.js` provides its parser. The dashboard calls the Express route registered by `nsdExpressRoute.js`; it is not a self-contained static-file feature. The repository does not include a complete Express application/server, so host applications must install and configure Express and Multer, register the route, and serve the dashboard. The route example expects Multer to be available to the host app. Do not expose an upload endpoint beyond a trusted environment without adding the authentication, authorization, size limits, and operational controls required by that environment.

## Other workspace utilities

- **Notepad:** A browser-based scratchpad with undo/redo, clipboard shortcuts, and open/save controls for supported text and document formats. It is useful for assembling investigation notes; save important work to a file rather than relying on browser state.
- **Audit trail:** The app maintains a browser-local audit trail and provides export/import and connect options. Use export to retain or share the records you intend to keep. Audit data is separate from the uploaded source logs.
- **Feedback & Support:** Use the in-app form to send feedback when service is available. Feedback submission is unavailable in air-gapped mode.

## Run locally

The primary application is `domino_web_server_diagnostic_suite_ai.html`. Open it in a modern browser or serve the repository through a local static web server. A local HTTP server is recommended for consistent Web Worker behavior and browser file-origin restrictions. No application server is required for the browser-based tools; the optional IBM i dashboard is the exception.

Some visual assets and libraries are loaded from the project or external CDNs. An offline/air-gapped deployment should verify that all required assets are available locally and that the deployment's policies permit their use.

### Development and tests

Install Node.js and npm, then from the repository root run:

```powershell
npm install
npm test
```

`npm test` runs the Node.js test suite. To rebuild the Tailwind CSS output after changing styles, run:

```powershell
npm run build:css
```

The CSS build script may rely on shell commands that differ across operating systems; use a compatible shell or adapt the build invocation for your environment if it fails.

## Limitations and safe use

- Parsers can only extract information present in the uploaded file and supported by their format. Incomplete, truncated, nonstandard, or differently encoded input may produce incomplete findings.
- A directory listing shown by the NSD Analyzer is captured log content, not a live filesystem query.
- Multi-NSD matching is based on normalized finding content and source filenames; it does not establish that two systems or incidents are otherwise identical.
- A parser result or generated action plan is not a substitute for expert review. Keep the original file and check important findings against it.
- Protect diagnostic files and generated reports as sensitive operational data.

## Project files

- `domino_web_server_diagnostic_suite_ai.html` — primary single-page application and tool interfaces.
- `script.js` — shared application behavior, navigation, AI settings, audit trail, and utilities.
- `nsd_analyzer.js`, `nsd_analyzer_worker.js`, `nsd_analyzer_shared.js`, and platform analyzer scripts — NSD parsing, worker processing, and rendering.
- `ibmi_nsd_dashboard.html`, `nsdParser.js`, `nsdExpressRoute.js` — optional IBM i dashboard and Express integration.
- `test/` — automated tests.
- `package.json` — development dependencies and test/build scripts.
