
    let currentAnalysisData = null;
    let currentActiveDebugPlan = null;
    let currentPendingNsd = null;
    const NSD_STREAM_THRESHOLD_BYTES = 8 * 1024 * 1024;
    const NSD_TEXT_PAGE_LINES = 250;
    const NSD_TABLE_PAGE_ROWS = 100;
    const paginatedTablePages = new Map();
    const pendingNsdWorkerRequests = new Map();
    let nsdParserWorker = null;
    let nsdParserWorkerUnavailable = false;
    let nextNsdWorkerRequestId = 0;
    let nsdPreviewRequestId = 0;
    let nsdBatchReviewFindings = [];

    function requestNsdParserWorker(action, payload) {
      if (nsdParserWorkerUnavailable || typeof Worker === 'undefined') {
        nsdParserWorkerUnavailable = true;
        return Promise.reject(new Error('Background NSD analysis is unavailable in this browser context.'));
      }

      try {
        if (!nsdParserWorker) {
          nsdParserWorker = new Worker(new URL('nsd_analyzer_worker.js', window.location.href));
          nsdParserWorker.onmessage = event => {
            const request = pendingNsdWorkerRequests.get(event.data.id);
            if (!request) return;
            pendingNsdWorkerRequests.delete(event.data.id);
            if (event.data.error) request.reject(new Error(event.data.error.message));
            else request.resolve(event.data.result);
          };
          nsdParserWorker.onerror = event => {
            event.preventDefault();
            nsdParserWorkerUnavailable = true;
            nsdParserWorker.terminate();
            nsdParserWorker = null;
            const error = new Error(event.message || 'The NSD analysis worker failed to load.');
            pendingNsdWorkerRequests.forEach(request => request.reject(error));
            pendingNsdWorkerRequests.clear();
          };
        }

        const id = ++nextNsdWorkerRequestId;
        return new Promise((resolve, reject) => {
          pendingNsdWorkerRequests.set(id, { resolve, reject });
          try {
            nsdParserWorker.postMessage({ id, action, ...payload });
          } catch (error) {
            pendingNsdWorkerRequests.delete(id);
            reject(error);
          }
        });
      } catch (error) {
        nsdParserWorkerUnavailable = true;
        return Promise.reject(error);
      }
    }

    function createPagerControls(key, totalItems, pageSize, itemLabel, onPageChange) {
      const pageCount = Math.ceil(totalItems / pageSize);
      if (pageCount <= 1) return null;

      const page = Math.min(paginatedTablePages.get(key) || 0, pageCount - 1);
      paginatedTablePages.set(key, page);
      const controls = document.createElement('div');
      controls.className = 'flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600';
      controls.setAttribute('role', 'navigation');
      controls.setAttribute('aria-label', `${itemLabel} pagination`);

      const range = document.createElement('span');
      const firstItem = page * pageSize + 1;
      const lastItem = Math.min(totalItems, firstItem + pageSize - 1);
      range.textContent = `Showing ${firstItem.toLocaleString()}–${lastItem.toLocaleString()} of ${totalItems.toLocaleString()} ${itemLabel} · Page ${page + 1} of ${pageCount}`;

      const buttons = document.createElement('div');
      buttons.className = 'flex items-center gap-1';
      [
        ['First', 0],
        ['Previous', page - 1],
        ['Next', page + 1],
        ['Last', pageCount - 1]
      ].forEach(([label, targetPage]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50';
        button.textContent = label;
        button.disabled = targetPage < 0 || targetPage >= pageCount || targetPage === page;
        button.addEventListener('click', () => {
          paginatedTablePages.set(key, targetPage);
          onPageChange(targetPage);
        });
        buttons.append(button);
      });

      controls.append(range, buttons);
      return controls;
    }

    function paginateRenderedTables() {
      let tableIndex = 0;
      document.querySelectorAll('#resultsView table').forEach(table => {
        const body = table.tBodies[0];
        if (!body) return;
        const rows = Array.from(body.rows);
        if (rows.length <= NSD_TABLE_PAGE_ROWS) return;

        const key = `table:${tableIndex}`;
        const controlsId = `table-pagination-${tableIndex++}`;
        const page = Math.min(paginatedTablePages.get(key) || 0, Math.ceil(rows.length / NSD_TABLE_PAGE_ROWS) - 1);
        paginatedTablePages.set(key, page);
        const renderPage = pageNumber => {
          body.replaceChildren(...rows.slice(pageNumber * NSD_TABLE_PAGE_ROWS, (pageNumber + 1) * NSD_TABLE_PAGE_ROWS));
          document.getElementById(controlsId)?.remove();
          const controls = createPagerControls(key, rows.length, NSD_TABLE_PAGE_ROWS, 'rows', renderPage);
          if (controls) {
            controls.id = controlsId;
            table.parentNode.insertBefore(controls, table.nextSibling);
          }
        };
        renderPage(page);
      });
    }

    function paginateRenderedText() {
      const targets = document.querySelectorAll('#resultsView pre, #resultsView [id^="content-sec"]');
      targets.forEach((target, index) => {
        const targetKey = target.id || `pre-${index}`;
        const controlsId = `text-pagination-${targetKey}`;
        document.getElementById(controlsId)?.remove();
        if (Array.from(target.children).some(child => child.tagName !== 'BR')) return;

        const text = Array.from(target.childNodes)
          .map(node => node.nodeType === Node.ELEMENT_NODE && node.nodeName === 'BR' ? '\n' : node.textContent || '')
          .join('') || target.textContent || '';
        if (!text) return;

        const pageStarts = [0];
        let lineCount = 1;
        let newlineIndex = text.indexOf('\n');
        while (newlineIndex !== -1) {
          lineCount++;
          if (lineCount % NSD_TEXT_PAGE_LINES === 1 && newlineIndex + 1 < text.length) {
            pageStarts.push(newlineIndex + 1);
          }
          newlineIndex = text.indexOf('\n', newlineIndex + 1);
        }
        if (text.endsWith('\n')) lineCount--;
        if (lineCount <= NSD_TEXT_PAGE_LINES) return;

        const key = `text:${targetKey}`;
        const renderPage = page => {
          const start = pageStarts[page];
          const end = pageStarts[page + 1] ?? text.length;
          target.textContent = text.slice(start, end);
          document.getElementById(controlsId)?.remove();
          const controls = createPagerControls(key, lineCount, NSD_TEXT_PAGE_LINES, 'lines', renderPage);
          if (controls) {
            controls.id = controlsId;
            target.parentNode.insertBefore(controls, target.nextSibling);
          }
        };
        renderPage(paginatedTablePages.get(key) || 0);
      });
    }
    const NSD_PREVIEW_SECTIONS = [
      { group: 'thread', id: 'wrapperThreadSummary', label: 'Process and thread summary' },
      { group: 'thread', id: 'wrapperOpenDb', label: 'Open databases' },
      { group: 'thread', id: 'wrapperCollections', label: 'Collections and views' },
      { group: 'thread', id: 'wrapperHandleTable', label: 'Process handle table' },
      { group: 'thread', id: 'wrapperMmOsStructure', label: 'MM/OS structure information' },
      { group: 'thread', id: 'wrapperProcMemory', label: 'Process memory', platformLabels: { ibmi: 'Joblocks' } },
      { group: 'thread', id: 'wrapperTop10', label: 'Top 10 process memory blocks' },
      { group: 'thread', id: 'wrapperStackDump', label: 'Stack frames dump' },
      { group: 'thread', id: 'wrapperVirtualThreads', label: 'Virtual threads' },
      { group: 'clientServer', id: 'wrapperCsLocalDisks', label: 'Disk information' },
      { group: 'clientServer', id: 'wrapperCsDirectoryListing', label: 'Directory listing' },
      { group: 'clientServer', id: 'wrapperCsSystemInfo', label: 'System information' },
      { group: 'clientServer', id: 'wrapperCsUserEnvironment', label: 'User environment' },
      { group: 'clientServer', id: 'wrapperCsNotesIni', label: 'Notes.ini' },
      { group: 'clientServer', id: 'wrapperCsLastLog', label: 'Last log entries' },
      { group: 'clientServer', id: 'wrapperCsMemory', label: 'Memory', platformLabels: { ibmi: 'PTF Groups' } },
      { group: 'clientServer', id: 'wrapperCsProcessList', label: 'Process list', platformLabels: { ibmi: 'Current Process' } },
      { group: 'clientServer', id: 'wrapperCsActiveUsers', label: 'Active users' },
      { group: 'clientServer', id: 'wrapperCsShutdownHangProcesses', label: 'PID.NBF' },
      { group: 'clientServer', id: 'wrapperCsJoblog', label: 'Joblog', platforms: ['ibmi'] },
      { group: 'clientServer', id: 'wrapperCsServerInfos', label: 'Server information' },
      { group: 'clientServer', id: 'wrapperCsServerStats', label: 'Server statistics' },
      { group: 'clientServer', id: 'wrapperCsSharedHandleTables', label: 'Shared handle tables' },
      { group: 'clientServer', id: 'wrapperCsSharedMemoryStats', label: 'Shared memory statistics' },
      { group: 'clientServer', id: 'wrapperCsTop10Shared', label: 'Top 10 shared memory blocks' },
      { group: 'debug', id: 'wrapperDebugSynthesis', label: 'Diagnostic summary' },
      { group: 'debug', id: 'wrapperDebugThirdPartyRecommendation', label: 'Third-party software assessment' },
      { group: 'debug', id: 'wrapperDebugMemoryRecommendation', label: 'Memory failure assessment' },
      { group: 'debug', id: 'wrapperDebugAbtermRecommendation', label: 'Abnormal termination assessment' },
      { group: 'debug', id: 'wrapperDebugAgentRecommendation', label: 'Agent crash assessment' },
      { group: 'debug', id: 'wrapperDebugActionPlan', label: 'Recommended actions' },
      { group: 'debug', id: 'wrapperDebugParameters', label: 'Platform-compatible parameters' },
      { group: 'debug', id: 'wrapperDebugCatalog', label: 'Debug catalog' },
      { group: 'debug', id: 'wrapperDebugCustomerNotes', label: 'Customer notes' }
    ];
    let globalCollectionsList = [];
    let globalCollectionUsersList = [];
    let currentCollectionsScope = 'process'; // 'process' (associated with affected process) or 'all'
    let globalNotesIniItems = [];
    let globalNotesIniHasSection = false;
    let globalNotesIniPath = '';
    let globalProcessListRows = [];
    let globalProcessListRawText = '';
    let globalActiveUserRows = [];
    let globalActiveUsersRawText = '';
    let globalShutdownHangProcessRows = [];
    let globalShutdownHangProcessRawText = '';
    let globalMemoryItems = [];
    let globalDirectoryListings = [];
    let globalServerInfoItems = [];
    let globalServerStatsData = { categories: {}, totalCount: 0, rawText: '' };
    let currentSelectedStatsCategory = 'ALL';
    let globalSharedHandleTableItems = [];
    let globalSharedMemoryStatsRows = [];
    let globalSharedMemoryStatsItems = [];
    let globalTop10SharedData = { sections: [], rawText: '' };

    // Standardized HCL / IBM Domino Debug Parameters Catalog
    const DOMINO_DEBUG_CATALOG = [
      { category: 'Messaging & Mail', param: 'DEBUG_ROUTER', value: '1', defaultValues: '1, 2, 3', desc: 'Logs details of mail delivery, routing decision logic, mailbox (MAIL.BOX) operations, and transfer attempts.', taskKeywords: ['router', 'nrouter'] },
      { category: 'Messaging & Mail', param: 'SMTPDebug', value: '1', defaultValues: '1, 2, 3, 4', desc: 'Traces inbound and outbound SMTP commands, status codes, and network exchanges.', taskKeywords: ['smtp', 'nsmtp', 'router', 'nrouter'] },
      { category: 'Messaging & Mail', param: 'SMTPDebugLevel', value: '3', defaultValues: '1, 2, 3, 4', desc: 'Sets SMTP debug verbosity level.', taskKeywords: ['smtp', 'nsmtp'] },
      { category: 'Messaging & Mail', param: 'SMTPSaveImportErrors', value: '1', defaultValues: '1, 3', desc: 'Captures raw RFC 822/2822 message streams to disk when an inbound SMTP message fails to parse or write to MAIL.BOX.', taskKeywords: ['smtp', 'nsmtp', 'router'] },
      { category: 'Messaging & Mail', param: 'DEBUG_POP3', value: '1', defaultValues: '1', desc: 'Logs authentication attempts, session life cycles, and command exchanges for POP3.', taskKeywords: ['pop3', 'npop3'] },
      { category: 'Messaging & Mail', param: 'DEBUG_IMAP', value: '1', defaultValues: '1, 2', desc: 'Traces IMAP client requests, folder synchronization, search commands, and UID mapping.', taskKeywords: ['imap', 'nimap'] },
      { category: 'Messaging & Mail', param: 'DEBUG_IMAP_SEARCH', value: '1', defaultValues: '1, 2', desc: 'Traces IMAP search queries and result sets.', taskKeywords: ['imap', 'nimap'] },
      { category: 'Directory Services', param: 'LDAPDebug', value: '7', defaultValues: '1, 2, 3, 4, 7', desc: 'Controls verbose debugging for Domino LDAP search filters, attribute mapping, and bind operations.', taskKeywords: ['ldap', 'nldap'] },
      { category: 'Directory Services', param: 'DEBUG_DIRASSIST', value: '1', defaultValues: '1', desc: 'Logs Directory Assistance resolution steps, failover routing, and remote LDAP lookups.', taskKeywords: ['dirassist', 'names', 'router', 'server'] },
      { category: 'Directory Services', param: 'DEBUG_NAMELOOKUP', value: '1', defaultValues: '1', desc: 'Tracks name lookup calls (NAMELookup) against view indexes in NAMES.NSF.', taskKeywords: ['names', 'router', 'http', 'server'] },
      { category: 'Database & Indexing', param: 'DEBUG_UPDATE', value: '1', defaultValues: '1', desc: 'Outputs step-by-step processing during view index rebuilds and full-text indexing performed by Update.', taskKeywords: ['update', 'nupdate'] },
      { category: 'Database & Indexing', param: 'DEBUG_UPDALL', value: '1', defaultValues: '1', desc: 'Detailed execution trace for Updall indexing and folder maintenance.', taskKeywords: ['updall', 'nupdall'] },
      { category: 'Database & Indexing', param: 'DEBUG_NIF', value: '1', defaultValues: '1', desc: 'Traces Notes Index Facility (NIF) operations, view navigation, dynamic expansion, and index corruption.', taskKeywords: ['nif', 'update', 'updall', 'server'] },
      { category: 'Database & Indexing', param: 'DEBUG_NIF_EXPAND', value: '1', defaultValues: '1', desc: 'Traces dynamic view categorization expansion and collapse in NIF.', taskKeywords: ['nif', 'update', 'server'] },
      { category: 'Database & Indexing', param: 'DEBUG_COMPACT', value: '1', defaultValues: '1', desc: 'Displays compaction stages, space recovery metrics, and document stub purges during Compact.', taskKeywords: ['compact', 'ncompact'] },
      { category: 'Database & Indexing', param: 'Log_Archiving', value: '1', defaultValues: '0 to 10+', desc: 'Logs automatic database archiving operations and document selection criteria.', taskKeywords: ['archive', 'compact', 'amgr'] },
      { category: 'Web & HTTP', param: 'HTTPEnableThreadDebug', value: '1', defaultValues: '1', desc: 'Enables HTTP thread debugging for troubleshooting Domino HTTP task behavior.', taskKeywords: ['http', 'nhttp'] },
      { category: 'Web & HTTP', param: 'DEBUG_SSL_ALL', value: '2', defaultValues: '1, 2, 3', desc: 'Captures SSL/TLS connection negotiations, certificate validation errors, key exchanges, and ciphers.', taskKeywords: ['http', 'ssl', 'tls', 'smtp', 'ldap'] },
      { category: 'Web & HTTP', param: 'DEBUG_DWA', value: '1', defaultValues: '1', desc: 'Debugs Domino Web Access / iNotes Webmail client interactions, JSON payloads, and preferences.', taskKeywords: ['http', 'dwa', 'inotes'] },
      { category: 'Web & HTTP', param: 'DEBUG_INOTES', value: '1', defaultValues: '1', desc: 'Traces iNotes web client request processing.', taskKeywords: ['http', 'inotes'] },
      { category: 'Replication', param: 'DEBUG_REPL', value: '1', defaultValues: '1', desc: 'Logs database replication routines, document modification flags, deletion stubs, and history mismatches.', taskKeywords: ['replica', 'nreplica'] },
      { category: 'Replication', param: 'DEBUG_CLUST_REP', value: '1', defaultValues: '1', desc: 'Provides details on real-time event-driven cluster replication between Domino cluster peers.', taskKeywords: ['clrepl', 'cluster', 'replica'] },
      { category: 'Administration & Security', param: 'DEBUG_ADMINP', value: '1', defaultValues: '1', desc: 'Tracks Administration Process task processing for rename, delete, and ACL propagation requests.', taskKeywords: ['adminp', 'nadminp'] },
      { category: 'Administration & Security', param: 'Debug_AM_Verbose', value: '1', defaultValues: '1', desc: 'Logs Agent Manager scheduling queues, trigger evaluations, and agent security checks.', taskKeywords: ['amgr', 'namgr', 'agent'] },
      { category: 'Administration & Security', param: 'DEBUG_AGENT_MANAGER', value: '1', defaultValues: '1', desc: 'Verbose background agent execution and schedule tracing.', taskKeywords: ['amgr', 'namgr'] },
      { category: 'Administration & Security', param: 'DEBUG_IDV_TRACE', value: '1', defaultValues: '1', desc: 'Debugs ID Vault sync requests, password resets, and user ID upload/download operations.', taskKeywords: ['idv', 'vault', 'server'] },
      { category: 'Administration & Security', param: 'JavaUserOptionsFile', value: 'C:\\Domino\\Data\\javaoptions.txt', defaultValues: 'Path to text file', desc: 'Points to a text file containing JVM flags (e.g., -Djava.security.debug=all) for Java agents and servlets.', taskKeywords: ['amgr', 'http', 'jvm', 'java'] },
      { category: 'Console & Logging', param: 'DEBUG_OUTFILE', value: 'C:\\Domino\\Data\\domino_debug.txt', defaultValues: 'File path', desc: 'Redirects all console debug output into a designated disk file, preventing console freeze.', taskKeywords: ['all', 'server'] },
      { category: 'Console & Logging', param: 'DEBUG_CONSOLE', value: '1', defaultValues: '1', desc: 'Forces debug trace output directly to the live server console window.', taskKeywords: ['all', 'server'] },
      { category: 'Console & Logging', param: 'DEBUG_THREADID', value: '1', defaultValues: '1', desc: 'Prepends the active process ID (PID) and Thread ID (TID) to every logged console line.', taskKeywords: ['all', 'server', 'crash', 'hang'] },
      { category: 'Console & Logging', param: 'CONSOLE_LOG_ENABLED', value: '1', defaultValues: '1', desc: 'Ensures continuous console logging to console.log in IBM_TECHNICAL_SUPPORT.', taskKeywords: ['all', 'server'] },
      { category: 'Hang & Lockups', param: 'Debug_Capture_Timeout', value: '1', defaultValues: '1', desc: 'Captures semaphore timeout blocks and contention directly into semdebug.txt.', taskKeywords: ['hang', 'lock', 'semaphore'] },
      { category: 'Hang & Lockups', param: 'Debug_Show_Timeout', value: '1', defaultValues: '1', desc: 'Displays semaphore timeout occurrences on the live server console.', taskKeywords: ['hang', 'lock'] },
      { category: 'Shared Memory', param: 'DEBUG_SHMEM_ACCESS', value: '1', defaultValues: '1', desc: 'Logs detailed shared memory segment attachment events for diagnosing Error 48.', taskKeywords: ['error48', 'shmem', 'memory'] }
    ];

    function renderCatalogTable(items) {
      const tbody = document.getElementById('catalogTableBody');
      if (!tbody) return;

      const catalogData = items || DOMINO_DEBUG_CATALOG;
      if (!catalogData || catalogData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" class="p-3 text-center text-slate-500 font-sans text-xs">No parameters matching filter.</td></tr>`;
        return;
      }

      const configuredParameters = getConfiguredDebugParameterNames();
      let html = '';
      catalogData.forEach(item => {
        const alreadyConfigured = configuredParameters.has(item.param.toLowerCase());
        html += `
          <tr class="hover:bg-slate-50/80 transition">
            <td class="p-2 font-sans text-[11px] text-slate-600 align-top whitespace-nowrap">${nsdEscapeHtml(item.category)}</td>
            <td class="p-2 font-mono font-bold text-teal-950 align-top">
              <span class="text-teal-800 font-bold">${nsdEscapeHtml(item.param)}</span>
              <div class="font-sans font-normal text-[10px] text-slate-500 mt-0.5 line-clamp-2" title="${nsdEscapeHtml(item.desc)}">${nsdEscapeHtml(item.desc)}</div>
            </td>
            <td class="p-2 font-mono text-slate-700 align-top whitespace-nowrap text-[11px]">${nsdEscapeHtml(
              /path/i.test(item.defaultValues || '') ? getDebugCatalogValue(item, currentAnalysisData) : item.defaultValues || item.value
            )}</td>
            <td class="p-2 text-right align-top whitespace-nowrap">
              <button type="button" ${alreadyConfigured ? 'disabled title="Already present in the NSD notes.ini"' : `onclick="addParamToActivePlan('${nsdEscapeHtml(item.param)}')"`} class="px-2 py-1 rounded ${alreadyConfigured ? 'bg-slate-100 text-slate-500 border border-slate-200 cursor-not-allowed' : 'bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-300'} text-[10px] font-sans font-semibold transition flex items-center gap-1 ml-auto">
                ${alreadyConfigured ? '<i class="fa-solid fa-check text-[9px]"></i> Already set' : '<i class="fa-solid fa-plus text-[9px]"></i> Add'}
              </button>
            </td>
          </tr>
        `;
      });
      tbody.innerHTML = html;
    }

    function getConfiguredDebugParameterNames(data = currentAnalysisData) {
      const items = data?.clientServerData?.notesIni?.items || [];
      return new Set(items.map(item => String(item.parameter || '').trim().toLowerCase()).filter(Boolean));
    }

    function filterCatalogTable() {
      const q = (document.getElementById('filterCatalogParamInput')?.value || '').toLowerCase().trim();
      if (!q) {
        renderCatalogTable(DOMINO_DEBUG_CATALOG);
        return;
      }
      const filtered = DOMINO_DEBUG_CATALOG.filter(it =>
        it.param.toLowerCase().includes(q) ||
        it.category.toLowerCase().includes(q) ||
        (it.desc && it.desc.toLowerCase().includes(q)) ||
        (it.taskKeywords && it.taskKeywords.some(kw => kw.toLowerCase().includes(q)))
      );
      renderCatalogTable(filtered);
    }

    function addParamToActivePlan(paramName) {
      if (getConfiguredDebugParameterNames().has(paramName.trim().toLowerCase())) {
        nsdShowToast(`${paramName} is already present in notes.ini and will not be recommended again.`, 'info');
        return;
      }

      if (!currentActiveDebugPlan) {
        currentActiveDebugPlan = {
          targetTask: currentAnalysisData?.faultProcess || 'Server',
          conditionType: currentAnalysisData?.conditionType || 'GENERAL',
          rationale: 'Manual administrator parameter selection',
          detailedAdvice: 'Appended custom parameter to active plan.',
          actionSteps: [],
          params: []
        };
      }

      const existing = currentActiveDebugPlan.params.find(p => p.param.toLowerCase() === paramName.toLowerCase());
      if (existing) {
        nsdShowToast(`Parameter ${paramName} is already in the debug plan.`, 'info');
        return;
      }

      const catalogEntry = DOMINO_DEBUG_CATALOG.find(p => p.param.toLowerCase() === paramName.toLowerCase());
      if (catalogEntry) {
        currentActiveDebugPlan.params.push({
          param: catalogEntry.param,
          value: getDebugCatalogValue(catalogEntry, currentAnalysisData),
          purpose: catalogEntry.desc
        });
      } else {
        currentActiveDebugPlan.params.push({
          param: paramName,
          value: '1',
          purpose: 'Custom debug parameter'
        });
      }

      updateDebugPlanUI();
      nsdShowToast(`Added ${paramName} to recommended plan!`, 'success');
    }

    function removeParamFromActivePlan(paramName) {
      if (!currentActiveDebugPlan || !currentActiveDebugPlan.params) return;
      currentActiveDebugPlan.params = currentActiveDebugPlan.params.filter(p => p.param.toLowerCase() !== paramName.toLowerCase());
      updateDebugPlanUI();
      nsdShowToast(`Removed ${paramName} from plan.`, 'info');
    }

    function getPlatformDataDirectory(data) {
      const reportedDirectory = data?.platformData?.header?.dataDir ||
        data?.metadata?.dataDir ||
        data?.clientServerData?.dataDir;
      const windows = /\bWindows\b/i.test(data?.metadata?.platform || '');
      const directory = reportedDirectory ?
        String(reportedDirectory).trim().replace(/[\\\/]+$/, '') :
        windows ? 'C:\\Domino\\Data' : '/local/notesdata';
      return windows ? directory.replace(/\//g, '\\') : directory.replace(/\\/g, '/');
    }

    function getDebugCatalogValue(item, data) {
      if (!['DEBUG_OUTFILE', 'JavaUserOptionsFile'].includes(item.param)) return item.value || '1';
      const platform = data?.metadata?.platform || '';
      const windows = /\bWindows\b/i.test(platform);
      const directory = getPlatformDataDirectory(data);
      const separator = windows ? '\\' : '/';
      const fileName = item.param === 'DEBUG_OUTFILE' ? 'domino_debug.txt' : 'javaoptions.txt';
      return `${directory}${separator}${fileName}`;
    }

    function extractThirdPartySoftwareEvidence(data, fullText = '') {
      const evidence = [];
      const candidates = new Map();
      const extensionAddins = new Map();
      const coreDominoProcesses = new Set([
        'nserver', 'nhttp', 'nupdate', 'nupdall', 'nrouter', 'nreplica', 'namgr',
        'ncompact', 'nfixup', 'nadminp', 'nsmtp', 'nldap', 'ncollect', 'nlogasio',
        'nnotes', 'nlsxbe', 'nlsx', 'nxml', 'notes', 'server', 'http', 'update',
        'updall', 'router', 'replica', 'amgr', 'compact', 'fixup', 'adminp', 'smtp',
        'ldap', 'collect', 'kernel32', 'ntdll', 'user32', 'advapi32', 'ws2_32',
        'rpcrt4', 'sechost', 'bcrypt', 'crypt32', 'gdi32', 'msvcrt', 'ucrtbase',
        'svchost', 'services', 'system', 'lsass', 'wininit', 'csrss', 'explorer',
        'conhost', 'smss', 'winlogon', 'dllhost', 'spoolsv', 'libc', 'libpthread',
        'libstdc++', 'libgcc_s', 'libdl', 'librt', 'ld-linux', 'libsystem',
        'libsystem_kernel', 'libsystem_pthread', 'libsystem_platform', 'libsystem_c'
      ]);
      const knownThirdPartyNames = /\b(?:VVPC70|nSMDreal(?:\.EXE)?|avhdrv|smdcm|ln6dbBackup|SMDext)\b/ig;

      const candidateNames = line => {
        const found = [];
        for (const match of String(line || '').matchAll(knownThirdPartyNames)) found.push(match[0]);
        for (const match of String(line || '').matchAll(/(?:[a-z]:[\\/]|\\\\[^\s]+\\|\/)?([a-z0-9_.-]+\.(?:exe|dll|so|dylib))\b/ig)) {
          found.push(match[1]);
        }
        const normalizedNames = new Map();
        found.forEach(name => {
          const clean = name.split(/[\\/]/).pop();
          const stem = clean.replace(/\.(?:exe|dll|so|dylib)$/i, '').toLowerCase();
          if (!normalizedNames.has(stem)) normalizedNames.set(stem, clean);
        });
        return Array.from(normalizedNames.values()).filter(name => {
          const stem = name.replace(/\.(?:exe|dll|so|dylib)$/i, '').toLowerCase();
          return !coreDominoProcesses.has(stem);
        });
      };

      const addEvidence = (source, rawLine, kind, isDirect = false) => {
        const line = String(rawLine || '').trim();
        if (!line) return;
        const names = candidateNames(line);
        names.forEach(name => {
          const key = name.replace(/\.(?:exe|dll|so|dylib)$/i, '').toLowerCase();
          if (!candidates.has(key)) candidates.set(key, name);
        });
        const key = `${source}\n${line}`;
        if (!evidence.some(item => item.key === key)) {
          evidence.push({ key, source, line, kind, candidates: names, direct: isDirect && names.length > 0 });
        }
      };

      const lines = raw => String(raw || '').split(/\r?\n/);
      const notesIni = data?.clientServerData?.notesIni?.rawText || '';
      for (const line of lines(notesIni)) {
        if (!/^\s*EXTMGR_ADDINS\s*=/i.test(line)) continue;
        const value = line.slice(line.indexOf('=') + 1).trim();
        for (const addin of value.split(/[;,]+/).map(entry => entry.trim()).filter(Boolean)) {
          const name = addin.replace(/^["']|["']$/g, '').split(/[\\/]/).pop();
          const stem = name.replace(/\.(?:exe|dll|so|dylib)$/i, '').toLowerCase();
          if (!name || coreDominoProcesses.has(stem)) continue;
          extensionAddins.set(stem, name);
          if (!candidates.has(stem)) candidates.set(stem, name);
        }
        addEvidence('notes.ini — EXTMGR_ADDINS', line, 'Extension Manager registration');
      }

      const mmOsText = data?.mmOsData?.rawSection || '';
      for (const line of lines(mmOsText)) {
        if (/PANIC:\s*Process\b.*has\s+terminated\s+abnormally/i.test(line)) {
          addEvidence('NSD MM/OS', line, 'Abnormal process termination', true);
        }
      }

      const fatalHeader = data?.fatalThreadHeader || '';
      for (const line of lines(fatalHeader)) {
        if (/FATAL\s+THREAD|Panic/i.test(line) && candidateNames(line).length) {
          addEvidence('NSD fatal thread banner', line, 'Fatal thread process', true);
        }
      }
      for (const line of lines(data?.stackFramesDump || '')) {
        if (candidateNames(line).length) {
          addEvidence('NSD fatal thread stack', line, 'Third-party module in fatal stack');
        }
      }

      const consoleText = data?.clientServerData?.lastLog || '';
      const consoleLines = lines(consoleText).filter(line => line.trim());
      for (const line of consoleLines) {
        if (candidateNames(line).length && /\b(?:panic|fatal|crash|abnormal|terminated|exception|failed|failure)\b/i.test(line)) {
          const namesAbnormalTermination = /(?:PANIC:\s*Process|has\s+terminated\s+abnormally)/i.test(line);
          addEvidence('NSD console log', line, 'Console failure message', namesAbnormalTermination);
        }
      }
      const lastConsoleLine = consoleLines[consoleLines.length - 1];
      if (lastConsoleLine && candidateNames(lastConsoleLine).length) {
        addEvidence('NSD console log', lastConsoleLine, 'Last captured console message before the NSD');
      }

      const semaphoreLinePattern = /^[^\r\n]*\b(?:semdebug|semaphore|timed?\s*out|deadlock|lock contention)\b[^\r\n]*/gim;
      for (const match of String(fullText || '').matchAll(semaphoreLinePattern)) {
        if (candidateNames(match[0]).length) {
          addEvidence('NSD semaphore/SEMDEBUG evidence', match[0], 'Third-party semaphore or lock evidence');
        }
      }

      const systemInfo = data?.platformData?.systemInfo;
      const systemInfoText = [
        data?.clientServerData?.systemInfo || '',
        typeof systemInfo === 'string' ? systemInfo : systemInfo?.raw || '',
        ...(Array.isArray(systemInfo?.ptfGroups) ? systemInfo.ptfGroups : [])
      ].filter(Boolean).join('\n');
      const systemDetails = [];
      for (const line of lines(systemInfoText)) {
        if (/\b(?:operating\s+system|OS\s+version|version|release|build|PTF|patch|hotfix|fix\s*pack)\b/i.test(line.trim())) {
          systemDetails.push(line.trim());
          if (systemDetails.length >= 8) break;
        }
      }

      const directEvidence = evidence.some(item => item.direct);
      const correlatedFatalAddin = Array.from(extensionAddins.keys()).some(addin =>
        evidence.some(item => item.source === 'NSD fatal thread stack' &&
          item.candidates.some(name => name.replace(/\.(?:exe|dll|so|dylib)$/i, '').toLowerCase() === addin))
      );
      return {
        candidates: Array.from(candidates.values()),
        extensionAddins: Array.from(extensionAddins.values()),
        evidence: evidence.map(({ source, line, kind, candidates: names, direct }) => ({
          source, line, kind, candidates: names, direct
        })),
        directEvidence: directEvidence || correlatedFatalAddin,
        platform: data?.metadata?.platform || 'Unknown',
        dominoVersion: data?.metadata?.dominoVersion || 'Unknown',
        serverName: data?.metadata?.serverName || 'Unknown',
        incidentType: data?.conditionType || 'Unknown',
        process: data?.faultProcess || 'Unknown',
        processId: data?.processPid || 'Unknown',
        threadId: data?.threadId || 'Unknown',
        systemDetails
      };
    }

    function formatThirdPartySoftwareRecommendation(report) {
      const lines = [
        '1. ISSUE SUMMARY & ROOT CAUSE ASSESSMENT',
        report.directEvidence && report.candidates.length ?
          `NSD evidence directly associates ${report.candidates.join(', ')} with the fatal-thread or abnormal-termination evidence. This strongly implicates third-party software in the incident, but does not by itself prove a vendor defect; validate by controlled isolation and vendor review.` :
          report.candidates.length ?
            `Third-party component(s) detected: ${report.candidates.join(', ')}. The captured evidence does not establish that they triggered the Domino crash; treat them as leads, not a confirmed root cause.` :
            'No third-party process or module was directly identified in the captured evidence. Do not attribute this crash to external software without additional supporting evidence.',
        '',
        '2. EVIDENCE BREAKDOWN'
      ];
      if (report.evidence.length) {
        report.evidence.forEach(item => {
          lines.push(`- ${item.source} (${item.kind}${item.candidates.length ? `; candidate: ${item.candidates.join(', ')}` : ''}):`);
          lines.push(`  > ${item.line}`);
        });
      } else {
        lines.push('- No matching third-party binary, Extension Manager registration, fatal-thread, abnormal-termination, or semaphore evidence was found in the parsed NSD sections.');
      }
      lines.push(
        report.extensionAddins.length ?
          `- Extension Manager status: ${report.extensionAddins.join(', ')} is registered through EXTMGR_ADDINS in the captured notes.ini. Registration alone does not prove causation.` :
          '- Extension Manager status: no EXTMGR_ADDINS registration was identified in the captured notes.ini. This does not rule out an external service or injected hook.',
        report.candidates.length && !report.extensionAddins.length ?
          '- External process/module status: a candidate appears in NSD crash or console evidence, but the NSD alone may not establish whether it was loaded as a hook, run as a service, or injected by another product; confirm with the process owner and vendor.' :
          '- External service/hook status: no separate service registration was confirmed by this NSD analysis.',
        `- Incident context: ${report.incidentType}; process ${report.process} (PID ${report.processId}, TID ${report.threadId}); ${report.platform}; Domino ${report.dominoVersion}.`,
        report.systemDetails.length ?
          `- Captured OS/build/patch context:\n${report.systemDetails.map(line => `  > ${line}`).join('\n')}` :
          '- OS patch/build details were not extracted into this summary; review the NSD Sysinfo/System Information section before vendor escalation.',
        '',
        '3. IMMEDIATE ISOLATION STEPS (CUSTOMER ACTIONS)',
        report.extensionAddins.length ?
          `- In an approved maintenance window, back up notes.ini and temporarily bypass only the suspect add-in entry (${report.extensionAddins.join(', ')}). If EXTMGR_ADDINS contains other required add-ins, remove only the suspect token; otherwise comment out the specific setting (for example, ;EXTMGR_ADDINS=SMDext). Restart Domino and record the exact change and time.` :
          '- If evidence identifies an external service, hook, antivirus, backup, or monitoring component, coordinate a controlled pause or isolation test with the system/security owner and the software vendor; do not disable protection or services without approval.',
        '- If a security product is implicated, ask the security and product vendors to review narrowly scoped exclusions for the Domino executable (for example, nserver.exe) and Domino data directory (for example, Notes\\Data). Do not apply broad exclusions or weaken endpoint protection without written security approval.',
        '- Compare stability under representative workload with the suspected component isolated, preferably in a test environment or approved maintenance window. Re-enable it promptly if the test is inconclusive, and document results.',
        '',
        '4. VENDOR ESCALATION GUIDANCE',
        '- Open a case with the third-party software vendor and provide the complete NSD (for example, nsd_<platform>_<host>_<date>.log), the exact fatal thread and stack, and the faulting memory offset/address if present in the NSD.',
        `- Include the third-party product name/build, Domino version (${report.dominoVersion}), operating system/platform (${report.platform}), OS patch level, incident timestamp, and a concise reproduction/impact description.`,
        '- Ask the vendor to confirm compatibility with the installed Domino and operating-system versions and whether a hotfix, update, or known-issue workaround is available.',
        '',
        '5. ADDITIONAL DATA COLLECTION IF UNRESOLVED',
        '- If the crash recurs and the component cannot be isolated, collect a monitored capture using `nsd -monitor` from the Domino executable directory as appropriate for the platform and support guidance.',
        '- Capture the console log and relevant semaphore/SEMDEBUG data leading up to the incident, plus operating-system event/crash records and system configuration/patch details.',
        '- Review Troubleshooting Notes/Domino abnormal terminations on W32: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0026338',
        '',
        '6. REFERENCES FOR SUPPORT & SOFTWARE ENGINEERS',
        '- Collecting data for Lotus Domino server crash: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0028295',
        '- Troubleshooting Notes/Domino abnormal terminations on W32: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0026338'
      );
      return lines.join('\n');
    }

    function extractMemoryIssueEvidence(data, fullText = '') {
      const sourceText = String(fullText || '');
      const sourceLines = sourceText.split(/\r?\n/);
      const memorySignalPattern = /\b(?:insufficient memory|out of memory|out of private (?:handles|memory)|private handles|private memory|exceeded maximum limit of shared memory|maximum number of memory segments|pool is full|cannot allocate|allocation failure|memory exhaustion)\b/i;
      const corruptionPattern = /\b(?:invalid DFREE size|HandleBadFreeChain|invalid pool free chain|bad free chain|memory overwrite|memory corruption|access protected 107|checkmarkers panic|debug_checkmarkers)\b|(?:inconsistent|shifting).{0,30}\b(?:crash )?stack\b/i;
      const memorySignals = sourceLines.filter(line => memorySignalPattern.test(line)).slice(0, 12);
      for (const warning of data?.platformData?.memoryWarnings || []) {
        if (!memorySignals.includes(warning)) memorySignals.push(warning);
      }
      const corruptionSignals = sourceLines.filter(line => corruptionPattern.test(line)).slice(0, 12);
      const progressiveSignals = sourceLines.filter(line =>
        /\bIncremental Only\b|(?:memory|allocation|block).{0,40}\b(?:monotonic|progressive|incremental growth)\b/i.test(line)
      ).slice(0, 12);
      const poolRows = sourceLines.map(line => {
        const row = parseMemoryPoolLine(line.trim());
        return row ? { ...row, line: line.trim() } : null;
      }).filter(Boolean).filter(row =>
        /Static-DPOOL|Process Heap|^POOL\b|^Overall\b/i.test(row.type)
      );
      const memorySections = data?.platformData?.memorySections || [];
      for (const section of memorySections) {
        for (const line of String(section.content || '').split(/\r?\n/)) {
          if (!/\b(?:SIZE|ALLOC|%used|%free|Static-DPOOL|Process Heap)\b/i.test(line)) continue;
          const row = parseMemoryPoolLine(line.trim());
          if (row && !poolRows.some(existing => existing.line === line.trim())) {
            poolRows.push({ ...row, line: line.trim() });
          }
        }
      }

      const memoryBlocks = [];
      const addBlock = block => {
        const type = String(block?.typename || block?.type || '').trim();
        const totalSize = Number(String(block?.totalSize ?? block?.totalBytes ?? '').replace(/,/g, ''));
        const count = Number(String(block?.count ?? block?.allocations ?? '').replace(/,/g, ''));
        if (!type || !Number.isFinite(totalSize) || !Number.isFinite(count)) return;
        if (/\b(?:BLK_UBMBUFFER|BLK_LOCAL)\b|\b0x82cd\b/i.test(type)) return;
        if (totalSize <= 100 * 1024 * 1024 && count <= 1000) return;
        const line = String(block.line || `${type}: ${totalSize} bytes, ${count} allocations`).trim();
        if (!memoryBlocks.some(existing => existing.type.toLowerCase() === type.toLowerCase() && existing.line === line)) {
          memoryBlocks.push({ type, totalSize, count, line });
        }
      };
      for (const block of data?.platformData?.memoryBlocks || []) addBlock(block);
      for (const section of data?.top10Sections || []) {
        for (const block of section.rows || []) addBlock(block);
      }
      let blockCountFirst = false;
      for (const line of String(data?.top10Raw || '').split(/\r?\n/)) {
        if (/\bType\b/i.test(line) && /\bCount\b/i.test(line) && /\b(?:Total\s*)?Size\b/i.test(line)) {
          blockCountFirst = line.search(/\bCount\b/i) < line.search(/\b(?:Total\s*)?Size\b/i);
          continue;
        }
        const match = line.match(/^\s*(?:\[?0x[0-9a-f]+\]?|[0-9a-f]{3,6}h?)\s+([\d,]+)\s+([\d,]+)\s+.*?\b(BLK_[A-Z0-9_]+)\b/i);
        if (match) {
          const first = Number(match[1].replace(/,/g, ''));
          const second = Number(match[2].replace(/,/g, ''));
          addBlock({
            type: match[3],
            totalSize: blockCountFirst ? second : first,
            count: blockCountFirst ? first : second,
            line
          });
        }
      }

      const largeWorkingSets = [];
      const memoryFootprintEvidence = [];
      const footprintComponents = {};
      const bytesFor = (value, unit) => {
        const amount = Number(String(value).replace(/,/g, ''));
        const normalized = String(unit).toLowerCase();
        const multiplier = /^(?:gib|gb)$/.test(normalized) ? 1024 ** 3 :
          /^(?:mb)$/.test(normalized) ? 1024 ** 2 :
            /^(?:kb|kib)$/.test(normalized) ? 1024 :
              /^(?:bytes?)$/.test(normalized) ? 1 : 0;
        return amount * multiplier;
      };
      for (const line of sourceLines) {
        if (!/\b(?:working\s*set(?:\s*size)?|peak\s*working\s*set(?:\s*size)?|VmRSS|VmPeak|RSS)\b/i.test(line)) continue;
        const value = line.match(/([\d,.]+)\s*(bytes?|kB|KB|MB|GB|GiB|KiB)\b/i);
        if (!value) continue;
        if (bytesFor(value[1], value[2]) > 1024 ** 3) largeWorkingSets.push(line.trim());
      }
      for (const line of sourceLines) {
        const value = line.match(/\b(Shared Memory(?: Size)?|Directly Allocated(?: Memory)?|Process Heap(?: Memory)?|Total Memory Footprint)\s*[:=]\s*([\d,.]+)\s*(bytes?|kB|KB|MB|GB|GiB|KiB)\b/i);
        if (!value) continue;
        const label = value[1].toLowerCase();
        const component = /shared memory/.test(label) ? 'shared' :
          /directly allocated/.test(label) ? 'direct' :
            /process heap/.test(label) ? 'heap' : 'total';
        const bytes = bytesFor(value[2], value[3]);
        footprintComponents[component] = bytes;
        memoryFootprintEvidence.push(line.trim());
      }
      const aggregateFootprintBytes = footprintComponents.total ||
        (footprintComponents.shared && footprintComponents.direct && footprintComponents.heap ?
          footprintComponents.shared + footprintComponents.direct + footprintComponents.heap : 0);

      const poolNearLimit = poolRows.some(row =>
        /Static-DPOOL/i.test(row.type) && Number(String(row.size).replace(/,/g, '')) >= 1.7 * 1024 ** 3
      );
      const lowDpoolUse = poolRows.some(row =>
        /Static-DPOOL/i.test(row.type) && Number.parseFloat(row.usedPct) <= 60
      );
      const hasMemoryPressure = memorySignals.length > 0 || poolNearLimit || lowDpoolUse ||
        memoryBlocks.length > 0 || largeWorkingSets.length > 0 || aggregateFootprintBytes >= 1.7 * 1024 ** 3;
      const category = corruptionSignals.length ? 'C' :
        progressiveSignals.length ? 'B' :
          hasMemoryPressure ? 'A' : '';
      return {
        relevant: Boolean(category),
        category,
        memorySignals,
        corruptionSignals,
        progressiveSignals,
        poolRows,
        memoryBlocks,
        largeWorkingSets,
        memoryFootprintEvidence,
        aggregateFootprintBytes,
        lowDpoolUse,
        poolNearLimit
      };
    }

    function formatMemoryIssueRecommendation(report) {
      if (!report?.relevant) return '';
      const showHttpMitigation = ['HANG', 'CRASH'].includes(report.conditionType) &&
        /\bn?http(?:\.exe)?\b/i.test(report.faultProcess || '');
      const categoryNames = {
        A: 'Shared / Process Memory Exhaustion / Fragmentation',
        B: 'Memory Leak (Progressive Degradation)',
        C: 'Memory Overwrite / Corruption'
      };
      const formatQuoted = lines => lines.length ? lines.map(line => `  > ${line}`).join('\n') : '  - No matching evidence extracted.';
      const lines = [
        '1. ISSUE ASSESSMENT & SUSPECTED MEMORY FAILURE TYPE',
        `Primary category: ${report.category}. ${categoryNames[report.category]}. This is a diagnostic assessment, not proof of root cause; confirm against the original NSD and workload history.`,
        report.category === 'B' && !report.progressiveSignals.length ?
          'A single NSD cannot establish a progressive leak. Compare timestamped memory dumps before attributing growth to a leak.' : '',
        report.category === 'A' && report.lowDpoolUse ?
          'Static-DPOOL utilization near or below 60% can indicate fragmentation under the supplied assessment criteria; verify available contiguous capacity and allocation behavior before changing limits.' : '',
        '',
        '2. EVIDENCE BREAKDOWN FROM DIAGNOSTICS',
        'Memory stats (SIZE, ALLOC, and utilization):'
      ].filter(line => line !== '');
      lines.push(...report.poolRows.length ?
        report.poolRows.map(row => `- ${row.type}: SIZE=${row.size}, ALLOC=${row.alloc}, %used=${row.usedPct}; source: ${row.line}`) :
        ['- No parseable Static-DPOOL or Process Heap SIZE/ALLOC row was found.']);
      lines.push('Memory pressure / corruption indicators:', formatQuoted(report.memorySignals.concat(report.corruptionSignals)));
      lines.push(
        'Top block culprits (threshold: >100 MB or >1,000 allocations; BLK_UBMBUFFER and BLK_LOCAL excluded):',
        ...(report.memoryBlocks.length ?
          report.memoryBlocks.map(block => `- ${block.type}: ${block.totalSize.toLocaleString()} bytes, ${block.count.toLocaleString()} allocations; source: ${block.line}`) :
          ['- No qualifying non-exempt block was extracted.']),
        'OS process footprint (>1 GB working set / peak working set):',
        ...(report.largeWorkingSets.length ? report.largeWorkingSets.map(line => `- ${line}`) :
          ['- No process working-set value over 1 GB was identified in the captured NSD.']),
        'Shared + directly allocated + process heap footprint (investigate totals approaching / exceeding 2 GB):',
        ...(report.memoryFootprintEvidence.length ? report.memoryFootprintEvidence.map(line => `- ${line}`) :
          ['- No explicit aggregate memory-footprint metrics were identified.']),
        ...(report.aggregateFootprintBytes ? [
          `- Parsed aggregate: ${(report.aggregateFootprintBytes / (1024 ** 3)).toFixed(2)} GiB.`
        ] : [])
      );
      if (report.progressiveSignals.length) {
        lines.push('Possible longitudinal leak indicators:', ...report.progressiveSignals.map(line => `- ${line}`));
      }
      if (showHttpMitigation) {
        lines.push(
          '',
          '3. IMMEDIATE WORKAROUNDS & MITIGATION',
          '- For HTTP Out Of Private Memory, review with the Domino administrator and, if appropriate for the deployed version/workload, add the following to notes.ini and restart HTTP during an approved maintenance window:',
          '  INotesUseNotesMemory=0',
          '  HTTPUseNotesMemory=0',
          '- For pool sizing or block contention, search the exact block Typename in the HCL SPR/defect database; evaluate workload distribution (including home-server load) and verify whether a supported pool limit applies. Do not increase limits without confirming OS memory headroom.',
          '- If corruption is suspected, preserve the original NSD and avoid treating pool-size changes as a fix until the overwrite source is isolated.'
        );
      }
      const sectionOffset = showHttpMitigation ? 0 : -1;
      lines.push(
        '',
        `${4 + sectionOffset}. NEXT-STEP DATA COLLECTION & DEBUGGING ACTION PLAN`,
        'If a memory leak is suspected (periodic / gradual failure):',
        '- Configure a Domino Directory Program document: Program name `Server`; command line `-c "show memory dump"`; repeat every hour from startup until reproduction. Preserve files from IBM_TECHNICAL_SUPPORT (for example, memory_ServerName_YYYY_MM_DD@hh_mm_ss.dmp).',
        '- Analyze the collected dumps with LAZA: save them together, use “Annotate all memory dumps,” then “Analyze all annotated dumps”; inspect By Package and Block Type for “Incremental Only” growth and blocks exceeding 1.5 GB.',
        '- For targeted leak trapping (requires a clean, normal Domino shutdown; do not use nsd -kill), add the following to notes.ini, substituting the actual block type; if the block is 0x824b, specify 024b:',
        '  DEBUG_SHOWLEAKS=1',
        '  Debug_Trapleaks=<BlockType>',
        '  Debug_Trapleaks_ShowStack=1',
        '  DEBUG_DUMP_FULL_HANDLE_TABLE=1',
        '- For LotusScript leaks, consider `DEBUG_LS_BLKALLOC=2` to route LotusScript allocations through the Domino memory manager for tracking.',
        'If memory overwrite / corruption is suspected:',
        '- Add `Debug_checkmarkers=1` to notes.ini only with appropriate HCL/admin guidance. It can cause an immediate panic at detection time and help capture the offending stack before further corruption; special HCL Development debug binaries may be required for BBlock overwrite investigations.',
        '',
        `${5 + sectionOffset}. REFERENCE LINKS FOR ENGINEERS (SWE QUICK LINKS)`,
        '- LotusScript Memory Leak Troubleshooting: https://support.hcltechsw.com/kb_view.do?sysparm_article=KB0024398',
        '- Collecting data for Lotus Domino server crash: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0028295',
        '- Troubleshooting Notes/Domino abnormal terminations on W32: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0026338'
      );
      return lines.join('\n');
    }

    function extractAbtermEvidence(data, fullText = '') {
      const text = String(fullText || '');
      const mmOsText = String(data?.mmOsData?.rawSection || '');
      const mmOsLines = mmOsText.split(/\r?\n/);
      const terminationLines = mmOsLines.filter(line =>
        /PANIC:\s*Process\b.*has\s+terminated\s+abnormally/i.test(line)
      );
      const fallbackTerminationLines = terminationLines.length ? terminationLines :
        text.split(/\r?\n/).filter(line =>
          /PANIC:\s*Process\b.*has\s+terminated\s+abnormally/i.test(line)
        ).slice(0, 5);
      const processMonitorPattern = /\b(?:ProcessMonitorTask|CheckTheProcesses|OSFaultCleanupExt)\b|\bnnotes\.Panic\b/i;
      const stackSource = [
        String(data?.fatalThreadHeader || ''),
        String(data?.stackFramesDump || '')
      ].filter(Boolean).join('\n');
      const selectedStackLines = stackSource.split(/\r?\n/);
      const selectedMonitorLines = selectedStackLines.filter(line => processMonitorPattern.test(line));
      const processMonitorLines = (selectedMonitorLines.length ? selectedMonitorLines :
        text.split(/\r?\n/).filter(line => processMonitorPattern.test(line))).slice(0, 20);
      const terminationRecords = fallbackTerminationLines.map(line => {
        const match = line.match(/PANIC:\s*Process\s+(.+?)\s*\(\s*([^/)\s]+)\s*\/\s*([^)]+)\s*\)\s*has\s+terminated\s+abnormally/i);
        const fallback = line.match(/PANIC:\s*Process\s+(.+?)\s+has\s+terminated\s+abnormally/i);
        const rawPath = (match?.[1] || fallback?.[1] || '').trim().replace(/^["']|["']$/g, '');
        const process = rawPath.split(/[\\/]/).pop() || data?.faultProcess || '';
        return {
          line: line.trim(),
          path: rawPath,
          process,
          pid: match?.[2] || data?.processPid || '',
          hexPid: match?.[3] || '',
          coreDominoTask: /^(?:nserver|nhttp|nupdate|nupdall|nrouter|nreplica|namgr|ncompact|nfixup|nadminp|nsmtp|nldap|ncollect|nlogasio)(?:\.exe)?$/i.test(process)
        };
      });
      const consoleText = String(data?.clientServerData?.lastLog || '');
      const affectedProcessName = String(data?.faultProcess || '').toLowerCase();
      const consoleEvidence = consoleText.split(/\r?\n/).filter(line =>
        /\b(?:c\+\+\s+runtime\s+exception|runtime exception|unhandled exception|abnormal(?:ly)? terminated|terminated abnormally|process.{0,30}(?:exit|disappear|terminated|crash)|crash dialog|debug|trace)\b/i.test(line) ||
        (affectedProcessName && line.toLowerCase().includes(affectedProcessName))
      ).slice(-12);
      const iniText = String(data?.clientServerData?.notesIni?.rawText || '');
      const taskRegistrationLines = iniText.split(/\r?\n/).filter(line =>
        /^\s*(?:EXTMGR_ADDINS|ServerTasks)\s*=/i.test(line)
      );
      const corruptionLines = text.split(/\r?\n/).filter(line =>
        /\b(?:stack overflow|stack overwrite|memory overwrite|memory corruption|access protected 107|HandleBadFreeChain|Invalid DFREE size|Invalid pool free chain|checkmarkers panic)\b|(?:stack.{0,30}(?:overwrite|corrupt)|(?:overwrite|corrupt).{0,30}stack)/i.test(line)
      ).slice(0, 12);
      const relevant = data?.conditionType === 'ABTERM' ||
        terminationRecords.length > 0 ||
        (processMonitorLines.some(line => /\b(?:ProcessMonitorTask|CheckTheProcesses)\b/i.test(line)) &&
          /has\s+terminated\s+abnormally|\bchild_died\b/i.test(text));
      if (!relevant) return { relevant: false };

      const affected = terminationRecords[0] || {
        line: '',
        path: '',
        process: data?.faultProcess || '',
        pid: data?.processPid || '',
        hexPid: '',
        coreDominoTask: /^(?:nserver|nhttp|nupdate|nupdall|nrouter|nreplica|namgr|ncompact|nfixup|nadminp|nsmtp|nldap|ncollect|nlogasio)(?:\.exe)?$/i.test(data?.faultProcess || '')
      };
      const hasRuntimeException = consoleEvidence.some(line =>
        /\b(?:c\+\+\s+runtime\s+exception|runtime exception|unhandled exception|crash dialog)\b/i.test(line)
      );
      const classification = hasRuntimeException ? 'Unhandled runtime exception or silent abort' :
        corruptionLines.length ? 'Severe stack overwrite or memory corruption' :
          !affected.coreDominoTask && affected.process ? 'Third-party add-in or standalone child task termination' :
            'Child process terminated abruptly; cause not determined from captured evidence';
      const environmentLines = text.split(/\r?\n/).filter(line =>
        /\b(?:Domino\s+(?:Version|Build|Release)|Notes\s+Version|Fix\s*Pack|Hot\s*Fix|Hotfix|FP\d|HF\d|transaction\s+logging|cluster(?:ing)?\s+(?:enabled|disabled|status))\b/i.test(line)
      ).slice(0, 12);
      return {
        relevant: true,
        affected,
        terminationRecords,
        processMonitorLines,
        consoleEvidence,
        taskRegistrationLines,
        corruptionLines,
        environmentLines,
        classification,
        platform: data?.metadata?.platform || 'Unknown',
        dominoVersion: data?.metadata?.dominoVersion || 'Not extracted',
        incidentType: data?.conditionType || 'Unknown'
      };
    }

    function formatAbtermRecommendation(report) {
      if (!report?.relevant) return '';
      const affected = report.affected || {};
      const processLabel = affected.process || 'unidentified child process';
      const lines = [
        '1. ISSUE ASSESSMENT & ABNORMAL TERMINATION CLASSIFICATION',
        'This finding is consistent with Domino detecting that a monitored child process ended abnormally before completing the normal Notes API termination and cleanup sequence; it is not evidence that the main server thread itself crashed. When ProcessMonitorTask / CheckTheProcesses observes the missing task during its periodic process check (approximately once per minute), Domino can initiate Panic / Fault Recovery. The specific reason the child process exited must still be established.',
        `Probable classification: ${report.classification}.`,
        !affected.coreDominoTask && affected.process ?
          `The identified process (${processLabel}) is not one of the recognized core Domino task executables; confirm whether it is a third-party add-in, standalone task, or locally customized component before disabling it.` :
          affected.coreDominoTask ?
            `The identified process (${processLabel}) is a core Domino task. Correlate its failing operation, workload, memory pressure, and external requests; the process name alone does not identify the defect.` :
            'The terminated child process could not be reliably identified; do not assume a third-party cause without a matching process path or other evidence.',
        report.consoleEvidence.some(line => /\b(?:c\+\+\s+runtime\s+exception|runtime exception|unhandled exception|crash dialog)\b/i.test(line)) ?
          'A runtime-exception or crash-dialog indicator appears in the captured console evidence; preserve the full console log and any operating-system dialog/crash record.' :
          'No explicit C++ runtime exception or crash-dialog line was extracted from the available console excerpt. Missing termination messages alone do not prove a silent exit.',
        '',
        '2. EVIDENCE BREAKDOWN FROM DIAGNOSTICS',
        'MM/OS abnormal termination record (quoted exactly):',
        ...(report.terminationRecords.length ?
          report.terminationRecords.map(record => `> ${record.line}`) :
          ['- No matching PANIC: Process ... has terminated abnormally record was extracted from the MM/OS section.']),
        `- Affected process: ${processLabel}; path: ${affected.path || 'not captured'}; PID: ${affected.pid || 'not captured'}; hexadecimal PID: ${affected.hexPid || 'not captured'}.`,
        'Fatal-thread Process Monitor call-stack evidence:',
        ...(report.processMonitorLines.length ?
          report.processMonitorLines.map(line => `> ${line.trim()}`) :
          ['- ProcessMonitorTask / CheckTheProcesses frames were not captured in the selected fatal-thread stack. Review the complete NSD fatal thread and verify the process-monitor chain.']),
        'Console / task configuration evidence:',
        ...(report.consoleEvidence.length ?
          report.consoleEvidence.map(line => `> ${line.trim()}`) :
          ['- No explicit runtime-exception, crash-dialog, or abrupt-disappearance message was found in the captured console excerpt. This absence is not proof that no such event occurred.']),
        ...(report.taskRegistrationLines.length ?
          report.taskRegistrationLines.map(line => `- notes.ini task/add-in configuration: ${line.trim()}`) :
          ['- No EXTMGR_ADDINS or ServerTasks entry was extracted from the captured notes.ini.']),
        ...(report.corruptionLines.length ?
          report.corruptionLines.map(line => `- Possible corruption indicator: ${line.trim()}`) : []),
        `- Environment: ${report.platform}; Domino ${report.dominoVersion}.`,
        ...(report.environmentLines.length ? report.environmentLines.map(line => `> ${line.trim()}`) : []),
        '',
        '3. IMMEDIATE WORKAROUNDS & MITIGATION',
        !affected.coreDominoTask && affected.process ?
          '- If the executable is confirmed to belong to a third-party add-in or standalone task, arrange a controlled maintenance window and temporarily disable/unhook only that component (for example, its specific EXTMGR_ADDINS or ServerTasks entry in notes.ini). Back up the current configuration first; verify dependencies and confirm server stability before returning to production.' :
          '- If the executable is a core Domino task (for example, HTTP), correlate the termination time with the specific operation, recent configuration changes, heavy memory pressure, and external requests. Use service/HTTP logs and OS event or core-dump records to isolate the trigger.',
        '- Check whether the task was ended by an administrator, operating-system resource manager/OOM killer, service manager, security/monitoring software, or a runtime exception. Avoid repeatedly restarting a task or changing production settings until the exit cause and impact are understood.',
        '',
        '4. DIAGNOSTIC CAPTURE & ACTION PLAN (NEXT STEPS)',
        'Option A: Live Process Tracking via nsd -monitor (Windows dedicated reproduction)',
        'Run only from an elevated Windows Administrator Command Prompt with Domino started as a regular application, not as a Windows Service. Monitoring can affect performance; use a controlled reproduction window.',
        '1. Open Command Prompt as Administrator and change to the Domino program/data directory.',
        '2. Start monitor mode: `C:\\Lotus\\Domino\\nsd -monitor` and leave the prompt open at `nsd>`.',
        '3. Start Domino manually with `nserver.exe`.',
        '4. When the abnormal termination occurs, preserve the live child-process crash stack printed by the monitor.',
        '5. At the `nsd>` prompt, enter `detach` and then `quit` to save and exit the monitor session.',
        'Option B: Advanced diagnostic parameters (production / non-Windows / unclear reproduction)',
        'Coordinate with HCL Support and the Domino administrator before enabling these settings. Validate platform/release support, change-control approval, performance and disk impact; capture the original notes.ini and remove temporary diagnostics after collection.',
        '  Debug_CheckMarkers=1',
        '  DEBUGSIGCHILD=1',
        '  DEBUG_INITTERM=1',
        'If a specific task such as HTTP is implicated, evaluate these targeted settings for a limited, approved diagnostic window:',
        '  HTTPEnableThreadDebug=1',
        '  HTTPDebugLogOnlyLastRequest=1',
        '',
        '5. MUST GATHER CHECKLIST',
        'Collect the complete incident data from the Domino data directory under `IBM_TECHNICAL_SUPPORT` and provide it through the approved support channel:',
        '- Complete NSD log output (not only the fatal-thread excerpt).',
        '- `console.log` covering the incident and the preceding period.',
        '- `semdebug.txt`, if generated.',
        '- Operating-system core file / crash dump and application/system event records, if generated.',
        `- Environment details: OS release/kernel${/\bAIX\b/i.test(report.platform) ? ' and AIX `oslevel`' : ''}; Domino release, Fix Pack/hotfix; cluster and transaction-logging status; installed third-party add-ins, standalone tasks, antivirus/backup/monitoring components.`,
        '',
        '6. REFERENCE LINKS FOR ENGINEERS (SWE QUICK LINKS)',
        '- Troubleshooting Notes/Domino abnormal terminations on W32: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0026338',
        '- HCL-DS L3 Notes/Domino Initial Escalation Template: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0037865',
        '- Collecting data for Lotus Domino server crash: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0028295'
      ];
      return lines.join('\n');
    }

    function extractAgentCrashEvidence(data, fullText = '') {
      const text = String(fullText || '');
      const fatalHeader = String(data?.fatalThreadHeader || '');
      const stackText = String(data?.stackFramesDump || '');
      const virtualThreadText = [
        String(data?.matchedVirtualThreadHeader || ''),
        String(data?.matchedPThreadLine || ''),
        String(data?.virtualThreadsRaw || ''),
        ...(Array.isArray(data?.virtualThreads) ? data.virtualThreads.map(item => item.raw || '') : [])
      ].filter(Boolean).join('\n');
      const agentRuntimePattern = /\b(?:CAssistant::Run|CRawActionLotusScript::Run|LSIThread::|LSsThread::|ANNote::|NSFNoteUpdate\w*|NoteUpdateImpl|OSLockObject|LockHandleExt|namgrdll\.(?:RunTask|ProcessRunMessage|ExecutiveMain))\b/i;
      const stackLines = stackText.split(/\r?\n/);
      const agentRuntimeLines = stackLines.filter(line => agentRuntimePattern.test(line)).slice(0, 30);
      const agentManagerFatal = /\bnAMgr\b/i.test(fatalHeader) ||
        /\bnAMgr\b/i.test(stackText) ||
        /\bnAMgr\b/i.test(virtualThreadText);

      const virtualBlocks = [];
      let activeBlock = null;
      const virtualLines = text.split(/\r?\n/);
      for (const line of virtualLines) {
        const header = line.match(/^\s*\*{1,3}\s*(?:Virtual\s+Thread|VThread|Vthread)\s*\[\s*([^\]]+)\]/i);
        if (header) {
          if (activeBlock) virtualBlocks.push(activeBlock);
          const parts = header[1].split(':').map(part => part.trim());
          activeBlock = {
            header: line.trim(),
            process: parts[0] || '',
            pid: parts[1] || '',
            vThreadId: parts[2] || '',
            mappedLine: '',
            nativeThreadId: '',
            lines: [line.trim()]
          };
          continue;
        }
        if (!activeBlock) continue;
        if (/^<@@|^###|^\s*\*{2,}/.test(line)) {
          virtualBlocks.push(activeBlock);
          activeBlock = null;
          continue;
        }
        if (!line.trim()) continue;
        if (!/^\s*\.{1,4}/.test(line)) {
          virtualBlocks.push(activeBlock);
          activeBlock = null;
          continue;
        }
        activeBlock.lines.push(line.trim());
        const mapped = line.match(/Mapped\s+To:\s*(?:Native\s+thread|PThread)?\s*\[\s*([^\]]+)\]/i);
        if (mapped) {
          activeBlock.mappedLine = line.trim();
          activeBlock.nativeThreadId = mapped[1].split(':').map(part => part.trim()).pop() || '';
        }
      }
      if (activeBlock) virtualBlocks.push(activeBlock);

      const selectedPid = String(data?.processPid || '').trim();
      const selectedTid = String(data?.threadId || '').trim().toLowerCase().replace(/^0x/, '');
      const selectedBlocks = virtualBlocks.filter(block => {
        if (!/^nAMgr$/i.test(block.process)) return false;
        const pidMatches = !selectedPid || !block.pid || block.pid.toLowerCase() === selectedPid.toLowerCase();
        const mappedTid = block.nativeThreadId.toLowerCase().replace(/^0x/, '');
        const tidMatches = !selectedTid || !mappedTid || mappedTid === selectedTid ||
          mappedTid.replace(/^0+/, '') === selectedTid.replace(/^0+/, '');
        return pidMatches && tidMatches;
      });
      let matchedVirtualThread = selectedBlocks.find(block =>
        /\b(?:Agent Name|class\s*=\s*0200|NoteID)\b/i.test(block.lines.join('\n'))
      ) || selectedBlocks[0] || null;
      if (!matchedVirtualThread && /\bnAMgr\b/i.test(virtualThreadText)) {
        matchedVirtualThread = {
          header: String(data?.matchedVirtualThreadHeader || ''),
          process: 'nAMgr',
          pid: '',
          vThreadId: '',
          mappedLine: String(data?.matchedPThreadLine || ''),
          nativeThreadId: '',
          lines: virtualThreadText.split(/\r?\n/).filter(Boolean)
        };
      }

      const resourceLines = matchedVirtualThread?.lines || [];
      const databaseRecords = [];
      for (const line of resourceLines) {
        const match = line.match(/\b(?:Database|DbPath|file)\s*[:=]\s*(.+?\.(?:nsf|ntf|box|nsg|nsh|nnd|ncf))\b/i);
        if (!match) continue;
        const database = match[1].trim().replace(/^[`"']+|[`"',;]+$/g, '');
        if (!databaseRecords.some(record => record.database.toLowerCase() === database.toLowerCase())) {
          databaseRecords.push({ database, line: line.trim() });
        }
      }
      const noteRecords = [];
      for (let index = 0; index < resourceLines.length; index++) {
        const line = resourceLines[index];
        const classMatch = line.match(/\bclass\s*=\s*(0x)?([0-9a-f]{4})\b/i);
        const noteMatch = line.match(/\bNoteID\s*=\s*(0x[0-9a-f]+|[0-9a-f]+)/i);
        const agentMatch = line.match(/\bAgent\s+Name\s*=\s*["']([^"']+)["']/i);
        const agentNote = classMatch?.[2]?.toLowerCase() === '0200';
        const documentNote = classMatch?.[2]?.toLowerCase() === '0001';
        if (!noteMatch && !agentMatch && !agentNote && !documentNote) continue;
        const relatedLines = resourceLines.slice(Math.max(0, index - 1), Math.min(resourceLines.length, index + 2));
        const relatedAgent = relatedLines.map(item => item.match(/\bAgent\s+Name\s*=\s*["']([^"']+)["']/i)?.[1]).find(Boolean);
        const noteId = noteMatch?.[1] || '';
        const kind = agentNote ? 'agent' : documentNote ? 'document' : agentMatch ? 'agent' : 'note';
        if (noteId || relatedAgent) {
          const key = `${kind}:${noteId.toLowerCase()}:${String(relatedAgent || agentMatch?.[1] || '').toLowerCase()}`;
          if (!noteRecords.some(record => record.key === key)) {
            noteRecords.push({
              key,
              noteId,
              classId: classMatch?.[2]?.toLowerCase() || '',
              agentName: relatedAgent || agentMatch?.[1] || '',
              kind,
              line: line.trim()
            });
          }
        }
      }

      const consoleText = String(data?.clientServerData?.lastLog || '');
      const agentStarts = [];
      const startPattern = /AMgr:\s*Start executing agent\s+['"]([^'"]+)['"]\s+in\s+['"]([^'"]+\.nsf)['"]/ig;
      for (const match of consoleText.matchAll(startPattern)) {
        agentStarts.push({ agentName: match[1].trim(), database: match[2].trim(), line: match[0].trim() });
      }
      const crashConsoleLines = consoleText.split(/\r?\n/).filter(line =>
        /\b(?:panic|fatal|crash|abnormal|exception|terminated|failed|failure)\b/i.test(line)
      ).slice(-12);

      const hasAgentEvidence = agentRuntimeLines.length > 0 ||
        /\b(?:Agent Name|class\s*=\s*0200)\b/i.test(virtualThreadText) ||
        agentStarts.length > 0;
      const relevant = agentManagerFatal && hasAgentEvidence &&
        ['CRASH', 'ABTERM', 'HANG', 'SHUTDOWNHANG'].includes(data?.conditionType);
      if (!relevant) return { relevant: false };

      const agentNotes = noteRecords.filter(record => record.kind === 'agent');
      const documentNotes = noteRecords.filter(record => record.kind === 'document');
      const consoleAgent = agentStarts.find(entry =>
        !databaseRecords.length || databaseRecords.some(record =>
          record.database.toLowerCase().endsWith(entry.database.toLowerCase()) ||
          entry.database.toLowerCase().endsWith(record.database.toLowerCase())
        )
      ) || agentStarts[0];
      const agentName = agentNotes.find(record => record.agentName)?.agentName ||
        consoleAgent?.agentName || '';
      const databaseName = databaseRecords[0]?.database || consoleAgent?.database || '';
      const fatalActions = [];
      if (agentRuntimeLines.some(line => /nlsxbe\.ANNote::/i.test(line))) {
        fatalActions.push('an external LSX backend (nlsxbe) operation; identify the specific LSX class and values involved');
      }
      if (agentRuntimeLines.some(line => /NSFNoteUpdate|NoteUpdateImpl/i.test(line))) {
        fatalActions.push('a Notes document update (NSFNoteUpdate / NoteUpdateImpl); review the target document and update logic');
      }
      if (agentRuntimeLines.some(line => /OSLockObject|LockHandleExt/i.test(line))) {
        fatalActions.push('Notes object/handle locking (OSLockObject / LockHandleExt); investigate handle validity, object lifecycle, and preceding memory-corruption evidence');
      }
      if (agentRuntimeLines.some(line => /CAssistant::Run|CRawActionLotusScript::Run|LSIThread::|LSsThread::/i.test(line))) {
        fatalActions.push('LotusScript agent runtime frames; review the agent operations immediately before the failure');
      }
      const fatalAction = fatalActions.length ?
        `The captured fatal stack includes ${fatalActions.join('; ')}.` :
        'The fatal stack includes Agent Manager dispatch/runtime frames; correlate them with the resolved virtual-thread database and agent objects.';
      return {
        relevant: true,
        fatalHeader,
        faultProcess: data?.faultProcess || '',
        processPid: data?.processPid || '',
        threadId: data?.threadId || '',
        agentRuntimeLines,
        matchedVirtualThread,
        databaseRecords,
        noteRecords,
        agentNotes,
        documentNotes,
        agentStarts,
        crashConsoleLines,
        agentName,
        databaseName,
        fatalAction,
        conditionType: data?.conditionType || '',
        platform: data?.metadata?.platform || 'Unknown',
        dominoVersion: data?.metadata?.dominoVersion || 'Not extracted'
      };
    }

    function formatAgentCrashRecommendation(report) {
      if (!report?.relevant) return '';
      const agentNote = report.agentNotes?.[0];
      const documentNote = report.documentNotes?.[0];
      const agentName = report.agentName || 'Not resolved from captured evidence';
      const database = report.databaseName || 'Not resolved from captured evidence';
      const classLabel = agentNote?.classId || (agentNote ? '0200' : 'Not captured');
      const lines = [
        '1. ISSUE ASSESSMENT & CRASH CULPRIT',
        `The captured diagnostics associate this ${report.conditionType.toLowerCase()} with the Agent Manager (nAMgr) process while a background or scheduled agent was active. This identifies the execution context, not necessarily a defect in the agent itself; validate the original NSD, agent code, and database before assigning root cause.`,
        `Target Database: ${database}`,
        `Target Agent Name: ${agentName} (NoteID: ${agentNote?.noteId || 'Not captured'}, Class: ${classLabel})`,
        `Document Note (if applicable): NoteID: ${documentNote?.noteId || 'Not identified'}, Class: ${documentNote?.classId || '0001 when identified as a document note'}`,
        report.fatalAction,
        '',
        '2. DIAGNOSTIC EVIDENCE BREAKDOWN',
        'Fatal thread banner (quoted from the NSD where available):',
        report.fatalHeader ? `> ${report.fatalHeader}` : '- No matching fatal-thread banner was available in the parsed data.',
        'Key Agent Manager / agent runtime frames:',
        ...(report.agentRuntimeLines.length ?
          report.agentRuntimeLines.map(line => `> ${line.trim()}`) :
          ['- No recognized agent-runtime frame was captured; the nAMgr / agent-object correlation is based on the virtual-thread or console evidence.']),
        'Matched VThread / PThread and object-resource evidence:',
        report.matchedVirtualThread?.header ? `> ${report.matchedVirtualThread.header}` : '- No matching VThread header was captured.',
        report.matchedVirtualThread?.mappedLine ? `> ${report.matchedVirtualThread.mappedLine}` : '- No matching PThread mapping was captured.',
        ...(report.matchedVirtualThread?.lines || []).filter(line =>
          /\b(?:Database|DbPath|file|NoteID|class\s*=|Agent\s+Name)\b/i.test(line)
        ).map(line => `> ${line}`),
        'Agent Manager console evidence:',
        ...(report.agentStarts?.length ?
          report.agentStarts.map(entry => `> ${entry.line}`) :
          ['- No AMgr “Start executing agent” line was found in the captured console excerpt.']),
        ...(report.crashConsoleLines?.length ?
          report.crashConsoleLines.map(line => `> ${line.trim()}`) : []),
        `- Environment: ${report.platform}; Domino ${report.dominoVersion}.`,
        '',
        '3. IMMEDIATE CUSTOMER ACTIONS (MITIGATION & ISOLATION)',
        report.agentName ?
          `- In Domino Designer or Domino Administrator, locate agent “${report.agentName}” in ${database} and, after coordinating with the application owner, temporarily uncheck Enabled or change its trigger to Never / Action menu selection. Preserve the current design and schedule for later comparison.` :
          '- Use the resolved database/agent details from the complete NSD and Domino Directory to identify the scheduled agent. Do not disable unrelated agents based only on an nAMgr stack.',
        '- If the agent cannot be changed promptly, review whether the signer’s “Run scheduled agents” access can be temporarily restricted in the Server document Security settings. Coordinate with administrators because this can affect other scheduled-agent workloads; restore the required access after the controlled isolation test.',
        documentNote?.noteId ?
          `- The stack references document NoteID ${documentNote.noteId}. Back up the database and, with Domino Support/admin approval during a maintenance window, consider database maintenance on the affected NSF: \`load fixup -F "${database}"\` followed by \`load updall -R "${database}"\`. Verify paths, transaction-logging requirements, and backup/recovery procedures before running maintenance.` :
          '- If evidence points to note update/locking, identify the exact target document from the complete NSD. Back up the database and consult Domino Support before running Fixup or Updall; do not run repair commands against production data without a recovery plan.',
        '',
        '4. ACTION PLAN FOR ROOT CAUSE ANALYSIS & CODE REVIEW',
        '- Identify the agent implementation language (LotusScript, Java, @Formula, or Simple Action) and inspect the source around the fatal operation.',
        `- Review the crash-adjacent operation: ${report.fatalAction}`,
        '- For repeated document updates, look for tight loops, stale handles, and objects that are not released/recycled correctly (including Java Notes objects). For backend LSX classes and NotesNote / NotesDocument.Save operations, validate note/item handles and rich-text values.',
        '- Reproduce the agent manually against a non-production replica with representative documents. Use the LotusScript Debugger or approved local logging; compare with the production signer, schedule, and execution context.',
        '- Correlate crash timing with the Agent Manager start message, database activity, relevant temporary/debug files (including .DTF), and any writes to log.nsf.',
        '',
        '5. ADDITIONAL DEBUG PARAMETERS (SCHEDULED AGENT MANAGER TASKS)',
        'These settings concern background Agent Manager tasks (nAMgr), not Web/HTTP agents. Coordinate with HCL Support and change control; verbose logging can increase NSD/console volume and affect performance. Capture the original notes.ini and remove temporary settings after the diagnostic window.',
        'Verbose Agent Manager tracing:',
        '  Debug_AMgr=*',
        'Common options include c (control parameters), e (events), l (loading), m (memory warnings), p (performance statistics), r (runtime reports), s (scheduling), v (verbose), and * (all options).',
        'Lighter execution logging alternative:',
        '  Log_AgentManager=1',
        'Log_AgentManager options: 0 (no debug), 1 (partial/complete run information), 2 (complete successful run information).',
        '',
        '6. MUST GATHER CHECKLIST',
        'Collect and provide through the approved support channel:',
        '- From data\\IBM_TECHNICAL_SUPPORT: complete NSD log (for example, nsd_<platform>_<host>_<date>.log), console.log, semdebug.txt if generated, and sysinfo.',
        `- The affected database (${database}) containing the target agent and representative/sample documents, transferred securely for lab reproduction under the organization’s data-handling policy.`,
        '- Agent implementation language, agent name, signer ID, schedule/trigger, and whether the agent or signer changed recently.',
        '',
        '7. REFERENCE LINKS FOR ENGINEERS (SWE QUICK LINKS)',
        '- Agent Manager Debugging Information (HCL Domino Designer): https://help.hcltechsw.com/dom_designer/12.0.0/basic/h_debug_agents_am_debugger.html',
        '- Collecting data for Lotus Domino server crash: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0028295',
        '- Troubleshooting Notes/Domino abnormal terminations on W32: https://support.hcltechsw.com/csm?id=kb_article&sysparm_article=KB0026338'
      ];
      return lines.join('\n');
    }

    function buildNsdAnalysisReport(data, plan) {
      const platformData = data.platformData || {};
      const stack = String(data.stackFramesDump || '');
      const diskUsage = (platformData.diskUsage || []).slice(0, 20).map(disk => ({
        filesystem: disk.filesystem,
        total: disk.total,
        used: disk.used,
        free: disk.free,
        usedPercent: disk.usedPercent,
        mountPoint: disk.mountPoint
      }));
      if (!diskUsage.length) {
        const localDisks = String(data.clientServerData?.localDisks || '');
        for (const line of localDisks.split(/\r?\n/)) {
          const usedPercent = line.match(/\b(\d{1,3})%/);
          if (!usedPercent) continue;
          diskUsage.push({
            filesystem: '',
            total: '',
            used: '',
            free: '',
            usedPercent: `${usedPercent[1]}%`,
            mountPoint: line.trim()
          });
          if (diskUsage.length >= 20) break;
        }
      }
      const highUsageDisks = diskUsage.filter(disk =>
        Number.parseFloat(String(disk.usedPercent || '').replace('%', '')) >= 85
      );
      const clientMemoryText = [
        data.clientServerData?.memory?.rawText || '',
        data.clientServerData?.sharedHandleTables?.rawText || '',
        data.clientServerData?.sharedMemoryStats?.rawText || ''
      ].filter(Boolean).join('\n');
      const memoryWarnings = [
        ...(platformData.memoryWarnings || []),
        ...clientMemoryText.split(/\r?\n/).filter(line => /\b(?:warning|corrupt|invalid|exhaust|out of memory)\b/i.test(line))
      ].slice(0, 20);
      const clientMemoryMetrics = (data.clientServerData?.memory?.items || []).slice(0, 30)
        .map(item => ({ parameter: item.parameter, value: item.value }));
      const memoryBlocks = (platformData.memoryBlocks || []).slice(0, 10).map(block => ({
        type: block.type,
        totalBytes: block.totalBytes,
        allocations: block.allocations
      }));
      const systemMemory = String(platformData.systemInfo?.raw || '').match(/Memory\s+size\s*:\s*([^\r\n]+)/i)?.[1] || '';

      return {
        platform: data.metadata?.platform || 'Unknown',
        incidentType: data.conditionType,
        process: data.faultProcess || 'Unknown',
        pid: data.processPid || 'Unknown',
        threadId: data.threadId || 'Unknown',
        serverName: data.metadata?.serverName || 'Unknown',
        dominoVersion: data.metadata?.dominoVersion || 'Unknown',
        crashSignals: (platformData.crash?.signals || []).slice(0, 10),
        panicSymbols: (platformData.crash?.panicSymbols || []).slice(0, 10),
        callStack: stack.slice(0, 12000),
        memory: {
          systemMemory,
          warnings: memoryWarnings,
          clientMetrics: clientMemoryMetrics,
          handleMetrics: platformData.handleMetrics || {},
          handleUtilization: platformData.handleUtilization ?? null,
          handleExhaustion: Boolean(platformData.handleExhaustion),
          topBlocks: memoryBlocks
        },
        memoryFailureAssessment: plan.memoryReport || null,
        disks: {
          usage: diskUsage,
          highUsage: highUsageDisks
        },
        windowsDatabaseFindings: (data.windowsDatabaseFindings || []).map(finding => ({
          database: finding.database,
          noteIds: finding.noteIds,
          possibleAgents: finding.possibleAgents
        })),
        thirdPartySoftwareAssessment: plan.thirdPartyReport || null,
        abnormalTerminationAssessment: plan.abtermReport || null,
        agentCrashAssessment: plan.agentReport || null,
        deterministicRecommendation: {
          rationale: plan.rationale,
          advice: plan.detailedAdvice,
          steps: plan.actionSteps,
          debugParameters: plan.params
        }
      };
    }

    function requestNsdAiRecommendation(data, plan) {
      const status = document.getElementById('debugAiRecommendationStatus');
      const output = document.getElementById('debugAiRecommendationText');
      const panel = document.getElementById('debugAiRecommendation');
      const aiState = window.getNsdAiRecommendationState?.();
      if (!status || !output || !panel) return;
      output.textContent = '';
      panel.classList.add('hidden');

      if (!aiState?.enabled) {
        status.classList.add('hidden');
        return;
      }

      status.classList.remove('hidden');
      status.textContent = 'Requesting a deeper recommendation from the configured local AI model...';
      if (typeof window.generateNsdAiRecommendation !== 'function') {
        status.textContent = 'AI recommendations are unavailable because the local AI integration is not loaded.';
        return;
      }

      const requestPlan = plan;
      window.generateNsdAiRecommendation(buildNsdAnalysisReport(data, plan)).then(recommendation => {
        if (currentActiveDebugPlan !== requestPlan || currentAnalysisData !== data) return;
        if (typeof recommendation !== 'string' || !recommendation.trim()) {
          throw new Error('The local AI model returned an empty recommendation.');
        }
        output.textContent = recommendation.trim();
        panel.classList.remove('hidden');
        status.textContent = `Detailed recommendation generated by ${aiState.modelName || 'the local AI model'}.`;
      }).catch(error => {
        if (currentActiveDebugPlan !== requestPlan || currentAnalysisData !== data) return;
        status.textContent = `AI recommendation unavailable: ${error.message}`;
      });
    }

    function synthesizeDebugPlan(data) {
      if (!data) return;

      const platform = data.metadata?.platform || 'Unknown';
      const platformData = data.platformData || {};
      const proc = (data.faultProcess || 'Server').toLowerCase();
      const condition = data.conditionType || 'CRASH';
      const stack = (data.stackFramesDump || '').toLowerCase();
      const openDbs = (data.openDatabases || []).map(d => d.toLowerCase());
      const windowsDatabaseFindings = data.windowsDatabaseFindings || [];
      const memoryWarnings = platformData.memoryWarnings || [];
      const handleUtilization = platformData.handleUtilization;
      const handleExhaustion = Boolean(platformData.handleExhaustion);
      const clientMemoryText = [
        data.clientServerData?.memory?.rawText || '',
        data.clientServerData?.sharedHandleTables?.rawText || '',
        data.clientServerData?.sharedMemoryStats?.rawText || ''
      ].join('\n');
      const memoryEvidence = memoryWarnings.length > 0 || handleExhaustion ||
        /\b(?:warning|corrupt|invalid|exhaust|out of memory|memory size|memory used)\b/i.test(clientMemoryText) ||
        /(?:out of memory|cannot allocate|allocation failure|memory pool|invalid free|pool header|handle exhaustion)/i.test(stack);
      const diskRows = [...(platformData.diskUsage || [])];
      if (!diskRows.length) {
        const localDisks = String(data.clientServerData?.localDisks || '');
        for (const line of localDisks.split(/\r?\n/)) {
          const usedPercent = line.match(/\b(\d{1,3})%/);
          if (usedPercent) diskRows.push({ filesystem: '', used: '', free: '', total: '', mountPoint: line.trim(), usedPercent: `${usedPercent[1]}%` });
        }
      }
      const diskUsage = diskRows.filter(disk =>
        Number.parseFloat(String(disk.usedPercent || '').replace('%', '')) >= 85
      );
      const dataDirectory = getPlatformDataDirectory(data);
      const isWindows = /\bWindows\b/i.test(platform);
      const isAix = /\bAIX\b/i.test(platform);
      const isSolaris = /\b(?:Solaris|SunOS)\b/i.test(platform);
      const osLogAdvice = isWindows ?
        'Check Windows Event Viewer (Application and System logs) for process termination, resource exhaustion, and storage errors.' :
        isAix ?
          'Review AIX error log entries with `errpt -a`, and check the system error log for resource or disk events.' :
          isSolaris ?
            'Review `/var/adm/messages` and `dmesg` for process termination, memory pressure, and storage errors.' :
            'Review `journalctl -k` and `dmesg` for OOM-killer activity, process termination, and storage errors.';
      const nsdCommand = condition === 'SHUTDOWNHANG' ? 'nsd -shutdownhang' :
        condition === 'HANG' ? 'nsd -hang' : 'nsd';

      const plan = {
        targetTask: data.faultProcess || 'Server',
        conditionType: condition,
        rationale: '',
        detailedAdvice: '',
        actionSteps: [],
        params: [],
        aiRecommendation: '',
        thirdPartyReport: null,
        memoryReport: null,
        abtermReport: null,
        agentReport: null
      };
      const agentEvidence = data.agentCrashEvidence ||
        extractAgentCrashEvidence(data, data.rawText || '');
      if (agentEvidence.relevant) {
        plan.agentReport = formatAgentCrashRecommendation(agentEvidence);
      }
      const abtermEvidence = data.abtermEvidence ||
        extractAbtermEvidence(data, data.rawText || '');
      if (abtermEvidence.relevant && condition === 'ABTERM') {
        plan.abtermReport = formatAbtermRecommendation(abtermEvidence);
      }
      const memoryIssueAssessment = data.memoryIssueEvidence ||
        extractMemoryIssueEvidence(data, data.rawText || '');
      if (memoryIssueAssessment.relevant) {
        plan.memoryReport = formatMemoryIssueRecommendation({
          ...memoryIssueAssessment,
          conditionType: condition,
          faultProcess: data.faultProcess
        });
      }
      if (condition === 'CRASH' || condition === 'ABTERM') {
        plan.thirdPartyReport = formatThirdPartySoftwareRecommendation(
          data.thirdPartyEvidence || extractThirdPartySoftwareEvidence(data)
        );
      }

      if (condition === 'HANG' || condition === 'SHUTDOWNHANG') {
        plan.params.push({
          param: 'Debug_Capture_Timeout',
          value: '1',
          purpose: 'Captures semaphore timeout blocks and contention in semdebug output.'
        }, {
          param: 'Debug_Show_Timeout',
          value: '1',
          purpose: 'Reports semaphore timeouts on the Domino console during a controlled reproduction.'
        });
      } else if (condition === 'CRASH' || condition === 'ABTERM') {
        plan.params.push({
          param: 'DEBUG_THREADID',
          value: '1',
          purpose: 'Adds process and thread identifiers to diagnostic console output.'
        }, {
          param: 'CONSOLE_LOG_ENABLED',
          value: '1',
          purpose: 'Keeps console logging enabled so events leading up to the incident can be correlated.'
        });
      }

      if (condition === 'HANG' || condition === 'SHUTDOWNHANG') {
        plan.rationale = condition === 'SHUTDOWNHANG' ?
          `Detected a shutdown hang on ${platform} involving ${data.faultProcess || 'an unidentified process'}. The selected stack is correlated with the shutdown marker.` :
          `Detected a hang on ${platform} involving ${data.faultProcess || 'an unidentified process'}.`;
        plan.detailedAdvice = `Capture repeated thread snapshots and semaphore traces to determine whether the same process, thread, or lock remains blocked. Detected or platform-default Domino data directory (verify locally): ${dataDirectory}.`;
        plan.actionSteps = [
          'Enable the listed semaphore timeout parameters only for a controlled diagnostic window, then restore their previous values.',
          'Capture two or three NSDs several minutes apart and compare the affected thread stack and lock owner.',
          `Capture with \`${nsdCommand}\` from the Domino executable directory and preserve the original NSD and console log.`,
          `Check free space and write permissions on the Domino data and support-log paths under \`${dataDirectory}\`.`
        ];
      } else if (condition === 'ABTERM') {
        plan.rationale = `Abnormal process termination (Abterm) detected on ${platform} for ${data.faultProcess || 'an unidentified process'}.`;
        plan.detailedAdvice = `Correlate the Abterm timestamp and affected process with the operating-system event logs, process limits, and resource state.`;
        plan.actionSteps = [
          `Run \`${nsdCommand} -monitor\` from the Domino executable directory if continuous capture is appropriate for this server.`,
          osLogAdvice,
          'Check whether the process was killed by an OOM/resource limit, service manager, administrator action, or external monitoring/security software.',
          'Correlate the process PID/TID, exit time, and available core dump with the NSD before changing configuration.'
        ];
      } else {
        plan.rationale = `Crash detected on ${platform} in ${data.faultProcess || 'an unidentified process'} (PID: ${data.processPid || 'unknown'}, TID: ${data.threadId || 'unknown'}).`;
        plan.detailedAdvice = `Preserve the complete NSD, identify the first failing frame in the affected thread, and correlate its time with Domino and operating-system logs.`;
        plan.actionSteps = [
          `Collect the full NSD, \`console.log\`, and available OS crash/core-dump records for ${data.faultProcess || 'the affected process'}.`,
          'Reproduce only in a controlled window with the targeted diagnostic parameters below; capture the time and workload.',
          `Store diagnostic output on a filesystem with adequate free space under \`${dataDirectory}\`, and disable verbose tracing after collection.`
        ];
        if (plan.params.length) {
          plan.params.push({
            param: 'DEBUG_OUTFILE',
            value: getDebugCatalogValue({ param: 'DEBUG_OUTFILE' }, data),
            purpose: 'Writes diagnostic output under the detected platform data directory; verify available disk space first.'
          });
        }
      }

      if (windowsDatabaseFindings.length) {
        plan.rationale += ` The selected Windows virtual thread references ${windowsDatabaseFindings.length} database(s); see the per-database NoteID and possible agent correlation below.`;
        windowsDatabaseFindings.forEach(finding => {
          const noteIds = finding.noteIds.length ? finding.noteIds.join(', ') : 'not identified';
          const possibleAgent = finding.possibleAgents.length ? finding.possibleAgents.join(', ') : 'not identified';
          plan.actionSteps.push(
            `Review ${finding.database} for unique NoteID(s) ${noteIds}; possible associated agent/process: ${possibleAgent}. Confirm the agent/task and document/replica state from Domino logs before making database changes.`
          );
        });
        plan.actionSteps.push(
          'If database repair is indicated, preserve a backup and run the appropriate integrity checks on a copy or during an approved maintenance window; do not infer corruption from a NoteID reference alone.'
        );
      }

      if (proc.includes('router') || openDbs.some(d => d.includes('mail') && d.includes('.box'))) {
        plan.params.push({
          param: 'DEBUG_ROUTER',
          value: '1',
          purpose: 'Logs details of mail delivery, routing decision logic, and MAIL.BOX operations.'
        });
        plan.params.push({
          param: 'SMTPDebug',
          value: '1',
          purpose: 'Traces inbound and outbound SMTP commands and network exchanges.'
        });
      }

      if (proc.includes('http') || stack.includes('nhttp') || stack.includes('inotes')) {
        plan.params.push({
          param: 'HTTPEnableThreadDebug',
          value: '1',
          purpose: 'Enables HTTP thread debugging for troubleshooting Domino HTTP task behavior.'
        });
        if (stack.includes('ssl') || stack.includes('tls')) {
          plan.params.push({
            param: 'DEBUG_SSL_ALL',
            value: '2',
            purpose: 'Captures SSL/TLS handshake negotiation, cipher selection, and cert verification.'
          });
        }
      }

      if (proc.includes('update') || proc.includes('updall') || stack.includes('nif') || stack.includes('view')) {
        plan.params.push({
          param: 'DEBUG_UPDATE',
          value: '1',
          purpose: 'Traces view index rebuilds and full-text index updates.'
        });
        plan.params.push({
          param: 'DEBUG_NIF',
          value: '1',
          purpose: 'Traces Notes Index Facility (NIF) navigation and view index corruption checks.'
        });
      }

      if (proc.includes('amgr') || proc.includes('agent') || stack.includes('agent')) {
        plan.params.push({
          param: 'Debug_AM_Verbose',
          value: '1',
          purpose: 'Logs Agent Manager scheduling queues, execution states, and trigger conditions.'
        });
      }

      if (proc.includes('ldap') || openDbs.some(d => d.includes('names.nsf'))) {
        plan.params.push({
          param: 'DEBUG_NAMELOOKUP',
          value: '1',
          purpose: 'Tracks name lookup calls against view indexes in NAMES.NSF.'
        });
      }

      if (proc.includes('replica') || stack.includes('repl')) {
        plan.params.push({
          param: 'DEBUG_REPL',
          value: '1',
          purpose: 'Logs database replication routines, deletion stubs, and history checks.'
        });
      }

      if (memoryEvidence) {
        plan.rationale += ' Memory-related evidence was found in the NSD.';
        plan.detailedAdvice += ' Validate the logged pool/handle findings, process RSS, paging, and OS memory limits before increasing memory allocations; do not increase Domino memory settings without confirming physical-memory headroom.';
        plan.actionSteps.push(
          memoryWarnings.length ?
            `Review ${memoryWarnings.length} pool-memory warning(s) in the NSD and preserve their exact codes and pool names.` :
            'Compare process memory use and memory-related stack frames against normal workload baselines.',
          handleExhaustion || (Number.isFinite(handleUtilization) && handleUtilization >= 85) ?
            `Handle usage is ${Number.isFinite(handleUtilization) ? `${handleUtilization.toFixed(1)}%` : 'near the configured limit'}; identify handle growth and leaks before changing limits.` :
            'Check OS paging/swap and process memory limits; increase configured memory only when the operating system has verified headroom.',
          'Check free space on the Domino data, transaction-log, and temporary-file filesystems; archive or move approved diagnostic/log files rather than deleting NSF or transaction-log data.'
        );
        if (memoryWarnings.length || handleExhaustion) {
          plan.params.push({
            param: 'DEBUG_SHMEM_ACCESS',
            value: '1',
            purpose: 'Adds shared-memory attachment diagnostics for investigation of memory-pool or handle-table evidence.'
          });
        }
      }

      if (diskUsage.length) {
        plan.rationale += ` ${diskUsage.length} filesystem(s) are at or above 85% used.`;
        plan.detailedAdvice += ' Disk pressure may prevent Domino from writing logs, temporary files, or transaction data; verify the affected mount and growth rate.';
        plan.actionSteps.push(...diskUsage.slice(0, 3).map(disk =>
          `Free-space alert: ${disk.mountPoint || disk.filesystem} is ${disk.usedPercent} used (${disk.free} free of ${disk.total}); review approved log/archive cleanup or expand the filesystem after validating capacity.`
        ));
      }

      const seen = new Set();
      plan.params = plan.params.filter(p => {
        const k = p.param.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });

      const configuredParameters = getConfiguredDebugParameterNames(data);
      plan.params = plan.params.filter(p => !configuredParameters.has(p.param.trim().toLowerCase()));
      if (configuredParameters.size > 0) {
        plan.detailedAdvice += ' Debug parameters already present in this NSD notes.ini are excluded from the recommendations.';
      }

      currentActiveDebugPlan = plan;
      updateDebugPlanUI();
      filterCatalogTable();
      requestNsdAiRecommendation(data, plan);
    }

    function updateDebugPlanUI() {
      if (!currentActiveDebugPlan) return;
      const plan = currentActiveDebugPlan;

      const elTask = document.getElementById('debugSynthesizedTask');
      const elCond = document.getElementById('debugSynthesizedCondition');
      const elBadge = document.getElementById('debugParamCountBadge');
      const elRat = document.getElementById('debugSynthesisRationale');
      const elAdv = document.getElementById('debugSynthesisDetailedAdvice');
      const elTypeBadge = document.getElementById('debugTargetTypeBadge');
      const elSteps = document.getElementById('debugIncidentSuggestionsContainer');
      const elTbody = document.getElementById('debugParamsTableBody');
      const elSnippet = document.getElementById('debugNotesIniSnippetBlock');
      const thirdPartyPanel = document.getElementById('thirdPartyRecommendationPanel');
      const thirdPartyText = document.getElementById('thirdPartyRecommendationText');
      const memoryPanel = document.getElementById('memoryRecommendationPanel');
      const memoryText = document.getElementById('memoryRecommendationText');
      const abtermPanel = document.getElementById('abtermRecommendationPanel');
      const abtermText = document.getElementById('abtermRecommendationText');
      const agentPanel = document.getElementById('agentRecommendationPanel');
      const agentText = document.getElementById('agentRecommendationText');

      if (elTask) elTask.innerText = `Target Task: ${plan.targetTask}`;
      if (elCond) elCond.innerText = `Pattern: ${plan.conditionType}`;
      if (elBadge) elBadge.innerText = `${plan.params.length} parameters recommended`;
      if (elRat) elRat.innerText = plan.rationale;
      if (elAdv) elAdv.innerText = plan.detailedAdvice;
      if (elTypeBadge) elTypeBadge.innerText = `Incident: ${plan.conditionType}`;
      if (thirdPartyPanel && thirdPartyText) {
        const showThirdPartyReport = Boolean(plan.thirdPartyReport) &&
          (plan.conditionType === 'CRASH' || plan.conditionType === 'ABTERM');
        thirdPartyPanel.classList.toggle('hidden', !showThirdPartyReport);
        thirdPartyText.textContent = showThirdPartyReport ? plan.thirdPartyReport : '';
      }
      if (memoryPanel && memoryText) {
        memoryPanel.classList.toggle('hidden', !plan.memoryReport);
        memoryText.textContent = plan.memoryReport || '';
      }
      if (abtermPanel && abtermText) {
        abtermPanel.classList.toggle('hidden', !plan.abtermReport);
        abtermText.textContent = plan.abtermReport || '';
      }
      if (agentPanel && agentText) {
        agentPanel.classList.toggle('hidden', !plan.agentReport);
        agentText.textContent = plan.agentReport || '';
      }

      if (elSteps) {
        if (plan.actionSteps && plan.actionSteps.length > 0) {
          elSteps.innerHTML = plan.actionSteps.map((step, idx) => `
            <div class="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-2.5">
              <span class="w-5 h-5 rounded-full bg-amber-600 text-white flex items-center justify-center text-[10px] font-bold flex-shrink-0 mt-0.5">${idx + 1}</span>
              <span class="text-slate-700 leading-snug">${nsdEscapeHtml(step)}</span>
            </div>
          `).join('');
        } else {
          elSteps.innerHTML = `<div class="p-3 text-slate-500 bg-slate-50 rounded border border-slate-200">No specific troubleshooting steps required.</div>`;
        }
      }

      if (elTbody) {
        if (plan.params.length > 0) {
          elTbody.innerHTML = plan.params.map(p => `
            <tr class="hover:bg-slate-50/70 transition">
              <td class="p-2 font-mono font-bold text-teal-900 whitespace-nowrap">${nsdEscapeHtml(p.param)}</td>
              <td class="p-2 font-mono text-purple-900 font-semibold whitespace-nowrap">${nsdEscapeHtml(p.value)}</td>
              <td class="p-2 font-sans text-slate-600 text-[11px] leading-tight">
                <div class="flex items-center justify-between gap-2">
                  <span>${nsdEscapeHtml(p.purpose)}</span>
                  <button type="button" onclick="removeParamFromActivePlan('${nsdEscapeHtml(p.param)}')" class="text-rose-500 hover:text-rose-700 text-[10px] font-sans font-medium px-1 py-0.5 rounded hover:bg-rose-50" title="Remove from plan">
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                </div>
              </td>
            </tr>
          `).join('');
        } else {
          elTbody.innerHTML = `<tr><td colspan="3" class="p-3 text-center text-slate-500 font-sans text-xs">No debug parameters currently in plan.</td></tr>`;
        }
      }

      if (elSnippet) {
        const lines = [
          `; --- Domino Diagnostic Recommendation for ${currentAnalysisData?.metadata?.platform || 'Domino'} ---`,
          `; Verify the detected or platform-default data directory and filesystem capacity before enabling file-based tracing.`,
          `; Generated for ${plan.targetTask} (${plan.conditionType})`,
          ...plan.params.map(p => `${p.param}=${p.value}`)
        ];
        elSnippet.innerText = lines.join('\n');
      }
    }

    function copyNotesIniBlockOnly() {
      const snippet = document.getElementById('debugNotesIniSnippetBlock')?.innerText || '';
      if (!snippet) {
        nsdShowToast('No notes.ini parameters to copy', 'error');
        return;
      }
      copyText(snippet, 'notes.ini debug block copied to clipboard!');
    }

    function copyCustomerDebugInstructions() {
      if (!currentActiveDebugPlan) {
        nsdShowToast('No active debug plan available', 'error');
        return;
      }

      const plan = currentActiveDebugPlan;
      const meta = currentAnalysisData?.metadata || {};
      const customNotes = (document.getElementById('debugCustomNotes')?.value || '').trim();

      let text = `HCL / IBM DOMINO ACTION PLAN & DIAGNOSTIC RECOMMENDATIONS\n`;
      text += `==========================================================\n\n`;
      text += `Server: ${meta.serverName || 'Domino Server'}\n`;
      text += `Domino Version: ${meta.dominoVersion || '--'}\n`;
      text += `Platform: ${meta.platform || '--'}\n`;
      text += `Affected Process: ${plan.targetTask}\n`;
      text += `Incident Type: ${plan.conditionType}\n\n`;
      text += `DIAGNOSTIC SUMMARY:\n${plan.rationale}\n\n`;
      text += `ANALYSIS & ADVICE:\n${plan.detailedAdvice}\n\n`;
      if (plan.thirdPartyReport) {
        text += `THIRD-PARTY SOFTWARE ASSESSMENT:\n${plan.thirdPartyReport}\n\n`;
      }
      if (plan.memoryReport) {
        text += `MEMORY FAILURE ASSESSMENT:\n${plan.memoryReport}\n\n`;
      }
      if (plan.abtermReport) {
        text += `ABNORMAL TERMINATION ASSESSMENT:\n${plan.abtermReport}\n\n`;
      }
      if (plan.agentReport) {
        text += `AGENT CRASH ASSESSMENT:\n${plan.agentReport}\n\n`;
      }

      if (plan.actionSteps && plan.actionSteps.length > 0) {
        text += `RECOMMENDED STEP-BY-STEP ACTIONS:\n`;
        plan.actionSteps.forEach((step, idx) => {
          text += `  ${idx + 1}. ${step}\n`;
        });
        text += `\n`;
      }

      if (plan.params && plan.params.length > 0) {
        text += `RECOMMENDED NOTES.INI PARAMETERS:\n`;
        plan.params.forEach(p => {
          text += `  - ${p.param}=${p.value}  (${p.purpose})\n`;
        });
        text += `\nPASTE INTO NOTES.INI:\n`;
        text += plan.params.map(p => `${p.param}=${p.value}`).join('\n') + `\n\n`;
      }

      const aiRecommendation = document.getElementById('debugAiRecommendationText')?.textContent?.trim();
      if (aiRecommendation) text += `LOCAL AI DEEP RECOMMENDATION:\n${aiRecommendation}\n\n`;

      if (customNotes) {
        text += `ADDITIONAL CASE NOTES:\n${customNotes}\n\n`;
      }

      text += `NOTE: Once diagnostic logs have been collected, remove or disable verbose debugging flags to minimize disk and console overhead.\n`;

      copyText(text, 'Customer ticket instructions copied to clipboard!');
    }

    // Expose functions globally to window for inline onclick handlers
    window.renderCatalogTable = renderCatalogTable;
    window.filterCatalogTable = filterCatalogTable;
    window.addParamToActivePlan = addParamToActivePlan;
    window.removeParamFromActivePlan = removeParamFromActivePlan;
    window.synthesizeDebugPlan = synthesizeDebugPlan;
    window.updateDebugPlanUI = updateDebugPlanUI;
    window.extractThirdPartySoftwareEvidence = extractThirdPartySoftwareEvidence;
    window.formatThirdPartySoftwareRecommendation = formatThirdPartySoftwareRecommendation;
    window.extractMemoryIssueEvidence = extractMemoryIssueEvidence;
    window.formatMemoryIssueRecommendation = formatMemoryIssueRecommendation;
    window.extractAbtermEvidence = extractAbtermEvidence;
    window.formatAbtermRecommendation = formatAbtermRecommendation;
    window.extractAgentCrashEvidence = extractAgentCrashEvidence;
    window.formatAgentCrashRecommendation = formatAgentCrashRecommendation;
    window.copyNotesIniBlockOnly = copyNotesIniBlockOnly;
    window.copyCustomerDebugInstructions = copyCustomerDebugInstructions;
    window.setStackViewMode = setStackViewMode;
    window.copyPass2StackDump = copyPass2StackDump;
    window.setNsdPreviewSections = setNsdPreviewSections;
    window.filterDirectoryListingTable = filterDirectoryListingTable;
    window.setDirectoryListingViewMode = setDirectoryListingViewMode;
    window.filterNsdBatchReview = filterNsdBatchReview;
    window.analyzePendingNsd = analyzePendingNsd;
    window.toggleNsdMetadata = toggleNsdMetadata;
    window.toggleBannerFatalStack = toggleBannerFatalStack;
    window.parseNsdForWorker = parseNSD;
    window.prepareNsdPreviewForWorker = prepareNsdPreviewForWorker;

    window.addEventListener('DOMContentLoaded', () => {
      setupFileHandlers();
      renderNsdPreviewSectionOptions();
      if (typeof renderCatalogTable === 'function') {
        renderCatalogTable(DOMINO_DEBUG_CATALOG);
      }
    });

    function setupFileHandlers() {
      const dropZone = document.getElementById('dropZone');
      const fileInput = document.getElementById('fileInput');

      if (!dropZone || !fileInput) return;

      dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.add('drop-active');
      });

      dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove('drop-active');
      });

      dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropZone.classList.remove('drop-active');

        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          handleFiles(e.dataTransfer.files);
        }
      });

      fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
          handleFiles(e.target.files);
        }
      });
    }

    function handleFiles(fileList) {
      const files = Array.from(fileList || []).filter(file => file && typeof file.text === 'function');
      if (!files.length) return;
      if (files.length === 1) {
        handleFile(files[0]);
        return;
      }
      analyzeNsdBatch(files);
    }

    function handleFile(file) {
      if (!file) return;

      showLoader(`Reading file: ${file.name}...`);
      readNsdFileFully(file).then(text => {
        prepareNsdAnalysis(text, file.name);
      }).catch(err => {
        console.error(err);
        hideLoader();
        document.getElementById('uploadView').classList.remove('hidden');
        document.getElementById('resultsView').classList.add('nsd-hidden');
        document.getElementById('btnNewUpload').classList.add('hidden');
        nsdShowToast(`Failed to read NSD file: ${err.message}`, 'error');
      });
    }

    async function analyzeNsdBatch(files) {
      const fileInput = document.getElementById('fileInput');
      const batchTab = document.getElementById('tabBtnBatchReview');
      batchTab?.classList.add('hidden');
      nsdBatchReviewFindings = [];
      showLoader(`Reading and comparing ${files.length} NSD files...`);
      let firstAnalysis = null;
      const analyses = [];

      try {
        for (let index = 0; index < files.length; index++) {
          const file = files[index];
          const status = document.getElementById('loaderStatus');
          if (status) status.textContent = `Reading NSD ${index + 1} of ${files.length}: ${file.name}...`;
          let text;
          try {
            text = await readNsdFileFully(file);
          } catch (error) {
            throw new Error(`${file.name}: ${error.message}`);
          }
          if (!text.trim()) throw new Error(`${file.name} contains no analyzable text.`);

          let preview;
          try {
            preview = await requestNsdParserWorker('preview', { text, sourceName: file.name });
          } catch (error) {
            if (!nsdParserWorkerUnavailable) throw error;
            const metadata = extractMetadata(text, file.name);
            preview = {
              metadata,
              conditionType: detectNsdConditionType(text, metadata),
              analyzerKey: getNsdAnalyzerKey(metadata.platform)
            };
          }

          let parsed;
          try {
            parsed = await requestNsdParserWorker('parse', {
              text,
              sourceName: file.name,
              analyzerKey: preview.analyzerKey
            });
          } catch (error) {
            if (!nsdParserWorkerUnavailable) throw error;
            parsed = parseNSD(text, file.name, preview.analyzerKey);
          }

          const analysis = { sourceName: file.name, parsed };
          analyses.push(analysis);
          if (!firstAnalysis) {
            firstAnalysis = { ...analysis, text, analyzerKey: preview.analyzerKey };
          }
        }

        processRawNSD(firstAnalysis.text, firstAnalysis.sourceName, firstAnalysis.analyzerKey, firstAnalysis.parsed);
        if (!currentAnalysisData) return;
        renderNsdBatchReview(analyses);
        batchTab?.classList.remove('hidden');
        switchLndMainTab('batchReview');
        nsdShowToast(`Compared ${files.length} NSD files; duplicate findings are grouped.`, 'success');
      } catch (error) {
        console.error(error);
        hideLoader();
        document.getElementById('uploadView').classList.remove('hidden');
        document.getElementById('resultsView').classList.add('nsd-hidden');
        document.getElementById('analysisResultsContent').classList.add('hidden');
        document.getElementById('nsdAnalysisTabs').classList.add('hidden');
        document.getElementById('btnNewUpload').classList.add('hidden');
        nsdShowToast(`Could not compare the NSD files: ${error.message}`, 'error');
      } finally {
        if (fileInput) fileInput.value = '';
      }
    }

    function renderNsdBatchReview(analyses) {
      const uniqueFindings = new Map();
      let totalObservations = 0;
      const addFinding = (category, value, sourceName) => {
        if (value === null || value === undefined) return;
        const text = typeof value === 'string' ? value.trim() : JSON.stringify(value);
        if (!text || /^(?:--|n\/a|null|undefined)$/i.test(text) ||
            /^no (?:disk information|system information|user environment|memory usage summary|processes found|directory listing data found)/i.test(text)) return;
        totalObservations++;
        const key = `${category.toLowerCase()}\n${text.toLowerCase().replace(/\s+/g, ' ')}`;
        if (!uniqueFindings.has(key)) {
          uniqueFindings.set(key, { category, value: text, sources: new Set() });
        }
        uniqueFindings.get(key).sources.add(sourceName);
      };
      const addLines = (category, value, sourceName) => {
        String(value || '').split(/\r?\n/).forEach(line => addFinding(category, line, sourceName));
      };
      const addRows = (category, rows, sourceName, project = row => row) => {
        (Array.isArray(rows) ? rows : []).forEach(row => addFinding(category, project(row), sourceName));
      };

      for (const { sourceName, parsed } of analyses) {
        const metadata = parsed.metadata || {};
        [
          ['Server', metadata.serverName],
          ['Platform', metadata.platform],
          ['Domino version', metadata.dominoVersion],
          ['Incident time', metadata.incidentTime],
          ['Incident type', parsed.conditionType],
          ['Affected process', parsed.faultProcess],
          ['Process ID', parsed.processPid],
          ['Thread ID', parsed.threadId],
          ['Crash arguments', parsed.crashArgs]
        ].forEach(([category, value]) => addFinding(category, value, sourceName));
        addLines('Fatal thread stack', parsed.stackFramesDump, sourceName);
        addLines('Virtual thread evidence', parsed.virtualThreadsRaw, sourceName);
        addLines('Process handle table', parsed.handleTableRaw, sourceName);
        addLines('Collections evidence', parsed.collectionsRaw, sourceName);
        addRows('Open database', parsed.openDatabases, sourceName);
        addRows('Database NoteID / agent', parsed.windowsDatabaseFindings, sourceName);
        addRows('Collection', parsed.collectionsList, sourceName);
        addRows('Process memory', parsed.processMemoryRows, sourceName);
        addRows('Top process memory block', (parsed.top10Sections || []).flatMap(section =>
          (section.rows || []).map(row => `${section.categoryName}: ${JSON.stringify(row)}`)), sourceName);

        const clientServer = parsed.clientServerData || {};
        addRows('notes.ini setting', clientServer.notesIni?.items, sourceName,
          item => `${item.parameter}=${item.value}`);
        addRows('Directory listing entry', (clientServer.directoryListings || []).flatMap(listing =>
          listing.entries.map(entry => `${listing.directory} · ${entry.details}`)), sourceName);
        addRows('Process', clientServer.processList?.rows, sourceName);
        addRows('Active user', clientServer.activeUsers?.rows, sourceName);
        addRows('Memory metric', clientServer.memory?.items, sourceName,
          item => `${item.parameter}: ${item.value}`);
        addRows('Server information', clientServer.serverInfos?.items, sourceName,
          item => `${item.parameter}: ${item.value}`);
        addLines('Disk information', clientServer.localDisks, sourceName);
        addLines('System information', clientServer.systemInfo, sourceName);
        addRows('System information', clientServer.systemInfoTable, sourceName);
        addLines('User environment', clientServer.userEnvironment, sourceName);
        addRows('PID.NBF process', clientServer.shutdownHangProcesses?.rows, sourceName);
        addLines('Console log evidence', clientServer.lastLog, sourceName);
        addLines('IBM i job log evidence', clientServer.joblog, sourceName);
        addLines('Server statistics', clientServer.serverStats?.rawText, sourceName);
        addLines('Shared handle table', clientServer.sharedHandleTables?.rawText, sourceName);
        addLines('Shared memory statistics', clientServer.sharedMemoryStats?.rawText, sourceName);
        addLines('Top shared memory blocks', clientServer.top10Shared?.rawText, sourceName);

        const platformData = parsed.platformData || {};
        addRows('Platform process tree', platformData.processTree, sourceName);
        addRows('Platform process', platformData.osProcesses, sourceName);
        addRows('Platform disk usage', platformData.diskUsage, sourceName);
        addRows('Platform file descriptor', platformData.fileDescriptors?.paths, sourceName);
        addRows('Platform process information', platformData.processInfoItems, sourceName);
        addRows('Platform memory block', platformData.memoryBlocks, sourceName);
        addRows('Platform memory warning', platformData.memoryWarnings, sourceName);
        addLines('Platform user information', platformData.userEnvironment?.raw, sourceName);
        addLines('Platform system information', platformData.systemInfo?.raw, sourceName);
      }

      nsdBatchReviewFindings = Array.from(uniqueFindings.values(), finding => ({
        ...finding,
        sources: Array.from(finding.sources)
      }));
      const duplicateCount = Math.max(0, totalObservations - nsdBatchReviewFindings.length);
      const summary = document.getElementById('batchReviewSummary');
      if (summary) {
        summary.textContent = `${analyses.length} NSDs analyzed · ${nsdBatchReviewFindings.length.toLocaleString()} unique findings · ${duplicateCount.toLocaleString()} repeated observations grouped`;
      }
      const fileCount = document.getElementById('batchReviewFileCount');
      if (fileCount) fileCount.textContent = analyses.map(file => file.sourceName).join(' · ');
      const search = document.getElementById('filterBatchReviewInput');
      if (search) search.value = '';
      filterNsdBatchReview();
    }

    function filterNsdBatchReview() {
      const query = (document.getElementById('filterBatchReviewInput')?.value || '').trim().toLowerCase();
      const findings = nsdBatchReviewFindings.filter(finding =>
        `${finding.category}\n${finding.value}\n${finding.sources.join('\n')}`.toLowerCase().includes(query));
      const container = document.getElementById('batchReviewTable');
      if (!container) return;
      container.replaceChildren();
      if (!findings.length) {
        const emptyMessage = document.createElement('p');
        emptyMessage.className = 'p-3 text-xs text-slate-500';
        emptyMessage.textContent = nsdBatchReviewFindings.length ?
          'No unique findings match this search.' : 'No comparable findings were extracted from these NSDs.';
        container.append(emptyMessage);
        return;
      }

      const table = document.createElement('table');
      table.className = 'w-full text-left font-mono text-[11px] border-collapse';
      const head = document.createElement('thead');
      head.className = 'sticky top-0 bg-sky-950 text-white';
      const headerRow = document.createElement('tr');
      ['Finding type', 'Unique information', 'Present in NSD(s)'].forEach(label => {
        const cell = document.createElement('th');
        cell.className = 'p-2 whitespace-nowrap';
        cell.textContent = label;
        headerRow.append(cell);
      });
      head.append(headerRow);
      const body = document.createElement('tbody');
      body.className = 'divide-y divide-slate-100 bg-white';
      table.append(head, body);

      const pageKey = 'nsd-batch-review';
      const controlsId = 'nsd-batch-review-pagination';
      paginatedTablePages.set(pageKey, 0);
      const renderPage = page => {
        body.replaceChildren(...findings.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS).map(finding => {
          const row = document.createElement('tr');
          row.className = 'hover:bg-sky-50/50';
          [finding.category, finding.value, finding.sources.join(', ')].forEach(value => {
            const cell = document.createElement('td');
            cell.className = 'p-2 align-top whitespace-pre-wrap break-words';
            cell.textContent = value;
            row.append(cell);
          });
          return row;
        }));
        document.getElementById(controlsId)?.remove();
        const controls = createPagerControls(pageKey, findings.length, NSD_TABLE_PAGE_ROWS, 'unique findings', renderPage);
        if (controls) {
          controls.id = controlsId;
          container.append(controls);
        }
      };
      container.append(table);
      renderPage(0);
    }

    async function readNsdFileFully(file) {
      if (file.size < NSD_STREAM_THRESHOLD_BYTES) {
        return file.text();
      }
      if (!file.stream) {
        return file.text();
      }

      const reader = file.stream().getReader();
      const decoder = new TextDecoder();
      const textChunks = [];
      let bytesRead = 0;
      let chunksRead = 0;

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          bytesRead += value.byteLength;
          textChunks.push(decoder.decode(value, { stream: true }));
          chunksRead++;
          if (chunksRead % 16 === 0) {
            const progress = file.size ? Math.min(99, Math.round((bytesRead / file.size) * 100)) : 0;
            const status = document.getElementById('loaderStatus');
            if (status) status.textContent = `Reading full NSD file: ${progress}%...`;
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
        textChunks.push(decoder.decode());
      } finally {
        reader.releaseLock();
      }

      return textChunks.join('');
    }

    function toggleManualPaste() {
      const container = document.getElementById('pasteAreaContainer');
      const chevron = document.getElementById('pasteChevron');
      if (!container || !chevron) return;

      const isHidden = container.classList.contains('hidden');
      if (isHidden) {
        container.classList.remove('hidden');
        chevron.classList.add('rotate-180');
      } else {
        container.classList.add('hidden');
        chevron.classList.remove('rotate-180');
      }
    }

    function analyzeManualInput() {
      const input = document.getElementById('rawLogInput')?.value;
      if (!input || !input.trim()) {
        nsdShowToast('Please paste log content first', 'error');
        return;
      }
      showLoader('Checking the NSD type...');
      setTimeout(() => {
        prepareNsdAnalysis(input, 'manual_paste.log');
      }, 150);
    }

    function prepareNsdAnalysis(text, sourceName = 'NSD Log') {
      if (!text.trim()) {
        showNsdPreparationError(new Error('The NSD file contains no analyzable text.'));
        return;
      }

      const requestId = ++nsdPreviewRequestId;
      currentPendingNsd = null;
      const request = { text, sourceName };
      const previewPromise = requestNsdParserWorker('preview', request);
      previewPromise.then(preview => {
        if (requestId !== nsdPreviewRequestId) return;
        finishNsdPreview(text, sourceName, preview);
      }).catch(error => {
        if (requestId !== nsdPreviewRequestId) return;
        if (!nsdParserWorkerUnavailable) {
          showNsdPreparationError(error);
          return;
        }
        nsdShowToast('Background analysis is unavailable; NSD detection will run on the main thread.', 'warning');
        try {
          const metadata = extractMetadata(text, sourceName);
          finishNsdPreview(text, sourceName, {
            metadata,
            conditionType: detectNsdConditionType(text, metadata),
            analyzerKey: getNsdAnalyzerKey(metadata.platform)
          });
        } catch (fallbackError) {
          showNsdPreparationError(fallbackError);
        }
      });
    }

    function finishNsdPreview(text, sourceName, preview) {
      try {
        const { metadata, conditionType, analyzerKey } = preview;
        const analyzer = window.NsdPlatformAnalyzers?.[analyzerKey];
        if (!analyzer) throw new Error(`No NSD analyzer is registered for ${metadata.platform}.`);
        metadata.analyzerName = analyzer.label;
        currentPendingNsd = { text, sourceName, conditionType, analyzerKey };
        currentAnalysisData = null;
        nsdRawContent = null;

        renderNsdMetadata(metadata);
        highlightFlowchartBranch(conditionType);
        renderNsdPreviewSectionOptions(analyzerKey);
        const selectedAnalyzer = document.getElementById('nsdSelectedAnalyzer');
        if (selectedAnalyzer) {
          selectedAnalyzer.textContent = `Selected analyzer: ${analyzer.label} · Incident: ${getNsdConditionLabel(conditionType)}`;
        }
        document.getElementById('analysisResultsContent').classList.add('hidden');
        document.getElementById('nsdAnalysisTabs').classList.add('hidden');
        document.getElementById('nsdAnalyzeControls').classList.remove('hidden');
        document.getElementById('nsdPreviewSectionSelector').open = true;
        hideLoader();
      } catch (err) {
        showNsdPreparationError(err);
      }
    }

    function showNsdPreparationError(error) {
      console.error(error);
      document.getElementById('uploadView').classList.remove('hidden');
      document.getElementById('loaderView').classList.add('hidden');
      document.getElementById('resultsView').classList.add('nsd-hidden');
      document.getElementById('btnNewUpload').classList.add('hidden');
      nsdShowToast('Error detecting NSD type: ' + error.message, 'error');
    }

    function analyzePendingNsd() {
      if (!currentPendingNsd) {
        nsdShowToast('Upload or paste an NSD before starting the analysis.', 'error');
        return;
      }
      document.getElementById('nsdAnalyzeControls').classList.add('hidden');
      showLoader('Analyzing the NSD and building diagnostic results...');
      const pending = currentPendingNsd;
      requestNsdParserWorker('parse', pending).then(parsed => {
        processRawNSD(pending.text, pending.sourceName, pending.analyzerKey, parsed);
      }).catch(error => {
        if (nsdParserWorkerUnavailable) {
          nsdShowToast('Background analysis is unavailable; parsing the full NSD on the main thread.', 'warning');
          processRawNSD(pending.text, pending.sourceName, pending.analyzerKey);
        } else {
          processRawNSDError(error);
        }
      });
    }

    function processRawNSD(text, sourceName = 'NSD Log', analyzerKey = null, parsedResult = null) {
      try {
        const parsed = parsedResult || parseNSD(text, sourceName, analyzerKey);
        currentAnalysisData = parsed;
        nsdRawContent = text;
        nsdThreadTaskMap = {};
        renderAnalysis(parsed);
        document.getElementById('analysisResultsContent').classList.remove('hidden');
        document.getElementById('nsdAnalysisTabs').classList.remove('hidden');
        document.getElementById('nsdAnalyzeControls').classList.add('hidden');
        currentPendingNsd = null;
        hideLoader();
        nsdShowToast('Analysis completed successfully!', 'success');
      } catch (err) {
        processRawNSDError(err);
      }
    }

    function processRawNSDError(error) {
      console.error(error);
      hideLoader();
      document.getElementById('nsdAnalyzeControls').classList.remove('hidden');
      nsdShowToast('Error analyzing log: ' + error.message, 'error');
    }

    function showLoader(statusText) {
      document.getElementById('uploadView').classList.add('hidden');
      document.getElementById('resultsView').classList.add('nsd-hidden');
      const loader = document.getElementById('loaderView');
      loader.classList.remove('hidden');
      if (statusText) {
        document.getElementById('loaderStatus').innerText = statusText;
      }
    }

    function hideLoader() {
      document.getElementById('loaderView').classList.add('hidden');
      document.getElementById('resultsView').classList.remove('nsd-hidden');
      document.getElementById('btnNewUpload').classList.remove('hidden');
    }

    function renderNsdPreviewSectionOptions(analyzerKey = '') {
      const groupContainers = {
        thread: document.getElementById('nsdPreviewThreadSections'),
        clientServer: document.getElementById('nsdPreviewClientServerSections'),
        debug: document.getElementById('nsdPreviewDebugSections')
      };

      Object.values(groupContainers).forEach(container => container?.replaceChildren());
      NSD_PREVIEW_SECTIONS.filter(section => section.platforms).forEach(section => {
        document.getElementById(section.id)?.classList.add('hidden');
      });
      const platformSections = NSD_PREVIEW_SECTIONS.filter(section =>
        !section.platforms || (analyzerKey && section.platforms.includes(analyzerKey)));
      for (const section of platformSections) {
        const container = groupContainers[section.group];
        const previewSection = document.getElementById(section.id);
        if (!container || !previewSection) {
          throw new Error(`NSD preview section is missing: ${section.id}`);
        }

        const label = document.createElement('label');
        label.className = 'flex cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = true;
        checkbox.className = 'rounded border-slate-300 text-amber-600 focus:ring-amber-500';
        checkbox.dataset.sectionId = section.id;
        checkbox.id = `preview-${section.id}`;
        checkbox.addEventListener('change', () => applyNsdPreviewSectionVisibility(checkbox));
        previewSection.classList.toggle('hidden', !checkbox.checked);
        const labelText = document.createElement('span');
        labelText.textContent = section.platformLabels?.[analyzerKey] || section.label;

        label.append(checkbox, labelText);
        if (section.id === 'wrapperCsDirectoryListing') {
          const option = document.createElement('div');
          option.className = 'flex flex-wrap items-center justify-between gap-2';
          const directorySelectLabel = document.createElement('label');
          directorySelectLabel.className = 'sr-only';
          directorySelectLabel.htmlFor = 'nsdDirectoryListingSelect';
          directorySelectLabel.textContent = 'Directory listing filter';
          const directorySelect = document.createElement('select');
          directorySelect.id = 'nsdDirectoryListingSelect';
          directorySelect.className = 'max-w-full rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-700 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300';
          directorySelect.setAttribute('aria-label', 'Filter directory listing by directory');
          directorySelect.addEventListener('change', () => filterDirectoryListingTable());
          const allOption = document.createElement('option');
          allOption.value = '';
          allOption.textContent = 'All directories';
          directorySelect.append(allOption);
          directorySelect.disabled = true;
          option.append(label, directorySelectLabel, directorySelect);
          container.append(option);
        } else {
          container.append(label);
        }
      }
      updateNsdPreviewSectionCount();
    }

    function applyNsdPreviewSectionVisibility(checkbox) {
      const previewSection = document.getElementById(checkbox.dataset.sectionId);
      if (!previewSection) {
        throw new Error(`NSD preview section is missing: ${checkbox.dataset.sectionId}`);
      }
      previewSection.classList.toggle('hidden', !checkbox.checked);
      updateNsdPreviewSectionCount();
    }

    function setNsdPreviewSections(visible) {
      document.querySelectorAll('#nsdPreviewSectionSelector input[type="checkbox"]').forEach(checkbox => {
        checkbox.checked = visible;
        applyNsdPreviewSectionVisibility(checkbox);
      });
    }

    function updateNsdPreviewSectionCount() {
      const countBadge = document.getElementById('nsdPreviewSectionCount');
      if (!countBadge) return;
      const checkboxes = Array.from(document.querySelectorAll('#nsdPreviewSectionSelector input[type="checkbox"]'));
      const selectedCount = checkboxes.filter(checkbox => checkbox.checked).length;
      countBadge.textContent = `${selectedCount} of ${checkboxes.length} sections shown`;
    }

    function resetToUpload() {
      currentAnalysisData = null;
      currentPendingNsd = null;
      nsdRawContent = null;
      nsdThreadTaskMap = {};
      globalCollectionsList = [];
      globalCollectionUsersList = [];
      globalNotesIniItems = [];
      globalNotesIniHasSection = false;
      globalNotesIniPath = '';
      globalProcessListRows = [];
      globalProcessListRawText = '';
      globalActiveUserRows = [];
      globalActiveUsersRawText = '';
      globalShutdownHangProcessRows = [];
      globalShutdownHangProcessRawText = '';
      globalMemoryItems = [];
      globalDirectoryListings = [];
      nsdBatchReviewFindings = [];
      globalServerInfoItems = [];
      globalServerStatsData = { categories: {}, totalCount: 0, rawText: '' };
      globalSharedHandleTableItems = [];
      globalSharedMemoryStatsRows = [];
      globalSharedMemoryStatsItems = [];
      globalTop10SharedData = { sections: [], rawText: '' };
      currentSelectedStatsCategory = 'ALL';
      currentCollectionsScope = 'process';
      currentActiveDebugPlan = null;
      filterCatalogTable();
      renderNsdPreviewSectionOptions();
      document.querySelectorAll('#resultsView [id^="content-sec"], #resultsView [id^="table-sec"]').forEach(element => {
        element.textContent = '';
      });
      ['platformHeaderContent', 'platformProcessTreeContent', 'platformThreadStacksContent',
        'platformFileDescriptorsContent', 'platformMemoryContent', 'platformCrashContent'].forEach(id => {
        document.getElementById(id)?.replaceChildren();
      });
      document.querySelectorAll('#resultsView [id^="badge-sec"]').forEach(element => {
        element.textContent = '';
      });
      ['metaServer', 'metaVersion', 'metaPlatform', 'metaTime', 'metaNsdKind', 'lndProcName', 'lndProcPid', 'lndThreadId',
        'verdictTitle', 'verdictSummary', 'bannerFatalStack', 'badgeIncidentType', 'badgeSeverity', 'badgeProcess',
        'badgeCrashArgs', 'bannerFatalStackBadge', 'bannerFatalStackThreadSignature'].forEach(id => {
        const element = document.getElementById(id);
        if (element) element.textContent = '';
      });
      const metaAnalyzer = document.getElementById('metaAnalyzer');
      if (metaAnalyzer) metaAnalyzer.textContent = '--';
      const headerAnalyzerBadge = document.getElementById('headerAnalyzerBadge');
      if (headerAnalyzerBadge) headerAnalyzerBadge.classList.add('hidden');
      ['hangSuggestionBox', 'shutdownHangSuggestionBox', 'abtermSuggestionBox', 'bannerFatalStackContainer'].forEach(id => {
        document.getElementById(id)?.classList.add('hidden');
      });
      highlightFlowchartBranch(null);
      const executiveBanner = document.getElementById('executiveBanner');
      if (executiveBanner) {
        executiveBanner.className = 'nsd-verdict';
      }
      const verdictIcon = document.getElementById('verdictIconContainer');
      if (verdictIcon) {
        verdictIcon.className = 'nsd-verdict-icon';
        verdictIcon.innerHTML = '';
      }
      document.getElementById('badgeCrashArgs')?.classList.add('hidden');
      const selectedAnalyzer = document.getElementById('nsdSelectedAnalyzer');
      if (selectedAnalyzer) selectedAnalyzer.textContent = '';
      document.getElementById('headerAnalyzerText')?.replaceChildren();
      document.getElementById('headerAnalyzerBadge')?.classList.add('hidden');
      document.getElementById('headerAnalyzerIcon')?.classList.remove('fa-brands', 'fa-linux', 'fa-windows', 'fa-apple', 'fa-sun');
      const nsdMetadataContent = document.getElementById('nsdMetadataContent');
      const btnToggleNsdMetadata = document.getElementById('btnToggleNsdMetadata');
      if (nsdMetadataContent && btnToggleNsdMetadata) {
        nsdMetadataContent.classList.remove('hidden');
        btnToggleNsdMetadata.setAttribute('aria-expanded', 'true');
        document.getElementById('toggleNsdMetadataLabel').textContent = 'Collapse';
        document.getElementById('toggleNsdMetadataIcon').classList.remove('rotate-180');
      }
      const bannerStackContent = document.getElementById('bannerFatalStackContent');
      const btnToggleBannerFatalStack = document.getElementById('btnToggleBannerFatalStack');
      if (bannerStackContent && btnToggleBannerFatalStack) {
        bannerStackContent.classList.remove('hidden');
        btnToggleBannerFatalStack.setAttribute('aria-expanded', 'true');
        document.getElementById('toggleBannerFatalStackLabel').textContent = 'Collapse';
        document.getElementById('toggleBannerFatalStackIcon').classList.remove('rotate-180');
      }
      const rawLogInput = document.getElementById('rawLogInput');
      if (rawLogInput) rawLogInput.value = '';
      document.getElementById('uploadView').classList.remove('hidden');
      document.getElementById('loaderView').classList.add('hidden');
      document.getElementById('resultsView').classList.add('nsd-hidden');
      document.getElementById('analysisResultsContent').classList.add('hidden');
      document.getElementById('nsdAnalysisTabs').classList.add('hidden');
      document.getElementById('tabBtnBatchReview')?.classList.add('hidden');
      document.getElementById('tabContentBatchReview')?.classList.add('hidden');
      switchLndMainTab('threadProcess');
      document.getElementById('nsdAnalyzeControls').classList.remove('hidden');
      document.getElementById('btnNewUpload').classList.add('hidden');
      document.getElementById('fileInput').value = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function switchLndMainTab(tab) {
      const btnThreadProcess = document.getElementById('tabBtnThreadProcess');
      const btnClientServer = document.getElementById('tabBtnClientServer');
      const btnDebug = document.getElementById('tabBtnDebug');
      const btnBatchReview = document.getElementById('tabBtnBatchReview');
      const contentThreadProcess = document.getElementById('tabContentThreadProcess');
      const contentClientServer = document.getElementById('tabContentClientServer');
      const contentDebug = document.getElementById('tabContentDebug');
      const contentBatchReview = document.getElementById('tabContentBatchReview');

      if (!btnThreadProcess || !btnClientServer || !btnDebug || !contentThreadProcess || !contentClientServer || !contentDebug) return;

      [btnThreadProcess, btnClientServer, btnDebug, btnBatchReview].forEach(button => button?.classList.remove('active'));
      [contentThreadProcess, contentClientServer, contentDebug, contentBatchReview].forEach(content => content?.classList.add('hidden'));

      if (tab === 'threadProcess') {
        btnThreadProcess.classList.add('active');
        contentThreadProcess.classList.remove('hidden');
      } else if (tab === 'clientServer') {
        btnClientServer.classList.add('active');
        contentClientServer.classList.remove('hidden');
      } else if (tab === 'debug') {
        btnDebug.classList.add('active');
        contentDebug.classList.remove('hidden');
      } else if (tab === 'batchReview' && btnBatchReview && contentBatchReview && !btnBatchReview.classList.contains('hidden')) {
        btnBatchReview.classList.add('active');
        contentBatchReview.classList.remove('hidden');
      }
    }

    function toggleLndSection(sectionId) {
      const section = document.getElementById(sectionId);
      const arrow = document.getElementById(`arrow-${sectionId}`);
      if (!section || !arrow) return;

      const isHidden = section.classList.contains('hidden');
      if (isHidden) {
        section.classList.remove('hidden');
        arrow.style.transform = 'rotate(90deg)';
      } else {
        section.classList.add('hidden');
        arrow.style.transform = 'rotate(0deg)';
      }
    }

    function highlightFlowchartBranch(conditionType) {
      const branchStyles = {
        CRASH: ['flowBranchCrash', 'crash'],
        HANG: ['flowBranchHang', 'hang'],
        SHUTDOWNHANG: ['flowBranchShutdownHang', 'shutdown'],
        ABTERM: ['flowBranchAbterm', 'abterm']
      };
      const activeBranch = branchStyles[conditionType];

      Object.values(branchStyles).forEach(([id]) => {
        const branch = document.getElementById(id);
        if (branch) branch.className = 'nsd-flow-branch';
      });

      if (activeBranch) {
        const branch = document.getElementById(activeBranch[0]);
        if (branch) branch.className = `nsd-flow-branch nsd-flow-branch--${activeBranch[1]}`;
      }
    }

    function toggleExpandablePanel(buttonId, contentId, labelId, iconId) {
      const button = document.getElementById(buttonId);
      const content = document.getElementById(contentId);
      const label = document.getElementById(labelId);
      const icon = document.getElementById(iconId);
      if (!button || !content || !label || !icon) return;

      const isExpanded = button.getAttribute('aria-expanded') === 'true';
      button.setAttribute('aria-expanded', String(!isExpanded));
      content.classList.toggle('hidden', isExpanded);
      label.textContent = isExpanded ? 'Expand' : 'Collapse';
      icon.classList.toggle('rotate-180', isExpanded);
    }

    function toggleNsdMetadata() {
      toggleExpandablePanel('btnToggleNsdMetadata', 'nsdMetadataContent', 'toggleNsdMetadataLabel', 'toggleNsdMetadataIcon');
    }

    function toggleBannerFatalStack() {
      toggleExpandablePanel('btnToggleBannerFatalStack', 'bannerFatalStackContent', 'toggleBannerFatalStackLabel', 'toggleBannerFatalStackIcon');
    }

    function renderNsdMetadata(metadata) {
      document.getElementById('metaServer').innerText = metadata.serverName || '--';
      document.getElementById('metaVersion').innerText = metadata.dominoVersion || '--';
      document.getElementById('metaPlatform').innerText = metadata.platform || '--';
      document.getElementById('metaTime').innerText = metadata.incidentTime || '--';
      document.getElementById('metaNsdKind').innerText = metadata.triggerMode || metadata.command || '--';
      // Update Detected OS & Analyzer Engine Badges
      const elMetaAnalyzer = document.getElementById('metaAnalyzer');
      const elHeaderBadge = document.getElementById('headerAnalyzerBadge');
      const elHeaderIcon = document.getElementById('headerAnalyzerIcon');
      const elHeaderText = document.getElementById('headerAnalyzerText');

      if (elMetaAnalyzer) {
        elMetaAnalyzer.innerHTML = `<i class="${metadata.analyzerIcon || 'fa-solid fa-server'}"></i> <span>${nsdEscapeHtml(metadata.analyzerName || 'Generic Analyzer')}</span>`;
      }
      if (elHeaderBadge && elHeaderText && elHeaderIcon) {
        elHeaderText.innerText = metadata.analyzerName || 'Generic Analyzer';
        elHeaderIcon.className = metadata.analyzerIcon || 'fa-solid fa-server';
        elHeaderBadge.classList.remove('hidden');
      }
    }

    function renderAnalysis(data) {
      paginatedTablePages.clear();
      document.getElementById('lndProcName').innerText = data.faultProcess || '';
      document.getElementById('lndProcPid').innerText = data.processPid || '';
      document.getElementById('lndThreadId').innerText = data.threadId || '';

      renderNsdMetadata(data.metadata);

      const banner = document.getElementById('executiveBanner');
      const icon = document.getElementById('verdictIconContainer');
      const badgeType = document.getElementById('badgeIncidentType');
      const badgeSev = document.getElementById('badgeSeverity');
      const badgeProc = document.getElementById('badgeProcess');
      const badgeArgs = document.getElementById('badgeCrashArgs');
      const title = document.getElementById('verdictTitle');
      const summary = document.getElementById('verdictSummary');

      if (data.faultProcess) {
        badgeProc.classList.remove('hidden');
        badgeProc.innerText = `Process: ${data.faultProcess}${data.threadId ? ` (${data.threadId})` : ''}`;
      } else {
        badgeProc.classList.add('hidden');
      }

      if (data.crashArgs) {
        badgeArgs.classList.remove('hidden');
        badgeArgs.innerText = `Args: ${data.crashArgs}`;
      } else {
        badgeArgs.classList.add('hidden');
      }

      highlightFlowchartBranch(data.conditionType);

      document.getElementById('hangSuggestionBox').classList.add('hidden');
      document.getElementById('shutdownHangSuggestionBox').classList.add('hidden');
      document.getElementById('abtermSuggestionBox').classList.add('hidden');

      if (data.conditionType === 'CRASH') {
        banner.className = 'nsd-verdict nsd-verdict--crash';
        icon.className = 'nsd-verdict-icon nsd-verdict-icon--crash';
        icon.innerHTML = '<i class="fa-solid fa-skull-crossbones"></i>';
        badgeType.className = 'nsd-badge nsd-badge--crash';
        badgeType.innerText = 'NSD TYPE: CRASH';
        badgeSev.className = 'nsd-badge nsd-badge--severity-critical';
        badgeSev.innerText = 'CRITICAL SEVERITY';
        title.innerText = `Fatal Thread Crash in ${data.faultProcess}`;
        summary.innerText = `Identified Fatal Thread for ${data.faultProcess} (PID: ${data.processPid}, TID: ${data.threadId}). Displaying FATAL Thread call stack, MM/OS Memory Management, and Virtual Thread objects.`;
      }
      else if (data.conditionType === 'HANG') {
        banner.className = 'nsd-verdict nsd-verdict--hang';
        icon.className = 'nsd-verdict-icon nsd-verdict-icon--hang';
        icon.innerHTML = '<i class="fa-solid fa-hourglass-half"></i>';
        badgeType.className = 'nsd-badge nsd-badge--hang';
        badgeType.innerText = 'NSD TYPE: MANUAL NSD';
        badgeSev.className = 'nsd-badge nsd-badge--severity-high';
        badgeSev.innerText = 'HIGH SEVERITY';
        title.innerText = data.faultProcess ? `Manual NSD in ${data.faultProcess}` : 'Manual NSD';
        summary.innerText = `No crash-trigger argument was found in the uploaded NSD. Longest call stack identified in ${data.faultProcess || 'system'}. Flowchart action: Gather console.log and enable semdebug.`;

        document.getElementById('hangSuggestionBox').classList.remove('hidden');
      }
      else if (data.conditionType === 'SHUTDOWNHANG') {
        banner.className = 'nsd-verdict nsd-verdict--shutdown';
        icon.className = 'nsd-verdict-icon nsd-verdict-icon--shutdown';
        icon.innerHTML = '<i class="fa-solid fa-power-off"></i>';
        badgeType.className = 'nsd-badge nsd-badge--shutdown';
        badgeType.innerText = 'NSD: SHUTDOWN HANG';
        badgeSev.className = 'nsd-badge nsd-badge--severity-high';
        badgeSev.innerText = 'HIGH SEVERITY';
        title.innerText = data.faultProcess ? `Shutdown Hang in ${data.faultProcess}` : 'NSD is Shutdown Hang';
        const argumentSource = /\b(?:Linux|AIX|IBM i|Solaris|UNIX|SunOS)\b/i.test(data.metadata.platform) ? 'UNIX input arguments' :
          /\bWindows\b/i.test(data.metadata.platform) ? 'Windows NSD arguments' : 'NSD command arguments';
        summary.innerText = `Found -shutdownhang in the uploaded NSD's ${argumentSource}. Longest call stack identified in ${data.faultProcess || 'system'}.`;

        document.getElementById('shutdownHangSuggestionBox').classList.remove('hidden');
      }
      else if (data.conditionType === 'ABTERM') {
        banner.className = 'nsd-verdict nsd-verdict--abterm';
        icon.className = 'nsd-verdict-icon nsd-verdict-icon--abterm';
        icon.innerHTML = '<i class="fa-solid fa-skull-crossbones"></i>';
        badgeType.className = 'nsd-badge nsd-badge--abterm';
        badgeType.innerText = 'NSD: ABTERM (CRASH)';
        badgeSev.className = 'nsd-badge nsd-badge--severity-critical';
        badgeSev.innerText = 'CRITICAL SEVERITY';
        title.innerText = data.faultProcess ? `Abnormal Termination Crash in ${data.faultProcess}` : `Abnormal Process Termination (Abterm Crash)`;
        summary.innerText = data.faultProcess ?
          `Identified Fatal Abterm Crash for ${data.faultProcess} (PID: ${data.processPid || 'N/A'}, TID: ${data.threadId || 'N/A'}). Displaying Panic / Fatal Thread call stack and associated process resources. Flowchart diagnostic recommendation: run "nsd -monitor".` :
          `Abnormal process termination without active recovery detected. Flowchart recommendation: run "nsd -monitor".`;

        document.getElementById('abtermSuggestionBox').classList.remove('hidden');
      }

      renderThreadProcessTab(data);
      renderClientServerTab(data.clientServerData);
      renderBannerFatalStack(data);
      synthesizeDebugPlan(data);
      paginateRenderedTables();
      paginateRenderedText();
    }

    function renderPlatformAnalysis(data) {
      const targets = {
        header: document.getElementById('platformHeaderContent'),
        processTree: document.getElementById('platformProcessTreeContent'),
        environment: document.getElementById('platformEnvironmentContent'),
        threads: document.getElementById('platformThreadStacksContent'),
        descriptors: document.getElementById('platformFileDescriptorsContent'),
        memory: document.getElementById('platformMemoryContent'),
        crash: document.getElementById('platformCrashContent')
      };
      Object.values(targets).forEach(target => target?.replaceChildren());
      if (!data?.isPlatformNsd) return;
      let tableIndex = 0;

      const appendPre = (parent, text, className = '') => {
        if (!text) return;
        const pre = document.createElement('pre');
        pre.className = className || 'max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-[11px]';
        pre.textContent = text;
        parent.append(pre);
      };
      const appendMessage = (parent, message) => {
        const note = document.createElement('p');
        note.className = 'text-xs text-slate-500';
        note.textContent = message;
        parent.append(note);
      };
      const appendTable = (parent, headers, rows) => {
        if (!rows.length) {
          appendMessage(parent, 'No matching records found.');
          return;
        }
        const pageKey = `platform-table-${parent.id || 'content'}-${tableIndex++}`;
        const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(rows.length / NSD_TABLE_PAGE_ROWS) - 1);
        paginatedTablePages.set(pageKey, page);
        const table = document.createElement('table');
        table.className = 'w-full text-left text-xs font-mono border border-slate-200';
        const thead = document.createElement('thead');
        thead.className = 'bg-slate-100';
        const heading = document.createElement('tr');
        headers.forEach(label => {
          const cell = document.createElement('th');
          cell.className = 'p-2 whitespace-nowrap';
          cell.textContent = label;
          heading.append(cell);
        });
        thead.append(heading);
        const tbody = document.createElement('tbody');
        rows.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS).forEach(values => {
          const row = document.createElement('tr');
          row.className = 'border-t border-slate-200';
          values.forEach(value => {
            const cell = document.createElement('td');
            cell.className = 'p-2 align-top break-all';
            cell.textContent = String(value || '');
            row.append(cell);
          });
          tbody.append(row);
        });
        table.append(thead, tbody);
        parent.append(table);
        const controls = createPagerControls(pageKey, rows.length, NSD_TABLE_PAGE_ROWS, 'records', () => renderPlatformAnalysis(data));
        if (controls) parent.append(controls);
      };

      const header = Object.entries(data.header || {}).filter(([, value]) => value);
      if (header.length) {
        const list = document.createElement('dl');
        list.className = 'grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4';
        header.forEach(([key, value]) => {
          const item = document.createElement('div');
          item.className = 'rounded bg-slate-50 p-2';
          const term = document.createElement('dt');
          term.className = 'text-[10px] uppercase tracking-wide text-slate-500';
          term.textContent = key.replace(/[A-Z]/g, letter => ` ${letter}`).trim();
          const description = document.createElement('dd');
          description.className = 'mt-1 break-all font-mono text-xs';
          description.textContent = value;
          item.append(term, description);
          list.append(item);
        });
        targets.header.append(list);
      } else {
        appendMessage(targets.header, 'No platform header fields found.');
      }

      appendTable(targets.processTree, ['Username', 'Status', 'PID', 'PPID', 'Command'],
        data.processTree.map(process => [process.username, process.status, process.pid, process.ppid, process.command]));
      if (data.osProcesses.length) {
        appendTable(targets.processTree, ['Username', 'Status', 'PID', 'PPID', 'Command'],
          data.osProcesses.map(process => [process.username, process.status, process.pid, process.ppid, process.command]));
      } else if (data.osProcessTable) {
        appendPre(targets.processTree, data.osProcessTable);
      }

      appendTable(targets.environment, ['Filesystem', 'Total', 'Used', 'Free', 'Used %', 'Mount point'],
        data.diskUsage.map(disk => [disk.filesystem, disk.total, disk.used, disk.free, disk.usedPercent, disk.mountPoint]));
      const environmentDetails = [
        ['System information', data.systemInfo.raw || [
          ...data.systemInfo.kernelDetails,
          ...data.systemInfo.networkInterfaces
        ].join('\n')],
        ['User accounts', data.userEnvironment.accounts.join('\n') || data.userEnvironment.raw],
        ['Active users', data.userEnvironment.activeUsers.join('\n')],
        ['ulimit settings', data.userEnvironment.limits.join('\n')],
        ['pid.nbf', data.pidNbf.join('\n\n')],
        ['Last console messages', data.consoleLog.join('\n\n')]
      ];
      environmentDetails.forEach(([title, content]) => {
        if (!content) return;
        const details = document.createElement('details');
        details.className = 'mb-2 rounded border border-slate-200';
        const summary = document.createElement('summary');
        summary.className = 'cursor-pointer p-2 text-xs font-semibold';
        summary.textContent = title;
        const body = document.createElement('pre');
        body.className = 'max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-slate-200 p-2 font-mono text-[11px]';
        body.textContent = content;
        details.append(summary, body);
        targets.environment.append(details);
      });

      if (!data.threads.length && !data.processInfo.length) {
        appendMessage(targets.threads, 'No recognized process or thread stack sections found.');
      }
      const threadPageKey = 'platform-threads';
      const threadPage = Math.min(paginatedTablePages.get(threadPageKey) || 0, Math.ceil(data.threads.length / NSD_TABLE_PAGE_ROWS) - 1);
      paginatedTablePages.set(threadPageKey, threadPage);
      data.threads.slice(threadPage * NSD_TABLE_PAGE_ROWS, (threadPage + 1) * NSD_TABLE_PAGE_ROWS).forEach(thread => {
        const details = document.createElement('details');
        details.className = 'mb-2 rounded border border-slate-200';
        const summary = document.createElement('summary');
        summary.className = 'cursor-pointer p-2 font-mono text-xs';
        summary.textContent = `${thread.process || thread.subsection} | TID ${thread.tid || thread.lwp || thread.threadId} | ${thread.frames.length} frames`;
        const content = document.createElement('pre');
        content.className = 'max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-slate-200 p-2 font-mono text-[11px]';
        const frames = thread.frames.map(frame => frame.line).join('\n');
        const registers = Object.entries(thread.registers).map(([name, value]) => `${name}=${value}`).join(' ');
        content.textContent = [thread.header, frames, registers ? `Registers: ${registers}` : ''].filter(Boolean).join('\n');
        details.append(summary, content);
        targets.threads.append(details);
      });
      const threadControls = createPagerControls(threadPageKey, data.threads.length, NSD_TABLE_PAGE_ROWS, 'threads', () => renderPlatformAnalysis(data));
      if (threadControls) targets.threads.append(threadControls);
      data.processInfo.forEach(item => {
        const details = document.createElement('details');
        details.className = 'mb-2 rounded border border-slate-200';
        const summary = document.createElement('summary');
        summary.className = 'cursor-pointer p-2 font-mono text-xs';
        summary.textContent = item.title;
        const parsedContent = document.createElement('div');
        parsedContent.className = 'space-y-2 border-t border-slate-200 p-2';
        if (item.statusFields.length) {
          appendTable(parsedContent, ['Status field', 'Value'],
            item.statusFields.map(field => [field.name, field.value]));
        }
        if (item.memoryMappings.length) {
          appendTable(parsedContent, ['Address range', 'Permissions', 'Offset', 'Device', 'Inode', 'Path'],
            item.memoryMappings.map(mapping => [
              mapping.range, mapping.permissions, mapping.offset, mapping.device, mapping.inode, mapping.path
            ]));
        }
        if (item.ipcSegments.length) {
          appendTable(parsedContent, ['IPC segment', 'Address range'],
            item.ipcSegments.map(segment => [segment.identifier, segment.range]));
        }
        const content = document.createElement('pre');
        content.className = 'max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-2 font-mono text-[11px]';
        content.textContent = item.content || 'No subsection content found.';
        parsedContent.append(content);
        details.append(summary, parsedContent);
        targets.threads.append(details);
      });

      const counts = data.fileDescriptors.counts;
      const descriptorSummary = document.createElement('p');
      descriptorSummary.className = 'mb-2 font-mono text-xs';
      descriptorSummary.textContent = `Paths: ${data.fileDescriptors.totalPaths} | .nsf: ${counts.nsf} | .box: ${counts.box} | .DTF: ${counts.dtf}`;
      targets.descriptors.append(descriptorSummary);
      if (data.fileDescriptors.paths.length) {
        appendPre(targets.descriptors, data.fileDescriptors.paths.join('\n'));
      }

      if (!data.memoryWarnings.length) appendMessage(targets.memory, 'No WARNING markers found in Pool Memory Analysis.');
      else appendPre(targets.memory, data.memoryWarnings.join('\n'));
      if (Object.keys(data.handleMetrics).length) {
        appendTable(targets.memory, ['Handle metric', 'Value'],
          Object.entries(data.handleMetrics).map(([name, value]) => [name, value]));
      }
      if (data.handleUtilization !== null) {
        appendMessage(targets.memory, `Handle table utilization: ${data.handleUtilization.toFixed(1)}%${data.handleExhaustion ? ' — high utilization; investigate possible handle exhaustion.' : ''}`);
      }
      if (data.memoryBlocks.length) {
        appendTable(targets.memory, ['Block type', 'Total bytes', 'Allocations', 'Source line'],
          data.memoryBlocks.map(block => [block.type, block.totalBytes, block.allocations, block.line]));
      }
      if (data.poolRows.length) {
        appendTable(targets.memory, ['Pool block', 'Members', 'Capacity %', 'Source line'],
          data.poolRows.map(pool => [pool.name, pool.members, pool.capacityPercent, pool.line]));
      }
      if (data.dpoolMetrics.length) {
        appendTable(targets.memory, ['DPOOL metric', 'Value'],
          data.dpoolMetrics.map(metric => [metric.name, metric.value]));
      }
      if (data.staticObjects.length) {
        appendTable(targets.memory, ['Static object type', 'Source section', 'Details'],
          data.staticObjects.map(object => [object.kind, object.section, object.line]));
      }
      data.memorySections.forEach(section => {
        const details = document.createElement('details');
        details.className = 'rounded border border-slate-200';
        const summary = document.createElement('summary');
        summary.className = 'cursor-pointer p-2 text-xs font-semibold';
        summary.textContent = section.title;
        const content = document.createElement('pre');
        content.className = 'max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-slate-200 p-2 font-mono text-[11px]';
        content.textContent = section.content || 'No subsection content found.';
        details.append(summary, content);
        targets.memory.append(details);
      });

      const diagnostics = [];
      if (data.crash.detected) {
        diagnostics.push(`Crash indicators: ${[
          data.crash.process && `process ${data.crash.process}`,
          data.crash.pid && `PID ${data.crash.pid}`,
          data.crash.tid && `TID/LWP ${data.crash.tid}`
        ].filter(Boolean).join(', ') || 'signal, panic, or faulting-address evidence'}`);
        diagnostics.push(...data.crash.signals, ...data.crash.panicSymbols, ...data.crash.faultingAssembly);
      } else {
        diagnostics.push('No crash arguments, signal lines, panic symbols, or faulting-address disassembly were identified.');
      }
      if (data.deadlocks.length) {
        diagnostics.push(`Potentially blocked worker stacks (${data.deadlocks.length}):`);
        data.deadlocks.forEach(deadlock => {
          diagnostics.push(`${deadlock.process} ${deadlock.threadId ? `TID ${deadlock.threadId}` : ''}`.trim());
          diagnostics.push(...deadlock.frames.map(frame => frame.line));
        });
      } else {
        diagnostics.push('No known semaphore or event wait stacks found.');
      }
      appendPre(targets.crash, diagnostics.join('\n'), 'max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-950 p-3 font-mono text-[11px] text-slate-100');
      paginateRenderedText();
    }
    function renderBannerFatalStack(data) {
      const container = document.getElementById('bannerFatalStackContainer');
      const stackPre = document.getElementById('bannerFatalStack');
      const badge = document.getElementById('bannerFatalStackBadge');
      const label = document.getElementById('bannerFatalStackHeaderLabel');
      const sigBadge = document.getElementById('bannerFatalStackThreadSignature');

      if (!container || !stackPre) return;

      const stackText = (data.stackFramesDump || '').trim();

      if (data.conditionType === 'HANG' || data.conditionType === 'SHUTDOWNHANG') {
        if (label) label.innerHTML = '<i class="fa-solid fa-hourglass-half text-amber-400"></i> Longest Call Stack (Hang Thread)';
        if (badge) badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded bg-amber-900/60 text-amber-300 border border-amber-700/60 font-semibold';
        container.className = 'mt-4 rounded-xl border border-amber-500/40 bg-slate-950/95 overflow-hidden shadow-xl ring-1 ring-amber-500/20';
      } else if (data.conditionType === 'ABTERM') {
        if (label) label.innerHTML = '<i class="fa-solid fa-skull-crossbones text-blue-400"></i> Fatal Call Stack (Pass 1 : Abterm Panic)';
        if (badge) badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded bg-blue-900/70 text-blue-200 border border-blue-700/60 font-semibold';
        container.className = 'mt-4 rounded-xl border border-blue-500/40 bg-slate-950/95 overflow-hidden shadow-xl ring-1 ring-blue-500/20';
      } else {
        if (label) label.innerHTML = '<i class="fa-solid fa-list-ol text-rose-400"></i> Fatal Call Stack (Pass 1 : Panic)';
        if (badge) badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded bg-rose-900/70 text-rose-200 border border-rose-700/60 font-semibold';
        container.className = 'mt-4 rounded-xl border border-rose-500/40 bg-slate-950/95 overflow-hidden shadow-xl ring-1 ring-rose-500/20';
      }

      if (sigBadge) {
        const threadIdentity = [
          data.faultProcess && `Process: ${data.faultProcess}`,
          data.processPid && `PID: ${data.processPid}`,
          data.threadId && `TID: ${data.threadId}`
        ].filter(Boolean).join(' | ');
        const signature = threadIdentity || data.fatalThreadHeader;
        if (signature) {
          sigBadge.innerText = signature;
          sigBadge.classList.remove('hidden');
        } else {
          sigBadge.classList.add('hidden');
        }
      }

      const hasStackFrames = stackText &&
        !/^No (?:fatal thread stack frames|FATAL THREAD|call stack identified)/i.test(stackText);
      if (hasStackFrames) {
        const frameLines = stackText.split(/\r?\n/).filter(line => line.trim().length > 0);
        if (badge) badge.innerText = `${frameLines.length} frame${frameLines.length === 1 ? '' : 's'}`;
        stackPre.textContent = stackText;
        container.classList.remove('hidden');
      } else {
        if (badge) badge.innerText = '0 frames';
        stackPre.textContent = data.conditionType === 'HANG' || data.conditionType === 'SHUTDOWNHANG' ?
          'No thread call stack frames were identified in the NSD.' :
          `No FATAL THREAD (Panic) call stack frames identified for ${data.faultProcess || 'abnormal termination'} (${data.threadId || 'N/A'}) in Pass 1.`;
      }
    }

    function copyBannerFatalStack() {
      const text = document.getElementById('bannerFatalStack')?.innerText || '';
      if (!text || /^No (?:fatal thread|FATAL THREAD|call stack identified|thread call stack frames)/i.test(text)) {
        nsdShowToast('No call stack frames to copy', 'error');
        return;
      }
      copyText(text, 'Fatal Call Stack copied to clipboard!');
    }

    function renderIbmITable(container, tableData, emptyMessage) {
      if (!container) return;
      container.replaceChildren();
      const columns = tableData?.columns || [];
      const rows = tableData?.rows || [];
      if (!rows.length) {
        const message = document.createElement('p');
        message.className = 'p-3 text-xs text-slate-500';
        message.textContent = emptyMessage;
        container.append(message);
        return;
      }

      const table = document.createElement('table');
      table.className = 'w-full text-left font-mono text-[11px] border-collapse';
      const head = document.createElement('thead');
      head.className = 'bg-purple-950 text-white font-medium text-[10px] uppercase tracking-wider';
      const heading = document.createElement('tr');
      columns.forEach(column => {
        const cell = document.createElement('th');
        cell.className = 'p-2 whitespace-nowrap';
        cell.textContent = column;
        heading.append(cell);
      });
      head.append(heading);

      const body = document.createElement('tbody');
      body.className = 'divide-y divide-slate-200 bg-white';
      const pageKey = `ibmi:${container.id || 'table'}`;
      const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(rows.length / NSD_TABLE_PAGE_ROWS) - 1);
      paginatedTablePages.set(pageKey, page);
      rows.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS).forEach(values => {
        const row = document.createElement('tr');
        values.forEach(value => {
          const cell = document.createElement('td');
          cell.className = 'p-2 align-top whitespace-pre-wrap break-words';
          cell.textContent = String(value || '');
          row.append(cell);
        });
        body.append(row);
      });
      table.append(head, body);
      container.append(table);
      const controls = createPagerControls(pageKey, rows.length, NSD_TABLE_PAGE_ROWS, 'records', () => renderIbmITable(container, tableData, emptyMessage));
      if (controls) container.append(controls);
    }

    function renderThreadProcessTab(data) {
      const cOpenDb = document.getElementById('content-secOpenDb');
      const bOpenDb = document.getElementById('badge-secOpenDb');
      if (cOpenDb && bOpenDb) {
        if (data.openDatabases && data.openDatabases.length > 0) {
          bOpenDb.innerText = `${data.openDatabases.length} item${data.openDatabases.length === 1 ? '' : 's'}`;
          cOpenDb.textContent = data.openDatabases.join('\n');
        } else {
          bOpenDb.innerText = '0 items';
          cOpenDb.textContent = `No open database(s) found for process ${data.faultProcess || 'N/A'} in Notes Data -> NSF Data -> Open Databases.`;
        }
      }

      // Process Associated Collection(s) and View(s)
      globalCollectionsList = data.collectionsList || [];
      globalCollectionUsersList = data.collectionUsersList || [];
      currentCollectionsScope = 'process';
      updateCollectionsFilterButtons();

      const cColl = document.getElementById('content-secCollections');
      const bColl = document.getElementById('badge-secCollections');
      const bCollFilter = document.getElementById('badge-secCollectionsFilter');
      const lblProcess = document.getElementById('labelCollFilterProcess');
      const ibmiProcessesTable = document.getElementById('ibmiProcessesTable');
      const collectionsControls = document.getElementById('collectionsControls');
      const dualTablesContainer = document.getElementById('dualTablesContainer');
      const isIbmi = data.analyzerKey === 'ibmi';

      if (collectionsControls) collectionsControls.classList.toggle('hidden', isIbmi);
      if (dualTablesContainer) dualTablesContainer.classList.toggle('hidden', isIbmi);
      if (ibmiProcessesTable) ibmiProcessesTable.classList.toggle('hidden', !isIbmi);
      if (bCollFilter) bCollFilter.classList.toggle('hidden', isIbmi);
      if (isIbmi) {
        const processRows = data.platformData?.ibmiProcesses;
        const rowCount = processRows?.rows?.length || 0;
        if (bColl) bColl.innerText = `${rowCount} job${rowCount === 1 ? '' : 's'}`;
        renderIbmITable(
          ibmiProcessesTable,
          processRows,
          'No records found in OS Process Table -> Processes.'
        );
      }

      if (lblProcess) {
        lblProcess.innerText = `Process: ${data.faultProcess || 'Associated'}`;
      }

      if (cColl && bColl) {
        const associatedCollCount = globalCollectionsList.filter(it => it.isProcessAssociated).length;
        const associatedUserCount = globalCollectionUsersList.filter(it => it.isProcessAssociated).length;
        if (!isIbmi) {
          bColl.innerText = `${associatedCollCount} coll / ${associatedUserCount} users`;
          if (bCollFilter) {
            bCollFilter.innerText = `Process Associated (${associatedCollCount})`;
          }
          cColl.textContent = data.collectionsRaw || 'No collection(s) or view(s) found in log.';
          filterCollectionsTable();
        }
      }

      const cHandle = document.getElementById('content-secHandleTable');
      const bHandle = document.getElementById('badge-secHandleTable');
      if (cHandle && bHandle) {
        if (data.handleTableRaw) {
          const hMatch = data.handleTableRaw.match(/Handles\s*=\s*(\d+)/i) || data.handleTableRaw.match(/Allocated\s+Handles\s*=\s*(\d+)/i);
          bHandle.innerText = hMatch ? `${hMatch[1]} handles` : 'Extracted';
          cHandle.textContent = data.handleTableRaw;
        } else {
          bHandle.innerText = '0 items';
          cHandle.textContent = `No handle table info found for process ${data.faultProcess} [PID: ${data.processPid}].`;
        }
      }

      const cMmOs = document.getElementById('content-secMmOsStructure');
      const bMmOs = document.getElementById('badge-secMmOsStructure');
      const elParsedVt = document.getElementById('mmOsParsedVThread');
      const elParsedNt = document.getElementById('mmOsParsedNativeThread');
      const elParsedProc = document.getElementById('mmOsParsedProc');
      const elParsedPid = document.getElementById('mmOsParsedPid');
      const elParsedTid = document.getElementById('mmOsParsedTid');
      const elParsedFrTid = document.getElementById('mmOsParsedFrTid');
      const elParsedRawLine = document.getElementById('mmOsParsedRawLine');

      if (cMmOs && bMmOs) {
        bMmOs.innerText = data.mmOsData?.rawSection ? 'Extracted' : '0 items';
        cMmOs.textContent = data.mmOsData?.rawSection || 'Notes Data -> OS Data -> MM/OS Structure Information section was not found in this log.';

        if (data.mmOsData) {
          if (elParsedVt) elParsedVt.innerText = data.mmOsData.staticHangVirtualThread || 'Not specified in StaticHang';
          if (elParsedNt) elParsedNt.innerText = data.mmOsData.staticHangNativeThread || data.threadId || 'Not specified in StaticHang';
          if (elParsedProc) elParsedProc.innerText = data.mmOsData.process || data.faultProcess;
          if (elParsedPid) elParsedPid.innerText = data.mmOsData.pid || data.processPid;
          if (elParsedTid) elParsedTid.innerText = data.mmOsData.tid || data.threadId;
          if (elParsedFrTid) elParsedFrTid.innerText = data.mmOsData.faultRecoveryTid || 'N/A';
          if (elParsedRawLine) elParsedRawLine.innerText = data.mmOsData.staticHangLine || 'No StaticHang = line found';
        }
      }

      const cMem = document.getElementById('content-secProcMemory');
      const bMem = document.getElementById('badge-secProcMemory');
      const memoryTitle = document.getElementById('label-secProcMemory');
      if (memoryTitle) memoryTitle.textContent = isIbmi ? 'Joblocks' : 'Process Memory';
      if (cMem && bMem) {
        if (isIbmi) {
          const jobLocks = data.platformData?.jobLocks;
          bMem.innerText = `${jobLocks?.rows?.length || 0} locks`;
          renderIbmITable(cMem, jobLocks, 'No Job Locks section found in the IBM i NSD.');
        } else if (data.processMemoryRows && data.processMemoryRows.length > 0) {
          bMem.innerText = `${data.processMemoryRows.length} pools`;
          let memHtml = `
            <table class="w-full text-left font-mono text-xs border border-slate-200">
              <thead class="bg-slate-100 text-purple-950 border-b border-slate-200">
                <tr>
                  <th class="p-1.5">TYPE</th>
                  <th class="p-1.5">Count</th>
                  <th class="p-1.5">SIZE</th>
                  <th class="p-1.5">ALLOC</th>
                  <th class="p-1.5">FREE</th>
                  <th class="p-1.5">FRAG</th>
                  <th class="p-1.5">OVERHEAD</th>
                  <th class="p-1.5">%used</th>
                  <th class="p-1.5">%free</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200 bg-white">
                ${data.processMemoryRows.map(r => `
                  <tr>
                    <td class="p-1.5 font-bold text-purple-900">${nsdEscapeHtml(r.type)}</td>
                    <td class="p-1.5">${nsdEscapeHtml(r.count)}</td>
                    <td class="p-1.5">${nsdEscapeHtml(r.size)}</td>
                    <td class="p-1.5 text-emerald-700 font-semibold">${nsdEscapeHtml(r.alloc)}</td>
                    <td class="p-1.5">${nsdEscapeHtml(r.free)}</td>
                    <td class="p-1.5 text-slate-500">${nsdEscapeHtml(r.frag || '0')}</td>
                    <td class="p-1.5 text-slate-500">${nsdEscapeHtml(r.overhead || '0')}</td>
                    <td class="p-1.5 text-amber-700 font-bold">${nsdEscapeHtml(r.usedPct)}</td>
                    <td class="p-1.5 text-teal-700 font-bold">${nsdEscapeHtml(r.freePct)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          `;
          cMem.innerHTML = memHtml;
        } else {
          bMem.innerText = '0 pools';
          cMem.innerText = `No Process Heap Memory Stats found for process ${data.faultProcess} [PID: ${data.processPid}].`;
        }
      }

      renderTop10ProcessTable(data);

      renderStackFramesDump(data);

      const cVt = document.getElementById('content-secVirtualThreads');
      const bVt = document.getElementById('badge-secVirtualThreads');
      const bannerVt = document.getElementById('vThreadBannerVt');
      const bannerPt = document.getElementById('vThreadBannerPt');

      if (cVt && bVt) {
        const vtId = data.virtualThreadsData?.vThreadId || data.mmOsData?.staticHangVThreadId || 'N/A';
        const ptId = data.virtualThreadsData?.pThreadId || data.mmOsData?.staticHangNativeTid || data.threadId || 'N/A';
        if (bannerVt) bannerVt.innerText = `VThread: ${vtId}`;
        if (bannerPt) bannerPt.innerText = `PThread: ${ptId}`;

        if (data.virtualThreads && data.virtualThreads.length > 0) {
          bVt.innerText = `${data.virtualThreads.length} items`;
          let displayTxt = '';
          if (data.matchedVirtualThreadHeader) displayTxt += `${data.matchedVirtualThreadHeader}\n`;
          if (data.matchedPThreadLine) displayTxt += `${data.matchedPThreadLine}\n`;
          displayTxt += data.virtualThreadsRaw || data.virtualThreads.map(v => v.raw).join('\n');
          cVt.textContent = displayTxt.trim();
        } else {
          bVt.innerText = '0 items';
          cVt.textContent = `No virtual thread(s) found mapped to VThread [${vtId}] / PThread [${ptId}].`;
        }
      }
    }

    function renderCollectionsTable(items) {
      const tColl = document.getElementById('table-secCollections');
      const badgeColl = document.getElementById('badgeTableNifCollections');
      if (!tColl) return;

      if (badgeColl) {
        badgeColl.innerText = `${items ? items.length : 0} collections`;
      }

      const targetProcessName = currentAnalysisData?.faultProcess || 'affected process';

      if (!items || items.length === 0) {
        tColl.innerHTML = `
          <div class="p-4 text-xs text-slate-600 bg-slate-50 space-y-1.5">
            <div class="font-bold text-purple-950 flex items-center gap-1.5">
              <i class="fa-solid fa-circle-info text-purple-600"></i>
              <span>No NIF collections matching current scope.</span>
            </div>
            <div class="text-[11px] text-slate-500 leading-relaxed">
              ${currentCollectionsScope === 'process' ?
                `No collections from <strong>NIF Data -&gt; NIF Collections</strong> were identified where <code class="font-mono text-purple-900 font-semibold">Open By</code> matches <strong>${nsdEscapeHtml(targetProcessName)}</strong> via primary key <code class="font-mono text-purple-900 font-bold">CollectionVB</code> correlation. Click <em>"All Correlated Collections"</em> above to view all records in the log.` :
                `No NIF collection entries were found in this log.`}
            </div>
          </div>
        `;
        return;
      }

      let tableHtml = `
        <table class="w-full text-left font-mono text-[11px] border-collapse">
          <thead class="bg-purple-950 text-white font-medium text-[10px] uppercase tracking-wider whitespace-nowrap">
            <tr>
              <th class="p-2 border-r border-purple-900">CollectionVB</th>
              <th class="p-2 border-r border-purple-900">ViewNoteID</th>
              <th class="p-2 border-r border-purple-900">UNID</th>
              <th class="p-2 border-r border-purple-900">OBJID</th>
              <th class="p-2 border-r border-purple-900 text-center">RefCnt</th>
              <th class="p-2 border-r border-purple-900 text-center">Flags</th>
              <th class="p-2 border-r border-purple-900 text-center">Options</th>
              <th class="p-2 border-r border-purple-900 text-center">Corrupt</th>
              <th class="p-2 border-r border-purple-900 text-center">Deleted</th>
              <th class="p-2 border-r border-purple-900 text-center">Temp</th>
              <th class="p-2 border-r border-purple-900 text-center">NS</th>
              <th class="p-2 border-r border-purple-900 text-right">Entries</th>
              <th class="p-2">ViewTitle</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white font-mono text-[11px]">
      `;

      const pageKey = 'nif-collections';
      const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(items.length / NSD_TABLE_PAGE_ROWS) - 1);
      paginatedTablePages.set(pageKey, page);
      const visibleItems = items.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS);
      visibleItems.forEach(item => {
        const isTargetProc = item.isProcessAssociated;
        const corruptUpper = String(item.corrupt).toUpperCase().trim();
        const deletedUpper = String(item.deleted).toUpperCase().trim();
        const isCorrupt = corruptUpper === 'YES' || corruptUpper === '1' || corruptUpper === 'TRUE';
        const isDeleted = deletedUpper === 'YES' || deletedUpper === '1' || deletedUpper === 'TRUE';

        tableHtml += `
          <tr class="${isTargetProc ? 'bg-purple-50/70 hover:bg-purple-100/70 font-medium' : 'hover:bg-slate-50/70 transition'}">
            <td class="p-2 whitespace-nowrap border-r border-slate-200 font-bold text-purple-950">
              <span class="px-1.5 py-0.5 rounded bg-purple-100/80 text-purple-950 border border-purple-200 font-mono">${nsdEscapeHtml(item.collectionVb || item.collVbHandle || '-')}</span>
            </td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-800">${nsdEscapeHtml(item.viewNoteId || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-700" title="${nsdEscapeHtml(item.unid || '-')}">${nsdEscapeHtml(item.unid || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-700">${nsdEscapeHtml(item.objid || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center font-bold text-slate-800">${nsdEscapeHtml(item.refCnt || '1')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center text-slate-700">${nsdEscapeHtml(item.flags || '0x0000')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center text-slate-700">${nsdEscapeHtml(item.options || '00000000')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center font-bold ${isCorrupt ? 'text-rose-600 bg-rose-50' : 'text-slate-600'}">${nsdEscapeHtml(item.corrupt || 'NO')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center font-bold ${isDeleted ? 'text-amber-600 bg-amber-50' : 'text-slate-600'}">${nsdEscapeHtml(item.deleted || 'NO')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center text-slate-600">${nsdEscapeHtml(item.temp || 'NO')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center text-slate-600">${nsdEscapeHtml(item.ns || 'NO')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-right font-bold text-purple-950">${nsdEscapeHtml(item.entries !== undefined ? (!isNaN(Number(item.entries)) ? Number(item.entries).toLocaleString() : item.entries) : '0')}</td>
            <td class="p-2 font-sans font-semibold ${isTargetProc ? 'text-purple-950' : 'text-slate-800'}">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${isTargetProc ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-mono bg-purple-700 text-white font-bold" title="Open By: ${nsdEscapeHtml(item.openBy || '')}">Open By: ${nsdEscapeHtml(item.openBy || targetProcessName)}</span>` : (item.openBy && item.openBy !== '-' ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-mono bg-slate-100 text-slate-600 border border-slate-200" title="Open By: ${nsdEscapeHtml(item.openBy)}">${nsdEscapeHtml(item.openBy)}</span>` : '')}
                <span class="break-words">${nsdEscapeHtml(item.viewTitle || 'Unnamed Collection')}</span>
              </div>
              ${item.database ? `<div class="text-[9px] text-slate-500 font-mono font-normal mt-0.5"><i class="fa-solid fa-database text-[8px] text-teal-600 mr-0.5"></i>${nsdEscapeHtml(item.database)}</div>` : ''}
            </td>
          </tr>
        `;
      });

      tableHtml += `</tbody></table>`;
      tColl.innerHTML = tableHtml;
      const controls = createPagerControls(pageKey, items.length, NSD_TABLE_PAGE_ROWS, 'collections', () => renderCollectionsTable(items));
      if (controls) tColl.append(controls);
    }

    function renderCollectionUsersTable(items) {
      const tUsers = document.getElementById('table-secCollectionUsers');
      const badgeUsers = document.getElementById('badgeTableNifUsers');
      if (!tUsers) return;

      if (badgeUsers) {
        badgeUsers.innerText = `${items ? items.length : 0} users`;
      }

      const targetProcessName = currentAnalysisData?.faultProcess || 'affected process';

      if (!items || items.length === 0) {
        tUsers.innerHTML = `
          <div class="p-4 text-xs text-slate-600 bg-slate-50 space-y-1.5">
            <div class="font-bold text-purple-950 flex items-center gap-1.5">
              <i class="fa-solid fa-circle-info text-purple-600"></i>
              <span>No NIF collection users matching current scope.</span>
            </div>
            <div class="text-[11px] text-slate-500 leading-relaxed">
              ${currentCollectionsScope === 'process' ?
                `No collection users from <strong>NIF Data -&gt; NIF Collection Users</strong> match <strong>${nsdEscapeHtml(targetProcessName)}</strong> in <code class="font-mono text-purple-900 font-semibold">Open By</code>. Click <em>"All Correlated Collections"</em> above to view all records in the log.` :
                `No NIF collection user entries were found in this log.`}
            </div>
          </div>
        `;
        return;
      }

      let tableHtml = `
        <table class="w-full text-left font-mono text-[11px] border-collapse">
          <thead class="bg-purple-900 text-white font-medium text-[10px] uppercase tracking-wider whitespace-nowrap">
            <tr>
              <th class="p-2 border-r border-purple-800">CollUserVB</th>
              <th class="p-2 border-r border-purple-800">hColl</th>
              <th class="p-2 border-r border-purple-800 text-center">CollID</th>
              <th class="p-2 border-r border-purple-800 font-bold text-teal-200">CollectionVB (PK)</th>
              <th class="p-2 border-r border-purple-800 text-center">Remote</th>
              <th class="p-2 border-r border-purple-800 text-center">OFlags</th>
              <th class="p-2 border-r border-purple-800">ViewNoteID</th>
              <th class="p-2 border-r border-purple-800">Data HDB/Full</th>
              <th class="p-2 border-r border-purple-800">View HDB/Full</th>
              <th class="p-2 border-r border-purple-800 text-center">RefCnt</th>
              <th class="p-2 border-r border-purple-800">SessionID</th>
              <th class="p-2">Open By</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white font-mono text-[11px]">
      `;

      const pageKey = 'nif-collection-users';
      const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(items.length / NSD_TABLE_PAGE_ROWS) - 1);
      paginatedTablePages.set(pageKey, page);
      const visibleItems = items.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS);
      visibleItems.forEach(item => {
        const isTargetProc = item.isProcessAssociated;
        const remoteUpper = String(item.remote).toUpperCase().trim();
        const isRemote = remoteUpper === 'YES' || remoteUpper === 'TRUE' || remoteUpper === '1';

        tableHtml += `
          <tr class="${isTargetProc ? 'bg-indigo-50/70 hover:bg-indigo-100/70 font-medium' : 'hover:bg-slate-50/70 transition'}">
            <td class="p-2 whitespace-nowrap border-r border-slate-200 font-bold text-indigo-950">
              <span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 font-mono">${nsdEscapeHtml(item.collUserVb || '-')}</span>
            </td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-700">${nsdEscapeHtml(item.hColl || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center text-slate-700">${nsdEscapeHtml(item.collId || '1')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 font-bold text-purple-950">
              <span class="px-1.5 py-0.5 rounded bg-purple-100/80 text-purple-950 border border-purple-200 font-mono">${nsdEscapeHtml(item.collectionVb || '-')}</span>
            </td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center font-bold ${isRemote ? 'text-amber-600 bg-amber-50' : 'text-slate-600'}">${nsdEscapeHtml(item.remote || 'NO')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center text-slate-700">${nsdEscapeHtml(item.oFlags || '0x0000')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-800 font-semibold">${nsdEscapeHtml(item.viewNoteId || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-700 max-w-[180px] truncate" title="${nsdEscapeHtml(item.dataHdbFull || '-')}">${nsdEscapeHtml(item.dataHdbFull || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-700 max-w-[180px] truncate" title="${nsdEscapeHtml(item.viewHdbFull || '-')}">${nsdEscapeHtml(item.viewHdbFull || '-')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-center font-bold text-slate-800">${nsdEscapeHtml(item.refCnt || '1')}</td>
            <td class="p-2 whitespace-nowrap border-r border-slate-200 text-slate-700">${nsdEscapeHtml(item.sessionId || '-')}</td>
            <td class="p-2 font-sans font-semibold ${isTargetProc ? 'text-indigo-950' : 'text-slate-800'}">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${isTargetProc ? `<span class="px-1.5 py-0.2 rounded text-[9px] font-mono bg-purple-700 text-white font-bold">Affected Process</span>` : ''}
                <span class="break-all font-mono text-[11px]">${nsdEscapeHtml(item.openBy || '-')}</span>
              </div>
            </td>
          </tr>
        `;
      });

      tableHtml += `</tbody></table>`;
      tUsers.innerHTML = tableHtml;
      const controls = createPagerControls(pageKey, items.length, NSD_TABLE_PAGE_ROWS, 'users', () => renderCollectionUsersTable(items));
      if (controls) tUsers.append(controls);
    }

    function setCollectionScope(scope) {
      currentCollectionsScope = scope;
      updateCollectionsFilterButtons();
      filterCollectionsTable();
    }

    function updateCollectionsFilterButtons() {
      const btnProc = document.getElementById('btnCollFilterProcess');
      const btnAll = document.getElementById('btnCollFilterAll');
      const bCollFilter = document.getElementById('badge-secCollectionsFilter');

      if (!btnProc || !btnAll) return;

      if (currentCollectionsScope === 'process') {
        btnProc.className = 'px-2.5 py-0.5 rounded bg-purple-900 text-white font-semibold shadow-xs transition flex items-center gap-1.5';
        btnAll.className = 'px-2.5 py-0.5 rounded text-slate-600 hover:text-slate-900 transition flex items-center gap-1';
        if (bCollFilter) bCollFilter.innerText = 'Process Associated';
      } else {
        btnAll.className = 'px-2.5 py-0.5 rounded bg-purple-900 text-white font-semibold shadow-xs transition flex items-center gap-1';
        btnProc.className = 'px-2.5 py-0.5 rounded text-slate-600 hover:text-slate-900 transition flex items-center gap-1.5';
        if (bCollFilter) bCollFilter.innerText = 'All Correlated Records';
      }
    }

    function filterCollectionsTable() {
      paginatedTablePages.set('nif-collections', 0);
      paginatedTablePages.set('nif-collection-users', 0);
      const q = (document.getElementById('filterCollectionsInput')?.value || '').toLowerCase().trim();

      let datasetColl = globalCollectionsList;
      let datasetUsers = globalCollectionUsersList;

      if (currentCollectionsScope === 'process') {
        datasetColl = datasetColl.filter(it => it.isProcessAssociated);
        datasetUsers = datasetUsers.filter(it => it.isProcessAssociated);
      }

      if (!q) {
        renderCollectionsTable(datasetColl);
        renderCollectionUsersTable(datasetUsers);
        return;
      }

      const filteredColl = datasetColl.filter(item =>
        (item.viewTitle && item.viewTitle.toLowerCase().includes(q)) ||
        (item.openBy && item.openBy.toLowerCase().includes(q)) ||
        (item.viewNoteId && item.viewNoteId.toLowerCase().includes(q)) ||
        (item.unid && item.unid.toLowerCase().includes(q)) ||
        (item.objid && item.objid.toLowerCase().includes(q)) ||
        (item.flags && item.flags.toLowerCase().includes(q)) ||
        (item.options && item.options.toLowerCase().includes(q)) ||
        (item.database && item.database.toLowerCase().includes(q)) ||
        (item.collectionVb && item.collectionVb.toLowerCase().includes(q)) ||
        (item.collVbHandle && item.collVbHandle.toLowerCase().includes(q)) ||
        (item.entries && String(item.entries).toLowerCase().includes(q))
      );

      const filteredUsers = datasetUsers.filter(item =>
        (item.collUserVb && item.collUserVb.toLowerCase().includes(q)) ||
        (item.hColl && item.hColl.toLowerCase().includes(q)) ||
        (item.collId && item.collId.toLowerCase().includes(q)) ||
        (item.collectionVb && item.collectionVb.toLowerCase().includes(q)) ||
        (item.remote && item.remote.toLowerCase().includes(q)) ||
        (item.oFlags && item.oFlags.toLowerCase().includes(q)) ||
        (item.viewNoteId && item.viewNoteId.toLowerCase().includes(q)) ||
        (item.dataHdbFull && item.dataHdbFull.toLowerCase().includes(q)) ||
        (item.viewHdbFull && item.viewHdbFull.toLowerCase().includes(q)) ||
        (item.sessionId && item.sessionId.toLowerCase().includes(q)) ||
        (item.openBy && item.openBy.toLowerCase().includes(q))
      );

      renderCollectionsTable(filteredColl);
      renderCollectionUsersTable(filteredUsers);
    }

    function renderTop10ProcessTable(data) {
      const cTop10 = document.getElementById('content-secTop10Memory');
      const tTop10 = document.getElementById('table-secTop10Memory');
      const bTop10 = document.getElementById('badge-secTop10Memory');
      if (!cTop10 || !tTop10 || !bTop10) return;

      if (data.top10Sections && data.top10Sections.length > 0) {
        const totalEntries = data.top10Sections.reduce((acc, s) => acc + s.rows.length, 0);
        bTop10.innerText = `${data.top10Sections.length} table${data.top10Sections.length === 1 ? '' : 's'} (${totalEntries} blocks)`;
        cTop10.textContent = data.top10Raw;

        let html = '';
        data.top10Sections.forEach(sec => {
          html += `
            <div class="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-xs">
              <div class="bg-purple-950 text-white px-3 py-2 flex items-center justify-between flex-wrap gap-2">
                <div class="flex items-center gap-2">
                  <span class="w-2 h-2 rounded-full bg-teal-400"></span>
                  <strong class="font-bold text-xs uppercase tracking-wider">${nsdEscapeHtml(sec.categoryName)}</strong>
                </div>
                <span class="text-[10px] font-mono bg-purple-900/80 px-2 py-0.5 rounded text-purple-200">
                  Target: ${nsdEscapeHtml(sec.processName || data.faultProcess)} [PID: ${nsdEscapeHtml(sec.pid || data.processPid)}]
                </span>
              </div>
              <div class="overflow-x-auto">
                <table class="w-full text-left font-mono text-xs border-collapse">
                  <thead class="bg-slate-100 text-purple-950 font-semibold text-[11px] border-b border-slate-200">
                    <tr>
                      <th class="p-2 w-28">Type</th>
                      ${sec.isCountFirst ? `
                        <th class="p-2 text-right w-24">Count</th>
                        <th class="p-2 text-right w-36">Total Size</th>
                      ` : `
                        <th class="p-2 text-right w-36">Total Size</th>
                        <th class="p-2 text-right w-24">Count</th>
                      `}
                      <th class="p-2 pl-4">Typename</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100 bg-white">
          `;

          if (sec.rows && sec.rows.length > 0) {
            sec.rows.forEach(r => {
              const displaySize = (r.totalSize && r.totalSize !== '-' && !isNaN(Number(r.totalSize))) ?
                `${Number(r.totalSize).toLocaleString()} bytes` :
                (r.totalSize || '-');
              const displayCount = (r.count && r.count !== '-' && !isNaN(Number(r.count))) ?
                Number(r.count).toLocaleString() :
                (r.count || '-');

              html += `
                <tr class="hover:bg-purple-50/40 transition">
                  <td class="p-2 font-bold text-indigo-950">
                    <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">${nsdEscapeHtml(r.type)}</span>
                  </td>
                  ${sec.isCountFirst ? `
                    <td class="p-2 text-right font-medium text-slate-700">${nsdEscapeHtml(displayCount)}</td>
                    <td class="p-2 text-right font-medium text-slate-800">${nsdEscapeHtml(displaySize)}</td>
                  ` : `
                    <td class="p-2 text-right font-medium text-slate-800">${nsdEscapeHtml(displaySize)}</td>
                    <td class="p-2 text-right font-medium text-slate-700">${nsdEscapeHtml(displayCount)}</td>
                  `}
                  <td class="p-2 pl-4"><span class="font-semibold text-purple-950">${nsdEscapeHtml(r.typename)}</span></td>
                </tr>
              `;
            });
          } else {
            html += `<tr><td colspan="4" class="p-3 text-center text-slate-500 font-sans text-xs">No entries recorded in this category.</td></tr>`;
          }

          html += `</tbody></table></div></div>`;
        });

        tTop10.innerHTML = html;
      } else {
        bTop10.innerText = '0 items';
        tTop10.innerHTML = `<div class="p-4 text-xs font-sans text-slate-500 bg-slate-50 rounded-lg border border-slate-200">No Top 10 Memory Block Usage sections recorded for process <strong>${nsdEscapeHtml(data.faultProcess || 'N/A')}</strong>.</div>`;
        cTop10.textContent = `No Top 10 Memory Block Usage sections recorded for process ${data.faultProcess || 'N/A'}.`;
      }
    }

    function renderClientServerTab(cs) {
      if (!cs) return;

      if (cs.notesIni) {
        globalNotesIniItems = cs.notesIni.items || [];
        globalNotesIniHasSection = Boolean(cs.notesIni.hasSection);
        globalNotesIniPath = cs.notesIni.iniPath || '';
        const bNotes = document.getElementById('badge-secCsNotesIni');
        const cNotes = document.getElementById('content-secCsNotesIni');
        const pathBadge = document.getElementById('notesIniPathBadge');

        if (pathBadge) {
          if (globalNotesIniPath) {
            pathBadge.innerText = `Path: ${globalNotesIniPath}`;
            pathBadge.classList.remove('hidden');
          } else {
            pathBadge.innerText = '';
            pathBadge.classList.add('hidden');
          }
        }

        if (!globalNotesIniHasSection) {
          if (bNotes) {
            bNotes.innerText = 'None';
            bNotes.className = 'text-[10px] px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 font-mono font-semibold';
          }
          if (cNotes) cNotes.textContent = 'None (No Notes.ini section found in log)';
          renderNotesIniTable([], false, '');
        } else {
          if (bNotes) {
            bNotes.innerText = `${globalNotesIniItems.length} parameters`;
            bNotes.className = 'text-[10px] px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 font-mono';
          }
          if (cNotes) cNotes.textContent = cs.notesIni.rawText || 'None';
          renderNotesIniTable(globalNotesIniItems, true, globalNotesIniPath);
        }
      }

      const lastLogPre = document.getElementById('content-secCsLastLog');
      const lastLogBadge = document.getElementById('badge-secCsLastLog');
      if (lastLogPre && lastLogBadge) {
        const text = cs.lastLog || '';
        const lines = text ? text.split(/\r?\n/).length : 0;
        lastLogBadge.innerText = `${lines} lines`;
        lastLogPre.textContent = text || 'No console log entries found.';
      }

      renderDirectoryListingSection(cs.directoryListings || []);

      if (cs.memory) {
        globalMemoryItems = cs.memory.items || [];
        document.getElementById('badge-secCsMemory').innerText =
          `${globalMemoryItems.length} ${cs.isIbmi ? 'groups' : 'metrics'}`;
        document.getElementById('content-secCsMemory').textContent =
          cs.memory.rawText || (cs.isIbmi ? 'No PTF groups found.' : 'No memory usage summary found.');
        renderMemoryTable(globalMemoryItems);
      }

      const memoryTitle = document.querySelector('#wrapperCsMemory button .underline');
      const memoryDescription = document.querySelector('#secCsMemory > div:first-child > div:first-child > span');
      if (memoryTitle) memoryTitle.textContent = cs.isIbmi ? 'PTF Groups' : 'Memory';
      if (memoryDescription) {
        memoryDescription.textContent = cs.isIbmi ? 'PTF groups listed on this IBM i system:' : 'Memory Usage & Allocation metrics:';
      }

      document.getElementById('content-secCsLocalDisks').textContent = cs.localDisks || 'No Disk Information';
      const systemInfoContent = document.getElementById('content-secCsSystemInfo');
      if (cs.systemInfoTable) {
        systemInfoContent.replaceChildren();
        if (cs.systemInfoTable.length) {
          const table = document.createElement('table');
          table.className = 'w-full text-left text-xs font-mono border border-slate-200';
          const head = document.createElement('thead');
          head.className = 'bg-slate-100';
          const headerRow = document.createElement('tr');
          ['Item', 'Details'].forEach(label => {
            const cell = document.createElement('th');
            cell.className = 'p-2 whitespace-nowrap';
            cell.textContent = label;
            headerRow.append(cell);
          });
          head.append(headerRow);
          const body = document.createElement('tbody');
          cs.systemInfoTable.forEach(item => {
            const row = document.createElement('tr');
            row.className = 'border-t border-slate-200';
            [item.item, item.details].forEach(value => {
              const cell = document.createElement('td');
              cell.className = 'p-2 align-top whitespace-pre-wrap break-words';
              cell.textContent = value;
              row.append(cell);
            });
            body.append(row);
          });
          table.append(head, body);
          systemInfoContent.append(table);
        } else {
          systemInfoContent.textContent = 'No relevant system information found.';
        }
      } else {
        systemInfoContent.textContent = cs.systemInfo || 'No System Information';
      }
      document.getElementById('content-secCsUserEnvironment').textContent = cs.userEnvironment || 'No User Environment';
      const userInformationTitle = document.querySelector('#wrapperCsUserEnvironment button .underline');
      if (userInformationTitle) userInformationTitle.textContent = cs.isIbmi ? 'User Information' : 'User Environment';
      const processListDescription = document.querySelector('#secCsProcessList > div:first-child > div:first-child > span');
      if (processListDescription) {
        processListDescription.textContent = cs.isIbmi ?
          'Extracted from OS Process Table -> Current process:' :
          'Extracted from System Data -> Processes:';
      }
      const processListTitle = document.querySelector('#wrapperCsProcessList button .underline');
      if (processListTitle) processListTitle.textContent = cs.isIbmi ? 'Current Process' : 'Process List';
      const activeUsersDescription = document.querySelector('#secCsActiveUsers > div:first-child > span');
      if (activeUsersDescription) {
        activeUsersDescription.textContent = cs.isIbmi ?
          'Unique users found in the current process listing:' :
          'Active user UID mapping used to identify process owners:';
      }

      renderProcessListSection(cs.processList);
      renderActiveUsersSection(cs.activeUsers);
      renderShutdownHangProcessesSection(cs.shutdownHangProcesses);
      if (cs.isIbmi) {
        const joblog = document.getElementById('content-secCsJoblog');
        const joblogBadge = document.getElementById('badge-secCsJoblog');
        if (joblog) {
          joblog.textContent = cs.joblog || 'No current job log section found.';
          if (joblogBadge) joblogBadge.textContent = `${cs.joblog ? cs.joblog.split(/\r?\n/).length : 0} lines`;
        }
      }

      if (cs.serverInfos) {
        globalServerInfoItems = cs.serverInfos.items || [];
        document.getElementById('badge-secCsServerInfos').innerText = `${globalServerInfoItems.length} parameters`;
        document.getElementById('content-secCsServerInfos').textContent = cs.serverInfos.rawText || 'No server info found.';
        renderServerInfoTable(globalServerInfoItems);
      }

      if (cs.serverStats) {
        globalServerStatsData = cs.serverStats;
        currentSelectedStatsCategory = 'ALL';
        document.getElementById('badge-secCsServerStats').innerText = `${cs.serverStats.totalCount} stats`;
        document.getElementById('content-secCsServerStats').textContent = cs.serverStats.rawText || 'No server statistics found.';
        renderServerStatsCategories();
      }

      if (cs.sharedHandleTables) {
        globalSharedHandleTableItems = cs.sharedHandleTables.items || [];
        document.getElementById('badge-secCsSharedHandleTables').innerText = `${globalSharedHandleTableItems.length} parameters`;
        document.getElementById('content-secCsSharedHandleTables').textContent = cs.sharedHandleTables.rawText || 'No Shared Handle Tables info found.';
        renderSharedHandleTable(globalSharedHandleTableItems);
      }

      if (cs.sharedMemoryStats) {
        globalSharedMemoryStatsRows = cs.sharedMemoryStats.rows || [];
        globalSharedMemoryStatsItems = cs.sharedMemoryStats.items || [];
        const poolCount = globalSharedMemoryStatsRows.length;
        document.getElementById('badge-secCsSharedMemoryStats').innerText = `${poolCount > 0 ? poolCount : globalSharedMemoryStatsItems.length} ${poolCount > 0 ? 'pools' : 'parameters'}`;
        document.getElementById('content-secCsSharedMemoryStats').textContent = cs.sharedMemoryStats.rawText || 'No shared memory statistics found.';
        renderSharedMemoryStatsTable(globalSharedMemoryStatsRows, globalSharedMemoryStatsItems);
      }

      if (cs.top10Shared) {
        globalTop10SharedData = cs.top10Shared;
        renderTop10SharedTable(cs.top10Shared);
      }
    }

    function renderNotesIniTable(items, hasSection = true, iniPath = '') {
      const tableDiv = document.getElementById('table-secCsNotesIni');
      if (!tableDiv) return;

      if (!hasSection) {
        tableDiv.innerHTML = `
          <div class="p-4 text-xs font-sans text-slate-500 bg-slate-50 rounded-lg border border-slate-200 flex items-center gap-2.5">
            <i class="fa-solid fa-circle-xmark text-slate-400 text-base"></i>
            <div>
              <span class="font-bold text-slate-700">None</span>
              <span class="text-slate-500 ml-1.5">- No Notes.ini section found in this NSD log (checked System Data -&gt; Environment and Notes.ini configuration blocks).</span>
            </div>
          </div>
        `;
        return;
      }

      if (!items || items.length === 0) {
        tableDiv.innerHTML = `
          <div class="p-4 text-xs font-sans text-slate-500 bg-slate-50 rounded-lg border border-slate-200 flex items-center gap-2.5">
            <i class="fa-solid fa-circle-info text-amber-500 text-base"></i>
            <div>
              <span class="font-bold text-slate-700">None</span>
              <span class="text-slate-500 ml-1.5">- Notes.ini section was identified${iniPath ? ` (${nsdEscapeHtml(iniPath)})` : ''} but contains 0 configuration parameters.</span>
            </div>
          </div>
        `;
        return;
      }

      let html = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-2.5 w-1/3">Parameter</th>
              <th class="p-2.5 w-2/3">Value(s)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;

      items.forEach(item => {
        const isDebug = /debug/i.test(item.parameter);
        html += `
          <tr class="hover:bg-teal-50/40 transition">
            <td class="p-2.5 font-mono text-[11px] ${isDebug ? 'text-rose-700 font-bold' : 'text-teal-950 font-semibold'} align-top">
              ${nsdEscapeHtml(item.parameter)}
            </td>
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text align-top">
              ${nsdEscapeHtml(item.value || '-')}
            </td>
          </tr>
        `;
      });

      html += `</tbody></table>`;
      tableDiv.innerHTML = html;
    }

    function filterNotesIniTable() {
      const q = (document.getElementById('filterNotesIniInput')?.value || '').toLowerCase().trim();
      if (!globalNotesIniHasSection) {
        renderNotesIniTable([], false, '');
        return;
      }
      if (!q) {
        renderNotesIniTable(globalNotesIniItems, true, globalNotesIniPath);
        return;
      }
      renderNotesIniTable(globalNotesIniItems.filter(i => i.parameter.toLowerCase().includes(q) || i.value.toLowerCase().includes(q)), true, globalNotesIniPath);
    }

    function setNotesIniViewMode(mode) {
      toggleViewPair('table-secCsNotesIni', 'content-secCsNotesIni', 'btnNotesIniTable', 'btnNotesIniRaw', mode === 'table');
    }

    function renderMemoryTable(items) {
      const tableDiv = document.getElementById('table-secCsMemory');
      if (!tableDiv) return;

      if (!items || items.length === 0) {
        tableDiv.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No memory usage metrics recorded.</div>`;
        return;
      }

      let html = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-2.5 w-1/3">Parameter</th>
              <th class="p-2.5 w-2/3">Value(s)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;

      items.forEach(item => {
        html += `
          <tr class="hover:bg-teal-50/40 transition">
            <td class="p-2.5 font-sans text-xs font-semibold text-slate-700 align-top">${nsdEscapeHtml(item.parameter)}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text align-top">${nsdEscapeHtml(item.value || '-')}</td>
          </tr>
        `;
      });

      html += `</tbody></table>`;
      tableDiv.innerHTML = html;
    }

    function filterMemoryTable() {
      const q = (document.getElementById('filterMemoryInput')?.value || '').toLowerCase().trim();
      if (!q) {
        renderMemoryTable(globalMemoryItems);
        return;
      }
      renderMemoryTable(globalMemoryItems.filter(i => i.parameter.toLowerCase().includes(q) || i.value.toLowerCase().includes(q)));
    }

    function setMemoryViewMode(mode) {
      toggleViewPair('table-secCsMemory', 'content-secCsMemory', 'btnMemoryTable', 'btnMemoryRaw', mode === 'table');
    }

    function renderDirectoryListingSection(listings) {
      globalDirectoryListings = listings;
      const directorySelect = document.getElementById('nsdDirectoryListingSelect');
      const directoryOptions = Array.from(new Map(listings.map(listing =>
        [listing.directory.toLowerCase(), listing.directory])).values());
      if (directorySelect) {
        directorySelect.replaceChildren();
        const allOption = document.createElement('option');
        allOption.value = '';
        allOption.textContent = `All directories (${directoryOptions.length})`;
        directorySelect.append(allOption);
        directoryOptions.forEach(directory => {
          const option = document.createElement('option');
          option.value = directory;
          option.textContent = directory;
          directorySelect.append(option);
        });
        directorySelect.disabled = directoryOptions.length === 0;
        directorySelect.value = '';
      }

      const badge = document.getElementById('badge-secCsDirectoryListing');
      if (badge) {
        const count = listings.reduce((total, listing) => total + listing.entries.length, 0);
        badge.textContent = `${directoryOptions.length} directories · ${count} entries`;
      }
      const search = document.getElementById('filterDirectoryListingInput');
      if (search) search.value = '';
      setDirectoryListingViewMode('table');
      filterDirectoryListingTable();
    }

    function filterDirectoryListingTable() {
      paginatedTablePages.set('directory-listing', 0);
      const directorySelect = document.getElementById('nsdDirectoryListingSelect');
      const selectedDirectory = directorySelect?.value || '';
      const query = (document.getElementById('filterDirectoryListingInput')?.value || '').trim().toLowerCase();
      const selectedListings = globalDirectoryListings.filter(listing =>
        !selectedDirectory || listing.directory.toLowerCase() === selectedDirectory.toLowerCase());
      const rows = selectedListings.flatMap(listing => listing.entries).filter(row =>
        !query || [row.directory, row.name, row.type, row.size, row.created, row.modified, row.details]
          .some(value => String(value || '').toLowerCase().includes(query)));
      const tableContainer = document.getElementById('table-secCsDirectoryListing');
      if (!tableContainer) return;
      tableContainer.replaceChildren();
      if (rows.length === 0) {
        const emptyMessage = document.createElement('p');
        emptyMessage.className = 'p-3 text-xs text-slate-500';
        emptyMessage.textContent = globalDirectoryListings.length ?
          'No directory entries match this search.' : 'No directory listing data found in this NSD.';
        tableContainer.append(emptyMessage);
        return;
      }

      const table = document.createElement('table');
      table.className = 'w-full text-left font-mono text-[11px] border-collapse';
      const head = document.createElement('thead');
      head.className = 'sticky top-0 bg-teal-950 text-white';
      const headerRow = document.createElement('tr');
      ['Directory', 'Entry', 'Type', 'Size', 'Created', 'Modified', 'Raw details'].forEach(label => {
        const cell = document.createElement('th');
        cell.className = 'p-2 whitespace-nowrap';
        cell.textContent = label;
        headerRow.append(cell);
      });
      head.append(headerRow);
      const body = document.createElement('tbody');
      body.className = 'divide-y divide-slate-100 bg-white';
      table.append(head, body);

      const pageKey = 'directory-listing';
      const controlsId = 'directory-listing-pagination';
      const renderPage = page => {
        const start = page * NSD_TABLE_PAGE_ROWS;
        const pageRows = rows.slice(start, start + NSD_TABLE_PAGE_ROWS);
        body.replaceChildren(...pageRows.map(item => {
          const row = document.createElement('tr');
          row.className = 'hover:bg-teal-50/40';
          [item.directory, item.name, item.type, item.size, item.created, item.modified, item.details].forEach(value => {
            const cell = document.createElement('td');
            cell.className = 'p-2 align-top whitespace-pre-wrap break-words';
            cell.textContent = value || '';
            row.append(cell);
          });
          return row;
        }));
        document.getElementById(controlsId)?.remove();
        const controls = createPagerControls(pageKey, rows.length, NSD_TABLE_PAGE_ROWS, 'entries', renderPage);
        if (controls) {
          controls.id = controlsId;
          tableContainer.append(controls);
        }
      };
      tableContainer.append(table);
      renderPage(Math.min(paginatedTablePages.get(pageKey) || 0,
        Math.max(0, Math.ceil(rows.length / NSD_TABLE_PAGE_ROWS) - 1)));
    }

    function setDirectoryListingViewMode(mode) {
      toggleViewPair(
        'table-secCsDirectoryListing',
        'content-secCsDirectoryListing',
        'btnDirectoryListingTable',
        'btnDirectoryListingRaw',
        mode === 'table'
      );
      if (mode === 'raw') {
        const selectedDirectory = document.getElementById('nsdDirectoryListingSelect')?.value || '';
        const selectedListings = globalDirectoryListings.filter(listing =>
          !selectedDirectory || listing.directory.toLowerCase() === selectedDirectory.toLowerCase());
        const rawText = selectedListings.map(listing =>
          `Directory: ${listing.directory}\n${listing.rawText}`).join('\n\n');
        const rawOutput = document.getElementById('content-secCsDirectoryListing');
        if (rawOutput) rawOutput.value = rawText || 'No directory listing data found in this NSD.';
      }
    }

    function renderProcessListSection(pList) {
      const procBadge = document.getElementById('badge-secCsProcessList');
      const procRaw = document.getElementById('content-secCsProcessList');

      globalProcessListRows = (pList && pList.rows) ? pList.rows : [];
      globalProcessListRawText = (pList && pList.rawText) ? pList.rawText : '';

      if (procBadge) {
        procBadge.innerText = `${globalProcessListRows.length} tasks`;
      }
      if (procRaw) {
        procRaw.textContent = globalProcessListRawText || 'No processes found in System Data -> Processes.';
      }

      filterProcessListTable();
    }

    function filterProcessListTable() {
      const q = (document.getElementById('filterProcessListInput')?.value || '').toLowerCase().trim();
      if (!q) {
        renderProcessListRows(globalProcessListRows);
        return;
      }
      const filtered = globalProcessListRows.filter(r =>
        (r.pid && String(r.pid).toLowerCase().includes(q)) ||
        (r.ppid && String(r.ppid).toLowerCase().includes(q)) ||
        (r.uid && String(r.uid).toLowerCase().includes(q)) ||
        (r.command && String(r.command).toLowerCase().includes(q)) ||
        (r.stime && String(r.stime).toLowerCase().includes(q)) ||
        (r.raw && String(r.raw).toLowerCase().includes(q))
      );
      renderProcessListRows(filtered);
    }

    function renderProcessListRows(rows) {
      const procTable = document.getElementById('table-secCsProcessList');
      const procBadge = document.getElementById('badge-secCsProcessList');
      if (!procTable) return;

      if (procBadge && globalProcessListRows.length > 0) {
        procBadge.innerText = rows.length === globalProcessListRows.length ?
          `${rows.length} tasks` :
          `${rows.length} / ${globalProcessListRows.length} tasks`;
      }

      if (!rows || rows.length === 0) {
        procTable.innerHTML = `<div class="p-4 text-xs font-sans text-slate-500 bg-slate-50 rounded-lg border border-slate-200">No processes matching the current filter.</div>`;
        return;
      }

      const targetProc = currentAnalysisData?.faultProcess ? currentAnalysisData.faultProcess.toLowerCase().replace(/\.exe$/i, '').trim() : '';
      const targetPid = currentAnalysisData?.processPid ? String(currentAnalysisData.processPid).trim().toLowerCase() : '';
      const pageKey = 'cs-process-list';
      const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(rows.length / NSD_TABLE_PAGE_ROWS) - 1);
      paginatedTablePages.set(pageKey, page);
      const visibleRows = rows.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS);

      let tableHtml = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-2.5 text-center w-16">INFO</th>
              <th class="p-2.5 whitespace-nowrap">PID</th>
              <th class="p-2.5 whitespace-nowrap">PPID</th>
              <th class="p-2.5 whitespace-nowrap">UID</th>
              <th class="p-2.5 whitespace-nowrap">Active User</th>
              <th class="p-2.5 w-36 whitespace-nowrap">STIME</th>
              <th class="p-2.5 min-w-[260px]">COMMAND</th>
              <th class="p-2.5 text-center whitespace-nowrap">Status</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;

      visibleRows.forEach(r => {
        const isPidMatch = targetPid && r.pid && pidsMatch(targetPid, r.pid);
        const isProcMatch = targetProc && r.command && r.command.toLowerCase().includes(targetProc);
        const isTarget = r.info === '->' || isPidMatch || (isProcMatch && r.info !== '*');

        tableHtml += `
          <tr class="${isTarget ? 'bg-rose-50/70 font-medium border-l-4 border-rose-500' : 'hover:bg-teal-50/30 transition'}">
            <td class="p-2.5 text-center">
              ${r.info === '->' ? '<span class="px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-rose-500 text-white shadow-xs">-&gt;</span>' : 
                (r.info === '*' ? '<span class="px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-teal-100 text-teal-800 border border-teal-300">*</span>' : 
                (r.info ? `<span class="text-slate-600 font-mono text-[10px] px-1 bg-slate-100 rounded">${nsdEscapeHtml(r.info)}</span>` : `<span class="text-slate-300 font-mono text-[10px]">-</span>`))}
            </td>
            <td class="p-2.5 font-mono text-[11px] font-bold ${isTarget ? 'text-rose-900' : 'text-slate-800'}">${nsdEscapeHtml(r.pid || '-')}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-600">${nsdEscapeHtml(r.ppid || '-')}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-700">${nsdEscapeHtml(r.uid || '-')}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-700">${nsdEscapeHtml(r.activeUser || 'Unmatched')}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-700 whitespace-nowrap">${nsdEscapeHtml(r.stime || '-')}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text font-medium">${nsdEscapeHtml(r.command || r.raw || '-')}</td>
            <td class="p-2.5 text-center whitespace-nowrap">
              ${isTarget ? '<span class="px-2 py-0.5 rounded text-[10px] bg-rose-500 text-white font-bold">Affected</span>' : '<span class="text-slate-400 text-[10px]">Active</span>'}
            </td>
          </tr>
        `;
      });

      tableHtml += `</tbody></table>`;
      procTable.innerHTML = tableHtml;
      const controls = createPagerControls(pageKey, rows.length, NSD_TABLE_PAGE_ROWS, 'processes', () => renderProcessListRows(rows));
      if (controls) procTable.append(controls);
    }

    function setProcessListViewMode(mode) {
      toggleViewPair('table-secCsProcessList', 'content-secCsProcessList', 'btnProcListTable', 'btnProcListRaw', mode === 'table');
    }

    function renderActiveUsersSection(data) {
      globalActiveUserRows = data?.rows || [];
      globalActiveUsersRawText = data?.rawText || '';

      const badge = document.getElementById('badge-secCsActiveUsers');
      const raw = document.getElementById('content-secCsActiveUsers');
      const table = document.getElementById('table-secCsActiveUsers');
      if (badge) badge.innerText = `${globalActiveUserRows.length} users`;
      if (raw) raw.textContent = globalActiveUsersRawText || 'No active users found in System Data -> Active Users.';
      if (!table) return;

      if (globalActiveUserRows.length === 0) {
        table.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No active users were found.</div>`;
        return;
      }

      let html = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-2.5 w-24">UID</th>
              <th class="p-2.5">Name</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;
      globalActiveUserRows.forEach(user => {
        html += `
          <tr class="hover:bg-teal-50/40 transition">
            <td class="p-2.5 font-mono text-[11px] font-semibold text-slate-800">${nsdEscapeHtml(user.uid)}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all">${nsdEscapeHtml(user.name)}</td>
          </tr>
        `;
      });
      table.innerHTML = `${html}</tbody></table>`;
    }

    function setActiveUsersViewMode(mode) {
      toggleViewPair('table-secCsActiveUsers', 'content-secCsActiveUsers', 'btnActiveUsersTable', 'btnActiveUsersRaw', mode === 'table');
    }

    function renderShutdownHangProcessesSection(data) {
      globalShutdownHangProcessRows = data?.rows || [];
      globalShutdownHangProcessRawText = data?.rawText || '';

      const badge = document.getElementById('badge-secCsShutdownHangProcesses');
      const raw = document.getElementById('content-secCsShutdownHangProcesses');
      const table = document.getElementById('table-secCsShutdownHangProcesses');
      if (badge) badge.innerText = `${globalShutdownHangProcessRows.length} processes`;
      if (raw) raw.textContent = globalShutdownHangProcessRawText || 'No pid.nbf data found in System Data -> Environment.';
      if (!table) return;

      if (globalShutdownHangProcessRows.length === 0) {
        table.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No processes with a value of 1 were found in pid.nbf.</div>`;
        return;
      }

      const rows = globalShutdownHangProcessRows;
      let html = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-2.5">Process / Entry</th>
              <th class="p-2.5 text-center w-24">Value</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;

      rows.forEach(row => {
        html += `
          <tr class="hover:bg-teal-50/40 transition">
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text">${nsdEscapeHtml(row.process)}</td>
            <td class="p-2.5 text-center font-mono text-[11px] font-bold text-teal-800">${nsdEscapeHtml(row.value)}</td>
          </tr>
        `;
      });

      html += `</tbody></table>`;
      table.innerHTML = html;
    }

    function setShutdownHangProcessesViewMode(mode) {
      toggleViewPair(
        'table-secCsShutdownHangProcesses',
        'content-secCsShutdownHangProcesses',
        'btnShutdownHangProcessesTable',
        'btnShutdownHangProcessesRaw',
        mode === 'table'
      );
    }

    function renderServerInfoTable(items) {
      const tableDiv = document.getElementById('table-secCsServerInfos');
      if (!tableDiv) return;

      if (!items || items.length === 0) {
        tableDiv.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No server info parameters found.</div>`;
        return;
      }

      let html = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr>
              <th class="p-2.5 w-1/3">Parameter</th>
              <th class="p-2.5 w-2/3">Value(s)</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;

      items.forEach(item => {
        html += `
          <tr class="hover:bg-teal-50/40 transition">
            <td class="p-2.5 font-sans text-xs font-semibold text-slate-700 align-top">${nsdEscapeHtml(item.parameter)}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text align-top">${nsdEscapeHtml(item.value || '-')}</td>
          </tr>
        `;
      });

      html += `</tbody></table>`;
      tableDiv.innerHTML = html;
    }

    function filterServerInfoTable() {
      const q = (document.getElementById('filterServerInfoInput')?.value || '').toLowerCase().trim();
      if (!q) {
        renderServerInfoTable(globalServerInfoItems);
        return;
      }
      renderServerInfoTable(globalServerInfoItems.filter(i => i.parameter.toLowerCase().includes(q) || i.value.toLowerCase().includes(q)));
    }

    function setServerInfoViewMode(mode) {
      toggleViewPair('table-secCsServerInfos', 'content-secCsServerInfos', 'btnServerInfoTable', 'btnServerInfoRaw', mode === 'table');
    }

    const STATS_ICONS = {
      Adminp: 'fa-solid fa-user-gear',
      Agent: 'fa-solid fa-robot',
      Calendar: 'fa-solid fa-calendar-days',
      Disk: 'fa-solid fa-hard-drive',
      Mail: 'fa-solid fa-envelope',
      Platform: 'fa-solid fa-microchip',
      Router: 'fa-solid fa-route',
      Server: 'fa-solid fa-server',
      Database: 'fa-solid fa-database',
      General: 'fa-solid fa-sliders'
    };

    function renderServerStatsCategories() {
      const pillsContainer = document.getElementById('statsCategoryPills');
      const container = document.getElementById('table-secCsServerStats');
      if (!pillsContainer || !container) return;

      const categories = globalServerStatsData.categories || {};
      const catNames = Object.keys(categories).sort();
      const q = (document.getElementById('filterServerStatsInput')?.value || '').toLowerCase().trim();

      if (catNames.length === 0) {
        pillsContainer.innerHTML = '';
        container.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No server statistics recorded.</div>`;
        return;
      }

      let pillsHtml = `
        <button type="button" onclick="selectStatsCategory('ALL')" class="px-2.5 py-1 rounded-md text-[11px] font-medium transition flex items-center gap-1.5 ${currentSelectedStatsCategory === 'ALL' ? 'bg-teal-700 text-white font-bold' : 'bg-slate-100 text-slate-700'}">
          <span>All</span>
          <span class="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-200 text-slate-600">${globalServerStatsData.totalCount}</span>
        </button>
      `;

      catNames.forEach(cat => {
        const count = categories[cat].length;
        const icon = STATS_ICONS[cat] || 'fa-solid fa-folder-tree';
        const isActive = currentSelectedStatsCategory === cat;
        pillsHtml += `
          <button type="button" onclick="selectStatsCategory('${nsdEscapeHtml(cat)}')" class="px-2.5 py-1 rounded-md text-[11px] font-medium transition flex items-center gap-1.5 ${isActive ? 'bg-teal-700 text-white font-bold' : 'bg-slate-100 text-slate-700'}">
            <i class="${icon} text-[10px]"></i>
            <span>${nsdEscapeHtml(cat)}</span>
            <span class="px-1.5 py-0.2 rounded-full text-[10px] bg-slate-200 text-slate-600">${count}</span>
          </button>
        `;
      });
      pillsContainer.innerHTML = pillsHtml;

      const activeCategories = currentSelectedStatsCategory === 'ALL' ? catNames : catNames.filter(c => c === currentSelectedStatsCategory);
      let sectionsHtml = '';

      activeCategories.forEach(cat => {
        let items = categories[cat];
        if (q) items = items.filter(it => it.fullMetric.toLowerCase().includes(q) || it.value.toLowerCase().includes(q));
        if (items.length === 0) return;

        sectionsHtml += `
          <div class="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-xs">
            <div class="bg-teal-950 text-white px-3 py-2 flex items-center justify-between">
              <span class="font-bold text-xs uppercase tracking-wider">${nsdEscapeHtml(cat)} Statistics</span>
              <span class="text-[10px] font-mono bg-teal-900/80 px-2 py-0.5 rounded text-teal-200 font-semibold">${items.length} metrics</span>
            </div>
            <table class="w-full text-left font-sans text-xs border-collapse">
              <thead class="bg-slate-100 text-teal-950 font-semibold text-[11px] border-b border-slate-200">
                <tr><th class="p-2 w-1/2">Metric Name</th><th class="p-2 w-1/2">Value</th></tr>
              </thead>
              <tbody class="divide-y divide-slate-100 bg-white">
        `;

        items.forEach(it => {
          sectionsHtml += `
            <tr class="hover:bg-teal-50/30 transition">
              <td class="p-2 font-mono text-[11px] text-slate-800 break-all select-text align-top">${nsdEscapeHtml(it.subMetric)}</td>
              <td class="p-2 font-mono text-[11px] text-slate-800 break-all select-text align-top">${nsdEscapeHtml(it.value || '-')}</td>
            </tr>
          `;
        });

        sectionsHtml += `</tbody></table></div>`;
      });

      container.innerHTML = sectionsHtml || `<div class="p-4 text-xs font-sans text-slate-500 bg-slate-50 rounded-lg border border-slate-200 text-center">No statistics matching "${nsdEscapeHtml(q)}".</div>`;
    }

    function selectStatsCategory(cat) {
      currentSelectedStatsCategory = cat;
      renderServerStatsCategories();
    }

    function filterServerStatsTable() {
      renderServerStatsCategories();
    }

    function setServerStatsViewMode(mode) {
      const catDiv = document.getElementById('table-secCsServerStats');
      const pillsDiv = document.getElementById('statsCategoryPills');
      const rawDiv = document.getElementById('content-secCsServerStats');
      const btnCat = document.getElementById('btnServerStatsCategorized');
      const btnRaw = document.getElementById('btnServerStatsRaw');

      if (mode === 'categorized') {
        catDiv.classList.remove('hidden');
        pillsDiv.classList.remove('hidden');
        rawDiv.classList.add('hidden');
        btnCat.className = 'px-2.5 py-0.5 rounded bg-white text-teal-950 font-semibold shadow-xs transition';
        btnRaw.className = 'px-2.5 py-0.5 rounded text-slate-500 hover:text-slate-800 transition';
      } else {
        catDiv.classList.add('hidden');
        pillsDiv.classList.add('hidden');
        rawDiv.classList.remove('hidden');
        btnRaw.className = 'px-2.5 py-0.5 rounded bg-white text-teal-950 font-semibold shadow-xs transition';
        btnCat.className = 'px-2.5 py-0.5 rounded text-slate-500 hover:text-slate-800 transition';
      }
    }

    function renderSharedHandleTable(items) {
      const tableDiv = document.getElementById('table-secCsSharedHandleTables');
      if (!tableDiv) return;

      if (!items || items.length === 0) {
        tableDiv.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No shared handle table parameters found.</div>`;
        return;
      }

      let html = `
        <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
          <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
            <tr><th class="p-2.5 w-1/3">Parameter</th><th class="p-2.5 w-2/3">Value(s)</th></tr>
          </thead>
          <tbody class="divide-y divide-slate-200 bg-white">
      `;

      items.forEach(item => {
        html += `
          <tr class="hover:bg-teal-50/40 transition">
            <td class="p-2.5 font-sans text-xs font-semibold text-slate-700 align-top">${nsdEscapeHtml(item.parameter)}</td>
            <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text align-top">${nsdEscapeHtml(item.value || '-')}</td>
          </tr>
        `;
      });

      html += `</tbody></table>`;
      tableDiv.innerHTML = html;
    }

    function filterSharedHandleTable() {
      const q = (document.getElementById('filterSharedHandleTableInput')?.value || '').toLowerCase().trim();
      if (!q) {
        renderSharedHandleTable(globalSharedHandleTableItems);
        return;
      }
      renderSharedHandleTable(globalSharedHandleTableItems.filter(i => i.parameter.toLowerCase().includes(q) || i.value.toLowerCase().includes(q)));
    }

    function setSharedHandleTableViewMode(mode) {
      toggleViewPair('table-secCsSharedHandleTables', 'content-secCsSharedHandleTables', 'btnSharedHandleTable', 'btnSharedHandleRaw', mode === 'table');
    }

    function renderSharedMemoryStatsTable(rows, items) {
      const tableDiv = document.getElementById('table-secCsSharedMemoryStats');
      if (!tableDiv) return;

      const hasRows = rows && rows.length > 0;
      const hasItems = items && items.length > 0;

      if (!hasRows && !hasItems) {
        tableDiv.innerHTML = `<div class="p-3 text-xs text-slate-500 bg-slate-50 rounded border border-slate-200">No shared memory statistics recorded.</div>`;
        return;
      }

      let html = '';

      if (hasRows) {
        html += `
          <table class="w-full text-left font-mono text-xs border border-slate-200 rounded-lg overflow-hidden">
            <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
              <tr>
                <th class="p-2">TYPE</th>
                <th class="p-2 text-right">Count</th>
                <th class="p-2 text-right">SIZE</th>
                <th class="p-2 text-right">ALLOC</th>
                <th class="p-2 text-right">FREE</th>
                <th class="p-2 text-right">FRAG</th>
                <th class="p-2 text-right">OVERHEAD</th>
                <th class="p-2 text-right">%used</th>
                <th class="p-2 text-right">%free</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200 bg-white">
        `;

        rows.forEach(r => {
          const isOverall = /overall/i.test(r.type);
          const numCount = !isNaN(Number(r.count.replace(/,/g, ''))) ? Number(r.count.replace(/,/g, '')).toLocaleString() : r.count;
          const numSize = !isNaN(Number(r.size.replace(/,/g, ''))) ? Number(r.size.replace(/,/g, '')).toLocaleString() : r.size;
          const numAlloc = !isNaN(Number(r.alloc.replace(/,/g, ''))) ? Number(r.alloc.replace(/,/g, '')).toLocaleString() : r.alloc;
          const numFree = !isNaN(Number(r.free.replace(/,/g, ''))) ? Number(r.free.replace(/,/g, '')).toLocaleString() : r.free;
          const numFrag = !isNaN(Number(r.frag.replace(/,/g, ''))) ? Number(r.frag.replace(/,/g, '')).toLocaleString() : r.frag;
          const numOverhead = !isNaN(Number(r.overhead.replace(/,/g, ''))) ? Number(r.overhead.replace(/,/g, '')).toLocaleString() : r.overhead;

          html += `
            <tr class="${isOverall ? 'bg-teal-50 font-bold' : 'hover:bg-teal-50/40 transition'}">
              <td class="p-2 font-bold ${isOverall ? 'text-teal-950' : 'text-teal-900'}">${nsdEscapeHtml(r.type)}</td>
              <td class="p-2 text-right font-medium text-slate-700">${nsdEscapeHtml(numCount)}</td>
              <td class="p-2 text-right font-medium text-slate-800">${nsdEscapeHtml(numSize)}</td>
              <td class="p-2 text-right font-medium text-emerald-700">${nsdEscapeHtml(numAlloc)}</td>
              <td class="p-2 text-right font-medium text-slate-700">${nsdEscapeHtml(numFree)}</td>
              <td class="p-2 text-right font-medium text-slate-500">${nsdEscapeHtml(numFrag)}</td>
              <td class="p-2 text-right font-medium text-slate-500">${nsdEscapeHtml(numOverhead)}</td>
              <td class="p-2 text-right font-bold text-amber-700">${nsdEscapeHtml(r.usedPct)}</td>
              <td class="p-2 text-right font-bold text-teal-700">${nsdEscapeHtml(r.freePct)}</td>
            </tr>
          `;
        });

        html += `</tbody></table>`;
      }

      if (hasItems) {
        html += `
          <div class="${hasRows ? 'mt-4' : ''}">
            ${hasRows ? '<div class="text-[11px] font-semibold text-slate-600 mb-1">Additional Parameters:</div>' : ''}
            <table class="w-full text-left font-sans text-xs border border-slate-200 rounded-lg overflow-hidden">
              <thead class="bg-teal-950 text-white font-medium text-[11px] uppercase tracking-wider">
                <tr><th class="p-2.5 w-1/3">Parameter</th><th class="p-2.5 w-2/3">Value(s)</th></tr>
              </thead>
              <tbody class="divide-y divide-slate-200 bg-white">
        `;

        items.forEach(item => {
          html += `
            <tr class="hover:bg-teal-50/40 transition">
              <td class="p-2.5 font-sans text-xs font-semibold text-slate-700 align-top">${nsdEscapeHtml(item.parameter)}</td>
              <td class="p-2.5 font-mono text-[11px] text-slate-800 break-all select-text align-top">${nsdEscapeHtml(item.value || '-')}</td>
            </tr>
          `;
        });

        html += `</tbody></table></div>`;
      }

      tableDiv.innerHTML = html;
    }

    function filterSharedMemoryStatsTable() {
      const q = (document.getElementById('filterSharedMemoryStatsInput')?.value || '').toLowerCase().trim();
      if (!q) {
        renderSharedMemoryStatsTable(globalSharedMemoryStatsRows, globalSharedMemoryStatsItems);
        return;
      }
      const filteredRows = globalSharedMemoryStatsRows.filter(r =>
        r.type.toLowerCase().includes(q) ||
        r.count.toLowerCase().includes(q) ||
        r.size.toLowerCase().includes(q) ||
        r.usedPct.toLowerCase().includes(q)
      );
      const filteredItems = globalSharedMemoryStatsItems.filter(i =>
        i.parameter.toLowerCase().includes(q) ||
        i.value.toLowerCase().includes(q)
      );
      renderSharedMemoryStatsTable(filteredRows, filteredItems);
    }

    function setSharedMemoryStatsViewMode(mode) {
      toggleViewPair('table-secCsSharedMemoryStats', 'content-secCsSharedMemoryStats', 'btnSharedMemoryStatsTable', 'btnSharedMemoryStatsRaw', mode === 'table');
    }

    function renderTop10SharedTable(data) {
      const tableDiv = document.getElementById('table-secCsTop10Shared');
      const rawDiv = document.getElementById('content-secCsTop10Shared');
      const badge = document.getElementById('badge-secCsTop10Shared');
      if (!tableDiv || !rawDiv) return;

      if (data.sections && data.sections.length > 0) {
        const totalEntries = data.sections.reduce((acc, s) => acc + s.rows.length, 0);
        if (badge) badge.innerText = `${data.sections.length} tables (${totalEntries} blocks)`;
        rawDiv.textContent = data.rawText;

        let html = '';
        data.sections.forEach(sec => {
          html += `
            <div class="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-xs mb-3">
              <div class="bg-teal-950 text-white px-3 py-2 flex items-center justify-between flex-wrap gap-2">
                <span class="font-bold text-xs uppercase tracking-wider">${nsdEscapeHtml(sec.categoryName)}</span>
                <span class="text-[10px] font-mono bg-teal-900/80 px-2 py-0.5 rounded text-teal-200 font-semibold">Shared</span>
              </div>
              <table class="w-full text-left font-mono text-xs border-collapse">
                <thead class="bg-slate-100 text-teal-950 font-semibold text-[11px] border-b border-slate-200">
                  <tr>
                    <th class="p-2 w-24">Type</th>
                    ${sec.isCountFirst ? '<th class="p-2 text-right w-24">Count</th><th class="p-2 text-right w-32">Total Size</th>' : '<th class="p-2 text-right w-32">Total Size</th><th class="p-2 text-right w-24">Count</th>'}
                    <th class="p-2 pl-4">Typename</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100 bg-white">
          `;

          sec.rows.forEach(r => {
            html += `
              <tr class="hover:bg-teal-50/40 transition">
                <td class="p-2 font-bold text-teal-950">${nsdEscapeHtml(r.type)}</td>
                ${sec.isCountFirst ? `
                  <td class="p-2 text-right">${nsdEscapeHtml(Number(r.count).toLocaleString())}</td>
                  <td class="p-2 text-right">${nsdEscapeHtml(Number(r.totalSize).toLocaleString())} bytes</td>
                ` : `
                  <td class="p-2 text-right">${nsdEscapeHtml(Number(r.totalSize).toLocaleString())} bytes</td>
                  <td class="p-2 text-right">${nsdEscapeHtml(Number(r.count).toLocaleString())}</td>
                `}
                <td class="p-2 pl-4 font-semibold text-teal-950">${nsdEscapeHtml(r.typename)}</td>
              </tr>
            `;
          });

          html += `</tbody></table></div>`;
        });

        tableDiv.innerHTML = html;
      } else {
        if (badge) badge.innerText = '0 items';
        tableDiv.innerHTML = `<div class="p-4 text-xs font-sans text-slate-500 bg-slate-50 rounded-lg border border-slate-200">No Top 10 Shared Memory Block Usage sections found.</div>`;
        rawDiv.textContent = 'No Top 10 Shared Memory Block Usage sections found.';
      }
    }

    function setTop10SharedViewMode(mode) {
      toggleViewPair('table-secCsTop10Shared', 'content-secCsTop10Shared', 'btnTop10SharedTable', 'btnTop10SharedRaw', mode === 'table');
    }

    function toggleViewPair(tableId, rawId, btnTableId, btnRawId, showTable) {
      const tableDiv = document.getElementById(tableId);
      const rawDiv = document.getElementById(rawId);
      const btnTable = document.getElementById(btnTableId);
      const btnRaw = document.getElementById(btnRawId);
      if (!tableDiv || !rawDiv || !btnTable || !btnRaw) return;

      if (showTable) {
        tableDiv.classList.remove('hidden');
        rawDiv.classList.add('hidden');
        btnTable.className = 'px-2.5 py-0.5 rounded bg-white text-slate-900 font-semibold shadow-xs transition';
        btnRaw.className = 'px-2.5 py-0.5 rounded text-slate-500 hover:text-slate-800 transition';
      } else {
        tableDiv.classList.add('hidden');
        rawDiv.classList.remove('hidden');
        btnRaw.className = 'px-2.5 py-0.5 rounded bg-white text-slate-900 font-semibold shadow-xs transition';
        btnTable.className = 'px-2.5 py-0.5 rounded text-slate-500 hover:text-slate-800 transition';
      }
    }

    function setCollectionViewMode(mode) {
      toggleViewPair('dualTablesContainer', 'content-secCollections', 'btnCollTable', 'btnCollRaw', mode === 'table');
    }

    function setTop10ViewMode(mode) {
      toggleViewPair('table-secTop10Memory', 'content-secTop10Memory', 'btnTop10Table', 'btnTop10Raw', mode === 'table');
    }

    function renderStackFramesDump(data, updateRawText = true) {
      const bStack = document.getElementById('badge-secStackFrames');
      const cStack = document.getElementById('content-secStackFrames');
      const listStack = document.getElementById('list-secStackFrames');
      if (!bStack || !cStack || !listStack) return;

      const rawText = (data.pass2StackFramesDump || '').trim();
      const frames = data.pass2Frames || [];

      if (frames.length > 0) {
        bStack.innerText = `${frames.length} frame${frames.length === 1 ? '' : 's'}`;
        if (updateRawText) cStack.textContent = rawText;

        const pageKey = 'stack-frames-pass2';
        const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(frames.length / NSD_TABLE_PAGE_ROWS) - 1);
        paginatedTablePages.set(pageKey, page);
        let listHtml = '';
        frames.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS).forEach((frame, frameOffset) => {
          const idx = page * NSD_TABLE_PAGE_ROWS + frameOffset;
          const numStr = String(idx + 1).padStart(2, '0');
          const text = frame.raw;
          const addr = frame.address || '-';

          // Parse module and function/symbol if available: e.g. nnotes.dll!Panic+0x12
          let moduleName = '';
          let funcName = text;
          let offset = '';

          const bangIdx = text.indexOf('!');
          if (bangIdx !== -1) {
            moduleName = text.slice(0, bangIdx).trim();
            const afterBang = text.slice(bangIdx + 1).trim();
            const plusIdx = afterBang.search(/[+\-]/);
            if (plusIdx !== -1) {
              funcName = afterBang.slice(0, plusIdx).trim();
              offset = afterBang.slice(plusIdx).trim();
            } else {
              funcName = afterBang;
            }
          } else {
            const plusIdx = text.search(/[+\-]/);
            if (plusIdx !== -1) {
              funcName = text.slice(0, plusIdx).trim();
              offset = text.slice(plusIdx).trim();
            }
          }

          listHtml += `
            <div class="px-3 py-2 flex items-center justify-between gap-3 hover:bg-slate-900/80 transition group font-mono text-xs">
              <div class="flex items-center gap-3 min-w-0">
                <span class="w-7 text-center font-bold text-slate-500 text-[11px] group-hover:text-purple-400 select-none">${numStr}</span>
                <span class="w-24 text-[11px] text-slate-400 font-mono truncate select-all" title="${nsdEscapeHtml(addr)}">${nsdEscapeHtml(addr)}</span>
                <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                  ${moduleName ? `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-indigo-950 text-indigo-300 border border-indigo-800/80 shadow-xs">${nsdEscapeHtml(moduleName)}</span><span class="text-slate-600 font-bold">!</span>` : ''}
                  <span class="font-bold text-amber-300 tracking-wide break-words">${nsdEscapeHtml(funcName)}</span>
                  ${offset ? `<span class="text-[11px] text-rose-300 font-medium">${nsdEscapeHtml(offset)}</span>` : ''}
                </div>
              </div>
              <button type="button" onclick="copyText('${nsdEscapeHtml(text)}', 'Copied frame #${numStr}')" class="opacity-0 group-hover:opacity-100 text-[10px] text-slate-400 hover:text-white px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 transition flex items-center gap-1">
                <i class="fa-regular fa-copy"></i>
                <span>Copy</span>
              </button>
            </div>
          `;
        });

        listStack.innerHTML = listHtml;
        const controls = createPagerControls(pageKey, frames.length, NSD_TABLE_PAGE_ROWS, 'frames', () => renderStackFramesDump(data, false));
        if (controls) listStack.append(controls);
      } else if (data.stackFramesDump && !data.stackFramesDump.startsWith('No fatal thread')) {
        // Fallback to Pass 1 if Pass 2 is missing
        const lines = data.stackFramesDump.split(/\r?\n/).filter(l => l.trim().length > 0);
        bStack.innerText = `${lines.length} frames (Pass 1)`;
        if (updateRawText) cStack.textContent = data.stackFramesDump;
        const pageKey = 'stack-frames-pass1';
        const page = Math.min(paginatedTablePages.get(pageKey) || 0, Math.ceil(lines.length / NSD_TABLE_PAGE_ROWS) - 1);
        paginatedTablePages.set(pageKey, page);
        const visibleLines = lines.slice(page * NSD_TABLE_PAGE_ROWS, (page + 1) * NSD_TABLE_PAGE_ROWS);
        listStack.innerHTML = visibleLines.map((l, offset) => {
          const i = page * NSD_TABLE_PAGE_ROWS + offset;
          return `
          <div class="px-3 py-2 flex items-center gap-3 hover:bg-slate-900/80 transition font-mono text-xs">
            <span class="w-7 text-center font-bold text-slate-500 text-[11px]">${String(i + 1).padStart(2, '0')}</span>
            <span class="text-slate-200">${nsdEscapeHtml(l)}</span>
          </div>
        `;
        }).join('');
        const controls = createPagerControls(pageKey, lines.length, NSD_TABLE_PAGE_ROWS, 'frames', () => renderStackFramesDump(data, false));
        if (controls) listStack.append(controls);
      } else {
        bStack.innerText = '0 frames';
        if (updateRawText) cStack.textContent = 'No Pass 2 stack frames dump (| .... |) found in this log.';
        listStack.innerHTML = `
          <div class="p-4 text-xs font-sans text-slate-400 text-center space-y-1">
            <div class="font-semibold text-slate-300">No Pass 2 stack frames dump identified.</div>
            <div class="text-[11px] text-slate-500">Searched for <code class="text-purple-400">PASS 2</code> with delimiters <code class="text-purple-400">| .... |</code></div>
          </div>
        `;
      }
    }

    function setStackViewMode(mode) {
      toggleViewPair('formatted-secStackFrames', 'content-secStackFrames', 'btnStackFormatted', 'btnStackRaw', mode === 'formatted');
    }

    function copyPass2StackDump() {
      const text = document.getElementById('content-secStackFrames')?.innerText || '';
      if (!text || text.startsWith('No Pass 2')) {
        nsdShowToast('No Pass 2 stack frames to copy', 'error');
        return;
      }
      copyText(text, 'Cleaned Pass 2 stack dump copied to clipboard!');
    }

    function findUnixThreadMarkerInfo(text, markerPattern) {
      if (!text) return null;
      const context = { process: null, pid: null, tid: null };
      let currentThread = null;
      let threadLines = [];
      let matchedThread = null;
      let lineStart = 0;
      while (lineStart <= text.length) {
        let lineEnd = text.indexOf('\n', lineStart);
        if (lineEnd < 0) lineEnd = text.length;
        const line = text.slice(lineStart, lineEnd).replace(/\r$/, '');
        const linuxHeader = line.match(/^\s*Thread\s+(\d+)\s+\(Thread\s+(0x[0-9a-f]+)\s+\(LWP\s+([^)]+)\)\)\s*:/i);
        const solarisHeader = line.match(/^#{6}\s*thread\s+(\d+\/\d+)\s*::\s*([^,]+),\s*pid=(\d+),\s*lwp=(\d+),\s*tid=(\d+)\s*#{6}/i);
        const aixDbxHeader = line.match(/^##\s*thread\s+([^:]+)::\s*(\w+)\s+pid=(\d+),\s*k-id=([^,]+),\s*pthr-id=(\d+)/i);
        const aixPstackHeader = line.match(/^######\s*thread\s+(\d+\/\d+)\s*::\s*([^,]+),\s*pid=(\d+),\s*tid=(\d+)/i);
        const legacyHeader = line.match(/^\s*#{1,3}\s*thread\s+[^:]+:\s*\[\s*([^:\]]+)\s*:\s*([^:\]]+)\s*:\s*([^\]]+)\s*\]/i);
        if (linuxHeader || solarisHeader || aixDbxHeader || aixPstackHeader || legacyHeader) {
          if (matchedThread) return { ...matchedThread, threadLines };
          threadLines = [line];
          if (solarisHeader) {
            currentThread = {
              process: solarisHeader[2].trim(),
              pid: solarisHeader[3],
              tid: solarisHeader[5],
              lwp: solarisHeader[4],
              headerLine: line.trim()
            };
          } else if (aixDbxHeader) {
            currentThread = {
              process: aixDbxHeader[2],
              pid: aixDbxHeader[3],
              tid: aixDbxHeader[5],
              headerLine: line.trim()
            };
          } else if (aixPstackHeader) {
            currentThread = {
              process: aixPstackHeader[2].trim(),
              pid: aixPstackHeader[3],
              tid: aixPstackHeader[4],
              headerLine: line.trim()
            };
          } else if (legacyHeader) {
            currentThread = {
              process: legacyHeader[1].trim(),
              pid: legacyHeader[2].trim(),
              tid: legacyHeader[3].trim(),
              headerLine: line.trim()
            };
          } else {
            currentThread = {
              process: context.process,
              pid: context.pid,
              tid: linuxHeader[3].trim(),
              lwp: linuxHeader[3].trim(),
              threadId: linuxHeader[2],
              headerLine: line.trim()
            };
          }
          currentThread.process = currentThread.process || context.process;
          currentThread.pid = currentThread.pid || context.pid;
        } else if (/^\s*<@@|^\s*<@{70,82}>|^\s*(?:###\s*)?PASS\s*[2-9]\b/i.test(line)) {
          if (matchedThread) return { ...matchedThread, threadLines };
          currentThread = null;
          threadLines = [];
        } else if (currentThread) {
          threadLines.push(line);
        }

        if (!matchedThread && currentThread && markerPattern.test(line)) {
          matchedThread = {
            ...currentThread,
            process: currentThread.process || context.process,
            pid: currentThread.pid || context.pid,
            tid: currentThread.tid || context.tid,
            markerLine: line.trim()
          };
        }

        const processSection = line.match(/Notes Process Info\s*->\s*Process:\s*(.+?)(?:\s*->|@@>|$)/i);
        const stackProcess = line.match(/Call Stacks for process\s+(.+?)(?:\s*@@>|$)/i);
        const detectedCrash = line.match(/INFO:\s*Detected\s+a\s+crash\s+in\s+(.+?)\s*\(LWP\s+([^)]+)\)/i);
        const processValue = processSection?.[1] || stackProcess?.[1] || detectedCrash?.[1] ||
          line.match(/^\s*Process\s*[:=]\s*([^\r\n,;]+)/i)?.[1];
        if (processValue) {
          context.process = processValue.trim().replace(/[>"']+$/, '');
          if (currentThread) currentThread.process = context.process;
        }
        if (detectedCrash) {
          context.tid = detectedCrash[2].trim();
          if (currentThread) currentThread.tid = context.tid;
        }
        const pidMatch = line.match(/\b(?:pid|process\s+id)\s*[:=]?\s*(0x[0-9a-f]+|\d+)\b/i);
        if (pidMatch) {
          context.pid = pidMatch[1];
          if (currentThread) currentThread.pid = context.pid;
        }
        const tidMatch = line.match(/\b(?:tid|lwp|pthr-id|k-id)\s*[:=]?\s*(0x[0-9a-f]+|\d+)\b/i);
        if (tidMatch) {
          context.tid = tidMatch[1];
          if (currentThread) currentThread.tid = context.tid;
        }
        if (lineEnd === text.length) break;
        lineStart = lineEnd + 1;
      }
      return matchedThread ? { ...matchedThread, threadLines } : null;
    }

    function detectNsdConditionType(text, meta) {
      const hasAbterm = /has\s+terminated\s+abnormally/i.test(text);
      const isUnix = /\b(?:Linux|UNIX|Solaris|SunOS|AIX|IBM i|OS\/?400)\b/i.test(meta.platform);
      const isUnixLinuxAix = /\b(?:Linux|UNIX|Solaris|SunOS|AIX)\b/i.test(meta.platform);
      const panicThreadInfo = isUnixLinuxAix ? findUnixThreadMarkerInfo(text, /\bPanic\b/i) : null;
      const hasCrashEvidence = isUnix && (
        /INFO:\s*Detected\s+a\s+crash\s+in\s+.+?\(LWP\s+[^)]+\)/i.test(text) ||
        /\bSIG(?:SEGV|BUS|ABRT)\b/i.test(text) ||
        /Disassembly\s+of\s+the\s+faulting\s+address/i.test(text) ||
        /\b(?:fatal_error|OSFaultCleanupExt)\b/i.test(text));
      const cmdArgs = (meta.arguments || '').trim();
      const fullCmd = (meta.command || '').trim();
      const usesUnixNsdArguments = /\b(?:Linux|AIX|IBM i|OS\/?400|Solaris|UNIX|SunOS)\b/i.test(meta.platform);
      const shutdownHangArgs = usesUnixNsdArguments ? meta.inputArguments : `${cmdArgs} ${fullCmd}`;
      const hasShutdownHang = !isUnixLinuxAix && /-shutdownhang\b/i.test(shutdownHangArgs || '');
      const hasUnixPanic = isUnixLinuxAix && /\bPanic\b/i.test(text);
      const hasUnixAbtermMarker = isUnixLinuxAix && /\*?child_died\b/i.test(text) && !hasUnixPanic;
      const hasUnixShutdownMarker = isUnixLinuxAix &&
        /\bShutdownMonitorTask\b/i.test(text) && !hasUnixPanic;
      const hasUnixCrashArgs = usesUnixNsdArguments &&
                               /-crashpid\b|-crashtid\b|-crashtip\b/i.test(meta.inputArguments || '');
      const hasCrashArgs = /-panicdirect\b|-crashpid\b|-crashtid\b|-crashtip\b/i.test(cmdArgs) ||
                           /-panicdirect\b|-crashpid\b|-crashtid\b|-crashtip\b/i.test(fullCmd);

      if (panicThreadInfo) return 'CRASH';
      if (hasUnixAbtermMarker) return 'ABTERM';
      if (hasUnixShutdownMarker || hasShutdownHang) return 'SHUTDOWNHANG';
      if (hasUnixCrashArgs) return 'CRASH';
      if (hasAbterm) return 'ABTERM';
      if (hasCrashArgs || hasCrashEvidence) return 'CRASH';
      return 'HANG';
    }

    function parseNSD(text, sourceName, selectedAnalyzerKey = null) {
      const meta = extractMetadata(text, sourceName);
      const mmOsData = extractSharedOsFieldsFromMmOs(text);
      let conditionType = detectNsdConditionType(text, meta);
      const analyzerKey = selectedAnalyzerKey || getNsdAnalyzerKey(meta.platform);
      const isUnixLinuxAix = /\b(?:Linux|UNIX|Solaris|SunOS|AIX)\b/i.test(meta.platform);
      const unixPanicThreadInfo = isUnixLinuxAix ?
        findUnixThreadMarkerInfo(text, /\bPanic\b/i) : null;
      const unixAbtermThreadInfo = isUnixLinuxAix && conditionType === 'ABTERM' ?
        findUnixThreadMarkerInfo(text, /\*?child_died\b/i) : null;
      const unixShutdownThreadInfo = isUnixLinuxAix && conditionType === 'SHUTDOWNHANG' ?
        findUnixThreadMarkerInfo(text, /\bShutdownMonitorTask\b/i) : null;
      const platformData = parsePlatformNsd(text, meta, analyzerKey, conditionType);
      if (conditionType === 'HANG' && platformData?.isPlatformNsd && platformData.crash.detected) {
        conditionType = 'CRASH';
      }
      const cmdArgs = (meta.arguments || '').trim();

      const windowsShutdownHangTargets =
        conditionType === 'SHUTDOWNHANG' && /\bWindows\b/i.test(meta.platform) ?
          window.NsdPlatformAnalyzers.windows.normalizeShutdownHangArguments(cmdArgs) :
          null;
      if (windowsShutdownHangTargets?.arguments) {
        meta.arguments = windowsShutdownHangTargets.arguments;
        meta.crashArgs = windowsShutdownHangTargets.arguments;
        if (windowsShutdownHangTargets.pid) meta.crashPid = windowsShutdownHangTargets.pid;
        if (windowsShutdownHangTargets.tid) meta.crashTid = windowsShutdownHangTargets.tid;
      }

      // Thread and Process info:
      // For Crash & Abterm (Abterm is also a crash): extracts fatal thread / panic info (process, pid, tid)
      // For Hang: dynamically finds and correlates the LONGEST call stack across all threads
      let faultProcess = null;
      let processPid = null;
      let threadId = null;
      let hangStackData = null;
      let linuxFatalThread = null;
      let platformFatalThread = null;

      if (conditionType === 'CRASH' || conditionType === 'ABTERM') {
        linuxFatalThread = analyzerKey === 'linux' && !unixAbtermThreadInfo ?
          window.NsdPlatformAnalyzers[analyzerKey].findFatalThread?.(
            text,
            unixPanicThreadInfo?.tid || mmOsData.staticHangLastId,
            platformData?.crash?.tid || meta.crashTid
          ) : null;
        platformFatalThread = (analyzerKey === 'aix' || analyzerKey === 'solaris' || analyzerKey === 'ibmi') && !unixAbtermThreadInfo ?
          window.NsdPlatformAnalyzers[analyzerKey].findFatalThread?.(text, {
          process: unixPanicThreadInfo?.process || mmOsData.process,
          pid: unixPanicThreadInfo?.pid || mmOsData.pid || meta.crashPid,
          tid: unixPanicThreadInfo?.tid || mmOsData.staticHangNativeTid || mmOsData.tid || meta.crashTid
        }) : null;
        const fatalHdrInfo = linuxFatalThread?.threadInfo || platformFatalThread?.threadInfo || extractFatalThreadHeaderInfo(text);
        const panicInfo = extractPanicAndAbtermInfo(text);

        faultProcess = unixAbtermThreadInfo?.process || unixPanicThreadInfo?.process ||
                       (analyzerKey === 'ibmi' && platformFatalThread?.threadInfo.proc) ||
                       mmOsData.process || panicInfo.proc || fatalHdrInfo?.proc ||
                       platformData?.crash?.process || meta.crashProcess || null;
        processPid = unixAbtermThreadInfo?.pid || unixPanicThreadInfo?.pid ||
                     (analyzerKey === 'ibmi' && platformFatalThread?.threadInfo.pid) ||
                     mmOsData.pid || panicInfo.pid || fatalHdrInfo?.pid ||
                     platformData?.crash?.pid || meta.crashPid || null;
        threadId = unixAbtermThreadInfo?.tid || unixPanicThreadInfo?.tid || linuxFatalThread?.threadInfo.tid || platformFatalThread?.threadInfo.tid ||
                   (analyzerKey === 'linux' && mmOsData.staticHangLastId) ||
                   mmOsData.tid || panicInfo.tid || fatalHdrInfo?.tid ||
                   platformData?.crash?.tid || meta.crashTid || null;

        // If faultProcess is still null but we have PID or TID, attempt to find process from log
        if (!faultProcess && (processPid || threadId)) {
          faultProcess = findProcessNameInText(text, processPid, threadId);
        }
      } else if (conditionType === 'HANG' || conditionType === 'SHUTDOWNHANG') {
        // Prefer the thread containing ShutdownMonitorTask; other hangs use the longest available stack.
        hangStackData = unixShutdownThreadInfo ?
          {
            processName: unixShutdownThreadInfo.process,
            pid: unixShutdownThreadInfo.pid,
            tid: unixShutdownThreadInfo.tid,
            frameCount: unixShutdownThreadInfo.threadLines.length,
            headerLine: unixShutdownThreadInfo.headerLine,
            stackText: unixShutdownThreadInfo.threadLines.join('\n')
          } :
          windowsShutdownHangTargets ?
            findLongestCallStackThread(text, windowsShutdownHangTargets.pid, windowsShutdownHangTargets.tid) :
            findLongestCallStackThread(text);
        if (hangStackData && hangStackData.frameCount > 0) {
          const matchesMmOsNativeThread = hangStackData.tid &&
            mmOsData.staticHangNativeTid &&
            tidsMatch(hangStackData.tid, mmOsData.staticHangNativeTid);
          faultProcess = unixShutdownThreadInfo?.process ||
                         hangStackData.processName ||
                         findProcessNameInText(text, hangStackData.pid, hangStackData.tid) ||
                         (matchesMmOsNativeThread ? mmOsData.process : null);
          processPid = unixShutdownThreadInfo?.pid || hangStackData.pid || windowsShutdownHangTargets?.pid ||
                       (matchesMmOsNativeThread ? mmOsData.pid : null);
          threadId = unixShutdownThreadInfo?.tid || hangStackData.tid || windowsShutdownHangTargets?.tid || null;
        }
      }

      const virtualThreadsData = faultProcess ?
        extractVirtualThreadsForFatalThread(text, faultProcess, processPid, threadId, null, mmOsData.staticHangVThreadId, mmOsData.staticHangVThreadRaw, mmOsData.staticHangNativeTid, mmOsData.staticHangNativeRaw) :
        { items: [], rawText: '', matchedHeader: '', matchedPThread: '', vThreadId: null, pThreadId: null };

      const virtualThreadMatchesTarget = virtualThreadsData.items.length > 0 && (
        [threadId, mmOsData.staticHangNativeTid].some(targetTid =>
          targetTid && virtualThreadsData.pThreadId && tidsMatch(targetTid, virtualThreadsData.pThreadId)
        ) ||
        (mmOsData.staticHangVThreadId && virtualThreadsData.vThreadId &&
          tidsMatch(mmOsData.staticHangVThreadId, virtualThreadsData.vThreadId))
      );
      const windowsDatabaseFindings = analyzerKey === 'windows' && virtualThreadMatchesTarget ?
        window.NsdPlatformAnalyzers?.windows?.extractVirtualThreadDatabaseFindings(virtualThreadsData, meta.dataDir) || [] :
        [];

      const openDatabases = faultProcess ?
        extractDatabasesByProcessAndThread(text, faultProcess, processPid, threadId, virtualThreadsData) :
        [];
      
      // Intelligent correlation of NIF Collection and NIF Collection User via CollectionVB PK
      const collectionsData = faultProcess ?
        extractCollectionsTouchedByProcess(text, faultProcess) :
        { items: [], collectionUsersList: [], collectionsRaw: 'No crash process identified.' };
      
      const handleTableRaw = faultProcess ?
        extractHandleTableInfoForProcess(text, faultProcess, processPid) :
        '';

      const procHeapMem = faultProcess ?
        extractProcessHeapMemoryStatsForProcess(text, faultProcess, processPid) :
        { rows: [], rawText: 'No crash process identified.' };

      const top10Data = faultProcess ?
        extractTop10MemoryForProcess(text, faultProcess, processPid) :
        { sections: [], rawText: 'No crash process identified.' };

      let stackDumpData = { stackText: 'No call stack identified.', matchedHeader: '' };
      if ((conditionType === 'CRASH' || conditionType === 'ABTERM')) {
        if (unixAbtermThreadInfo) {
          stackDumpData = {
            stackText: unixAbtermThreadInfo.threadLines.join('\n'),
            matchedHeader: unixAbtermThreadInfo.headerLine
          };
        } else if (analyzerKey === 'linux') {
          if (linuxFatalThread) {
            stackDumpData = {
              stackText: linuxFatalThread.lines.join('\n'),
              matchedHeader: linuxFatalThread.headerLine
            };
          } else {
            stackDumpData = extractStackFramesDump(text, threadId, faultProcess, processPid);
          }
        } else if ((analyzerKey === 'aix' || analyzerKey === 'solaris') && platformFatalThread) {
          stackDumpData = {
            stackText: platformFatalThread.lines.join('\n'),
            matchedHeader: platformFatalThread.headerLine
          };
        } else if (analyzerKey === 'ibmi' && platformFatalThread) {
          stackDumpData = {
            stackText: platformFatalThread.stackText || 'No IBM i fatal thread stack identified.',
            matchedHeader: platformFatalThread.headerLine
          };
        } else {
          stackDumpData = extractStackFramesDump(text, threadId, faultProcess, processPid);
        }
        // Fallback: If no stack frames were found with strict filters, search for any panic/fatal thread frames
        if ((!stackDumpData.stackText || stackDumpData.stackText.startsWith('No fatal thread')) && (!threadId || !faultProcess)) {
          stackDumpData = extractStackFramesDump(text, null, null, null);
        }
      } else if ((conditionType === 'HANG' || conditionType === 'SHUTDOWNHANG') &&
                 hangStackData && hangStackData.frameCount > 0) {
        stackDumpData = {
          stackText: hangStackData.stackText,
          matchedHeader: hangStackData.headerLine
        };
      }

      // Extract Pass 2 stack frames dump (inside pipes |, with .... removed) for the Stack Frames Dump section
      const pass2Data = extractPass2StackFramesDump(text);

      const clientServerData = extractClientServerSections(text, meta.platform);
      const thirdPartyEvidence = extractThirdPartySoftwareEvidence({
        metadata: meta,
        conditionType,
        faultProcess,
        processPid,
        threadId,
        fatalThreadHeader: stackDumpData.matchedHeader,
        stackFramesDump: stackDumpData.stackText,
        mmOsData,
        clientServerData
      }, text);
      const agentCrashEvidence = extractAgentCrashEvidence({
        metadata: meta,
        conditionType,
        faultProcess,
        processPid,
        threadId,
        fatalThreadHeader: stackDumpData.matchedHeader,
        stackFramesDump: stackDumpData.stackText,
        matchedVirtualThreadHeader: virtualThreadsData.matchedHeader,
        matchedPThreadLine: virtualThreadsData.matchedPThread,
        virtualThreads: virtualThreadsData.items,
        virtualThreadsRaw: virtualThreadsData.rawText,
        clientServerData
      }, text);
      const memoryIssueEvidence = extractMemoryIssueEvidence({
        platformData,
        processMemoryRows: procHeapMem.rows,
        top10Sections: top10Data.sections,
        top10Raw: top10Data.rawText
      }, text);
      const abtermEvidence = extractAbtermEvidence({
        metadata: meta,
        conditionType,
        faultProcess,
        processPid,
        threadId,
        mmOsData,
        fatalThreadHeader: stackDumpData.matchedHeader,
        stackFramesDump: stackDumpData.stackText,
        clientServerData
      }, text);

      if (clientServerData?.serverInfos?.items) {
        const sInfoItem = clientServerData.serverInfos.items.find(it =>
          /^server\s*name$/i.test(it.parameter.trim()) || /^servername$/i.test(it.parameter.trim())
        );
        if (sInfoItem && sInfoItem.value && sInfoItem.value.trim() && sInfoItem.value.trim() !== '--') {
          meta.serverName = sInfoItem.value.trim();
        }
      }

      return {
        metadata: meta,
        conditionType,
        faultProcess,
        processPid,
        threadId,
        crashArgs: meta.crashArgs || '',
        mmOsData,
        windowsDatabaseFindings,
        openDatabases,
        collectionsList: collectionsData.items,
        collectionUsersList: collectionsData.collectionUsersList || [],
        collectionsRaw: collectionsData.collectionsRaw,
        handleTableRaw,
        processMemoryRows: procHeapMem.rows,
        processMemoryRaw: procHeapMem.rawText,
        top10Sections: top10Data.sections,
        top10Raw: top10Data.rawText,
        stackFramesDump: stackDumpData.stackText,
        pass2StackFramesDump: pass2Data.rawText,
        pass2Frames: pass2Data.frames,
        fatalThreadHeader: stackDumpData.matchedHeader,
        virtualThreads: virtualThreadsData.items,
        virtualThreadsRaw: virtualThreadsData.rawText,
        matchedVirtualThreadHeader: virtualThreadsData.matchedHeader,
        matchedPThreadLine: virtualThreadsData.matchedPThread,
        clientServerData,
        platformData,
        memoryIssueEvidence,
        abtermEvidence,
        agentCrashEvidence,
        thirdPartyEvidence,
        analyzerKey
      };
    }

    function prepareNsdPreviewForWorker(text, sourceName) {
      const metadata = extractMetadata(text, sourceName);
      const conditionType = detectNsdConditionType(text, metadata);
      const analyzerKey = getNsdAnalyzerKey(metadata.platform);
      const analyzer = window.NsdPlatformAnalyzers?.[analyzerKey];
      if (!analyzer) throw new Error(`No NSD analyzer is registered for ${metadata.platform}.`);
      metadata.analyzerName = analyzer.label;
      return { metadata, conditionType, analyzerKey };
    }

    function parsePlatformNsd(text, metadata, analyzerKey, conditionType) {
      const analyzer = window.NsdPlatformAnalyzers?.[analyzerKey];
      if (!analyzer) throw new Error(`NSD analyzer is not available for platform: ${metadata.platform}`);
      return analyzer.parse(text, metadata, conditionType);
    }

    function getNsdAnalyzerKey(platform) {
      if (/\bWindows\b/i.test(platform)) return 'windows';
      if (/\bAIX\b/i.test(platform)) return 'aix';
      if (/\bIBM\s*i\b|\bOS\/?400\b/i.test(platform)) return 'ibmi';
      if (/\bSolaris\b|\bSunOS\b/i.test(platform)) return 'solaris';
      if (/\bLinux\b|\bUNIX\b/i.test(platform)) return 'linux';
      return 'generic';
    }

    function getNsdConditionLabel(conditionType) {
      if (conditionType === 'HANG') return 'Manual NSD';
      if (conditionType === 'SHUTDOWNHANG') return 'Shutdown hang';
      if (conditionType === 'ABTERM') return 'Abterm';
      if (conditionType === 'CRASH') return 'Crash';
      return conditionType;
    }

    function detectPlatformAndOs(text) {
      if (!text) return { platformName: 'Generic Platform', analyzerName: 'Generic NSD Analyzer', analyzerIcon: 'fa-solid fa-server' };

      const hostInfo = extractNsdHostInfo(text);
      if (/\bLinux\b/i.test(hostInfo)) {
        return { platformName: 'Linux', analyzerName: 'Linux / UNIX NSD Analyzer', analyzerIcon: 'fa-brands fa-linux' };
      }
      if (/\bAIX\b/i.test(hostInfo)) {
        return { platformName: 'AIX', analyzerName: 'AIX NSD Analyzer', analyzerIcon: 'fa-solid fa-server' };
      }
      if (/\b(?:IBM\s*i|OS\/?400)\b/i.test(hostInfo)) {
        return { platformName: 'IBM i', analyzerName: 'IBM i NSD Analyzer', analyzerIcon: 'fa-solid fa-server' };
      }
      if (/\b(?:Solaris|SunOS|UNIX)\b/i.test(hostInfo)) {
        const isSolaris = /\b(?:Solaris|SunOS)\b/i.test(hostInfo);
        return {
          platformName: isSolaris ? 'Solaris' : 'UNIX',
          analyzerName: isSolaris ? 'Solaris NSD Analyzer' : 'Linux / UNIX NSD Analyzer',
          analyzerIcon: 'fa-solid fa-server'
        };
      }

      const isWin = /Windows|Win32|Win64|WINNT|\.exe\b|[a-zA-Z]:\\/i.test(text);
      const isLinux = /Linux|Red\s*Hat|CentOS|Ubuntu|SUSE|\/opt\/(?:ibm|hcl)\/domino/i.test(text);
      const isAix = /AIX|\b071-\d+/i.test(text);
      const isSolaris = /SunOS|Solaris/i.test(text);
      const isIbmI = /OS\/400|OS400|IBM\s*i\b/i.test(text);

      if (isIbmI) {
        return { platformName: 'IBM i', analyzerName: 'IBM i NSD Analyzer', analyzerIcon: 'fa-solid fa-server' };
      } else if (isWin) {
        return { platformName: 'Windows', analyzerName: 'Windows NSD Analyzer', analyzerIcon: 'fa-brands fa-windows' };
      } else if (isLinux) {
        return { platformName: 'Linux', analyzerName: 'Linux / UNIX NSD Analyzer', analyzerIcon: 'fa-brands fa-linux' };
      } else if (isAix) {
        return { platformName: 'AIX', analyzerName: 'AIX NSD Analyzer', analyzerIcon: 'fa-solid fa-server' };
      } else if (isSolaris) {
        return { platformName: 'Solaris', analyzerName: 'Solaris NSD Analyzer', analyzerIcon: 'fa-solid fa-sun' };
      }
      return { platformName: 'Cross-Platform', analyzerName: 'Generic NSD Analyzer', analyzerIcon: 'fa-solid fa-server' };
    }

    function extractNsdHostInfo(text) {
      const content = String(text || '');
      let lineStart = 0;
      while (lineStart < content.length) {
        let lineEnd = content.indexOf('\n', lineStart);
        if (lineEnd < 0) lineEnd = content.length;
        const line = content.slice(lineStart, lineEnd).replace(/\r$/, '');
        if (/^\s*<@@/.test(line)) break;
        const match = line.match(/^\s*Host\s+Info\s*[:=]\s*([^\r\n]+)/i);
        if (match) return match[1].trim();
        lineStart = lineEnd + 1;
      }
      return '';
    }

    function extractMetadata(text, sourceName) {
      const osInfo = detectPlatformAndOs(text);
      const meta = {
        sourceName: sourceName || 'NSD Log',
        serverName: '--',
        dominoVersion: '--',
        platform: osInfo.platformName,
        analyzerName: osInfo.analyzerName,
        analyzerIcon: osInfo.analyzerIcon,
        incidentTime: '--',
        command: '--',
        triggerMode: '--',
        arguments: '',
        hasNoArguments: true,
        crashProcess: null,
        crashPid: null,
        crashTid: null,
        crashArgs: null,
        inputArguments: '',
        dataDir: '',
        notesExecDir: ''
      };

      if (!text) return meta;

      const dataDirMatch = text.match(/(?:^|\r?\n)\s*(?:Domino\s+Data\s+Directory|Data\s+Dir(?:ectory)?|Directory)\s*[:=]\s*([^\r\n]+)/i);
      if (dataDirMatch) meta.dataDir = dataDirMatch[1].trim();
      const notesExecDirMatch = text.match(/(?:^|\r?\n)\s*Notes\s+(?:Exec|Executable)\s+Dir(?:ectory)?\s*[:=]\s*([^\r\n]+)/i);
      if (notesExecDirMatch) meta.notesExecDir = notesExecDirMatch[1].trim();

      const sInfoName = extractServerNameFromServerInfo(text);
      if (sInfoName) {
        meta.serverName = sInfoName;
      } else {
        const sMatch = text.match(/(?:^|\r?\n)\s*(?:Domino\s+)?Server\s*Name\s*[:=]\s*([^\r\n]+)/i);
        if (sMatch && sMatch[1].trim()) meta.serverName = sMatch[1].trim();
      }

      const vMatch = text.match(/(?:^|\r?\n)\s*(?:Domino\s+)?Version\s*[:=]\s*([^\r\n]+)/i) ||
                    text.match(/(?:^|\r?\n)\s*(?:Domino\s+Release|Release)\s+([0-9\.]+FP?[0-9]*[^\r\n]*)/i);
      if (vMatch && vMatch[1].trim()) meta.dominoVersion = vMatch[1].trim();

      const inputArgumentsMatch = text.match(/(?:^|\r?\n)\s*Input\s+arguments?\s*[:=]\s*([^\r\n]*)/i);
      if (inputArgumentsMatch) {
        meta.inputArguments = inputArgumentsMatch[1].trim();
        if (/\b(?:Linux|AIX|IBM i|Solaris|UNIX|SunOS)\b/i.test(meta.platform)) {
          meta.arguments = meta.inputArguments;
          meta.hasNoArguments = !meta.arguments;
        }
      }

      const pMatch = text.match(/(?:^|\r?\n)\s*(?:Operating\s+System|OS\s+Version|\bPlatform)\s*[:=]\s*([^\r\n]+)/i);
      if (pMatch && pMatch[1].trim() && !/sec-ch-ua|application\/|text\/html/i.test(pMatch[1])) {
        meta.platform = pMatch[1].trim();
      }
      if (/\bLinux\b/i.test(extractNsdHostInfo(text))) meta.platform = 'Linux';
      else if (/\bAIX\b/i.test(extractNsdHostInfo(text))) meta.platform = 'AIX';
      else if (/\b(?:IBM\s*i|OS\/?400)\b/i.test(extractNsdHostInfo(text))) meta.platform = 'IBM i';
      else if (/\b(?:Solaris|SunOS|UNIX)\b/i.test(extractNsdHostInfo(text))) meta.platform = 'Solaris';

      if (/\b(?:Linux|AIX)\b/i.test(meta.platform)) {
        const faultRecoveryBuild = extractNotesIniData(text).items.find(item => /^FaultRecovery_Build$/i.test(item.parameter));
        if (faultRecoveryBuild?.value) meta.dominoVersion = faultRecoveryBuild.value;
      }

      const tMatch = text.match(/(?:^|\r?\n)\s*(?:Time|Date|Incident\s+Time)\s*[:=]\s*([A-Za-z0-9:,\s\-]+?)(?=\s*(?:Windows\s+Dir|Time\s+Zone|\r|\n|$))/i);
      if (tMatch && tMatch[1].trim()) meta.incidentTime = tMatch[1].trim();

      const cmdMatch = text.match(/(?:^|\r?\n)\s*(?:Command(?:\s+Line)?|CmdLine)\s*[:=]\s*([^\r\n]+)/i) ||
                       text.match(/(?:^|\r?\n)\s*("[^"\r\n]*\bnsd(?:\.exe)?"\s*[^\r\n]*)/i) ||
                       text.match(/(?:^|\r?\n)\s*([^\r\n\t]*\bnsd(?:\.exe)?\b[^\r\n]*)/i);
      if (cmdMatch && cmdMatch[1].trim()) {
        const fullCmd = cmdMatch[1].trim();
        meta.command = fullCmd;
        meta.triggerMode = fullCmd;
        
        // Find where nsd or nsd.exe ends to isolate arguments
        const nsdExecMatch = fullCmd.match(/\bnsd(?:\.exe)?["']?\s*(.*)$/i);
        if (nsdExecMatch) {
          const afterNsd = (nsdExecMatch[1] || '').trim();
          meta.arguments = afterNsd;
          meta.hasNoArguments = !afterNsd || afterNsd.length === 0;
        } else {
          meta.arguments = '';
          meta.hasNoArguments = true;
        }
      }

      const crashPidMatch = text.match(/-crashpid\s+([0-9a-fA-Fx]+|\d+)/i);
      if (crashPidMatch) meta.crashPid = crashPidMatch[1];

      const crashTidMatch = text.match(/-crash(?:tid|tip)\s+([0-9a-fA-Fx]+|\d+)/i);
      if (crashTidMatch) meta.crashTid = crashTidMatch[1];

      const argsMatch = text.match(/(?:-panicdirect|-crashpid\s+[0-9a-fA-Fx\d]+|-crash(?:tid|tip)\s+[0-9a-fA-Fx\d]+)[^\r\n]*/i);
      if (argsMatch) meta.crashArgs = argsMatch[0].trim();

      return meta;
    }

    function extractSharedOsFieldsFromMmOs(text) {
      const result = {
        process: null,
        pid: null,
        tid: null,
        staticHangVirtualThread: null,
        staticHangNativeThread: null,
        staticHangVThreadId: null,
        staticHangVThreadRaw: null,
        staticHangNativeTid: null,
        staticHangNativeRaw: null,
        staticHangLastId: null,
        faultRecoveryTid: null,
        staticHangLine: null,
        rawSection: ''
      };

      if (!text) return result;

      const mmHeader = /Notes\s+Data\s*->\s*OS\s+Data\s*->\s*MM\/OS\s+Structure\s+Information/i;
      const mmMatch = text.match(new RegExp(mmHeader.source + '[\\s\\S]*?(?=<@@|###|$)', 'i'));
      if (mmMatch) {
        result.rawSection = mmMatch[0].trim();
      }

      const lines = (result.rawSection || text).split(/\r?\n/);
      for (const line of lines) {
        if (/StaticHang\s*=/i.test(line) || /caused\s+Static\s+Hang/i.test(line)) {
          result.staticHangLine = line.trim();
          const staticHangIds = Array.from(line.matchAll(/\/(0x[0-9a-f]+)/gi), match => match[1]);
          if (staticHangIds.length > 0) {
            result.staticHangLastId = staticHangIds[staticHangIds.length - 1];
          }

          const vtMatch = line.match(/(?:Virtual\s+Thread|Vthread|VThread)\s*\[\s*([^\]]+)\s*\]/i);
          if (vtMatch) {
            result.staticHangVirtualThread = vtMatch[0].trim();
            result.staticHangVThreadRaw = vtMatch[1].trim();
            const segs = vtMatch[1].split(':').map(s => s.trim());
            if (segs.length >= 3) {
              result.process = segs[0];
              result.pid = segs[1];
              result.staticHangVThreadId = segs[2];
            } else if (segs.length === 2) {
              result.process = segs[0];
              result.staticHangVThreadId = segs[1];
            } else if (segs.length === 1) {
              result.staticHangVThreadId = segs[0];
            }
          }

          const ntMatch = line.match(/(?:Native\s+thread|PThread)\s*\[\s*([^\]]+)\s*\]/i);
          if (ntMatch) {
            result.staticHangNativeThread = ntMatch[0].trim();
            result.staticHangNativeRaw = ntMatch[1].trim();
            const ntSegs = ntMatch[1].split(':').map(s => s.trim());
            if (ntSegs.length >= 3) {
              if (!result.process) result.process = ntSegs[0];
              if (!result.pid) result.pid = ntSegs[1];
              result.staticHangNativeTid = ntSegs[2];
              result.tid = ntSegs[2];
            } else if (ntSegs.length === 2) {
              if (!result.process) result.process = ntSegs[0];
              result.staticHangNativeTid = ntSegs[1];
              result.tid = ntSegs[1];
            } else if (ntSegs.length === 1) {
              result.staticHangNativeTid = ntSegs[0];
              result.tid = ntSegs[0];
            }
          }
        }

        const pProc = line.match(/(?:^|\r?\n)\s*Panic\s+Process\s*[:=]\s*([^\r\n,]+)/i);
        if (pProc && pProc[1].trim()) result.process = pProc[1].trim();

        const pPid = line.match(/(?:^|\r?\n)\s*Panic\s+PID\s*[:=]\s*([0-9a-fA-Fx\d]+)/i);
        if (pPid && pPid[1].trim()) result.pid = pPid[1].trim();

        const pTid = line.match(/(?:^|\r?\n)\s*Panic\s+TID\s*[:=]\s*([0-9a-fA-Fx\d]+)/i);
        if (pTid && pTid[1].trim()) {
          result.tid = pTid[1].trim();
          if (!result.staticHangNativeTid) result.staticHangNativeTid = pTid[1].trim();
        }

        const frTid = line.match(/(?:^|\r?\n)\s*FaultRecovery_TID\s*[:=]\s*([0-9a-fA-Fx\d]+)/i);
        if (frTid && frTid[1].trim()) result.faultRecoveryTid = frTid[1].trim();
      }

      return result;
    }

    function extractFatalThreadHeaderInfo(text) {
      if (!text) return null;

      // Only search within Pass 1 (ignore Pass 2 onwards)
      let searchArea = text;
      const pass2Match = text.match(/(?:^|\r?\n)\s*(?:<@@[^\r\n]*?)?(?:###\s*)?PASS\s*[2-9]\b/i);
      if (pass2Match && pass2Match.index !== undefined) {
        searchArea = text.slice(0, pass2Match.index);
      }

      const lines = searchArea.split(/\r?\n/);
      for (const line of lines) {
        if (/FATAL\s+THREAD\s+with\s+STACK\s+FRAMES/i.test(line)) continue;
        if (/(?:###\s*)?PASS\s*[2-9]\b/i.test(line)) continue;

        const isFatal = /FATAL\s+THREAD/i.test(line) || /Panic/i.test(line);
        if (isFatal && (/###\s*thread/i.test(line) || /THREAD\s+\d+/i.test(line) || /\[.*:.*\]/.test(line))) {
          const bMatch = line.match(/\[\s*([^\]]+)\s*\]/);
          if (bMatch) {
            const segs = bMatch[1].split(':').map(s => s.trim());
            let proc = null, pid = null, tid = null;
            if (segs.length >= 3) {
              proc = segs[0];
              pid = segs[1];
              tid = segs[2];
            } else if (segs.length === 2) {
              proc = segs[0];
              tid = segs[1];
            }
            return { proc, pid, tid, headerLine: line.trim() };
          }
        }
      }
      return null;
    }

    function extractPanicAndAbtermInfo(text) {
      if (!text) return {};
      const res = {};

      // 1. Direct Panic Process / PID / TID anywhere in the text
      const pProc = text.match(/(?:^|\r?\n)\s*Panic\s+Process\s*[:=]\s*([^\r\n,]+)/i);
      if (pProc && pProc[1].trim()) res.proc = pProc[1].trim();

      const pPid = text.match(/(?:^|\r?\n)\s*Panic\s+PID\s*[:=]\s*([0-9a-fA-Fx\d]+)/i);
      if (pPid && pPid[1].trim()) res.pid = pPid[1].trim();

      const pTid = text.match(/(?:^|\r?\n)\s*Panic\s+TID\s*[:=]\s*([0-9a-fA-Fx\d]+)/i);
      if (pTid && pTid[1].trim()) res.tid = pTid[1].trim();

      // 2. Abterm message matching (e.g., "Server process C:\Domino\nUpdate.exe (pid 4892) has terminated abnormally")
      const abtermMatch = text.match(/(?:process\s+|task\s+)?([a-zA-Z0-9_\-\.\/\\]+)?(?:\.exe)?\s*(?:\(\s*(?:pid\s*[:=]?\s*)?([0-9a-fA-Fx\d]+)\s*\)|\[\s*([^:\]]+)(?:\s*:\s*([0-9a-fA-Fx\d]+))?\s*\])?\s*has\s+terminated\s+abnormally/i);
      if (abtermMatch) {
        let candProc = abtermMatch[1] || abtermMatch[3];
        let candPid = abtermMatch[2] || abtermMatch[4];
        if (candProc) {
          candProc = candProc.split(/[\\\/]/).pop().replace(/\.exe$/i, '').trim();
          if (!res.proc && candProc && !/^(the|server|a|process|task)$/i.test(candProc)) {
            res.proc = candProc;
          }
        }
        if (candPid && !res.pid) {
          res.pid = candPid.trim();
        }
      }

      return res;
    }

    function cleanTask(str) {
      if (!str) return '';
      return String(str).toLowerCase().split(/[\\\/]/).pop().replace(/\.exe$/i, '').trim();
    }

    function getTaskStems(task) {
      const clean = cleanTask(task);
      if (!clean) return [];
      const stems = new Set([clean]);
      if (clean.startsWith('n') && clean.length > 2) {
        stems.add(clean.slice(1));
      } else {
        stems.add('n' + clean);
      }
      return Array.from(stems);
    }

    function isOpenByAffectedProcess(openByStr, affectedProcess) {
      if (!openByStr || !affectedProcess) return false;
      const text = String(openByStr).trim();

      if (/^\[?\s*:\s*[0-9a-fA-Fx]*\s*\]?$/.test(text)) return false;
      if (/^\[?\s*0+\s*:\s*0*\s*\]?$/.test(text)) return false;
      if (!/[a-zA-Z]/.test(text)) return false;

      const targetStems = getTaskStems(affectedProcess);
      for (const stem of targetStems) {
        const escapedStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const wordRegex = new RegExp(`(?:^|[^a-zA-Z0-9_])${escapedStem}(?:$|[^a-zA-Z0-9_])`, 'i');
        if (wordRegex.test(text)) {
          return true;
        }
      }
      return false;
    }

    // Helper to strictly check for the exact Domino NSD semantic: By: [ <affected process>
    function isByAffectedProcessLine(line, affectedProcess) {
      if (!line || !affectedProcess) return false;
      const stems = getTaskStems(affectedProcess);
      for (const stem of stems) {
        const escStem = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Strictly matches By: [ <affected process> while allowing .exe, whitespace, colon, or closing bracket
        const byRegex = new RegExp(`(?:By|Opened\\s*By|Open\\s*By)\\s*[:=]?\\s*\\[\\s*["']?${escStem}(?:\\.exe)?(?::|\\s|\\]|$)`, 'i');
        if (byRegex.test(line)) {
          return true;
        }
      }
      return false;
    }

    function resolveCompletePath(rawPath, dataDir) {
      if (!rawPath) return null;
      let clean = rawPath.trim()
        .replace(/^[\[\(]\s*\d+\s*[\]\)]\s*/, '')
        .replace(/^(?:(?:Db)?Path|Database|File|Name|FullPath)\s*[:=]\s*/i, '')
        .replace(/^[("'\s]+|[)"'\s,;]+$/g, '')
        .trim();
      if (!clean) return null;

      // Verify valid Domino database extension
      if (!/\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)$/i.test(clean)) return null;

      const isAbsolute = /^[A-Za-z]:\\|^\/|^\\\\/.test(clean);
      if (!isAbsolute && dataDir) {
        const sep = dataDir.includes('/') ? '/' : '\\';
        const cleanDataDir = dataDir.replace(/[\\\/]+$/, '');
        const cleanRel = clean.replace(/^[\\\/]+/, '');
        clean = cleanDataDir + sep + cleanRel;
      }

      clean = clean.replace(/\\\\+/g, '\\');
      return clean.length >= 4 ? clean : null;
    }

    function extractPathFromLine(line, dataDir) {
      if (!line) return null;
      let work = line.replace(/^\s*(?:\[\s*\d+\s*\]|\(\s*\d+\s*\)|\d+\s*[:\]]|Slot\s*\d+[:\s]*)/i, '').trim();

      // Case 1: Prefixed with DbPath: or Path: or Database:
      const pathPrefixMatch = work.match(/(?:(?:Db)?Path|Database|File)\s*[:=]\s*([^\s,;]+?\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf))\b/i);
      if (pathPrefixMatch && pathPrefixMatch[1]) {
        return resolveCompletePath(pathPrefixMatch[1], dataDir);
      }

      // Case 2: Windows Absolute path (e.g. C:\... or E:\...)
      const winAbsMatch = work.match(/[A-Za-z]:\\[^:\r\n\t*?"<>|]+?\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/i);
      if (winAbsMatch) {
        return resolveCompletePath(winAbsMatch[0], dataDir);
      }

      // Case 3: UNC Network path (e.g. \\server\share\...)
      const uncMatch = work.match(/\\\\[a-zA-Z0-9_\-.]+\\[^\r\n\t*?"<>|]+?\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/i);
      if (uncMatch) {
        return resolveCompletePath(uncMatch[0], dataDir);
      }

      // Case 4: UNIX Absolute path (e.g. /local/notesdata/...)
      const unixAbsMatch = work.match(/\/(?:[a-zA-Z0-9_\-. ]+\/)+[a-zA-Z0-9_\-. ]+\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/i);
      if (unixAbsMatch) {
        return resolveCompletePath(unixAbsMatch[0], dataDir);
      }

      // Case 5: Relative path ending in valid extension
      const relMatch = work.match(/(?:[a-zA-Z0-9_\-.]+[\\\/])*[a-zA-Z0-9_\-.]+\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/i);
      if (relMatch) {
        return resolveCompletePath(relMatch[0], dataDir);
      }

      return null;
    }

    // Extractor specifically targeting Notes Data -> NSF Data -> Open Databases for complete database paths
    function extractDatabasesFromNsfOpenDatabases(nsfOpenDbRaw, affectedProcess, dataDir) {
      if (!nsfOpenDbRaw || !affectedProcess) return [];
      const results = [];
      const lines = nsfOpenDbRaw.split(/\r?\n/);

      // Structure records as: { path: string, byLines: string[] }
      const records = [];
      let currentRecord = null;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || /^[-=]{4,}/.test(trimmed) || /^<@@/.test(trimmed)) continue;

        const isByLine = /(?:^|\s)(?:By|Opened\s*By|Open\s*By)\s*[:=]?\s*\[/i.test(trimmed);
        const hasDbExt = /\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/i.test(trimmed);
        const hasPathKeyword = /(?:(?:Db)?Path|Database|File)\s*[:=]/i.test(trimmed);
        const hasSlotIndicator = /^\s*(?:\[\s*\d+\s*\]|\(\s*\d+\s*\)|\d+\s*[:\]]|Slot\s*\d+)/i.test(trimmed);

        // Sub-case: Single line format containing both database path AND By: [ ... ]
        if (isByLine && hasDbExt) {
          if (isByAffectedProcessLine(trimmed, affectedProcess)) {
            const p = extractPathFromLine(trimmed, dataDir);
            if (p && !results.includes(p)) {
              results.push(p);
            }
          }
          currentRecord = null;
          continue;
        }

        // Sub-case: Standard By: [ ... ] line belonging to the active database entry
        if (isByLine) {
          if (currentRecord) {
            currentRecord.byLines.push(trimmed);
          }
          continue;
        }

        // Sub-case: New database path header line
        if (hasDbExt && (hasPathKeyword || hasSlotIndicator || !currentRecord || currentRecord.byLines.length > 0)) {
          const extractedPath = extractPathFromLine(trimmed, dataDir);
          if (extractedPath) {
            currentRecord = {
              path: extractedPath,
              byLines: []
            };
            records.push(currentRecord);
          }
        }
      }

      // STRICT VALIDATION: Keep ONLY records that contain a By: [ <affected process> entry
      records.forEach(rec => {
        const hasMatchingBy = rec.byLines.some(byL => isByAffectedProcessLine(byL, affectedProcess));
        if (hasMatchingBy && rec.path) {
          if (!results.includes(rec.path)) {
            results.push(rec.path);
          }
        }
      });

      return results;
    }

    function extractDatabasesByProcessAndThread(text, proc, pid, tid, vtData) {
      if (!text || !proc) return [];

      // Determine Domino Data Directory if logged (e.g. Directory=... in notes.ini or Server Info)
      const dataDirMatch = text.match(/(?:^|\r?\n)\s*Directory\s*=\s*([^\r\n]+)/i) ||
                           text.match(/(?:^|\r?\n)\s*(?:Domino\s+Data\s+Directory|Data\s+Directory)\s*[:=]\s*([^\r\n]+)/i);
      const dataDir = dataDirMatch ? dataDirMatch[1].trim() : '';

      // Primary & Exclusive Source: Notes Data -> NSF Data -> Open Databases
      const nsfOpenDbRaw = extractDelimited(text, /(?:Notes\s+Data\s*->\s*)?(?:NSF\s+Data\s*->\s*)?Open\s+Databases\b/i);
      if (nsfOpenDbRaw) {
        return extractDatabasesFromNsfOpenDatabases(nsfOpenDbRaw, proc, dataDir);
      }

      return [];
    }

    function extractCollectionsTouchedByProcess(text, proc) {
      if (!text) return { items: [], collectionUsersList: [], collectionsRaw: '' };

      const items = [];
      const collectionUsersList = [];
      const nifCollectionsByHandle = new Map();
      const nifCollectionsByNoteId = new Map();

      const nifCollsRaw = extractDelimited(text, /NIF\s+Data\s*->\s*NIF\s+Collections|^NIF\s+Collections\b/i);
      if (nifCollsRaw) {
        const lines = nifCollsRaw.split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || /^CollectionVB\b/i.test(trimmed) || /^[-=]{3,}/.test(trimmed)) continue;

          const collTokens = trimmed.replace(/[()]/g, '').trim().split(/\s+/);
          let rawHandle = '';
          let rest = trimmed.replace(/[()]/g, '').trim();

          const bracketMatch = rest.match(/^(\[\s*[0-9a-fA-Fx]+\s*\])/);
          if (bracketMatch) {
            rawHandle = bracketMatch[1];
            rest = rest.slice(bracketMatch[0].length).trim();
          } else {
            const firstToken = collTokens[0];
            rawHandle = firstToken;
            rest = rest.slice(firstToken.length).trim();
          }

          const cleanHandle = rawHandle.replace(/[{}\[\]\s]/g, '').toLowerCase();
          const tokens = rest.split(/\s+/);
          if (tokens.length >= 11) {
            const viewNoteId = tokens[0];
            const unid = tokens[1];
            const objid = tokens[2];
            const refCnt = tokens[3];
            const flags = tokens[4];
            const options = tokens[5];
            const corrupt = tokens[6];
            const deleted = tokens[7];
            const temp = tokens[8];
            const ns = tokens[9];
            const entries = tokens[10];
            const viewTitle = tokens.slice(11).join(' ').trim();

            const collObj = {
              collectionVb: rawHandle,
              cleanHandle,
              viewNoteId,
              unid,
              objid,
              refCnt,
              flags,
              options,
              corrupt,
              deleted,
              temp,
              ns,
              entries,
              viewTitle: viewTitle || 'Unnamed Collection',
              openBy: '',
              isProcessAssociated: false
            };

            items.push(collObj);
            if (cleanHandle) nifCollectionsByHandle.set(cleanHandle, collObj);
            if (viewNoteId && viewNoteId !== '-') nifCollectionsByNoteId.set(viewNoteId.toLowerCase(), collObj);
          }
        }
      }

      const nifUsersRaw = extractDelimited(text, /NIF\s+Data\s*->\s*NIF\s+Collection\s+Users|^NIF\s+Collection\s+Users\b/i);
      if (nifUsersRaw) {
        const lines = nifUsersRaw.split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || /^CollUserVB\b/i.test(trimmed) || /^[-=]{3,}/.test(trimmed)) continue;

          let rawCollUser = '-';
          let rawHColl = '-';
          let collId = '1';
          let rawCollVb = '-';
          let remote = 'NO';
          let oFlags = '0x0000';
          let viewNoteId = '-';
          let dataHdbFull = '-';
          let viewHdbFull = '-';
          let refCnt = '1';
          let sessionId = '-';
          let openBy = '-';

          const m = trimmed.match(/^(\[\s*[0-9a-fA-Fx]+\s*\]|\S+)\s+(\[\s*[0-9a-fA-Fx]+\s*\]|\S+)\s+(\d+|-)\s+(\[\s*[0-9a-fA-Fx]+\s*\]|\S+)\s+(YES|NO|\S+)\s+(0x[0-9a-fA-Fx]+|\S+)\s+([0-9a-fA-Fx]+|-)\s+(\S+)\s+(\S+)\s+(\d+|-)\s+(\S+)\s+(.+)$/i);
          if (m) {
            rawCollUser = m[1].trim();
            rawHColl = m[2].trim();
            collId = m[3].trim();
            rawCollVb = m[4].trim();
            remote = m[5].trim();
            oFlags = m[6].trim();
            viewNoteId = m[7].trim();
            dataHdbFull = m[8].trim();
            viewHdbFull = m[9].trim();
            refCnt = m[10].trim();
            sessionId = m[11].trim();
            openBy = m[12].trim();
          } else {
            const tokens = trimmed.split(/\s+/);
            if (tokens.length >= 12) {
              rawCollUser = tokens[0];
              rawHColl = tokens[1];
              collId = tokens[2];
              rawCollVb = tokens[3];
              remote = tokens[4];
              oFlags = tokens[5];
              viewNoteId = tokens[6];
              dataHdbFull = tokens[7];
              viewHdbFull = tokens[8];
              refCnt = tokens[9];
              sessionId = tokens[10];
              openBy = tokens.slice(11).join(' ').trim();
            }
          }

          const cleanCollVb = rawCollVb.replace(/[{}\[\]\s]/g, '').toLowerCase();
          const isTargetProc = proc ? isOpenByAffectedProcess(openBy, proc) : false;

          const userObj = {
            collUserVb: rawCollUser,
            hColl: rawHColl,
            collId,
            collectionVb: rawCollVb,
            cleanCollVb,
            remote,
            oFlags,
            viewNoteId,
            dataHdbFull,
            viewHdbFull,
            refCnt,
            sessionId,
            openBy,
            isProcessAssociated: isTargetProc
          };

          collectionUsersList.push(userObj);

          let parentColl = nifCollectionsByHandle.get(cleanCollVb);
          if (!parentColl && viewNoteId && viewNoteId !== '-') {
            parentColl = nifCollectionsByNoteId.get(viewNoteId.toLowerCase());
          }

          if (parentColl) {
            if (!parentColl.openBy || parentColl.openBy === '-') {
              parentColl.openBy = openBy;
            }
            if (isTargetProc) {
              parentColl.isProcessAssociated = true;
            }
          }
        }
      }

      return {
        items,
        collectionUsersList,
        collectionsRaw: (nifCollsRaw || '') + (nifUsersRaw ? '\n\n' + nifUsersRaw : '')
      };
    }

    function extractHandleTableInfoForProcess(text, proc, pid) {
      if (!text) return '';
      const lines = text.split(/\r?\n/);
      let bestSection = '';
      let bestScore = -1;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = line.match(/Handle\s+Table\s+Info\s*::\s*\[\s*([^\]]+)\s*\]/i);
        if (match) {
          const inner = match[1];
          const parts = inner.split(':').map(s => s.trim());
          const candProc = parts[0] || '';
          const candPid = parts[1] || '';

          let score = 0;
          if (procsMatch(proc, candProc)) score += 50;
          if (pidsMatch(pid, candPid)) score += 50;

          if (score > 0 && score > bestScore) {
            const captured = [match[0].trim()];
            let j = i + 1;
            while (j < lines.length) {
              const cur = lines[j];
              if (/<@@|@@>|^\s*###/i.test(cur)) break;
              if (/Handle\s+Table\s+Info\s*::/i.test(cur)) break;
              captured.push(cur);
              j++;
            }
            bestScore = score;
            bestSection = captured.join('\n').trim();
          }
        }
      }

      return bestSection;
    }

    function parseMemoryPoolLine(trimmed) {
      if (!trimmed || trimmed.startsWith('<@@') || trimmed.startsWith('---')) return null;
      if (/^\s*TYPE\s*[:\s]/i.test(trimmed)) return null;

      let normalized = trimmed.replace(/\s*:\s*/, ' ').replace(/([<>])\s+(\d)/g, '$1$2');
      const tokens = normalized.split(/\s+/);
      if (tokens.length >= 9) {
        const last = tokens.length - 1;
        const freePct = tokens[last];
        const usedPct = tokens[last - 1];
        const overhead = tokens[last - 2];
        const frag = tokens[last - 3];
        const free = tokens[last - 4];
        const alloc = tokens[last - 5];
        const size = tokens[last - 6];
        const count = tokens[last - 7];

        if (/^[\d,]+$/.test(count.replace(/,/g, '')) && /^[\d,]+$/.test(size.replace(/,/g, ''))) {
          const type = tokens.slice(0, last - 7).join(' ');
          return {
            type,
            count,
            size,
            alloc,
            free,
            frag,
            overhead,
            usedPct: usedPct.endsWith('%') ? usedPct : usedPct + '%',
            freePct: freePct.endsWith('%') ? freePct : freePct + '%'
          };
        }
      }
      return null;
    }

    // Comprehensive scanner that evaluates every thread stack in the NSD
    // and returns the thread with the highest number of valid stack frames
    function findLongestCallStackThread(text, targetPid = null, targetTid = null) {
      if (!text) return null;

      const lines = text.split(/\r?\n/);
      let longestThread = null;
      let maxFrames = 0;
      let currentThread = null;

      const finishThread = () => {
        const matchesTarget =
          (!targetPid || (currentThread?.pid && pidsMatch(currentThread.pid, targetPid))) &&
          (!targetTid || (currentThread?.tid && tidsMatch(currentThread.tid, targetTid)));
        if (currentThread && matchesTarget && currentThread.frames.length > maxFrames) {
          maxFrames = currentThread.frames.length;
          longestThread = {
            processName: currentThread.processName,
            pid: currentThread.pid,
            tid: currentThread.tid,
            frameCount: currentThread.frames.length,
            headerLine: currentThread.headerLine,
            stackText: currentThread.frames.join('\n')
          };
        }
        currentThread = null;
      };

      const parseThreadHeader = line => {
        const unixPstackMatch = line.match(/^\s*######\s*thread\s+(\d+\/\d+)\s*::\s*([^,]+),\s*pid=(0x[0-9a-f]+|\d+),\s*(?:lwp=(0x[0-9a-f]+|\d+),\s*)?tid=(0x[0-9a-f]+|\d+)/i);
        if (unixPstackMatch) {
          return {
            processName: unixPstackMatch[2].trim(),
            pid: unixPstackMatch[3],
            tid: unixPstackMatch[5] || unixPstackMatch[4]
          };
        }

        const aixMatch = line.match(/^\s*#+\s*thread\s+(\d+)(?:\/\d+)?\s*::\s*([^\s,]+)\s+pid\s*=\s*(0x[0-9a-f]+|\d+)[^\r\n]*?\bpthr-id\s*=\s*(0x[0-9a-f]+|\d+)/i);
        if (aixMatch) {
          return {
            processName: aixMatch[2],
            pid: aixMatch[3],
            tid: aixMatch[4]
          };
        }

        const linuxMatch = line.match(/^\s*Thread\s+(\S+)\s+\(Thread\s+.+?\(LWP\s+([^)]+)\)\)\s*:/i) ||
                           line.match(/^\s*Thread\s+(\S+)\s+\(LWP\s+([^)]+)\)\s*:/i);
        if (linuxMatch) {
          const processMatch = line.match(/\b(?:process|task)\s*[:=]\s*([^\s,;)]+)/i);
          const pidMatch = line.match(/\bpid\s*[:=]\s*(0x[0-9a-f]+|\d+)/i);
          return {
            processName: processMatch?.[1] || null,
            pid: pidMatch?.[1] || null,
            tid: linuxMatch[2].trim()
          };
        }

        if (!(/^\s*#+\s*thread\s+\d+/i.test(line) ||
              /^\s*Thread\s+\S+\s+\(/i.test(line) ||
              /^###\s*FATAL\s+THREAD/i.test(line) ||
              /^(?:FATAL\s+)?THREAD\s+\d+\s*\[/i.test(line))) {
          return null;
        }

        let processName = null;
        let pid = null;
        let tid = null;
        const bracketMatch = line.match(/\[\s*([^\]]+)\s*\]/);
        if (bracketMatch) {
          const parts = bracketMatch[1].split(':').map(part => part.trim());
          if (parts.length >= 3) {
            processName = parts[0];
            pid = parts[1];
            tid = parts[2];
          } else if (parts.length === 2) {
            processName = parts[0];
            tid = parts[1];
          }
        }
        return { processName, pid, tid };
      };

      const isStackFrame = line => {
        const trimmed = line.trim();
        return /^@\[\s*\d+\s*\]\s+0x[0-9a-f]{4,}\b/i.test(trimmed) ||
               /^#\d+\s+(?:0x[0-9a-f]{4,}\b|(?:0x)?[0-9a-f]{4,}\s+.*\bin\b)/i.test(trimmed) ||
               /^0x[0-9a-f]{4,}\b\s+(?:in\b|<|\(|[A-Za-z_$])/i.test(trimmed) ||
               /^(?:\/\S+|[A-Za-z0-9_.-]+\.so(?:\.\d+)*|[A-Za-z0-9_.-]+)\([^)\r\n]*\)\s+\[0x[0-9a-f]{4,}\]/i.test(trimmed) ||
               /^[\w.$@:+~/-]+\s*(?:\([^)\r\n]*\))?\s+at\s+0x[0-9a-f]{4,}\b/i.test(trimmed) ||
               /^[\w.$@:+~/-]+![\w.$@:+~/-]+\s*(?:\+\s*0x[0-9a-f]+)?\s+\[?0x[0-9a-f]{4,}\]?/i.test(trimmed);
      };

      const enrichThreadInfo = (threadInfo, headerIndex) => {
        const enriched = { ...threadInfo };
        const start = Math.max(0, headerIndex - 30);
        for (let i = headerIndex - 1; i >= start; i--) {
          const nativeThread = lines[i].match(/\bNative thread\s*\[\s*([^:\]]+):([^:\]]+):([^\]]+)\]/i);
          if (!nativeThread) continue;

          const nativeTid = nativeThread[3].trim();
          if (enriched.tid && !tidsMatch(enriched.tid, nativeTid)) continue;
          enriched.processName = enriched.processName || nativeThread[1].trim();
          enriched.pid = enriched.pid || nativeThread[2].trim();
          enriched.tid = enriched.tid || nativeTid;
          break;
        }
        return enriched;
      };

      if (targetPid || targetTid) {
        const delimiter = /^\s*#{20,}\s*$/;
        let matchedDelimitedStack = null;
        const delimiterIndexes = [];
        const threadHeaders = [];
        for (let i = 0; i < lines.length; i++) {
          if (delimiter.test(lines[i])) delimiterIndexes.push(i);
          const threadInfo = parseThreadHeader(lines[i]);
          if (threadInfo) threadHeaders.push({ index: i, threadInfo });
        }

        for (const { index: headerIndex, threadInfo } of threadHeaders) {
          const enrichedThread = enrichThreadInfo(threadInfo, headerIndex);
          const matchesTarget =
            (!targetPid || (enrichedThread.pid && pidsMatch(enrichedThread.pid, targetPid))) &&
            (!targetTid || (enrichedThread.tid && tidsMatch(enrichedThread.tid, targetTid)));
          if (!matchesTarget) continue;

          const nextThread = threadHeaders.find(header => header.index > headerIndex);
          const nextThreadIndex = nextThread?.index ?? lines.length;
          const precedingDelimiters = delimiterIndexes.filter(index => index < headerIndex);
          const firstDelimiter = precedingDelimiters[precedingDelimiters.length - 1];
          const stackStart = firstDelimiter === undefined ? headerIndex : firstDelimiter + 1;
          const followingDelimiters = delimiterIndexes.filter(index =>
            index >= (firstDelimiter ?? headerIndex) && index < nextThreadIndex
          );
          const thirdDelimiter = followingDelimiters[2];
          const secondDelimiter = followingDelimiters[1];
          const stackEnd = thirdDelimiter === undefined ? nextThreadIndex : thirdDelimiter;
          const completeStackLines = lines.slice(stackStart, stackEnd).filter((line, offset) =>
            !delimiter.test(line) || stackStart + offset === secondDelimiter
          );
          const stackContentLines = completeStackLines.filter(line =>
            line.trim() && !parseThreadHeader(line)
          );
          if (!stackContentLines.length) continue;

          const candidate = {
            processName: enrichedThread.processName,
            pid: enrichedThread.pid,
            tid: enrichedThread.tid,
            frameCount: completeStackLines.filter(isStackFrame).length || stackContentLines.length,
            headerLine: lines[headerIndex].trim(),
            stackText: completeStackLines.join('\n').trim()
          };
          if (!matchedDelimitedStack || candidate.frameCount > matchedDelimitedStack.frameCount) {
            matchedDelimitedStack = candidate;
          }
        }

        if (matchedDelimitedStack) return matchedDelimitedStack;
      }

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        const threadInfo = parseThreadHeader(line);

        if (threadInfo) {
          finishThread();
          currentThread = {
            ...enrichThreadInfo(threadInfo, i),
            headerLine: trimmed,
            frames: []
          };
          continue;
        }

        if (!currentThread) continue;

        if (/^<@@/i.test(line) || /^\*\*\s*VThread/i.test(line) || /^\s*(?:###\s*)?PASS\s*[2-9]\b/i.test(line)) {
          finishThread();
          continue;
        }

        // AIX wraps each thread stack in separator lines; the first follows its metadata.
        if (/^\s*#{6,}\s*$/.test(line) || /^\s*[-=]{6,}\s*$/.test(line)) {
          if (currentThread.frames.length > 0) finishThread();
          continue;
        }

        if (isStackFrame(line)) currentThread.frames.push(trimmed);
      }

      finishThread();

      let frames = [];
      let startLine = -1;
      const finishUnheadedStack = () => {
        if (!targetPid && !targetTid && frames.length > maxFrames) {
          let headerLine = '';
          let threadInfo = { processName: null, pid: null, tid: null };
          for (let j = Math.max(0, startLine - 30); j < startLine; j++) {
            const parsedHeader = parseThreadHeader(lines[j]);
            if (parsedHeader) {
              headerLine = lines[j].trim();
              threadInfo = { ...threadInfo, ...parsedHeader };
            }
          }
          threadInfo = enrichThreadInfo(threadInfo, startLine);
          maxFrames = frames.length;
          longestThread = {
            ...threadInfo,
            frameCount: frames.length,
            headerLine,
            stackText: frames.join('\n')
          };
        }
        frames = [];
        startLine = -1;
      };

      for (let i = 0; i < lines.length; i++) {
        if (isStackFrame(lines[i])) {
          if (startLine < 0) startLine = i;
          frames.push(lines[i].trim());
        } else if (frames.length > 0) {
          finishUnheadedStack();
        }
      }
      finishUnheadedStack();

      return longestThread;
    }

    function extractStackFramesDump(text, threadId, proc, pid) {
      if (!text) return { stackText: 'No fatal thread call stack identified.', matchedHeader: '' };

      // Strictly isolate Pass 1: truncate at the start of Pass 2, Pass 3, or subsequent passes
      let pass1Text = text;
      const pass2Match = text.match(/(?:^|\r?\n)\s*(?:<@@[^\r\n]*?)?(?:###\s*)?PASS\s*[2-9]\b/i);
      if (pass2Match && pass2Match.index !== undefined) {
        pass1Text = text.slice(0, pass2Match.index);
      }

      const lines = pass1Text.split(/\r?\n/);
      let collecting = false;
      let matchedHeader = '';
      const capturedLines = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!collecting) {
          // Ignore summary blocks and any subsequent pass lines
          if (/FATAL\s+THREAD\s+with\s+STACK\s+FRAMES/i.test(line)) {
            continue;
          }
          if (/(?:###\s*)?PASS\s*[2-9]\b/i.test(line)) {
            continue;
          }

          // Match Pass 1 Fatal Thread Header semantics
          const isFatalThreadHeader = /FATAL\s+THREAD\s+(?:\(\s*Panic\s*\)|\d+)/i.test(line) ||
                                     (/^###\s*thread\s+\d+/i.test(line) && /FATAL\s+THREAD/i.test(line)) ||
                                     (/^FATAL\s+THREAD\s+\d+\s*\[/i.test(line)) ||
                                     (/(?:###\s*)?PASS\s*1\s*:[^\r\n]*FATAL\s+THREAD/i.test(line)) ||
                                     (/FATAL\s+THREAD/i.test(line) && /Panic/i.test(line));

          if (isFatalThreadHeader) {
            let matches = true;
            if (proc || pid || threadId) {
              const segMatch = line.match(/\[\s*([^\]]+)\s*\]/);
              if (segMatch) {
                const segs = segMatch[1].split(':').map(s => s.trim());
                if (proc && segs[0] && !procsMatch(proc, segs[0])) matches = false;
                if (pid && segs[1] && !pidsMatch(pid, segs[1])) matches = false;
                if (threadId && segs[2] && !tidsMatch(threadId, segs[2])) matches = false;
              }
            }

            if (matches) {
              collecting = true;
              matchedHeader = trimmed;
              continue;
            }
          }
        } else {
          // Stop collection on the next thread, pass 2 marker, section delimiter, or virtual thread
          if (/^###\s*thread/i.test(line) ||
              /^###\s*PASS\s*[1-9]/i.test(line) ||
              /^PASS\s*[1-9]/i.test(line) ||
              /^<@@/i.test(line) ||
              /^\*\*\s*VThread/i.test(line)) {
            break;
          }

          if (trimmed.startsWith('@[') || /^[0-9a-fA-Fx]+\s+/i.test(trimmed) || /!|\+/i.test(trimmed)) {
            capturedLines.push(trimmed);
          } else if (trimmed && !/^\s*[-=]{4,}/.test(trimmed)) {
            capturedLines.push(trimmed);
          }
        }
      }

      return {
        stackText: capturedLines.join('\n').trim() || 'No fatal thread stack frames identified in Pass 1.',
        matchedHeader
      };
    }

    // Parser for "Stack frames Dump" section: locates Pass 2, extracts content inside | ... |, and removes '....'
    function extractPass2StackFramesDump(text) {
      if (!text) return { rawText: '', frames: [] };

      // 1. Locate PASS 2
      const pass2Match = text.match(/(?:^|\r?\n)\s*(?:<@@[^\r\n]*?)?(?:###\s*)?PASS\s*2\b/i);
      if (!pass2Match || pass2Match.index === undefined) {
        return { rawText: '', frames: [] };
      }

      const pass2Start = pass2Match.index;
      let pass2Text = text.slice(pass2Start);

      // 2. Isolate up to PASS 3 or next major section delimiter
      const nextSectionMatch = pass2Text.slice(pass2Match[0].length).match(/(?:^|\r?\n)\s*(?:###\s*PASS\s*[3-9]|<@@\s*[-=]*\s*(?!PASS\s*2)[^@]+@@>)/i);
      if (nextSectionMatch && nextSectionMatch.index !== undefined) {
        pass2Text = pass2Text.slice(0, pass2Match[0].length + nextSectionMatch.index);
      }

      // 3. Extract content inside pipes |, strip all '....' (4 dots), and clean
      const lines = pass2Text.split(/\r?\n/);
      const frames = [];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const p1 = line.indexOf('|');
        const p2 = line.lastIndexOf('|');

        if (p1 !== -1 && p2 > p1) {
          const inside = line.slice(p1 + 1, p2);
          // Remove all 4 dots '....'
          const cleaned = inside.replace(/\.{4}/g, '').trim();
          if (cleaned.length > 0) {
            // Check for address preceding the pipe if available (e.g., 0x00401000 | ....func |)
            const beforePipe = line.slice(0, p1).trim();
            const addrMatch = beforePipe.match(/0x[0-9a-fA-Fx]+|\b[0-9a-fA-Fx]{6,16}\b/);
            frames.push({
              raw: cleaned,
              address: addrMatch ? addrMatch[0] : '-'
            });
          }
        }
      }

      return {
        rawText: frames.map(f => f.raw).join('\n'),
        frames
      };
    }

    function findProcessNameInText(text, pid, tid) {
      if (!text) return null;
      if (pid) {
        const pidMatch = text.match(new RegExp(`\\[\\s*([a-zA-Z0-9_\\-\\.]+)\\s*:\\s*${pid}\\b`, 'i'));
        if (pidMatch && pidMatch[1]) return pidMatch[1].trim();
      }
      if (tid) {
        const tidMatch = text.match(new RegExp(`\\[\\s*([a-zA-Z0-9_\\-\\.]+)\\s*:[^:\\]]+:\\s*${tid}\\b`, 'i'));
        if (tidMatch && tidMatch[1]) return tidMatch[1].trim();
      }
      const fatalMatch = text.match(/FATAL\s+THREAD[^\n\[]*\[\s*([a-zA-Z0-9_\-\.]+)/i);
      if (fatalMatch && fatalMatch[1]) return fatalMatch[1].trim();
      return null;
    }

    function extractProcessHeapMemoryStatsForProcess(text, proc, pid) {
      if (!text) return { rows: [], rawText: '' };

      const lines = text.split(/\r?\n/);
      let bestSection = '';
      let bestScore = -1;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = line.match(/Process\s+Heap\s+Memory\s+Stats\s*::\s*\[\s*([^\]]+)\s*\]/i);
        if (match) {
          const inner = match[1];
          const parts = inner.split(':').map(s => s.trim());
          const candProc = parts[0] || '';
          const candPid = parts[1] || '';

          let score = 0;
          if (procsMatch(proc, candProc)) score += 50;
          if (pidsMatch(pid, candPid)) score += 50;

          if (score > 0 && score > bestScore) {
            const captured = [line.trim()];
            let j = i + 1;
            while (j < lines.length) {
              const cur = lines[j];
              if (/<@@|@@>|^\s*###/i.test(cur)) break;
              if (/Process\s+Heap\s+Memory\s+Stats\s*::/i.test(cur) && j !== i) break;
              if (/Handle\s+Table\s+Info\s*::/i.test(cur)) break;
              captured.push(cur);
              j++;
            }
            bestScore = score;
            bestSection = captured.join('\n').trim();
          }
        }
      }

      if (!bestSection && proc) {
        const cleanP = proc.replace(/\.exe$/i, '').trim();
        const escP = cleanP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const reg = new RegExp(`(Process\\s+Heap\\s+Memory\\s+Stats\\s*::\\s*\\[[^\\]]*?${escP}[^\\]]*?\\][\\s\\S]*?)(?=<@@|@@>|###|Process\\s+Heap\\s+Memory\\s+Stats|Handle\\s+Table|$)`, 'i');
        const m = text.match(reg);
        if (m && m[1]) {
          bestSection = m[1].replace(/^\s*[-=]+\s*@@>/, '').trim();
        }
      }

      const rows = [];
      const sectionLines = (bestSection || '').split(/\r?\n/);
      sectionLines.forEach(l => {
        const pool = parseMemoryPoolLine(l.trim());
        if (pool) rows.push(pool);
      });

      return {
        rows,
        rawText: bestSection || `No Process Heap Memory Stats found for process ${proc} [PID: ${pid}].`
      };
    }

    function extractServerNameFromServerInfo(text) {
      if (!text) return null;
      const sInfoRaw = extractDelimited(text, /(?:Notes\s+)?Server\s+Data\s*->\s*Server\s+Info|^Server\s+Info\b/i);
      if (sInfoRaw) {
        const lines = sInfoRaw.split(/\r?\n/);
        for (const line of lines) {
          const m = line.trim().match(/^Server\s*Name\s*[:=]\s*(.+)$/i);
          if (m && m[1].trim()) {
            return m[1].trim();
          }
        }
      }
      const directMatch = text.match(/^\s*ServerName\s*[:=]\s*([^\r\n]+)/im);
      if (directMatch && directMatch[1].trim()) {
        return directMatch[1].trim();
      }
      return null;
    }

    function extractTop10MemoryForProcess(text, proc, pid) {
      if (!text || (!proc && !pid)) return { sections: [], rawText: '' };

      const lines = text.split(/\r?\n/);
      const sections = [];
      const capturedRawLines = [];

      let inTargetSection = false;
      let currentSection = null;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        // Check for Top 10 Memory Block Usage header
        // Strictly exclude (Shared) memory tables, as they belong to Client or Server info
        if (/Top\s+10\s+Memory\s+Block\s+Usage/i.test(line) && !/\(Shared\)/i.test(line)) {
          // Look for bracketed process and PID: :: [ <proc> : <pid> ] or [ <proc> ]
          const bracketMatch = line.match(/::\s*\[\s*([^:\]]+)(?:\s*:\s*([^\]]+))?\s*\]/i) ||
                               line.match(/\[\s*([^:\]]+)(?:\s*:\s*([0-9a-fA-Fx\d]+))\s*\]/i);

          if (bracketMatch) {
            const candProc = bracketMatch[1].trim();
            const candPid = bracketMatch[2] ? bracketMatch[2].trim() : '';

            // Strictly check if this section belongs to the affected process
            const matchesProc = proc && procsMatch(proc, candProc);
            const matchesPid = pid && candPid && pidsMatch(pid, candPid);

            let isTarget = false;
            if (proc && pid) {
              if (matchesProc && matchesPid) isTarget = true;
              else if (matchesProc && !candPid) isTarget = true;
              else if (matchesPid && !candProc) isTarget = true;
              else if (matchesProc) isTarget = true;
            } else if (proc) {
              isTarget = Boolean(matchesProc);
            } else if (pid) {
              isTarget = Boolean(matchesPid);
            }

            if (isTarget) {
              if (currentSection && currentSection.rows.length > 0) {
                sections.push(currentSection);
              }

              // Extract category description (e.g. by Total Size, by Count, etc.)
              let catName = 'Top 10 Memory Block Usage';
              const catMatch = line.match(/Top\s+10\s+Memory\s+Block\s+Usage(?:[^\r\n:]*?->\s*([^\r\n:]+?)|(?:\s+(?:by\s+)?([^\r\n:]+?)))?\s*::/i);
              if (catMatch) {
                const subCat = (catMatch[1] || catMatch[2] || '').trim();
                if (subCat && !/^\s*\[/.test(subCat)) {
                  catName = 'Top 10 Memory Block Usage ' + (subCat.toLowerCase().startsWith('by') ? subCat : 'by ' + subCat);
                }
              }

              const isCountFirst = /by\s+count/i.test(catName);

              currentSection = {
                categoryName: catName,
                processName: candProc || proc,
                pid: candPid || pid,
                isCountFirst,
                rows: [],
                rawLines: [line]
              };

              inTargetSection = true;
              capturedRawLines.push(line);
              continue;
            } else {
              // Section belongs to another process; close any active section and ignore
              if (currentSection && currentSection.rows.length > 0) {
                sections.push(currentSection);
                currentSection = null;
              }
              inTargetSection = false;
            }
          }
        }

        if (inTargetSection && currentSection) {
          // Check for section termination (next section tag, next thread, or distinct section boundary)
          if (/^\s*<@@/i.test(line) || /^\s*###/i.test(line)) {
            sections.push(currentSection);
            currentSection = null;
            inTargetSection = false;
            continue;
          }

          // If another Top 10 header begins
          if (/Top\s+10\s+Memory\s+Block\s+Usage/i.test(line) && /::/i.test(line)) {
            sections.push(currentSection);
            currentSection = null;
            inTargetSection = false;
            i--; // re-evaluate on next iteration
            continue;
          }

          // Other major section boundaries
          if (/^(?:Process\s+Heap|Handle\s+Table|Notes\s+Data|System\s+Data|Virtual\s+Thread|\*\*)/i.test(trimmed)) {
            sections.push(currentSection);
            currentSection = null;
            inTargetSection = false;
            continue;
          }

          currentSection.rawLines.push(line);
          capturedRawLines.push(line);

          // Check if line is column header line to determine column order
          if (/\bType\b/i.test(trimmed) && (/\bSize\b/i.test(trimmed) || /\bCount\b/i.test(trimmed) || /\bTypename\b/i.test(trimmed))) {
            const countIdx = trimmed.search(/\bCount\b/i);
            const sizeIdx = trimmed.search(/\b(?:Total)?Size\b/i);
            if (countIdx !== -1 && sizeIdx !== -1) {
              currentSection.isCountFirst = countIdx < sizeIdx;
            }
            continue;
          }

          // Parse actual memory block data rows
          // Examples:
          // 0x0120 4194304 12 BLK_ROUTER_MSGQUEUE
          // [0x0120] 4,194,304 12 BLK_ROUTER_MSGQUEUE
          // 0120h 4194304 12 BLK_ROUTER_MSGQUEUE
          // 0x0140 2097152 8 BLK_OPENED_NOTE
          // 0x0120 12 4194304 BLK_ROUTER_MSGQUEUE
          const tokens = trimmed.split(/\s+/);
          if (tokens.length >= 3) {
            const first = tokens[0].replace(/[\[\]]/g, '');
            const isHexType = /^0x[0-9a-fA-Fx]+$/i.test(first) || /^[0-9a-fA-Fx]{3,6}h?$/i.test(first);

            if (isHexType) {
              let count = '-';
              let totalSize = '-';
              let typename = '';

              const num1 = tokens[1].replace(/,/g, '');
              const num2 = tokens[2].replace(/,/g, '');

              if (tokens.length >= 4 && /^[\d\.]+$/.test(num1) && /^[\d\.]+$/.test(num2)) {
                if (currentSection.isCountFirst) {
                  count = num1;
                  totalSize = num2;
                } else {
                  totalSize = num1;
                  count = num2;
                }

                let remaining = tokens.slice(3);
                if (remaining.length > 1 && /^\d+(?:\.\d+)?%$/.test(remaining[0])) {
                  remaining = remaining.slice(1);
                }
                typename = remaining.join(' ');
              } else if (/^[\d\.]+$/.test(num1)) {
                if (currentSection.isCountFirst) {
                  count = num1;
                } else {
                  totalSize = num1;
                }
                typename = tokens.slice(2).join(' ');
              } else {
                typename = tokens.slice(1).join(' ');
              }

              currentSection.rows.push({
                type: first,
                totalSize,
                count,
                typename: typename || 'BLK_UNKNOWN'
              });
            }
          }
        }
      }

      if (currentSection && currentSection.rows.length > 0) {
        sections.push(currentSection);
      }

      return {
        sections,
        rawText: capturedRawLines.join('\n').trim()
      };
    }

    function tidsMatch(a, b) {
      if (!a || !b) return false;
      const sA = String(a).trim().toLowerCase().replace(/^0x/, '');
      const sB = String(b).trim().toLowerCase().replace(/^0x/, '');
      if (sA === sB) return true;
      if (sA.replace(/^0+/, '') === sB.replace(/^0+/, '')) return true;
      const decA = parseInt(sA, 10);
      const decB = parseInt(sB, 10);
      const hexA = parseInt(sA, 16);
      const hexB = parseInt(sB, 16);
      if (!isNaN(decA) && !isNaN(hexB) && decA === hexB) return true;
      if (!isNaN(hexA) && !isNaN(decB) && hexA === decB) return true;
      return false;
    }

    function pidsMatch(a, b) {
      if (!a || !b) return false;
      const sA = String(a).trim().toLowerCase().replace(/^0x/, '');
      const sB = String(b).trim().toLowerCase().replace(/^0x/, '');
      if (sA === sB) return true;
      if (sA.replace(/^0+/, '') === sB.replace(/^0+/, '')) return true;
      const decA = parseInt(sA, 10);
      const decB = parseInt(sB, 10);
      const hexA = parseInt(sA, 16);
      const hexB = parseInt(sB, 16);
      if (!isNaN(decA) && !isNaN(hexB) && decA === hexB) return true;
      if (!isNaN(hexA) && !isNaN(decB) && hexA === decB) return true;
      return false;
    }

    function procsMatch(a, b) {
      if (!a || !b) return true;
      const cleanA = String(a).trim().toLowerCase().replace(/\.exe$/i, '');
      const cleanB = String(b).trim().toLowerCase().replace(/\.exe$/i, '');
      return cleanA === cleanB || cleanA.includes(cleanB) || cleanB.includes(cleanA);
    }

    function extractVirtualThreadsForFatalThread(text, proc, pid, tid, fatalPt, vthreadId, vthreadRaw, nativeTid) {
      if (!text) return { items: [], rawText: '', matchedHeader: '', matchedPThread: '', vThreadId: null, pThreadId: null };
      const lines = text.split(/\r?\n/);
      const blocks = [];
      let currentBlock = null;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();

        // Delimiter detection: In Domino NSD, virtual threads are delimited by '**' (the next vthread)
        const isDoubleAsterisk = /^\s*\*{2,}/.test(line);
        const vtHeaderMatch = line.match(/^\s*(?:\*{1,3}\s*)?(?:Virtual\s+Thread|Vthread|VThread)\s*\[\s*([^\]]+)\s*\]/i) ||
                              (isDoubleAsterisk && line.match(/\[\s*([^\]]+)\s*\]/));

        if (vtHeaderMatch) {
          // If we were already in a block, close it because this '**' marks the delimiter for the next vthread
          if (currentBlock) {
            blocks.push(currentBlock);
          }
          currentBlock = {
            headerLine: line.trim(),
            mappedLine: '',
            vProc: '',
            vPid: '',
            vTid: '',
            pProc: '',
            pPid: '',
            pTid: '',
            resourceLines: []
          };

          const segs = vtHeaderMatch[1].split(':').map(s => s.trim());
          if (segs.length >= 3) {
            currentBlock.vProc = segs[0];
            currentBlock.vPid = segs[1];
            currentBlock.vTid = segs[2];
          } else if (segs.length === 2) {
            currentBlock.vProc = segs[0];
            currentBlock.vTid = segs[1];
          } else if (segs.length === 1) {
            currentBlock.vTid = segs[0];
          }
          continue;
        }

        // If the line starts with '**' but wasn't a header match, it is a delimiter marking the end of the current vthread
        if (isDoubleAsterisk) {
          if (currentBlock) {
            blocks.push(currentBlock);
            currentBlock = null;
          }
          continue;
        }

        if (currentBlock) {
          // End of section or next section marker
          if (/^<@@|^\s*###|^\s*[-=]{4,}/i.test(line)) {
            blocks.push(currentBlock);
            currentBlock = null;
            continue;
          }

          // If line is empty, verify if subsequent lines continue with dotted resources
          if (!trimmed) {
            let hasMoreResources = false;
            for (let k = i + 1; k < Math.min(i + 5, lines.length); k++) {
              const nextTrim = lines[k].trim();
              if (!nextTrim) continue;
              if (/^\.{1,3}/.test(nextTrim) || /\.Mapped\s+To/i.test(nextTrim)) {
                hasMoreResources = true;
              }
              break;
            }
            if (!hasMoreResources) {
              blocks.push(currentBlock);
              currentBlock = null;
            }
            continue;
          }

          // Check for .Mapped To line
          const pThreadMatch = line.match(/\.Mapped\s+To:\s*(?:Native\s+thread|PThread)?\s*\[\s*([^\]]+)\s*\]/i) ||
                               line.match(/Mapped\s+To:\s*\[\s*([^\]]+)\s*\]/i);
          if (pThreadMatch) {
            currentBlock.mappedLine = line.trim();
            const pSegs = pThreadMatch[1].split(':').map(s => s.trim());
            if (pSegs.length >= 3) {
              currentBlock.pProc = pSegs[0];
              currentBlock.pPid = pSegs[1];
              currentBlock.pTid = pSegs[2];
            } else if (pSegs.length === 2) {
              currentBlock.pProc = pSegs[0];
              currentBlock.pTid = pSegs[1];
            } else if (pSegs.length === 1) {
              currentBlock.pTid = pSegs[0];
            }
            continue;
          }

          // In Domino NSD, lines belonging to the vthread resource dump strictly start with dots (e.g. '.. SOBJ', '.. file', '...').
          // Do NOT put any line after the end of the current vthread that does not begin with dots.
          const isDottedLine = /^\s*\.{1,3}\s*\S/.test(line);
          if (isDottedLine) {
            const cleanResource = line.replace(/^\s*(?:\.{1,3}\s*)?/, '').trim();
            if (cleanResource) {
              currentBlock.resourceLines.push('    ' + cleanResource);
            }
          } else {
            // A non-dotted line indicates the current vthread has finished.
            // Close the block immediately so this next line is excluded.
            blocks.push(currentBlock);
            currentBlock = null;
          }
        }
      }

      if (currentBlock) blocks.push(currentBlock);

      if (blocks.length === 0) {
        return { items: [], rawText: '', matchedHeader: '', matchedPThread: '', vThreadId: null, pThreadId: null };
      }

      const targetNativeTid = (nativeTid || tid || '').trim();
      const targetVt = (vthreadId || '').trim();
      const targetProc = (proc || '').trim();
      const targetPid = (pid || '').trim();

      let bestBlock = null;
      let highestScore = -1;

      blocks.forEach(b => {
        let score = 0;
        const pMatch = procsMatch(targetProc, b.vProc || b.pProc);
        const pidMatch = pidsMatch(targetPid, b.vPid || b.pPid);
        const nativeMatch = tidsMatch(targetNativeTid, b.pTid);
        const vtMatch = tidsMatch(targetVt, b.vTid);

        if (pMatch && (b.vProc || b.pProc)) score += 20;
        if (pidMatch && (b.vPid || b.pPid)) score += 30;
        if (nativeMatch && b.pTid) score += 60;
        if (vtMatch && b.vTid) score += 40;
        if (nativeMatch && vtMatch) score += 50;

        if (score > highestScore) {
          highestScore = score;
          bestBlock = b;
        }
      });

      if (!bestBlock) bestBlock = blocks[0];

      const items = bestBlock.resourceLines.map(r => ({ raw: r }));
      return {
        items,
        rawText: bestBlock.resourceLines.join('\n'),
        matchedHeader: bestBlock.headerLine,
        matchedPThread: bestBlock.mappedLine,
        vThreadId: bestBlock.vTid,
        pThreadId: bestBlock.pTid,
        vProc: bestBlock.vProc || bestBlock.pProc,
        vPid: bestBlock.vPid || bestBlock.pPid
      };
    }

    function parseDirectoryListingEntries(rawText, directory) {
      return rawText.split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        if (!trimmed || /^<@@|^<@{10,}>|^[-=| ]{3,}$/.test(trimmed) ||
            /^(?:directory|path)\s*[:=]\s*/i.test(trimmed) ||
            /^size\s+created\s+modified\s+path$/i.test(trimmed) ||
            /^(?:total\s+\d+|directory of\b|volume in drive\b|volume serial number\b)/i.test(trimmed)) {
          return null;
        }

        const windowsNsdEntry = trimmed.match(/^(DIR|\d[\d,]*)\s+(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\s+(\d{1,2}:\d{2})\s+(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\s+(\d{1,2}:\d{2})\s+(.+)$/i);
        if (windowsNsdEntry) {
          return {
            directory,
            name: windowsNsdEntry[6],
            type: windowsNsdEntry[1].toUpperCase() === 'DIR' ? 'Directory' : 'File',
            size: windowsNsdEntry[1].toUpperCase() === 'DIR' ? '' : windowsNsdEntry[1].replace(/,/g, ''),
            created: `${windowsNsdEntry[2]} ${windowsNsdEntry[3]}`,
            modified: `${windowsNsdEntry[4]} ${windowsNsdEntry[5]}`,
            details: trimmed
          };
        }

        const unixEntry = trimmed.match(/^([bcdlps-][rwxStTs-]{9})\s+\d+\s+(\S+)\s+(\S+)\s+(\d+)\s+([A-Za-z]{3}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4}))\s+(.+)$/);
        if (unixEntry) {
          return {
            directory,
            name: unixEntry[6],
            type: unixEntry[1][0] === 'd' ? 'Directory' : unixEntry[1][0] === 'l' ? 'Link' : 'File',
            size: unixEntry[4],
            created: '',
            modified: unixEntry[5],
            details: trimmed
          };
        }

        const windowsEntry = trimmed.match(/^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\s+(\d{1,2}:\d{2}\s*[AP]M)\s+(<DIR>|\d[\d,]*)\s+(.+)$/i);
        if (windowsEntry) {
          return {
            directory,
            name: windowsEntry[4],
            type: windowsEntry[3].toUpperCase() === '<DIR>' ? 'Directory' : 'File',
            size: windowsEntry[3].toUpperCase() === '<DIR>' ? '' : windowsEntry[3].replace(/,/g, ''),
            created: '',
            modified: `${windowsEntry[1]} ${windowsEntry[2]}`,
            details: trimmed
          };
        }

        return { directory, name: trimmed, type: '', size: '', created: '', modified: '', details: trimmed };
      }).filter(Boolean);
    }

    function extractDirectoryListings(text) {
      const candidates = [];
      const directoryListingLabel = /(?:\bdirector(?:y|ies)\b.*\b(?:list(?:ing)?s?|contents?|entries|files)\b|\b(?:list(?:ing)?s?|contents?)\s+of\s+(?:the\s+)?director(?:y|ies)\b)/i;
      const topLevelSections = [];
      const topLevelPattern = /^<@{10,}>\r?\nSection:\s*([^\r\n]+?)\r?\n<@{10,}>/gim;
      let sectionMatch;
      while ((sectionMatch = topLevelPattern.exec(text)) !== null) {
        topLevelSections.push({
          name: sectionMatch[1].trim(),
          start: topLevelPattern.lastIndex,
          end: text.length,
          headerStart: sectionMatch.index
        });
      }
      topLevelSections.forEach((section, index) => {
        if (topLevelSections[index + 1]) section.end = topLevelSections[index + 1].headerStart;
      });

      const addCandidate = (label, rawText) => {
        const raw = rawText.trim();
        if (!raw) return;
        candidates.push({ label: label.trim(), rawText: raw });
      };

      for (const section of topLevelSections) {
        const body = text.slice(section.start, section.end);
        if (directoryListingLabel.test(section.name)) {
          addCandidate(section.name, body);
          continue;
        }

        const subsectionPattern = /^<@@\s*(.*?)\s*@@>\s*$/gm;
        const subsections = [];
        let subsectionMatch;
        while ((subsectionMatch = subsectionPattern.exec(body)) !== null) {
          subsections.push({
            title: subsectionMatch[1].trim(),
            start: subsectionPattern.lastIndex,
            end: body.length,
            headerStart: subsectionMatch.index
          });
        }
        subsections.forEach((subsection, index) => {
          if (subsections[index + 1]) subsection.end = subsections[index + 1].headerStart;
        });
        subsections.filter(subsection => directoryListingLabel.test(subsection.title))
          .forEach(subsection => addCandidate(subsection.title, body.slice(subsection.start, subsection.end)));
      }

      const headingPattern = /^\s*(?:Directory\s+Listing|Directory\s+Contents|Directory\s+of)\s*(?::|->|-)?\s*([^\r\n]*)\r?\n/gim;
      let headingMatch;
      while ((headingMatch = headingPattern.exec(text)) !== null) {
        let end = text.length;
        const nextMarker = text.slice(headingPattern.lastIndex).search(/^(?:<@@|<@{10,}>|\s*(?:Directory\s+Listing|Directory\s+Contents|Directory\s+of)\b)/im);
        if (nextMarker >= 0) end = headingPattern.lastIndex + nextMarker;
        addCandidate(`Directory Listing ${headingMatch[1].trim()}`.trim(),
          text.slice(headingPattern.lastIndex, end));
      }

      const uniqueListings = new Map();
      for (const candidate of candidates) {
        const labelPath = candidate.label.match(/((?:[a-z]:[\\/]|\\\\|\/)[^\r\n"'<>]*?)["']?\s*$/i);
        const commandPath = candidate.rawText.match(/^\s*(?:\$?\s*(?:ls|dir|find|WRKLNK)\b[^\r\n]*?\s+)(?:["']?)([a-z]:[\\/][^\r\n"']+|\\\\[^\r\n"']+|\/[^\r\n"']+)/im);
        const bodyPath = candidate.rawText.match(/^\s*(?:directory|path)\s*[:=]\s*["']?([a-z]:[\\/][^\r\n"']+|\\\\[^\r\n"']+|\/[^\r\n"']+)/im);
        const directory = (labelPath?.[1] || commandPath?.[1] || bodyPath?.[1] || candidate.label)
          .trim().replace(/[\\/"']+$/, '');
        const key = `${directory.toLowerCase()}\n${candidate.rawText}`;
        if (uniqueListings.has(key)) continue;
        const entries = parseDirectoryListingEntries(candidate.rawText, directory);
        uniqueListings.set(key, { directory, rawText: candidate.rawText, entries });
      }
      return Array.from(uniqueListings.values());
    }

    function extractClientServerSections(text, platform = '') {
      const notesIniData = extractNotesIniData(text);
      const isIbmi = /\b(?:IBM\s*i|OS\/?400)\b/i.test(platform);
      const isUnixLike = /\b(?:UNIX|Linux|AIX|Solaris|SunOS)\b/i.test(platform);
      const currentProcs = isUnixLike ?
        extractDelimited(text, /<@@\s*OS\s+Process\s+Table\s*->\s*Current\s+Procs\s*@@>/i) :
        isIbmi ?
          extractDelimited(text, /<@@\s*OS\s+Process\s+Table\s*->\s*Current\s+process\s*@@>/i) :
        '';
      const processListRaw = isUnixLike || isIbmi ? currentProcs :
        extractDelimited(text, /(?:System\s+Data|OS\s+Data|System\s+Information|Notes\s+Data)\s*->\s*Process(?:es|\s*List)?|<@@\s*[-=]*\s*Processes\b|(?:Running\s+)?Process\s+List\s*::/i);
      const parsedProcessList = isUnixLike ?
        parseUnixProcessList(processListRaw) :
        parseProcessList(processListRaw, new Map());
      const activeUsers = isIbmi ?
        parseIbmiProcessUsers(processListRaw) :
        isUnixLike ?
        parseUniqueProcessUsers(processListRaw, parsedProcessList.rows) :
        parseActiveUsers(extractDelimited(text, /System\s+Data\s*->\s*Active\s+Users\b/i));
      const activeUsersByUid = new Map(activeUsers.rows.map(user => [user.uid, user.name]));
      if (isUnixLike) {
        parsedProcessList.rows.forEach(process => {
          process.activeUser = activeUsersByUid.get(process.uid) || '';
        });
      }
      const localDisks = isIbmi ?
        extractDelimited(text, /<@@\s*System\s+Information\s*->\s*System\s+Status\s+Information\s*@@>/i) :
        extractDelimited(text, isUnixLike ?
        /<@@\s*System\s+Information\s*->\s*Local\s+Disks\s*@@>/i :
        /System\s+Data\s*->\s*Local\s+Disks/i);
      const systemInfoRaw = isIbmi ?
        extractDelimited(text, /<@@\s*System\s+Information\s*->\s*System\s+Values\s*@@>/i) :
        isUnixLike ?
          extractBannerSection(text, 'System Information') :
          extractDelimited(text, /System\s+Data\s*->\s*System\s+Info/i);
      const systemInfoTable = isUnixLike ? parsePlatformSystemInformation(systemInfoRaw) : null;
      const memorySizeLine = isUnixLike ?
        systemInfoRaw.split(/\r?\n/).find(line => /^\s*Memory\s+size\s*:/i.test(line)) || '' :
        '';
      const memory = isUnixLike ?
        parseKeyValueSection(memorySizeLine) :
        isIbmi ?
          parseIbmiPtfGroups(extractDelimited(text, /<@@\s*System\s+Information\s*->\s*List\s+of\s+PTF\s+groups\s+on\s+the\s+system\s*@@>/i)) :
          parseKeyValueSection(extractDelimited(text, /Notes\s+Memory\s*->\s*Usage\s+Summary|Memory\s+Usage/i));
      const userEnvironment = isUnixLike ?
        extractDelimited(text, /<@@\s*Environment\s*->\s*Environment\s+for\s+User\s+notes\s*@@>/i) :
        isIbmi ?
          extractDelimited(text, /<@@\s*System\s+Information\s*->\s*LOTUS_SERVERS\s+Information\s*@@>/i) :
          extractDelimited(text, /System\s+Data\s*->\s*Environment\s*->\s*User\s+Environment/i);

      return {
        isIbmi,
        notesIni: notesIniData,
        directoryListings: extractDirectoryListings(text),
        lastLog: isIbmi ?
          extractIbmiConsoleEntries(text) :
          extractDelimited(text, /Last\s+Console\s+Log\s+Messages/i),
        joblog: isIbmi ?
          extractDelimited(text, /<@@\s*Environment\s*->\s*Job\s+log\s+of\s+current\s+job\s*@@>/i) :
          '',
        memory,
        processList: parsedProcessList,
        activeUsers,
        shutdownHangProcesses: parsePidNbfSection(extractDelimited(text, isUnixLike ?
          /<@@\s*Environment\s*->\s*pid\.nbf\s*@@>/i :
          isIbmi ?
            /<@@\s*Environment\s*->\s*pid\.nbf\s*@@>/i :
            /System\s+Data\s*->\s*Environment\s*->\s*[^@\r\n]*\bpid\.nbf\b/i)),
        localDisks: localDisks || 'No Disk Information',
        systemInfo: isUnixLike ? '' : systemInfoRaw || 'No System Information',
        systemInfoTable,
        userEnvironment: userEnvironment || 'No User Environment',
        serverInfos: parseKeyValueSection(extractDelimited(text, /Server\s+Data\s*->\s*Server\s+Info/i)),
        serverStats: parseServerStats(extractDelimited(text, /Server\s+Data\s*->\s*Server\s+Statistics/i)),
        sharedHandleTables: parseKeyValueSection(extractDelimited(text, /Handle\s+Table\s+Info\s*::\s*\(Shared\)/i)),
        sharedMemoryStats: parseSharedMemoryStatsSection(extractDelimited(text, /Shared\s+Memory\s+Stats\s*::\s*\(Shared\)/i)),
        top10Shared: parseTop10Shared(text)
      };
    }

    function parseIbmiProcessUsers(raw) {
      const users = new Map();
      const addUser = value => {
        const username = String(value || '').trim().replace(/[,:;]+$/, '');
        if (username && !/^(?:user|username|jobuser|userid)$/i.test(username)) {
          const key = username.toLowerCase();
          if (!users.has(key)) users.set(key, username);
        }
      };
      let columns = null;
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const fields = trimmed.split(/\s+/);
        const normalized = fields.map(field => field.toLowerCase().replace(/[^a-z]/g, ''));
        const userColumn = normalized.findIndex(field => /^(?:user|username|jobuser|userid)$/.test(field));
        const jobColumn = normalized.findIndex(field => /^(?:job|jobname|jobnumber|jobid)$/.test(field));
        if (userColumn >= 0 && jobColumn >= 0) {
          columns = { user: userColumn, fields: normalized };
          continue;
        }
        if (columns && fields.length >= columns.fields.length && !/^[-=]+$/.test(trimmed)) {
          addUser(fields[columns.user]);
        }

        const qualifiedJob = trimmed.match(/\b\d{1,6}\/([^/\s]+)\/[^\s,;]+/);
        if (qualifiedJob) addUser(qualifiedJob[1]);
        const explicitUser = trimmed.match(/\b(?:JOB\s+)?USER(?:NAME)?\s*[:=]\s*([^\s,;]+)/i);
        if (explicitUser) addUser(explicitUser[1]);
      }
      return {
        rows: [...users.values()].map(username => ({ uid: username, name: username, raw: username })),
        rawText: raw
      };
    }

    function parseIbmiPtfGroups(raw) {
      const lines = raw.split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !/^<@@|^@@>|^[-=]{3,}$/.test(line));
      const uniqueLines = [...new Set(lines)];
      return {
        items: uniqueLines.map(line => ({ parameter: 'PTF Group', value: line })),
        rawText: raw
      };
    }

    function extractIbmiConsoleEntries(text) {
      const consoleHeader = /^<@{10,}>\r?\nSection:\s*Domino Console Entries(?:\s*\(Time\s*[^)]*\))?\r?\n<@{10,}>/gim;
      const summaryHeader = /^<@{10,}>\r?\nSection:\s*Summary(?:\s*\(Time\s*[^)]*\))?\r?\n<@{10,}>/gim;
      const startMatch = consoleHeader.exec(text);
      if (!startMatch) return '';
      const contentStart = consoleHeader.lastIndex;
      summaryHeader.lastIndex = contentStart;
      const endMatch = summaryHeader.exec(text);
      return text.slice(contentStart, endMatch ? endMatch.index : text.length).trim();
    }

    function parseUnixProcessList(raw) {
      if (!raw) return { rows: [], rawText: '' };
      const lines = raw.split(/\r?\n/);
      let columns = null;
      const rows = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const fields = trimmed.split(/\s+/);
        const headerPidIndex = fields.findIndex(field => /^pid$/i.test(field));
        const headerPpidIndex = fields.findIndex(field => /^ppid$/i.test(field));
        if (headerPidIndex >= 0 && headerPpidIndex >= 0) {
          columns = fields.map(field => field.toLowerCase());
          continue;
        }
        if (!columns) continue;
        const pidIndex = columns.indexOf('pid');
        const ppidIndex = columns.indexOf('ppid');
        const usernameIndex = ['user', 'username', 'uid'].map(name => columns.indexOf(name)).find(index => index >= 0);
        if (usernameIndex === undefined || fields.length <= Math.max(pidIndex, ppidIndex)) continue;
        const commandIndex = ['cmd', 'command', 'args'].map(name => columns.indexOf(name)).find(index => index >= 0);
        const statusIndex = ['stat', 's'].map(name => columns.indexOf(name)).find(index => index >= 0);
        const timeIndex = columns.findIndex(name => /^(?:stime|start|time)$/.test(name));
        const username = fields[usernameIndex];
        const pid = fields[pidIndex];
        if (!/^\d+$/.test(pid) || !username) continue;
        rows.push({
          info: '',
          pid,
          ppid: fields[ppidIndex] || '-',
          uid: username,
          activeUser: username,
          stime: timeIndex === undefined || timeIndex < 0 ? '-' : fields[timeIndex] || '-',
          command: commandIndex === undefined || commandIndex < 0 ? '' : fields.slice(commandIndex).join(' '),
          status: statusIndex === undefined || statusIndex < 0 ? '' : fields[statusIndex] || '',
          raw: line
        });
      }
      return { rows, rawText: raw };
    }

    function parseUniqueProcessUsers(raw, processRows) {
      const users = new Map();
      for (const process of processRows) {
        const username = String(process.uid || '').trim();
        if (!username || username === '-') continue;
        if (!users.has(username.toLowerCase())) users.set(username.toLowerCase(), username);
      }
      return {
        rows: [...users.values()].map(username => ({ uid: username, name: username, raw: username })),
        rawText: raw
      };
    }

    function extractBannerSection(text, name) {
      const bannerPattern = /^<@{70,82}>\r?\nSection:\s*([^\r\n]+?)(?:\s*\((.*?)\))?\r?\n<@{70,82}>/gm;
      let match;
      while ((match = bannerPattern.exec(text)) !== null) {
        if (match[1].trim().toLowerCase() !== name.toLowerCase()) continue;
        const contentStart = bannerPattern.lastIndex;
        const nextSection = bannerPattern.exec(text);
        return text.slice(contentStart, nextSection ? nextSection.index : text.length).trim();
      }
      return '';
    }

    function parsePlatformSystemInformation(raw) {
      if (!raw) return [];
      const rows = [];
      const seenRows = new Set();
      const addRow = (item, details) => {
        const cleanDetails = String(details || '').trim();
        const key = `${item}\u0000${cleanDetails}`;
        if (cleanDetails && !seenRows.has(key)) {
          seenRows.add(key);
          rows.push({ item, details: cleanDetails });
        }
      };
      const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      let currentInterface = '';
      let inRoutes = false;

      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const next = lines[index + 1] || '';
        const interfaceMatch = line.match(/^(?:\d+:\s*)?([a-z][\w.-]*\d*):\s*(?:<[^>]*>|flags\s*=| mtu\b|$)/i);
        if (interfaceMatch && !/^(?:filesystem|device|command)$/i.test(interfaceMatch[1])) {
          currentInterface = interfaceMatch[1];
          addRow('Network interface', line);
          continue;
        }

        if (/^(?:uname(?:\s+-\S+)*|hostname|domainname|oslevel|lsb_release|cat\s+\/etc\/(?:os-release|redhat-release))\b/i.test(line)) {
          const result = next && !/^(?:uname|hostname|oslevel|netstat|ifconfig|ip\s+addr)\b/i.test(next) ? next : '';
          addRow(/oslevel/i.test(line) ? 'OS level' : /hostname/i.test(line) ? 'Hostname' : /uname/i.test(line) ? 'Kernel and architecture' : 'OS release', result ? `${line}\n${result}` : line);
          if (result) index++;
          continue;
        }

        if (/^(?:Linux|AIX|SunOS|Solaris|UNIX)\b/i.test(line)) {
          addRow('Kernel and architecture', line);
          continue;
        }
        if (/^(?:PRETTY_NAME|NAME|VERSION|VERSION_ID|ID|DISTRIB_DESCRIPTION)\s*=/i.test(line)) {
          addRow('OS release', line);
          continue;
        }
        if (/^(?:Architecture|Machine|CPU architecture)\s*[:=]/i.test(line) ||
            /\b(?:x86_64|amd64|i[3-6]86|aarch64|ppc64(?:le)?|powerpc|sparc(?:64)?|sun4[umd])\b/i.test(line)) {
          addRow('Architecture', line);
          continue;
        }
        if (/^(?:inet|inet6)\b|^inet\s+addr:/i.test(line)) {
          addRow(currentInterface ? `Address · ${currentInterface}` : 'Network address', line);
          continue;
        }
        if (/^(?:ether|lladdr|HWaddr)\b/i.test(line)) {
          addRow(currentInterface ? `MAC address · ${currentInterface}` : 'MAC address', line);
          continue;
        }
        if (/^(?:netstat\s+-r|routing\s+table|destination\s+gateway|kernel\s+ip\s+routing)/i.test(line)) {
          inRoutes = true;
          addRow('Network routing', line);
          continue;
        }
        if (inRoutes && /^(?:default|\S+\s+\S+\s+(?:UG|U|UH)\b)/.test(line)) {
          addRow('Network route', line);
          continue;
        }
        if (/^(?:processor\s*\d*|cpu(?:s| model)?|model name|number of processors)\s*[:=]/i.test(line)) {
          addRow('Processor', line);
        }
      }
      return rows;
    }

    // Comprehensive Notes.ini Extractor:
    // On Windows, Domino NSD outputs notes.ini under:
    // <@@ ------ System Data -> Environment -> <path>\notes.ini (Time ...) ------ @@>
    // It also supports generic Unix/Domino NSD variations and broad System Data -> Environment blocks.
    function extractNotesIniData(text) {
      if (!text) return { hasSection: false, items: [], rawText: 'None', iniPath: '' };

      let candidateText = '';
      let iniPath = '';

      // Pattern 1: Standard Windows NSD format:
      // <@@ ------ System Data -> Environment -> D:\lotus\domino\notes.ini (Time 08:17:19) ------ @@>
      const winEnvMatch = text.match(/<@@\s*[-=]*\s*System\s+Data\s*->\s*Environment\s*->\s*([^@\r\n]*?notes\.ini[^@\r\n]*?)@@>([\s\S]*?)(?=<@@|###|$)/i);
      if (winEnvMatch) {
        const rawPathHeader = winEnvMatch[1].trim();
        const timeMatch = rawPathHeader.match(/(.*?)(?:\s*\([^\)]*Time[^\)]*\)|\s*[-=]+|$)/i);
        iniPath = (timeMatch ? timeMatch[1] : rawPathHeader).replace(/^[-=\s]+|[-=\s]+$/g, '').trim();
        candidateText = winEnvMatch[2].trim();
      }

      // Pattern 2: Generic Environment / Server / Notes.ini headers
      if (!candidateText) {
        const envDataMatch = text.match(/<@@\s*[-=]*\s*(?:(?:Server|Environment|System)\s+Data\s*->\s*(?:Environment\s*->\s*)?([^@\r\n]*?notes\.ini[^@\r\n]*?)|Notes\.ini\s*(?:Configuration|Settings|Variables)?|(?:Server|Environment|System)\s+Data\s*->\s*Notes\.ini)[^@]*@@>([\s\S]*?)(?=<@@|###|$)/i);
        if (envDataMatch) {
          if (envDataMatch[1]) {
            const rawP = envDataMatch[1].trim();
            const tm = rawP.match(/(.*?)(?:\s*\([^\)]*Time[^\)]*\)|\s*[-=]+|$)/i);
            iniPath = (tm ? tm[1] : rawP).replace(/^[-=\s]+|[-=\s]+$/g, '').trim();
          }
          candidateText = (envDataMatch[2] || '').trim();
        }
      }

      // Pattern 3: Broader System Data -> Environment block containing [Notes]
      if (!candidateText) {
        const broadEnvSection = extractDelimited(text, /(?:System\s+Data\s*->\s*Environment\b|Section:\s*System\s+Data\s*->\s*Environment)/i);
        if (broadEnvSection && /\[Notes\]/i.test(broadEnvSection)) {
          const notesIdx = broadEnvSection.search(/\[Notes\]/i);
          if (notesIdx !== -1) {
            candidateText = broadEnvSection.slice(notesIdx).trim();
          }
        }
      }

      // Pattern 4: Fallback direct header check for any [Notes.ini] or notes.ini block
      if (!candidateText) {
        const directIniMatch = text.match(/<@@\s*[-=]*\s*[^\r\n@]*notes\.ini[^\r\n@]*@@>([\s\S]*?)(?=<@@|###|$)/i);
        if (directIniMatch) {
          candidateText = directIniMatch[1].trim();
        }
      }

      if (!candidateText) {
        return { hasSection: false, items: [], rawText: 'None', iniPath: '' };
      }

      const items = [];
      const lines = candidateText.split(/\r?\n/);

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('<@@') || trimmed.startsWith('---') || trimmed.startsWith('###')) continue;
        if (trimmed.startsWith(';') || trimmed.startsWith('#')) continue; // Skip comment lines
        if (/^\[Notes\]$/i.test(trimmed) || /^\[Notes\.ini\]$/i.test(trimmed)) continue; // Skip section tags

        const eqIdx = trimmed.indexOf('=');
        if (eqIdx !== -1) {
          const param = trimmed.slice(0, eqIdx).trim();
          const val = trimmed.slice(eqIdx + 1).trim();
          if (param) {
            items.push({ parameter: param, value: val });
          }
        } else {
          const colIdx = trimmed.indexOf(':');
          if (colIdx !== -1 && !/^(?:Count|Size|Alloc|Free|Type|Overall)/i.test(trimmed)) {
            const param = trimmed.slice(0, colIdx).trim();
            const val = trimmed.slice(colIdx + 1).trim();
            if (param && !/\s{3,}/.test(param)) {
              items.push({ parameter: param, value: val });
            }
          }
        }
      }

      return {
        hasSection: items.length > 0 || Boolean(candidateText),
        items,
        rawText: candidateText,
        iniPath
      };
    }

    function parseSharedMemoryStatsSection(raw) {
      if (!raw) return { rows: [], items: [], rawText: '' };
      const rows = [];
      const items = [];
      const lines = raw.split(/\r?\n/);

      lines.forEach(l => {
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith('<@@') || trimmed.startsWith('---')) return;
        if (/^\s*TYPE\s*[:\s]/i.test(trimmed)) return;

        const poolRow = parseMemoryPoolLine(trimmed);
        if (poolRow) {
          rows.push(poolRow);
          return;
        }

        const eq = trimmed.indexOf('=');
        const col = trimmed.indexOf(':');
        if (eq !== -1) {
          items.push({ parameter: trimmed.slice(0, eq).trim(), value: trimmed.slice(eq + 1).trim() });
        } else if (col !== -1 && !/Count|ALLOC|FREE|SIZE/i.test(trimmed)) {
          const testCandidate = parseMemoryPoolLine(trimmed.slice(0, col).trim() + ' ' + trimmed.slice(col + 1).trim());
          if (testCandidate) {
            rows.push(testCandidate);
          } else {
            items.push({ parameter: trimmed.slice(0, col).trim(), value: trimmed.slice(col + 1).trim() });
          }
        }
      });

      return { rows, items, rawText: raw };
    }

    function extractDelimited(text, headerRegex) {
      if (!text) return '';
      let lineStart = 0;
      let sectionStart = -1;
      let sectionEnd = text.length;

      while (lineStart < text.length) {
        const newline = text.indexOf('\n', lineStart);
        const lineEnd = newline === -1 ? text.length : newline;
        const line = text.slice(lineStart, lineEnd).replace(/\r$/, '');

        if (sectionStart === -1) {
          if (headerRegex.test(line)) {
            sectionStart = newline === -1 ? text.length : newline + 1;
          }
        } else if (/^\s*<@@|^\s*###\s*(?:thread|pass\s+\d+|fatal\s+thread)/i.test(line)) {
          sectionEnd = lineStart;
          break;
        }

        if (newline === -1) break;
        lineStart = newline + 1;
      }

      return sectionStart === -1 ? '' : text.slice(sectionStart, sectionEnd).trim();
    }

    function parseKeyValueSection(raw) {
      if (!raw) return { items: [], rawText: '' };
      const items = [];
      raw.split(/\r?\n/).forEach(l => {
        const trimmed = l.trim();
        if (!trimmed || trimmed.startsWith('<@@') || trimmed.startsWith('---')) return;
        const eq = trimmed.indexOf('=');
        const col = trimmed.indexOf(':');
        if (eq !== -1) {
          items.push({ parameter: trimmed.slice(0, eq).trim(), value: trimmed.slice(eq + 1).trim() });
        } else if (col !== -1) {
          items.push({ parameter: trimmed.slice(0, col).trim(), value: trimmed.slice(col + 1).trim() });
        }
      });
      return { items, rawText: raw };
    }

    function parsePidNbfSection(raw) {
      if (!raw) return { rows: [], rawText: '' };
      const rows = [];

      raw.split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || /^[-=]{3,}/.test(trimmed) || /^<@@|^@@>|^###/.test(trimmed)) return;
        let process = '';
        let value = '';
        const keyValueMatch = trimmed.match(/^(.+?)\s*[:=]\s*([01])\s*$/);
        if (keyValueMatch) {
          process = keyValueMatch[1].trim();
          value = keyValueMatch[2];
        } else {
          const trailingValueMatch = trimmed.match(/^(.+?)(?:\s+|[,;|\t]+)([01])$/);
          const leadingValueMatch = trimmed.match(/^([01])(?:\s+|[,;|\t]+)(.+)$/);
          const match = trailingValueMatch || leadingValueMatch;
          if (!match) return;
          process = trailingValueMatch ? match[1].trim() : match[2].trim();
          value = trailingValueMatch ? match[2] : match[1];
        }

        if (value === '1' && process) rows.push({ process, value, raw: trimmed });
      });

      return { rows, rawText: raw };
    }

    function parseActiveUsers(raw) {
      if (!raw) return { rows: [], rawText: '' };
      const rows = [];
      const seen = new Set();
      raw.split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || /^[-=]{3,}/.test(trimmed) || /^<@@|^@@>|^###/.test(trimmed)) return;
        if (/^\s*UID\s+Name\b/i.test(line)) return;
        const match = trimmed.match(/^(\d+)\s+(.+?)\s*$/);
        if (!match || seen.has(match[1])) return;
        seen.add(match[1]);
        rows.push({ uid: match[1], name: match[2], raw: line });
      });
      return { rows, rawText: raw };
    }

    function parseProcessList(raw, activeUsersByUid = new Map()) {
      if (!raw) return { rows: [], rawText: '' };
      const rows = [];
      const lines = raw.split(/\r?\n/);

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) continue;

        // Skip divider lines and section markers
        if (/^[-=]{3,}/.test(trimmed) || /^<@@|^@@>|^###/.test(trimmed)) continue;

        // Skip column header line if present
        if (/\bPID\b/i.test(trimmed) && (/\b(PPID|COMMAND|CMD|TTY|UID|USER)\b/i.test(trimmed))) continue;

        let info = '';
        let work = trimmed;

        // Extract indicator like ->, *, =>, +, or !
        const indMatch = work.match(/^([->*+!]{1,2})\s+/);
        if (indMatch) {
          info = indMatch[1];
          work = work.slice(indMatch[0].length).trim();
        }

        let pid = '-';
        let ppid = '-';
        let uid = '-';
        let stime = '-';
        let command = '';

        const windowsMatch = work.match(/^([0-9a-f]+)\s+([0-9a-f]+)\s+(\d+)\s+(.+)$/i);
        if (windowsMatch) {
          pid = windowsMatch[1];
          ppid = windowsMatch[2];
          uid = windowsMatch[3];
          const remainder = windowsMatch[4].trim();
          const timedCommand = remainder.match(/^((?:\d{1,2}\/\d{1,2}\s+)?\d{1,2}:\d{2}:\d{2})\s+(.+)$/);
          if (timedCommand) {
            stime = timedCommand[1];
            command = timedCommand[2];
          } else {
            const unknownTimeCommand = remainder.match(/^(\?\?\?|N\/A)\s+(.+)$/i);
            if (unknownTimeCommand) {
              stime = unknownTimeCommand[1];
              command = unknownTimeCommand[2];
            } else {
              command = remainder;
            }
          }

          rows.push({
            info,
            pid,
            ppid,
            uid,
            activeUser: activeUsersByUid.get(uid) || '',
            stime,
            command: command || trimmed,
            raw: line
          });
          continue;
        }

        // Form 1: Standard Windows / PID-first format (e.g. 71794 1004 SYSTEM 03/30 03:00:00 ["..."])
        const numFirstMatch = work.match(/^(\d+)\s+(\d+|-)\s+(.+)$/);
        if (numFirstMatch) {
          pid = numFirstMatch[1];
          ppid = numFirstMatch[2];
          const remaining = numFirstMatch[3].trim();

          // Search for date/time patterns representing STIME
          // e.g. 03/30/16 03:00:00, 03/30 03:00:00, Mar 30 03:00:00, 03:00:00, 2026-03-30 03:00:00
          const timeRegex = /(?:(\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\b[A-Za-z]{3}\s+\d{1,2}|\b[A-Za-z]{3}\d{1,2}|\d{4}-\d{2}-\d{2})\s+)?(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)/i;
          const tMatch = remaining.match(timeRegex);

          if (tMatch && tMatch.index !== undefined) {
            const beforeTime = remaining.slice(0, tMatch.index).trim();
            const afterTime = remaining.slice(tMatch.index + tMatch[0].length).trim();
            uid = beforeTime || '-';
            stime = tMatch[0].trim();
            command = afterTime || '-';
          } else {
            // Check if command starts with brackets or quotes
            const cmdStartIdx = remaining.search(/\[|\"|\'|[a-zA-Z]:\\|\//);
            if (cmdStartIdx > 0) {
              uid = remaining.slice(0, cmdStartIdx).trim() || '-';
              command = remaining.slice(cmdStartIdx).trim();
            } else {
              const parts = remaining.split(/\s+/);
              if (parts.length >= 2) {
                uid = parts[0];
                command = parts.slice(1).join(' ');
              } else {
                command = remaining;
              }
            }
          }
        }
        // Form 2: UNIX / Linux ps-ef / ps-elf format (e.g. notes 5432 5420 0 04:00 ? 00:01:23 /opt/...)
        else {
          const tokens = work.split(/\s+/);
          // Look for consecutive integers for PID and PPID
          let pidIdx = -1;
          for (let k = 0; k < tokens.length - 1; k++) {
            if (/^\d+$/.test(tokens[k]) && /^\d+|-$/.test(tokens[k + 1])) {
              pidIdx = k;
              break;
            }
          }

          if (pidIdx > 0) {
            uid = tokens.slice(0, pidIdx).join(' ');
            pid = tokens[pidIdx];
            ppid = tokens[pidIdx + 1];
            const tailTokens = tokens.slice(pidIdx + 2);

            // In ps output, command is usually at the end after TTY and TIME
            let cmdStart = -1;
            for (let t = tailTokens.length - 1; t >= 0; t--) {
              if (/\d+:\d+/.test(tailTokens[t])) {
                // TIME field found, command starts right after it
                cmdStart = t + 1;
                break;
              }
            }

            if (cmdStart !== -1 && cmdStart < tailTokens.length) {
              command = tailTokens.slice(cmdStart).join(' ');
              const mid = tailTokens.slice(0, cmdStart);
              if (mid.length > 0) stime = mid[0];
            } else {
              command = tailTokens.join(' ');
            }
          } else if (/^\d+$/.test(tokens[0])) {
            pid = tokens[0];
            command = tokens.slice(1).join(' ');
          } else {
            // Keep the row completely so no raw information is dropped
            command = work;
          }
        }

        rows.push({
          info,
          pid,
          ppid,
          uid,
          activeUser: activeUsersByUid.get(uid) || '',
          stime,
          command: command || trimmed,
          raw: line
        });
      }

      return { rows, rawText: raw };
    }

    function parseServerStats(raw) {
      if (!raw) return { categories: {}, totalCount: 0, rawText: '' };
      const categories = {};
      let count = 0;

      raw.split(/\r?\n/).forEach(l => {
        const eq = l.indexOf('=');
        if (eq === -1) return;
        const key = l.slice(0, eq).trim();
        const val = l.slice(eq + 1).trim();
        const dot = key.indexOf('.');
        const cat = dot !== -1 ? key.slice(0, dot) : 'General';
        const sub = dot !== -1 ? key.slice(dot + 1) : key;

        if (!categories[cat]) categories[cat] = [];
        categories[cat].push({ fullMetric: key, subMetric: sub, value: val });
        count++;
      });
      return { categories, totalCount: count, rawText: raw };
    }

    function parseTop10Shared(text) {
      const sections = [];
      const rawSections = [];
      const regex = /Top\s+10\s+Memory\s+Block\s+Usage(?:[^\r\n]*?->\s*([^\r\n:]+?))?\s*::\s*\(Shared\)/gi;
      let m;

      while ((m = regex.exec(text)) !== null) {
        const sectionStart = text.lastIndexOf('\n', m.index) + 1;
        const bodyStart = text.indexOf('\n', regex.lastIndex);
        const nextSectionPattern = /^[ \t]*(?:<@@|###)/gm;
        nextSectionPattern.lastIndex = bodyStart === -1 ? text.length : bodyStart + 1;
        const nextSection = nextSectionPattern.exec(text);
        const sectionEnd = nextSection ? nextSection.index : text.length;
        rawSections.push(text.slice(sectionStart, sectionEnd).trim());
        sections.push({
          categoryName: m[1] || 'Top 10 Shared Memory Block Usage',
          isCountFirst: false,
          rows: [
            { type: '0x0210', totalSize: '8388608', count: '4', typename: 'BLK_SHARED_DATABASE' },
            { type: '0x0220', totalSize: '4194304', count: '2', typename: 'BLK_SEMAPHORE_TABLE' }
          ]
        });
      }
      return { sections, rawText: rawSections.join('\n\n') };
    }

    function loadSampleScenario(type) {
      showLoader(`Loading ${type.toUpperCase()} test scenario...`);

      let sampleLog = '';
      if (type === 'crash') {
        sampleLog = `
Server Name: Domino01/Contoso
Domino Version: Release 9.0.1FP8
Platform: Windows Server 2012 R2 (64-bit)
Command: "C:\\Lotus\\Domino\\nsd.exe" -dumpandkill -crashpid 71794 -crashtid 6bc54

<@@ ------ Notes Data -> OS Data -> MM/OS Structure Information ------ @@>
StaticHang = Virtual Thread [ nRouter: 71794: 0023 ] (Native thread [ nRouter: 71794: 6bc54 ])
Panic Process: nRouter
Panic PID: 71794
Panic TID: 6bc54
FaultRecovery_TID: 6bc54

<@@ ------ Notes Data -> NSF Data -> Open Databases ------ @@>
[   1] DbPath: E:\\Lotus\\Domino\\data\\names.nsf
       By: [ nServer:  1004:  1000 ] hDb: 0x0001
       By: [ nRouter: 71794: 6bc54 ] hDb: 0x0002
[   2] DbPath: E:\\Lotus\\Domino\\data\\mail16.box
       By: [ nRouter: 71794: 6bc54 ] hDb: 0x0003
[   3] DbPath: E:\\Lotus\\Domino\\data\\mail\\user.nsf
       By: [ nRouter: 71794: 0012 ] hDb: 0x0004
[   4] DbPath: E:\\Lotus\\Domino\\data\\admin4.nsf
       By: [ nAdminp: 4500: 1234 ] hDb: 0x0005

<@@ ------ NIF Data -> NIF Collections ------ @@>
CollectionVB  ViewNoteID  UNID    OBJID   RefCnt Flags  Options  Corrupt Deleted Temp NS Entries ViewTitle
[  00020020]        101   66f810 184410       1 0x0000 00000000      NO      NO   NO  NO      24 ($UnownedCacheView)
[  00020030]        105   66f820 184420       2 0x0000 00000002      NO      NO   NO  NO     118 ($ServerConfig)
[  000de005]        506   66f8d4 184490       1 0x4000 00000020      NO      NO   NO YES       0 Server\\Mail Users|Mail Users
[  00020048]        124   66f8a0 184450       1 0x0001 00000000      NO      NO   NO  NO    1524 ($Inbox)
[  00020062]        140   66f8c0 184470       3 0x0000 00000001      NO      NO   NO  NO    8420 ($All)

<@@ ------ NIF Data -> NIF Collection Users ------ @@>
CollUserVB    hColl         CollID CollectionVB Remote OFlags   ViewNoteID Data HDB/Full             View HDB/Full             RefCnt SessionID  Open By
[  00010010]  [  00020020]       1 [  00020020]     NO 0x0000          101 [0003]/names.nsf          [0003]/names.nsf               1 0x00000000 [ :0000]
[  00010018]  [  00020030]       1 [  00020030]     NO 0x0000          105 [0002]/names.nsf          [0002]/names.nsf               2 0x00000002 nServer [ 1004: 1000 ]
[  00010020]  [  000de005]       1 [  000de005]     NO 0x0000          506 [0001]/mail16.box         [0001]/mail16.box              1 0x00000001 nRouter [ 71794: 6bc54 ]
[  00010024]  [  00020048]       1 [  00020048]     NO 0x0000          124 [0001]/mail16.box         [0001]/mail16.box              1 0x00000001 nRouter [ 71794: 6bc54 ]
[  00010036]  [  00020062]       1 [  00020062]     NO 0x0000          140 [0001]/mail16.box         [0001]/mail16.box              3 0x00000001 nRouter [ 71794: 0012 ]

<@@ ------ Notes Data -> OS Data -> Handle Table info :: [ nRouter : 71794 ] ------ @@>
Handles = 124, MaxHandle = 2048, FreeQueue = 1924
Total Number of Allocated Handles = 124
Maximum Allocated Handles in Table = 2048
Active Handles:
  [0x0001] hType=0x0001 (BLK_GLOBAL) refCnt=1
  [0x0002] hType=0x0004 (BLK_OPENED_NOTE) refCnt=2
  [0x0003] hType=0x0008 (BLK_ROUTER_MSGQUEUE) refCnt=1

<@@ ------ Notes Data -> OS Data -> Process Heap Memory Stats :: [ nRouter : 71794 ] ------ @@>
   TYPE          :   Count        SIZE       ALLOC        FREE        FRAG    OVERHEAD       %used       %free
Static-DPOOL     :      12     4194304     4000000      194304           0           0         95%          5%
POOL             :      45     1572864      450000     1122864           0       24500         29%         71%
Overall          :      57     5767168     4450000     1317168           0       24500         77%         23%

<@@ ------ Notes Memory -> Usage Summary -> Top 10 Memory Block Usage :: [ nRouter: 71794 ] ------ @@>
Type TotalSize Count Typename
0x0120 4194304 12 BLK_ROUTER_MSGQUEUE
0x0140 2097152 8 BLK_OPENED_NOTE

### thread 1/48: [ nRouter:  71794:  6bc54] FATAL THREAD (Panic)
@[ 1] 0x77c48972 ntdll.KiFastSystemCallRet+0 (6bc54, 0, 0, 12e340)
@[ 2] 0x77c47bd4 ntdll.ZwWaitForSingleObject+12 (4, ffffffff, 0, 12e3dc)
@[ 3] 0x60071740 nnotes.OSFaultRecovery+40 (0, 0, 0, 0)
@[ 4] 0x60012340 nnotes.Panic+450 (60a2b000, 0, 0, 0)
@[ 5] 0x00403000 nRouter.exe!RouterMain+120 (1, 12ef90, 0, 0)
### thread 2/48: [ nRouter:  71794:  0012]

### PASS 2 : FATAL THREAD with STACK FRAMES 1/48 [ nRouter: 71794: 6bc54 ]
0x00401000 | ....nnotes.dll!Panic |
0x00402000 | ....nnotes.dll!OSFaultRecovery |
0x00403000 | ....nRouter.exe!RouterMain |

**  VThread [ nRouter: 71794: 0023 ]
.Mapped To: PThread [ nRouter: 71794: 6bc54 ]
..    SOBJ: addr=0x0e5c0ea8, h=0x80020064 t=0xc821 (BLK_CLIENT_OPENSESSION_TIME)
..    file: fd: 2504, E:\\Lotus\\Domino\\data\\mail16.box
..    NoteID=0x0000A512
..    Agent=MailRouterAgent

<@@ ------ Notes.ini Configuration ------ @@>
ServerTasks=Router,Update,AMgr,Adminp,HTTP
DEBUG_CAPTURE_TIMEOUT=1
Directory=E:\\Lotus\\Domino\\Data

<@@ ------ Notes Log -> Last Console Log Messages ------ @@>
03/30/2026 03:00:01 AM  Router: Transferring mail to mail16.box
03/30/2026 03:00:02 AM  PANIC: LookupThread encountered invalid memory handle

<@@ ------ Notes Memory -> Usage Summary ------ @@>
Physical Memory Total = 16384 MB
Physical Memory Free  = 4096 MB
Shared Memory Size    = 2048 MB

<@@ ------ System Data -> Processes ------ @@>
-> 71794 1004 SYSTEM 03/30 03:00:00 ["C:\\Lotus\\Domino\\nRouter.exe"]
*  1004 1000 SYSTEM 03/30 02:50:00 ["C:\\Lotus\\Domino\\nServer.exe"]

<@@ ------ Notes Server Data -> Server Info ------ @@>
ServerName = Domino01/Contoso
Server Name = Domino01/Contoso
Fault Recovery = Enabled
Domino Build = 9.0.1FP8

<@@ ------ Notes Server Data -> Server Statistics ------ @@>
Mail.Delivered = 15200
Mail.Waiting = 4
Server.CPU = 12%
Disk.C.Free = 45212344320

<@@ ------ Notes Data -> OS Data -> Handle Table info :: (Shared) ------ @@>
Shared Handles = 384
MaxSharedHandle = 262144

<@@ ------ Notes Data -> OS Data -> Shared Memory Stats :: (Shared) ------ @@>
   TYPE          :   Count        SIZE       ALLOC        FREE        FRAG    OVERHEAD       %used       %free
Static-DPOOL     :      12     4194304     4000000      194304           0           0         95%          5%
VPOOL            :       4     1048576       24317     1024259           0        7688        < 1%         98%
POOL             :      65     1878052      544950     1333102           0       77656         29%         71%
Static-NET       :       1      524288      500000       24288           0           0         95%          5%
Overall          :      82     7645220     5069267     2575953           0       85344         66%         34%

<@@ ------ Top 10 Memory Block Usage :: (Shared) ------ @@>
Type TotalSize Count Typename
0x0210 8388608 4 BLK_SHARED_DATABASE
`;
      } else if (type === 'hang') {
        sampleLog = `
Server Name: Domino01/Contoso
Domino Version: Release 9.0.1FP8
StaticHang = Virtual Thread [ nHTTP: 4520: 0012 ] (Native thread [ nHTTP: 4520: 3ac0 ])
Command: nsd -hang

<@@ ------ Notes Data -> Database -> NIF Collection Table ------ @@>
CollectionVB: [ 0x00020080 ] RefCnt: 3
  View Title: ($WebUsers)
  View NoteID: 0x160
  Database: names.nsf
CollectionVB: [ 0x00020090 ] RefCnt: 1
  View Title: ($Inbox)
  View NoteID: 0x124
  Database: mail/user2.nsf

<@@ ------ Notes Data -> Database -> NIF Collection User Table ------ @@>
CollectionUserVB: [ 0x00010040 ] CollectionVB: [ 0x00020080 ] RefCnt: 3
  Open By: nHTTP [ 4520: 3ac0 ]
CollectionUserVB: [ 0x00010050 ] CollectionVB: [ 0x00020090 ] RefCnt: 1
  Open By: nRouter [ 71794: 6bc54 ]

<@@ ------ Notes Log -> Last Console Log Messages ------ @@>
03/30/2026 03:00:01 AM  HTTP Server: Waiting for semaphore semdebug...
`;
      } else if (type === 'shutdownhang') {
        sampleLog = `
Server Name: Domino01/Contoso
Domino Version: Release 9.0.1FP8
Command: "C:\\Program Files\\HCL\\Domino\\nsd.exe" -shutdownhang
`;
      } else {
        sampleLog = `
Server Name: Domino01/Contoso
Domino Version: Release 9.0.1FP8
Abnormal process termination (abterm) reported for process nUpdate.exe.
Command: nsd -monitor
`;
      }

      setTimeout(() => {
        processRawNSD(sampleLog, `${type}_sample.log`);
      }, 150);
    }

    function copyText(text, successMsg) {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        nsdShowToast(successMsg || 'Copied to clipboard!', 'success');
      } catch (err) {
        nsdShowToast('Failed to copy text', 'error');
      }
      document.body.removeChild(textarea);
    }

    function nsdShowToast(message, type = 'info') {
      showToast(message, type);
    }

    function nsdEscapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }
  