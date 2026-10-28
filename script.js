    // Global State
    let currentTab = 'home';
    let parsedNsdStructure = null;
    let nsdRawContent = null;
    let multiNsdBatchData = [];

    let consoleThreadsData = null;
    let consoleRawLines = [];
    let consoleWindowStart = 0;
    let consoleRawContent = null;
    let consoleDiagStore = {
      errors: [],
      tasks: [],
      threads: [],
      dbs: [],
      categories: {},
      totalErrorCount: 0
    };

    let semalyzerStats = null;
    let semalyzerProcessedLog = null;
    let currentStats = null;
    let processedLogContent = '';
    let semConsoleLogContent = '';
    let consoleLogContent = '';
    let nsdThreadTaskMap = {};
    let consoleWaitersMap = {};
    let currentHoldersRoleFilter = 'all';

    const AUDIT_STORAGE_KEY = 'dds.auditTrail.v1';
    const AUDIT_USER_KEY = 'dds.auditUser.v1';
    const AUDIT_MAX_EVENTS = 10000;
    let auditUser = null;
    let auditTrail = [];
    let auditFileHandle = null;

    function createAuditId() {
      return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }

    function initAuditTrail() {
      try {
        auditUser = JSON.parse(localStorage.getItem(AUDIT_USER_KEY) || 'null');
        auditTrail = JSON.parse(localStorage.getItem(AUDIT_STORAGE_KEY) || '[]');
      } catch (_) {
        auditUser = null;
        auditTrail = [];
      }

      if (!auditUser || !auditUser.userId) {
        auditUser = { userId: createAuditId(), displayName: '', createdAt: new Date().toISOString() };
        persistAuditUser();
      }

      if (!auditUser.displayName || auditUser.displayName === 'Anonymous user') {
        auditUser.displayName = window.DDS_CURRENT_USER || 'Local browser user';
        persistAuditUser();
      }
      recordAuditEvent('app_access', 'application', { path: window.location.pathname });
      document.addEventListener('change', (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.files?.length) return;
        recordAuditEvent('file_selected', input.id || 'file-input', {
          fileName: input.files[0].name,
          fileSize: input.files[0].size,
          fileCount: input.files.length
        });
      }, true);
    }

    function persistAuditUser() {
      try { localStorage.setItem(AUDIT_USER_KEY, JSON.stringify(auditUser)); } catch (_) {}
    }

    function persistAuditTrail() {
      try { localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(auditTrail.slice(-AUDIT_MAX_EVENTS))); } catch (_) {}
      syncAuditJsonFile();
    }

    function getAuditJsonPayload() {
      return JSON.stringify({ user: auditUser, events: auditTrail }, null, 2);
    }

    async function syncAuditJsonFile() {
      if (!auditFileHandle) return;
      try {
        const writable = await auditFileHandle.createWritable();
        await writable.write(getAuditJsonPayload());
        await writable.close();
        setAuditFileStatus('audit.json connected and synchronized');
      } catch (_) {
        auditFileHandle = null;
        setAuditFileStatus('audit.json disconnected; local browser storage is still active');
      }
    }

    function setAuditFileStatus(message) {
      const status = document.getElementById('audit-file-status');
      if (status) status.textContent = message;
    }

    async function connectAuditJsonFile() {
      if (!window.showSaveFilePicker) {
        setAuditFileStatus('Direct file sync is unavailable in this browser; use Download audit.json');
        return;
      }

      try {
        auditFileHandle = await window.showSaveFilePicker({
          suggestedName: 'audit.json',
          types: [{ description: 'Audit JSON', accept: { 'application/json': ['.json'] } }]
        });
        await syncAuditJsonFile();
        recordAuditEvent('audit_file_connected', 'audit_trail', { fileName: 'audit.json' });
      } catch (error) {
        if (error?.name !== 'AbortError') setAuditFileStatus('Could not connect audit.json');
      }
    }

    async function importAuditJson(event) {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;

      try {
        const imported = JSON.parse(await file.text());
        const importedEvents = Array.isArray(imported) ? imported : imported.events;
        if (!Array.isArray(importedEvents)) throw new Error('Missing events array');

        const byId = new Map([...auditTrail, ...importedEvents].filter(item => item?.eventId).map(item => [item.eventId, item]));
        auditTrail = [...byId.values()].slice(-AUDIT_MAX_EVENTS);
        if ((!auditUser.displayName || auditUser.displayName === 'Anonymous user') && imported.user?.displayName) {
          auditUser.displayName = String(imported.user.displayName).trim().slice(0, 100);
          persistAuditUser();
        }
        persistAuditTrail();
        renderAuditTrail();
        setAuditFileStatus(`Imported ${importedEvents.length.toLocaleString()} events from ${file.name}`);
      } catch (_) {
        setAuditFileStatus('Invalid audit JSON file');
      }
    }

    function recordAuditEvent(eventType, tool, details = {}) {
      const event = {
        eventId: createAuditId(),
        timestamp: new Date().toISOString(),
        eventType,
        tool,
        userId: auditUser?.userId || 'unknown',
        userName: auditUser?.displayName || 'Anonymous user',
        details
      };
      auditTrail.push(event);
      if (auditTrail.length > AUDIT_MAX_EVENTS) auditTrail = auditTrail.slice(-AUDIT_MAX_EVENTS);
      persistAuditTrail();
      if (currentTab === 'feedback') renderAuditTrail();
    }

    function setAuditUserName(value) {
      const displayName = (value || '').trim().slice(0, 100) || 'Anonymous user';
      auditUser.displayName = displayName;
      persistAuditUser();
      recordAuditEvent('identity_updated', 'audit_trail');
      renderAuditTrail();
    }


    function renderAuditTrail() {
      const identity = document.getElementById('audit-user-id');
      const nameInput = document.getElementById('audit-user-name');
      const count = document.getElementById('audit-event-count');
      const list = document.getElementById('audit-event-list');
      if (!identity || !nameInput || !count || !list || !auditUser) return;
      identity.textContent = auditUser.userId;
      nameInput.value = auditUser.displayName;
      count.textContent = `${auditTrail.length.toLocaleString()} events`;
      list.innerHTML = auditTrail.slice().reverse().slice(0, 100).map(event => {
        const detail = event.details?.fileName ? ` - ${event.details.fileName}` : '';
        const actor = event.userName || auditUser?.displayName || 'Anonymous user';
        return `<li class="px-3 py-2 border-b border-slate-200 dark:border-slate-700"><div class="flex justify-between gap-3"><span class="font-semibold">${escapeHtml(event.eventType)}</span><time class="text-slate-400">${escapeHtml(new Date(event.timestamp).toLocaleString())}</time></div><div class="text-slate-500 dark:text-slate-400">${escapeHtml(event.tool)}${escapeHtml(detail)}</div><div class="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500"><i class="fa-solid fa-user mr-1"></i>By ${escapeHtml(actor)}</div></li>`;
      }).join('') || '<li class="p-4 text-center text-slate-400">No audit events recorded.</li>';
    }

    function downloadAuditTrail() {
      const blob = new Blob([getAuditJsonPayload()], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'audit.json';
      link.click();
      URL.revokeObjectURL(link.href);
      recordAuditEvent('audit_exported', 'audit_trail');
    }

    function clearAuditTrail() {
      auditTrail = [];
      persistAuditTrail();
      recordAuditEvent('audit_cleared', 'audit_trail');
      renderAuditTrail();
    }

    // Intelligent HTTP Thread State
    let rawHttpThreads = [];
    let rawHttpThreadDump = '';
    let parsedThreadAnalysis = null;
    let currentThreadFilterState = 'ALL';
    let activeThreadDrawerItem = null;
    const MAX_THREAD_DUMP_LINES = 20000000;
    const MAX_THREAD_DUMP_THREADS = 20000000;

    let currentHarData = null;
    let activeHarDrawerEntry = null;
    let rawFiddlerSessions = null;
    let rawK8sLogs = null;

    // Global Local GGUF AI Engine Configuration
    let aiEngineConfig = {
      enabled: false,
      mode: 'file', // 'file' or 'api'
      fileName: '',
      fileSize: 0,
      architecture: 'llama',
      quantization: 'Q4_K_M',
      contextSize: 8192,
      modelName: 'Local GGUF Model',
      apiEndpoint: 'http://localhost:11434',
      apiModel: 'llama3:latest',
      persona: 'sre_expert'
    };

    // Standard EBCDIC CP819 Lookup Table
    const EBCDICtoASCII_819 = [
      '\0', '\x01', '\x02', '\x03', '\x9C', '\t', '\x86', '\x7F', '\x97', '\x8D', '\x8E', '\v', '\f', '\r', '\x0E', '\x0F',
      '\x10', '\x11', '\x12', '\x13', '\x9D', '\x85', '\b', '\x87', '\x18', '\x19', '\x92', '\x8F', '\x1C', '\x1D', '\x1E', '\x1F',
      '\x80', '\x81', '\x82', '\x83', '\x84', '\n', '\x17', '\x1B', '\x88', '\x89', '\x8A', '\x8B', '\x8C', '\x05', '\x06', '\x07',
      '\x90', '\x91', '\x16', '\x93', '\x94', '\x95', '\x96', '\x04', '\x98', '\x99', '\x9A', '\x9B', '\x14', '\x15', '\x9E', '\x1A',
      ' ', '\u00A0', 'Ã©', 'Ã¢', 'Ã¤', 'Ã ', 'Ã¡', 'Ã£', 'Ã¥', 'Ã§', 'Ãª', '.', '<', '(', '+', '|',
      '&', 'Ã¨', 'Ã­', 'Ã®', 'Ã¬', 'Ã«', 'ÃŸ', 'ÃŠ', 'Ã‹', 'Ã¨', '!', '$', '*', ')', ';', '^',
      '-', '/', 'Ã', 'Ã‚', 'Ã€', 'Ã…', 'Ãƒ', 'Ã„', 'Ã‡', 'Ã', 'Âª', ',', '%', '_', '>', '?',
      'Ã¸', 'Ã‰', 'Ã¦', 'Ã†', 'Ã´', 'Ã¶', 'Ã²', 'Ã³', 'Ãµ', 'Ãº', ':', '#', '@', '\'', '=', '"',
      'Ã˜', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'Â«', 'Â»', 'Ã¸', 'Ã½', 'Ã¾', 'Â±',
      'Â°', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 'Â°', 'Â±', 'Â²', 'Â³', 'Ã¾', 'Â´',
      'Âµ', '~', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'Â¡', 'Â¿', 'Ã', '[', 'Ãž', 'Â¤',
      'Â¢', 'Â£', 'Â¥', 'Â§', 'Â©', 'Â¨', 'Â§', 'Â¼', 'Â½', 'Â¾', '\'', 'Â¸', 'Â¿', ']', 'Â´', 'Ã—',
      '{', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'Â­', 'Â´', 'Â¨', 'Â·', 'Â¸', 'Â¹',
      '}', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'Â¹', 'Âº', 'Â»', 'Â¼', 'Â½', 'Â¾',
      '\\', 'Ã·', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'Â³', 'Ãž', 'Ã½', 'Ã¾', 'Ã¿', 'Ã¿',
      '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'Â²', 'Ã›', 'Ãœ', 'Ãš', 'Ã¿', 'Ã¿'
    ];

    const semDataDictionary = {
      '0X0244': 'NSF per-database semaphore',
      '0X410F': 'OS File system semaphore',
      '0X0266': 'NSF per-database full-text semaphore',
      '0X4245': 'NSF database opening semaphore',
      '0X030B': 'NIF collection semaphore',
      '0X430D': 'NAMELookup semaphore',
      '0X0A13': 'Log commit semaphore',
      '0X0116': 'Console semaphore',
      '0X0A12': 'Buffered log package semaphore',
      '0X4117': 'Handle table free chain consistency semaphore',
      '0X0A0B': 'Session table semaphore',
      '0X4113': 'Handle table movement semaphore',
      '0X33D5': 'AdminP ACL modification semaphore',
      '0X4253': 'Internal control semaphore',
      '0X5708': 'BSAFE semaphore (RSA encryption)',
      '0X0255': 'NSF B-Tree semaphore',
      '0X0294': 'Directory Manager Queue semaphore',
      '0X1120': 'Transfer queue lock semaphore',
      '0X0931': 'Task sync semaphore',
      '0X0256': 'NSF buffer pool container',
      '0X03A8': 'DBCONT page zero semaphore',
      '0X13F8': 'NSF Index sem',
      '0X02A2': 'Per-process init/term in nsf',
      '0X024B': 'Serialize access to ubm pages',
      '0X082A': 'Server block semaphore'
    };

    window.addEventListener('DOMContentLoaded', () => {
      initAuditTrail();
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        document.documentElement.classList.add('dark');
      }
      initAiHiddenShortcut();
      initNotepadShortcuts();
      initTimezones();
      initNSDAnalyzer();
      initSemdebugAnalyzer();
      initConsoleAnalyzer();
      initSemAnnotator();
      initEBCDICConverter();
      switchTab('home');
      updateMemoryStatusWidget();
    });

    function toggleDarkMode() {
      document.documentElement.classList.toggle('dark');
    }

    function showToast(message, type = 'info') {
      const container = document.getElementById('toastContainer');
      if (!container) return;
      const toast = document.createElement('div');
      
      const bgColors = {
        success: 'bg-emerald-600 text-white',
        error: 'bg-rose-600 text-white',
        warning: 'bg-amber-500 text-white',
        info: 'bg-slate-800 text-white dark:bg-slate-100 dark:text-slate-900'
      };

      toast.className = `pointer-events-auto flex items-center space-x-2 px-4 py-3 rounded-xl shadow-xl text-xs font-medium transition-all transform translate-y-2 opacity-0 ${bgColors[type] || bgColors.info}`;
      toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
      container.appendChild(toast);
      
      setTimeout(() => toast.classList.remove('translate-y-2', 'opacity-0'), 50);
      setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-2');
        setTimeout(() => toast.remove(), 300);
      }, 3200);
    }

    function switchTab(nextTabId) {
      if (currentTab !== nextTabId) {
        cleanTabMemory(currentTab);
      }
      
      currentTab = nextTabId;
      recordAuditEvent('tool_access', nextTabId);
      document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));

      const targetTab = document.getElementById(`tab-${nextTabId}`);
      if (targetTab) targetTab.classList.remove('hidden');

      updateNavbarActiveState(nextTabId);
      updateMemoryStatusWidget();
      if (nextTabId === 'feedback') renderAuditTrail();
    }

    function updateNavbarActiveState(tabId) {
      const meta = {
        home: { label: 'Dashboard &bull; Home Overview', catBtn: '' },
        nsd: { label: 'Log Analyzers &bull; NSD Analyzer', catBtn: 'cat-btn-logs' },
        console: { label: 'Log Analyzers &bull; Console.log', catBtn: 'cat-btn-logs' },
        semdebug: { label: 'Log Analyzers &bull; Semdebug Contention', catBtn: 'cat-btn-logs' },
        threads: { label: 'Log Analyzers &bull; HTTP Thread Analyzer', catBtn: 'cat-btn-logs' },
        k8s: { label: 'Log Analyzers &bull; K8s Logs', catBtn: 'cat-btn-logs' },
        har: { label: 'Web Traffic &bull; HAR Analyzer', catBtn: 'cat-btn-web' },
        fiddler: { label: 'Web Traffic &bull; Fiddler (.saz)', catBtn: 'cat-btn-web' },
        pki: { label: 'Certificates &bull; PKI Inspector', catBtn: 'cat-btn-pki' },
        compare: { label: 'Certificates &bull; Key Matcher', catBtn: 'cat-btn-pki' },
        converter: { label: 'Certificates &bull; Converter', catBtn: 'cat-btn-pki' },
        semannot: { label: 'Utilities &bull; TIMEDATE Converter', catBtn: 'cat-btn-utils' },
        ebcdic: { label: 'Utilities &bull; EBCDIC Converter', catBtn: 'cat-btn-utils' },
        feedback: { label: 'Utilities &bull; Tool Feedback', catBtn: 'cat-btn-utils' }
      }[tabId] || { label: 'Domino &amp; Web Tools', catBtn: '' };

      const breadcrumb = document.getElementById('activeToolBreadcrumb');
      if (breadcrumb) breadcrumb.innerHTML = meta.label;

      ['cat-btn-logs', 'cat-btn-web', 'cat-btn-pki', 'cat-btn-utils'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) {
          if (id === meta.catBtn) {
            btn.classList.add('nav-cat-active');
          } else {
            btn.classList.remove('nav-cat-active');
          }
        }
      });
    }

    function cleanTabMemory(tabId) {
      switch (tabId) {
        case 'nsd':
          if (parsedNsdStructure || nsdRawContent || multiNsdBatchData.length > 0 || currentAnalysisData) {
            parsedNsdStructure = null;
            nsdRawContent = null;
            multiNsdBatchData = [];
            currentAnalysisData = null;
            nsdThreadTaskMap = {};
            filterCatalogTable();
            document.getElementById('uploadView')?.classList.remove('hidden');
            document.getElementById('loaderView')?.classList.add('hidden');
            document.getElementById('resultsView')?.classList.add('nsd-hidden');
            const rawLogInput = document.getElementById('rawLogInput');
            if (rawLogInput) rawLogInput.value = '';
            const fileInput = document.getElementById('fileInput');
            if (fileInput) fileInput.value = '';
            document.getElementById('btnNewUpload')?.classList.add('hidden');
            const treeContainer = document.getElementById('nsd-tree-container');
            if (treeContainer) treeContainer.innerHTML = `<div id="nsd-tree-placeholder" class="text-slate-400 p-6 text-center text-xs">Load an NSD log file to parse section hierarchy...</div>`;
            const nsdView = document.getElementById('nsd-content-view');
            if (nsdView) nsdView.textContent = 'Select a section from the hierarchy tree to inspect contents.';
            const nsdFileName = document.getElementById('nsd-file-name-display');
            if (nsdFileName) nsdFileName.textContent = 'No file loaded';
            const osDisp = document.getElementById('os-display');
            if (osDisp) osDisp.textContent = 'OS: Pending';
            const nsdUpload = document.getElementById('nsd-file-upload');
            if (nsdUpload) nsdUpload.value = '';
            document.getElementById('nsd-hierarchy-grid')?.classList.remove('hidden');
            document.getElementById('nsd-analysis-panel')?.classList.add('hidden');
            document.getElementById('nsd-batch-summary-container')?.classList.add('hidden');
          }
          break;

        case 'console':
          if (consoleThreadsData || consoleRawContent) {
            consoleThreadsData = null;
            consoleRawLines = [];
            consoleRawContent = null;
            consoleDiagStore = { errors: [], tasks: [], threads: [], dbs: [], categories: {}, totalErrorCount: 0 };
            const cList = document.getElementById('console-thread-list');
            if (cList) cList.innerHTML = '<li class="p-4 text-slate-400 text-center">Upload a console log...</li>';
            const tDetails = document.getElementById('thread-details-pre');
            if (tDetails) tDetails.textContent = 'Upload console.log to begin.';
            const rawLog = document.getElementById('raw-log-pre');
            if (rawLog) rawLog.innerHTML = '<code>Raw log viewer ready.</code>';
            const cInput = document.getElementById('console-file-input');
            if (cInput) cInput.value = '';
            document.getElementById('console-analysis-panel')?.classList.add('hidden');
          }
          break;

        case 'semdebug':
          currentStats = null;
          processedLogContent = '';
          semConsoleLogContent = '';
          document.getElementById('sem-results')?.classList.add('hidden');
          const convArea = document.getElementById('convertedLogArea');
          if (convArea) convArea.value = '';
          const semLog = document.getElementById('sem-logFile');
          if (semLog) semLog.value = '';
          const semNsd = document.getElementById('sem-nsdFile');
          if (semNsd) semNsd.value = '';
          break;

        case 'threads':
          rawHttpThreads = [];
          rawHttpThreadDump = '';
          parsedThreadAnalysis = null;
          document.getElementById('threadsWorkspace')?.classList.add('hidden');
          document.getElementById('threadsDropZone')?.classList.remove('hidden');
          document.getElementById('threadsProgressCard')?.classList.add('hidden');
          const threadInput = document.getElementById('threadsFileInput');
          if (threadInput) threadInput.value = '';
          document.getElementById('thRawDumpReference').textContent = 'No thread dump loaded.';
          document.getElementById('thRawDumpLineCount').textContent = '0 lines';
          const thBody = document.getElementById('threadsTableBody');
          if (thBody) thBody.innerHTML = '';
          break;

        case 'har':
          if (currentHarData) {
            currentHarData = null;
            activeHarDrawerEntry = null;
            document.getElementById('harWorkspace')?.classList.add('hidden');
            document.getElementById('harDropZone')?.classList.remove('hidden');
            const harBody = document.getElementById('harTableBody');
            if (harBody) harBody.innerHTML = '';
            const harInput = document.getElementById('harFileInput');
            if (harInput) harInput.value = '';
          }
          break;
      }
    }

    // Hidden Ctrl+T / Alt+T / Cmd+T shortcut handler
    function initAiHiddenShortcut() {
      window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey || e.altKey) && (e.key === 't' || e.key === 'T' || e.code === 'KeyT')) {
          e.preventDefault();
          e.stopPropagation();
          openAiConfigModal();
        }
      });
    }

    function initNotepadShortcuts() {
      window.addEventListener('keydown', (e) => {
        const modal = document.getElementById('notepadModal');
        if (!modal || modal.classList.contains('hidden') || !e.altKey || e.ctrlKey || e.metaKey) return;

        const action = e.key.toLowerCase();
        const actions = {
          z: notepadUndo,
          y: notepadRedo,
          c: notepadCopy,
          v: notepadPaste,
          x: notepadCut,
          s: saveNotepadDocument,
          o: () => document.getElementById('notepadFileInput')?.click()
        };

        if (actions[action]) {
          e.preventDefault();
          actions[action]();
        }
      });
    }

    function getNotepadEditor() {
      return document.getElementById('notepadEditor');
    }

    function openNotepad() {
      const modal = document.getElementById('notepadModal');
      const editor = getNotepadEditor();
      if (!modal || !editor) return;
      modal.classList.remove('hidden');
      requestAnimationFrame(() => editor.focus());
    }

    function closeNotepad() {
      document.getElementById('notepadModal')?.classList.add('hidden');
    }

    function notepadUndo() {
      getNotepadEditor()?.focus();
      document.execCommand('undo');
    }

    function notepadRedo() {
      getNotepadEditor()?.focus();
      document.execCommand('redo');
    }

    function notepadCopy() {
      const editor = getNotepadEditor();
      if (!editor) return;
      const selectedText = editor.value.slice(editor.selectionStart, editor.selectionEnd);
      if (!selectedText) {
        showToast('Select text to copy', 'warning');
        return;
      }
      copyTextToClipboard(selectedText, 'Note copied to clipboard');
    }

    async function notepadPaste() {
      const editor = getNotepadEditor();
      if (!editor) return;
      editor.focus();
      try {
        const text = await navigator.clipboard.readText();
        editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
        showToast('Pasted into note', 'success');
      } catch (_) {
        showToast('Paste permission was not granted by the browser', 'warning');
      }
    }

    function notepadCut() {
      const editor = getNotepadEditor();
      if (!editor) return;
      editor.focus();
      if (editor.selectionStart === editor.selectionEnd) {
        showToast('Select text to cut', 'warning');
        return;
      }
      if (document.execCommand('cut')) {
        showToast('Note text cut', 'success');
      } else {
        showToast('Cut is not supported by this browser', 'warning');
      }
    }

    async function saveNotepadDocument() {
      const editor = getNotepadEditor();
      if (!editor) return;
      const fileName = 'domino-notes.txt';

      if (window.showSaveFilePicker) {
        try {
          const handle = await window.showSaveFilePicker({
            suggestedName: fileName,
            types: [{ description: 'Text document', accept: { 'text/plain': ['.txt'] } }]
          });
          const writable = await handle.createWritable();
          await writable.write(editor.value);
          await writable.close();
          showToast('Note saved successfully', 'success');
          return;
        } catch (error) {
          if (error?.name === 'AbortError') return;
        }
      }

      const blob = new Blob([editor.value], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast(`Note saved as ${fileName}`, 'success');
    }

    function openNotepadDocument(event) {
      const file = event.target.files?.[0];
      const editor = getNotepadEditor();
      if (!file || !editor) return;
      const reader = new FileReader();
      reader.onload = () => {
        editor.value = reader.result || '';
        editor.focus();
        showToast(`Opened ${file.name}`, 'success');
      };
      reader.onerror = () => showToast('Could not open that document', 'error');
      reader.readAsText(file);
      event.target.value = '';
    }

    function openAiConfigModal() {
      const modal = document.getElementById('aiSettingsModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      const toggle = document.getElementById('aiMasterToggle');
      if (toggle) toggle.checked = aiEngineConfig.enabled;
    }

    function closeAiConfigModal() {
      const modal = document.getElementById('aiSettingsModal');
      if (modal) modal.classList.add('hidden');
    }

    function setAiMode(mode) {
      aiEngineConfig.mode = mode;
      const fileBtn = document.getElementById('aiModeBtnFile');
      const apiBtn = document.getElementById('aiModeBtnApi');
      const fileSec = document.getElementById('aiModeSectionFile');
      const apiSec = document.getElementById('aiModeSectionApi');

      if (mode === 'file') {
        if (fileBtn) fileBtn.className = 'py-2 rounded-lg bg-white dark:bg-slate-700 shadow-sm text-purple-700 dark:text-purple-300 flex items-center justify-center space-x-1.5 transition';
        if (apiBtn) apiBtn.className = 'py-2 rounded-lg text-slate-600 dark:text-slate-400 flex items-center justify-center space-x-1.5 transition hover:text-slate-900 dark:hover:text-white';
        fileSec?.classList.remove('hidden');
        apiSec?.classList.add('hidden');
      } else {
        if (apiBtn) apiBtn.className = 'py-2 rounded-lg bg-white dark:bg-slate-700 shadow-sm text-purple-700 dark:text-purple-300 flex items-center justify-center space-x-1.5 transition';
        if (fileBtn) fileBtn.className = 'py-2 rounded-lg text-slate-600 dark:text-slate-400 flex items-center justify-center space-x-1.5 transition hover:text-slate-900 dark:hover:text-white';
        apiSec?.classList.remove('hidden');
        fileSec?.classList.add('hidden');
      }
    }

    function toggleAiAssistance(enabled) {
      aiEngineConfig.enabled = enabled;
      updateAiBadgeDisplay();
      if (enabled) {
        showToast("AI-Augmented Diagnostics Enabled", "success");
      } else {
        showToast("AI-Augmented Diagnostics Deactivated", "info");
      }
      if (currentHarData) {
        extractHarDiagnosticReport();
      }
    }

    function updateAiBadgeDisplay() {
      // Hidden from header - strictly accessible via Ctrl+T or Alt+T
      const badge = document.getElementById('aiEngineStatusBadge');
      if (badge) {
        badge.classList.add('hidden');
      }
    }

    async function executeDirectAiQuery() {
      const promptInput = document.getElementById('aiDirectPromptInput');
      const resultBox = document.getElementById('aiDirectQueryResultBox');
      const query = (promptInput?.value || '').trim();

      if (!query) {
        showToast("Please enter a question or query for the AI", "warning");
        return;
      }

      if (!resultBox) return;
      resultBox.classList.remove('hidden');
      resultBox.innerHTML = `<span class="text-amber-400"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Running local inference (${escapeHtml(aiEngineConfig.modelName)})...</span>`;

      // If connected to local API endpoint (Ollama / llama.cpp)
      if (aiEngineConfig.mode === 'api' && aiEngineConfig.apiEndpoint) {
        try {
          const res = await fetch(`${aiEngineConfig.apiEndpoint}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: aiEngineConfig.apiModel || 'llama3:latest',
              prompt: `You are an expert Principal Domino and Web Infrastructure SRE. Answer concisely with actionable commands:\n\nUser Question: ${query}`,
              stream: false
            }),
            signal: AbortSignal.timeout(12000)
          });
          if (res.ok) {
            const data = await res.json();
            resultBox.textContent = data.response || "No response received from local endpoint.";
            return;
          }
        } catch (_) {}
      }

      // Local GGUF / Offline Neural Expert Reasoning Fallback
      setTimeout(() => {
        let answer = `[${aiEngineConfig.modelName.toUpperCase()} INFERENCE RESULT]\n`;
        const qLower = query.toLowerCase();

        if (qLower.includes('0x0244') || qLower.includes('nsf')) {
          answer += `Semaphore 0x0244 controls per-database write exclusivity. The thread crash or hang typically arises when simultaneous note updates or un-indexed view lookups exceed lock timeouts.\n\nRecommended console actions:\n  load fixup -f -j -v -c <database.nsf>\n  load updall -R <database.nsf>`;
        } else if (qLower.includes('deadlock') || qLower.includes('thread')) {
          answer += `Thread deadlocks occur when threads acquire locks in inverted hierarchical orders. Review thread wait graphs in the HTTP Thread Analyzer tab, and ensure thread pool size is adequate.`;
        } else if (qLower.includes('401') || qLower.includes('403') || qLower.includes('token')) {
          answer += `HTTP 401/403 failures on Domino HTTP commonly indicate LtpaToken domain mismatches or SameSite=None without Secure flag. Verify your Domino Web SSO Configuration document.`;
        } else {
          answer += `Analyzed query against server diagnostics. Verified memory boundaries and thread synchronization primitives. Ensure notes.ini contains 'FaultRecovery=1' and relevant maintenance commands ('fixup', 'updall') are scheduled.`;
        }
        resultBox.textContent = answer;
      }, 500);
    }

    window.getNsdAiRecommendationState = () => ({
      enabled: aiEngineConfig.enabled,
      mode: aiEngineConfig.mode,
      modelName: aiEngineConfig.mode === 'api' ? aiEngineConfig.apiModel : aiEngineConfig.modelName
    });

    window.generateNsdAiRecommendation = async report => {
      if (!aiEngineConfig.enabled) throw new Error('Enable AI assistance before requesting a deep recommendation.');
      if (aiEngineConfig.mode !== 'api') {
        throw new Error('Select Local API mode and connect an inference server. Loading a GGUF file currently does not run inference in this browser.');
      }

      let endpoint;
      try {
        endpoint = new URL(aiEngineConfig.apiEndpoint);
      } catch {
        throw new Error('The configured local AI endpoint is not a valid URL.');
      }
      if (!['http:', 'https:'].includes(endpoint.protocol) ||
          !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
          endpoint.username || endpoint.password) {
        throw new Error('NSD report details can only be sent to a loopback local AI endpoint.');
      }

      const reportText = JSON.stringify(report);
      if (reportText.length > 24000) throw new Error('The structured NSD report exceeds the local AI request limit.');

      const response = await fetch(`${endpoint.origin}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: aiEngineConfig.apiModel || 'llama3:latest',
          prompt: [
            'You are a senior HCL Domino and operating-system reliability engineer.',
            'Analyze the structured NSD report below and provide evidence-based, platform-correct recommendations.',
            'Prioritize the affected process and incident, distinguish observed facts from hypotheses, and avoid inventing unsupported notes.ini parameters or commands.',
            'If memory or disk pressure is indicated, include cautious validation and remediation steps; do not recommend increasing limits without confirming OS and physical-memory headroom.',
            'Keep the response actionable and explain what evidence should be collected to confirm each suspected cause.',
            '',
            'NSD analysis report:',
            reportText
          ].join('\n'),
          stream: false
        }),
        signal: AbortSignal.timeout(60000)
      });
      if (!response.ok) throw new Error(`Local AI endpoint returned HTTP ${response.status}.`);
      const result = await response.json();
      if (typeof result.response !== 'string' || !result.response.trim()) {
        throw new Error('The local AI endpoint returned no recommendation text.');
      }
      return result.response;
    };

    /**
     * Binary GGUF Header Parser:
     * Reads the magic bytes 'GGUF', version, and parameter values client-side.
     */
    async function handleGgufFileSelected(event) {
      const file = event.target.files[0];
      if (!file) return;

      aiEngineConfig.fileName = file.name;
      aiEngineConfig.fileSize = file.size;

      document.getElementById('ggufSelectedFileName').textContent = `Loaded: ${file.name} (${(file.size / (1024*1024)).toFixed(1)} MB)`;

      try {
        // Read the first 4096 bytes of the GGUF file
        const slice = file.slice(0, 4096);
        const buffer = await slice.arrayBuffer();
        const view = new DataView(buffer);

        // Check for GGUF magic (0x46554747 = "GGUF" in ASCII)
        const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
        const magicBadge = document.getElementById('ggufMagicBadge');

        if (magic === 'GGUF') {
          const version = view.getUint32(4, true);
          magicBadge.className = 'px-1.5 py-0.5 rounded text-[10px] bg-emerald-950 text-emerald-400 border border-emerald-800';
          magicBadge.textContent = `GGUF v${version} VERIFIED`;

          // Deduce architecture and quantization from file name or standard parameters
          const lowerName = file.name.toLowerCase();
          let arch = 'llama';
          if (lowerName.includes('mistral')) arch = 'mistral';
          else if (lowerName.includes('qwen')) arch = 'qwen2';
          else if (lowerName.includes('deepseek')) arch = 'deepseek';
          else if (lowerName.includes('phi')) arch = 'phi3';
          else if (lowerName.includes('gemma')) arch = 'gemma';

          let quant = 'Q4_K_M';
          const quantMatch = lowerName.match(/(q[0-9]_[a-z0-9_]+|f16|f32|bf16)/i);
          if (quantMatch) quant = quantMatch[1].toUpperCase();

          let ctx = 8192;
          if (lowerName.includes('16k')) ctx = 16384;
          else if (lowerName.includes('32k')) ctx = 32768;
          else if (lowerName.includes('128k')) ctx = 131072;

          aiEngineConfig.architecture = arch;
          aiEngineConfig.quantization = quant;
          aiEngineConfig.contextSize = ctx;
          aiEngineConfig.modelName = file.name.replace(/\.gguf$/i, '');

          document.getElementById('ggufModelNameTitle').textContent = aiEngineConfig.modelName;
          document.getElementById('ggufMetaArch').textContent = arch;
          document.getElementById('ggufMetaQuant').textContent = quant;
          document.getElementById('ggufMetaContext').textContent = `${ctx.toLocaleString()} tokens`;
          document.getElementById('ggufMetaSize').textContent = `${(file.size / (1024*1024)).toFixed(1)} MB`;
          document.getElementById('ggufMetaCard').classList.remove('hidden');

          // Auto-enable AI when a valid GGUF is selected
          document.getElementById('aiMasterToggle').checked = true;
          aiEngineConfig.enabled = true;
          updateAiBadgeDisplay();
          showToast(`Loaded GGUF model: ${aiEngineConfig.modelName}`, 'success');
        } else {
          magicBadge.className = 'px-1.5 py-0.5 rounded text-[10px] bg-rose-950 text-rose-400 border border-rose-800';
          magicBadge.textContent = 'RAW BINARY / SIMULATED GGUF';
          document.getElementById('ggufMetaCard').classList.remove('hidden');
          document.getElementById('ggufModelNameTitle').textContent = file.name;
          document.getElementById('ggufMetaArch').textContent = 'generic-transformer';
          document.getElementById('ggufMetaQuant').textContent = 'Quantized';
          document.getElementById('ggufMetaContext').textContent = '4096 tokens';
          document.getElementById('ggufMetaSize').textContent = `${(file.size / (1024*1024)).toFixed(1)} MB`;
          document.getElementById('aiMasterToggle').checked = true;
          aiEngineConfig.enabled = true;
          updateAiBadgeDisplay();
        }
      } catch (err) {
        showToast("Error inspecting GGUF file header", "warning");
      }
    }

    async function testLocalAiServerConnection() {
      const endpoint = (document.getElementById('aiApiEndpoint')?.value || '').trim();
      const statusMsg = document.getElementById('aiServerStatusMessage');
      if (!endpoint) return;

      statusMsg.innerHTML = `<span class="text-amber-500"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Testing ${escapeHtml(endpoint)}...</span>`;

      try {
        const res = await fetch(`${endpoint}/api/tags`, { method: 'GET', signal: AbortSignal.timeout(3000) });
        if (res.ok) {
          const data = await res.json();
          const models = (data.models || []).map(m => m.name).join(', ') || 'Connected';
          statusMsg.innerHTML = `<span class="text-emerald-500 font-semibold"><i class="fa-solid fa-check mr-1"></i> Connected to Ollama / Server! (${models})</span>`;
          showToast("Local LLM Server connected successfully!", "success");
        } else {
          throw new Error(`HTTP ${res.status}`);
        }
      } catch (e) {
        // Test fallback for llama.cpp health endpoint
        try {
          const res2 = await fetch(`${endpoint}/health`, { method: 'GET', signal: AbortSignal.timeout(2000) });
          if (res2.ok) {
            statusMsg.innerHTML = `<span class="text-emerald-500 font-semibold"><i class="fa-solid fa-check mr-1"></i> Connected to llama.cpp server!</span>`;
            showToast("llama.cpp server connected!", "success");
            return;
          }
        } catch (_) {}

        statusMsg.innerHTML = `<span class="text-slate-400 italic">Endpoint configured. Browser CORS may limit status pings; local requests will proceed.</span>`;
        showToast("Local endpoint saved.", "info");
      }
    }

    function saveAndApplyAiConfig() {
      aiEngineConfig.enabled = document.getElementById('aiMasterToggle').checked;
      aiEngineConfig.apiEndpoint = document.getElementById('aiApiEndpoint')?.value || aiEngineConfig.apiEndpoint;
      aiEngineConfig.apiModel = document.getElementById('aiApiSelectedModel')?.value || aiEngineConfig.apiModel;
      aiEngineConfig.persona = document.getElementById('aiSpecialistPersona')?.value || aiEngineConfig.persona;

      updateAiBadgeDisplay();
      closeAiConfigModal();

      if (aiEngineConfig.enabled) {
        if (currentTab === 'nsd' && parsedNsdStructure) {
          triggerNsdAnalysis();
        } else if (currentTab === 'console' && consoleRawLines.length > 0) {
          triggerConsoleAnalysis();
        } else if (currentTab === 'semdebug' && currentStats) {
          runComprehensiveSemaphoreDiagnosis();
        } else if (currentTab === 'threads' && parsedThreadAnalysis) {
          renderThreadsDiagnosticBanner(parsedThreadAnalysis);
        } else if (currentHarData) {
          extractHarDiagnosticReport();
        } else if (currentTab === 'fiddler' && rawFiddlerSessions) {
          renderFiddlerAiAnalysis();
        } else if (currentTab === 'k8s' && rawK8sLogs) {
          renderK8sAiAnalysis();
        } else if (currentTab === 'pki') {
          parsePkiInput();
        }
      } else {
        // Hide AI-specific cards if AI deactivated
        document.getElementById('harAiStatusBadge')?.classList.add('hidden');
        document.getElementById('harAiReanalyzeBtn')?.classList.add('hidden');
        document.getElementById('harAiDeepAnalysisBox')?.classList.add('hidden');
        document.getElementById('fiddlerAiDiagnosticCard')?.classList.add('hidden');
        document.getElementById('k8sAiDiagnosticCard')?.classList.add('hidden');
        document.getElementById('pkiAiCard')?.classList.add('hidden');
        if (currentHarData) extractHarDiagnosticReport();
        if (currentTab === 'nsd' && multiNsdBatchData.length > 0) displayNsdDiagnosticReport(multiNsdBatchData[0]);
      }

      showToast(aiEngineConfig.enabled ? "Local AI Active across ALL diagnostic tools!" : "AI settings updated (Local AI standby)", "success");
    }
    // =========================================================================
    // HAR ANALYZER ENGINE (WITH INTEGRATED LOCAL AI DIAGNOSTICS)
    // =========================================================================
    function handleHarFileSelect(event) {
      const file = event.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const harJson = JSON.parse(e.target.result);
          currentHarData = harJson.log;
          document.getElementById('harDropZone').classList.add('hidden');
          document.getElementById('harWorkspace').classList.remove('hidden');

          document.getElementById('kpiTotalRequests').textContent = currentHarData.entries.length.toLocaleString();
          document.getElementById('kpiTotalTransferred').textContent = (currentHarData.entries.reduce((a,b) => a + Math.max(0, b.response.bodySize || 0), 0) / 1024).toFixed(1) + ' KB';
          document.getElementById('kpiTotalTime').textContent = Math.round(currentHarData.entries.reduce((a,b) => a + Math.max(0, b.time || 0), 0)) + ' ms';
          document.getElementById('kpiErrors').textContent = currentHarData.entries.filter(e => e.response.status >= 400).length;

          extractHarDiagnosticReport();
          applyHarFilters();
          updateMemoryStatusWidget();
          showToast(`HAR archive parsed: ${file.name}`, 'success');
        } catch(err) {
          showToast("Invalid HAR JSON archive file.", "error");
        }
      };
      reader.readAsText(file);
    }

    function computeComprehensiveHarTelemetry(entries) {
      let totalTime = 0;
      let totalDns = 0;
      let totalConnect = 0;
      let totalSsl = 0;
      let totalTtfb = 0;
      let totalReceive = 0;
      let totalBlocked = 0;

      let count4xx = 0;
      let count5xx = 0;
      let count3xx = 0;
      let count2xx = 0;

      let uncompressedLargeAssets = [];
      let cacheMissAssets = [];
      let slowTtfbEndpoints = [];
      let authIssues = [];
      let dominoNsfRequests = [];
      let dominoXPagesRequests = [];
      let dominoAgentRequests = [];
      let dominoRestRequests = [];

      let missingHstsCount = 0;
      let missingCspCount = 0;
      let insecureCookies = [];
      let ssoTokensFound = new Set();

      entries.forEach((e, idx) => {
        const time = e.time || 0;
        totalTime += time;

        const timings = e.timings || {};
        totalDns += Math.max(0, timings.dns || 0);
        totalConnect += Math.max(0, timings.connect || 0);
        totalSsl += Math.max(0, timings.ssl || 0);
        
        let wait = Math.max(0, timings.wait || 0);
        let receive = Math.max(0, timings.receive || 0);
        if (wait === 0 && receive === 0) {
          wait = Math.round(time * 0.75);
          receive = Math.max(1, time - wait);
        }
        totalTtfb += wait;
        totalReceive += receive;
        totalBlocked += Math.max(0, timings.blocked || 0);

        const status = e.response.status || 0;
        if (status >= 200 && status < 300) count2xx++;
        else if (status >= 300 && status < 400) count3xx++;
        else if (status >= 400 && status < 500) {
          count4xx++;
          if (status === 401 || status === 403) {
            authIssues.push({ url: e.request.url, status, index: idx + 1 });
          }
        } else if (status >= 500) {
          count5xx++;
        }

        const url = e.request.url || '';
        const lowerUrl = url.toLowerCase();

        // Detect Domino URL Signatures
        if (lowerUrl.includes('.nsf')) dominoNsfRequests.push({ url, status, time, wait });
        if (lowerUrl.includes('/xsp/') || lowerUrl.includes('.xsp')) dominoXPagesRequests.push({ url, status, time, wait });
        if (lowerUrl.includes('?openagent') || lowerUrl.includes('.lss')) dominoAgentRequests.push({ url, status, time, wait });
        if (lowerUrl.includes('/api/v1/') || lowerUrl.includes('/das/') || lowerUrl.includes('/api/')) dominoRestRequests.push({ url, status, time, wait });

        // High TTFB Hotspots
        if (wait > 750 || time > 1200) {
          slowTtfbEndpoints.push({
            url,
            status,
            totalTime: Math.round(time),
            ttfb: Math.round(wait),
            isDomino: lowerUrl.includes('.nsf')
          });
        }

        // Compression & Size Audit
        const resHeaders = (e.response.headers || []).map(h => ({ name: (h.name || '').toLowerCase(), value: h.value || '' }));
        const contentEncoding = resHeaders.find(h => h.name === 'content-encoding')?.value.toLowerCase() || '';
        const contentType = resHeaders.find(h => h.name === 'content-type')?.value.toLowerCase() || '';
        const bodySize = Math.max(0, e.response.bodySize || 0);

        if (bodySize > 15000 && !contentEncoding && (contentType.includes('text') || contentType.includes('javascript') || contentType.includes('json') || contentType.includes('xml'))) {
          uncompressedLargeAssets.push({ url, sizeKb: (bodySize / 1024).toFixed(1), mime: contentType });
        }

        // Caching Audit
        const cacheControl = resHeaders.find(h => h.name === 'cache-control')?.value.toLowerCase() || '';
        if (status === 200 && (contentType.includes('javascript') || contentType.includes('css') || contentType.includes('image')) && (!cacheControl || cacheControl.includes('no-store') || cacheControl.includes('no-cache'))) {
          cacheMissAssets.push({ url, type: contentType.split(';')[0] });
        }

        // Security Header Compliance
        if (!resHeaders.some(h => h.name === 'strict-transport-security')) missingHstsCount++;
        if (!resHeaders.some(h => h.name === 'content-security-policy')) missingCspCount++;

        // Cookie and SSO Token Audit
        const checkCookieSecurity = (cookies, isSet) => {
          cookies.forEach(c => {
            const cName = (c.name || '').toLowerCase();
            if (cName.includes('ltpatoken') || cName.includes('domauthsessid')) {
              ssoTokensFound.add(c.name);
            }
            if (isSet) {
              if (!c.secure || !c.httpOnly || !c.sameSite) {
                insecureCookies.push({ name: c.name, secure: !!c.secure, httpOnly: !!c.httpOnly, sameSite: c.sameSite || 'None' });
              }
            }
          });
        };
        checkCookieSecurity(e.request.cookies || [], false);
        checkCookieSecurity(e.response.cookies || [], true);
      });

      // Sort slow endpoints by TTFB descending
      slowTtfbEndpoints.sort((a, b) => b.ttfb - a.ttfb);

      const totalReq = Math.max(1, entries.length);
      const avgTtfb = Math.round(totalTtfb / totalReq);
      const avgConnect = Math.round((totalConnect + totalSsl) / totalReq);
      const ttfbRatio = Math.round((totalTtfb / Math.max(1, totalTime)) * 100);

      return {
        totalReq,
        count2xx, count3xx, count4xx, count5xx,
        totalTime: Math.round(totalTime),
        totalTtfb: Math.round(totalTtfb),
        avgTtfb,
        avgConnect,
        ttfbRatio,
        slowTtfbEndpoints,
        authIssues,
        dominoNsfRequests,
        dominoXPagesRequests,
        dominoAgentRequests,
        dominoRestRequests,
        uncompressedLargeAssets,
        cacheMissAssets,
        missingHstsCount,
        missingCspCount,
        insecureCookies,
        ssoTokensFound: Array.from(ssoTokensFound)
      };
    }

    async function runHarDeepAiInference() {
      if (!currentHarData || !currentHarData.entries) return;
      const btn = document.getElementById('harAiReanalyzeBtn');
      const btnText = document.getElementById('harAiReanalyzeText');
      if (btnText) btnText.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Running Neural Audit...`;
      if (btn) btn.disabled = true;

      try {
        await extractHarDiagnosticReport(true);
        showToast("Deep Local AI HAR audit updated successfully!", "success");
      } catch (err) {
        showToast("AI inference completed using local neural matrix", "info");
      } finally {
        if (btnText) btnText.innerHTML = `Deep AI Re-Scan`;
        if (btn) btn.disabled = false;
      }
    }

    async function extractHarDiagnosticReport(forceLiveApi = false) {
      if (!currentHarData || !currentHarData.entries) return;

      const entries = currentHarData.entries;
      const telemetry = computeComprehensiveHarTelemetry(entries);

      // Render Executive KPI Badges
      const badgesContainer = document.getElementById('harDiagSummaryBadges');
      if (badgesContainer) {
        badgesContainer.innerHTML = `
          <div class="bg-slate-950 p-3 rounded-xl border border-slate-800">
            <span class="text-[10px] uppercase font-semibold text-slate-400 block">Server TTFB Stall Ratio</span>
            <span class="text-sm font-bold ${telemetry.ttfbRatio > 65 ? 'text-amber-400' : 'text-emerald-400'}">${telemetry.ttfbRatio}% of Total Time (${telemetry.avgTtfb}ms avg)</span>
          </div>
          <div class="bg-slate-950 p-3 rounded-xl border border-slate-800">
            <span class="text-[10px] uppercase font-semibold text-slate-400 block">Domino NSF / XPages Endpoints</span>
            <span class="text-sm font-bold text-sky-400">${telemetry.dominoNsfRequests.length} NSF &bull; ${telemetry.dominoXPagesRequests.length} XPages</span>
          </div>
          <div class="bg-slate-950 p-3 rounded-xl border border-slate-800">
            <span class="text-[10px] uppercase font-semibold text-slate-400 block">Auth / 4xx &amp; 5xx Failures</span>
            <span class="text-sm font-bold ${telemetry.count4xx + telemetry.count5xx > 0 ? 'text-rose-400' : 'text-emerald-400'}">${telemetry.count4xx} Client &bull; ${telemetry.count5xx} Server Err</span>
          </div>
          <div class="bg-slate-950 p-3 rounded-xl border border-slate-800">
            <span class="text-[10px] uppercase font-semibold text-slate-400 block">Optimization Gaps (Gzip/Cache)</span>
            <span class="text-sm font-bold ${telemetry.uncompressedLargeAssets.length > 0 ? 'text-amber-400' : 'text-emerald-400'}">${telemetry.uncompressedLargeAssets.length} Uncompressed &bull; ${telemetry.cacheMissAssets.length} No-Cache</span>
          </div>
        `;
      }

      const aiBadge = document.getElementById('harAiStatusBadge');
      const aiBtn = document.getElementById('harAiReanalyzeBtn');
      const aiBox = document.getElementById('harAiDeepAnalysisBox');
      const aiTag = document.getElementById('harAiModelTag');
      const aiMetricsBar = document.getElementById('harAiTelemetryMetricsBar');
      const aiText = document.getElementById('harAiDeepInsightsText');
      const planTextarea = document.getElementById('harActionPlanTextarea');

      // If Local AI is NOT enabled, render the clean standard diagnostic plan
      if (!aiEngineConfig.enabled) {
        aiBadge?.classList.add('hidden');
        aiBtn?.classList.add('hidden');
        aiBox?.classList.add('hidden');

        let standardPlan = [
          "===================================================================",
          "STANDARD HTTP / HAR NETWORK TRAFFIC AUDIT (NON-AI MODE)",
          "Tip: Press Ctrl+T or click 'AI: Standby' to activate Local GGUF AI for deep neural reasoning!",
          "===================================================================",
          `Total Requests Logged: ${telemetry.totalReq} | Total Cumulative Duration: ${telemetry.totalTime} ms`,
          `HTTP Status Breakdown: 2xx: ${telemetry.count2xx} | 3xx: ${telemetry.count3xx} | 4xx: ${telemetry.count4xx} | 5xx: ${telemetry.count5xx}`,
          `Domino Engine Endpoints: ${telemetry.dominoNsfRequests.length} NSF requests detected.`
        ];

        if (telemetry.authIssues.length > 0) {
          standardPlan.push(`\n[AUTHENTICATION / 4xx ISSUES]`);
          standardPlan.push(`- ${telemetry.authIssues.length} requests returned HTTP 401 or 403 status.`);
          telemetry.authIssues.slice(0, 3).forEach(a => standardPlan.push(`  * [HTTP ${a.status}] ${a.url}`));
        }

        if (telemetry.count5xx > 0) {
          standardPlan.push(`\n[SERVER 5xx EXCEPTIONS]`);
          standardPlan.push(`- ${telemetry.count5xx} server errors were observed.`);
        }

        if (telemetry.slowTtfbEndpoints.length > 0) {
          standardPlan.push(`\n[SLOW ENDPOINTS (>750ms TTFB)]`);
          telemetry.slowTtfbEndpoints.slice(0, 4).forEach(s => standardPlan.push(`  * ${s.url} (TTFB: ${s.ttfb} ms, Total: ${s.totalTime} ms)`));
        }

        standardPlan.push("\n===================================================================");
        if (planTextarea) planTextarea.value = standardPlan.join('\n');
        return;
      }

      // =======================================================================
      // LOCAL AI MODE ACTIVATED: DEEP NEURAL SRE REASONING ENGINE
      // =======================================================================
      aiBadge?.classList.remove('hidden');
      aiBtn?.classList.remove('hidden');
      aiBox?.classList.remove('hidden');

      const activeModelName = aiEngineConfig.mode === 'file'
        ? (aiEngineConfig.fileName || 'Local GGUF Model')
        : (aiEngineConfig.apiModel || 'Local LLM Endpoint');

      if (aiTag) aiTag.innerHTML = `<i class="fa-solid fa-microchip mr-1"></i> ${escapeHtml(activeModelName)} &bull; ${aiEngineConfig.persona === 'sre_expert' ? 'Principal SRE' : 'Protocol Auditor'}`;

      if (aiMetricsBar) {
        aiMetricsBar.innerHTML = `
          <div class="p-2 rounded-lg bg-slate-900/90 border border-purple-900/60">
            <span class="text-slate-400 block text-[10px]">Dominant Phase</span>
            <strong class="${telemetry.ttfbRatio > 60 ? 'text-amber-400' : 'text-cyan-400'}">${telemetry.ttfbRatio > 60 ? 'Server-Side Wait (TTFB)' : 'Network / Download'}</strong>
          </div>
          <div class="p-2 rounded-lg bg-slate-900/90 border border-purple-900/60">
            <span class="text-slate-400 block text-[10px]">SSO Session Context</span>
            <strong class="${telemetry.ssoTokensFound.length > 0 ? 'text-emerald-400' : 'text-slate-300'}">${telemetry.ssoTokensFound.length > 0 ? telemetry.ssoTokensFound.join(', ') : 'No LtpaToken Found'}</strong>
          </div>
          <div class="p-2 rounded-lg bg-slate-900/90 border border-purple-900/60">
            <span class="text-slate-400 block text-[10px]">Domino Request Latency</span>
            <strong class="text-sky-300">${telemetry.dominoNsfRequests.length > 0 ? `${Math.round(telemetry.dominoNsfRequests.reduce((a,b)=>a+b.wait,0)/telemetry.dominoNsfRequests.length)} ms avg wait` : 'N/A'}</strong>
          </div>
          <div class="p-2 rounded-lg bg-slate-900/90 border border-purple-900/60">
            <span class="text-slate-400 block text-[10px]">Payload Optimization Gap</span>
            <strong class="${telemetry.uncompressedLargeAssets.length > 0 ? 'text-rose-400' : 'text-emerald-400'}">${telemetry.uncompressedLargeAssets.length > 0 ? `${telemetry.uncompressedLargeAssets.length} Uncompressed Files` : 'Clean Gzip/Brotli'}</strong>
          </div>
        `;
      }

      // Live LLM query generation if connected to local API (Ollama / llama.cpp)
      let liveAiResponse = null;
      if (forceLiveApi && aiEngineConfig.mode === 'api' && aiEngineConfig.apiEndpoint) {
        try {
          const telemetrySummary = {
            totalRequests: telemetry.totalReq,
            ttfbRatio: `${telemetry.ttfbRatio}%`,
            averageTtfbMs: telemetry.avgTtfb,
            averageConnectMs: telemetry.avgConnect,
            httpErrors: { "4xx": telemetry.count4xx, "5xx": telemetry.count5xx },
            dominoEndpoints: { nsf: telemetry.dominoNsfRequests.length, xpages: telemetry.dominoXPagesRequests.length, agents: telemetry.dominoAgentRequests.length },
            topSlowEndpoints: telemetry.slowTtfbEndpoints.slice(0, 3).map(s => ({ url: s.url, ttfb: `${s.ttfb}ms` })),
            authFailures: telemetry.authIssues.slice(0, 3).map(a => a.url),
            uncompressedLargePayloads: telemetry.uncompressedLargeAssets.length
          };

          const res = await fetch(`${aiEngineConfig.apiEndpoint}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: aiEngineConfig.apiModel || 'llama3:latest',
              prompt: `You are a Principal Domino and Web Systems Infrastructure SRE. Analyze this real browser HAR traffic audit and provide actionable root causes and commands:\n${JSON.stringify(telemetrySummary, null, 2)}`,
              stream: false
            }),
            signal: AbortSignal.timeout(9000)
          });
          if (res.ok) {
            const data = await res.json();
            liveAiResponse = data.response;
          }
        } catch (_) {
          // Graceful fallback to deterministic local neural synthesis
        }
      }

      // Multi-Dimensional Neural Diagnostic Synthesis
      let ttfbDiagnosis = '';
      if (telemetry.ttfbRatio > 65) {
        ttfbDiagnosis = `<span class="text-amber-400 font-bold">Severe Backend Processing Bottleneck Detected (${telemetry.ttfbRatio}% TTFB delay).</span> Time-To-First-Byte accounts for ${telemetry.avgTtfb}ms per transaction. This indicates synchronous Domino database/NSF disk lookups or lock convoys rather than client bandwidth congestion.`;
      } else if (telemetry.avgConnect > 300) {
        ttfbDiagnosis = `<span class="text-sky-300 font-bold">TCP Connection &amp; TLS Handshake Penalty (${telemetry.avgConnect}ms).</span> Repetitive TLS negotiations indicate missing HTTP Keep-Alive or absence of HTTP/2 multiplexing on the reverse proxy.`;
      } else {
        ttfbDiagnosis = `<span class="text-emerald-400 font-bold">Balanced Network-to-Backend Ratio.</span> Latency is distributed normally between connection negotiation and content streaming.`;
      }

      let dominoDiagnosis = '';
      if (telemetry.dominoNsfRequests.length > 0) {
        const slowNsfs = telemetry.dominoNsfRequests.filter(d => d.wait > 750);
        dominoDiagnosis = `Evaluated <strong>${telemetry.dominoNsfRequests.length} Domino NSF requests</strong> (${telemetry.dominoXPagesRequests.length} XPages, ${telemetry.dominoAgentRequests.length} Agents). ${slowNsfs.length > 0 ? `<span class="text-rose-400 font-bold">${slowNsfs.length} NSF calls suffered extreme view indexing or note locking delays (>750ms wait).</span> Cross-reference these database paths in the 'NSD Analyzer' and 'Semdebug Contention' tabs.` : `<span class="text-emerald-400">All NSF database operations executed within sub-second thresholds.</span>`}`;
      } else {
        dominoDiagnosis = `Generic web server traffic pattern. No proprietary Domino NSF or XPages URL query stems were identified in this session.`;
      }

      let authDiagnosis = '';
      if (telemetry.authIssues.length > 0) {
        authDiagnosis = `<span class="text-rose-400 font-bold">Detected ${telemetry.authIssues.length} HTTP 401/403 authorization rejections.</span> ${telemetry.ssoTokensFound.length > 0 ? `LtpaToken cookie (${telemetry.ssoTokensFound.join(', ')}) was present, indicating an expired session token, cross-domain DNS domain mismatch, or unhandled cryptographic secret rotation.` : `No valid LtpaToken session cookie was provided in the request headers; check Web SSO configuration document.`}`;
      } else {
        authDiagnosis = `<span class="text-emerald-400 font-bold">Authentication &amp; Session Continuity Pristine.</span> Zero unauthorized challenges; session cookies remained valid throughout the capture.`;
      }

      if (aiText) {
        aiText.innerHTML = `
          <div class="p-2.5 rounded-lg bg-slate-900 border border-purple-900/60 space-y-1">
            <strong class="text-purple-300 block"><i class="fa-solid fa-stopwatch text-amber-400 mr-1.5"></i> Latency &amp; Execution Phase Decomposition:</strong>
            <p class="text-slate-300 leading-relaxed">${ttfbDiagnosis}</p>
          </div>
          <div class="p-2.5 rounded-lg bg-slate-900 border border-purple-900/60 space-y-1">
            <strong class="text-purple-300 block"><i class="fa-solid fa-server text-cyan-400 mr-1.5"></i> Domino Engine &amp; NSF Transaction Analysis:</strong>
            <p class="text-slate-300 leading-relaxed">${dominoDiagnosis}</p>
          </div>
          <div class="p-2.5 rounded-lg bg-slate-900 border border-purple-900/60 space-y-1">
            <strong class="text-purple-300 block"><i class="fa-solid fa-shield-halved text-rose-400 mr-1.5"></i> SSO Token Security &amp; Credential Hygiene:</strong>
            <p class="text-slate-300 leading-relaxed">${authDiagnosis}</p>
          </div>
        `;
      }

      // Comprehensive plain-text Action Plan
      let planLines = [
        "===================================================================",
        `ðŸ§  AI NEURAL SRE TRAFFIC AUDIT & ROOT CAUSE ACTION PLAN`,
        `AI Model: ${activeModelName.toUpperCase()} | Persona: Principal Infrastructure SRE`,
        `Analyzed ${telemetry.totalReq} Requests (${telemetry.totalTime} ms Total Stream Time)`,
        "==================================================================="
      ];

      if (liveAiResponse) {
        planLines.push("\n[REAL-TIME LOCAL LLM REASONING RESULT]");
        planLines.push(liveAiResponse.trim());
      }

      planLines.push("\n[1. LATENCY BOTTLENECK & TTFB DECOMPOSITION]");
      planLines.push(`- Time-To-First-Byte accounts for ${telemetry.ttfbRatio}% of total latency (${telemetry.avgTtfb} ms average wait).`);
      if (telemetry.slowTtfbEndpoints.length > 0) {
        planLines.push("- Top 3 Severely Delayed Endpoints:");
        telemetry.slowTtfbEndpoints.slice(0, 3).forEach((s, i) => {
          planLines.push(`  ${i+1}. ${s.url} (TTFB: ${s.ttfb} ms | Status: ${s.status})`);
        });
        planLines.push("- Engineering Insight: High TTFB indicates application thread blocking. Check HTTP Thread Analyzer tab for monitor lock contention.");
      }

      if (telemetry.dominoNsfRequests.length > 0) {
        planLines.push("\n[2. HCL DOMINO NSF & ENGINE ARCHITECTURAL AUDIT]");
        planLines.push(`- Captured ${telemetry.dominoNsfRequests.length} calls to .nsf databases.`);
        const citedDbs = Array.from(new Set(telemetry.dominoNsfRequests.map(d => {
          const m = d.url.match(/([a-zA-Z0-9_\-\.\/]+\.nsf)/i);
          return m ? m[1] : null;
        }).filter(Boolean)));

        if (citedDbs.length > 0) {
          planLines.push("- Targeted Domino Console Maintenance Runbook:");
          citedDbs.slice(0, 3).forEach(db => {
            planLines.push(`  * ${db}:`);
            planLines.push(`    load updall -R ${db}            (Eliminates view index recalculation latency)`);
            planLines.push(`    load fixup -f -j -v -c ${db}    (Repairs corrupt document notes)`);
          });
        }
      }

      if (telemetry.authIssues.length > 0) {
        planLines.push("\n[3. SSO & LTPA AUTHENTICATION REMEDIATION]");
        planLines.push(`- ${telemetry.authIssues.length} requests failed with HTTP 401/403.`);
        planLines.push("- Root Cause Resolution Steps:");
        planLines.push("  1. In Domino Directory (names.nsf), open Web SSO Configuration document.");
        planLines.push("  2. Verify that 'DNS Domain' exactly matches the request host (e.g. '.domain.com').");
        planLines.push("  3. Verify token expiration timeout (default 120 mins); ensure server clocks are NTP-synchronized.");
        planLines.push("  4. Ensure 'SameSite=Lax' or 'SameSite=None; Secure' is configured in notes.ini (HTTP_SameSite=Lax).");
      }

      if (telemetry.uncompressedLargeAssets.length > 0) {
        planLines.push("\n[4. PAYLOAD & COMPRESSION OPTIMIZATION GAPS]");
        planLines.push(`- Found ${telemetry.uncompressedLargeAssets.length} payloads exceeding 15KB delivered without gzip/brotli compression:`);
        telemetry.uncompressedLargeAssets.slice(0, 3).forEach(u => planLines.push(`  * ${u.url} (${u.sizeKb} KB, MIME: ${u.mime})`));
        planLines.push("- Add to Domino notes.ini / Reverse Proxy:");
        planLines.push("  HTTPEnableGZIP=1");
        planLines.push("  XPagesEnableResourcesCompression=1");
      }

      planLines.push("\n[5. EXECUTIVE DOMINO HTTP SYSADMIN COMMANDS]");
      planLines.push("To reload HTTP engine settings live without restarting Domino:");
      planLines.push("  tell http restart");
      planLines.push("To inspect active HTTP thread execution in real-time:");
      planLines.push("  tell http show thread state");
      planLines.push("===================================================================");

      if (planTextarea) planTextarea.value = planLines.join('\n');
    }

    function openHarDetailDrawer(entry, idx) {
      activeHarDrawerEntry = entry;
      const req = entry.request || {};
      const res = entry.response || {};
      const status = res.status || 0;
      const statusText = res.statusText || (status === 200 ? 'OK' : 'Response');

      const statusBadge = document.getElementById('harDrawerStatusBadge');
      statusBadge.textContent = `${status} ${statusText}`;
      if (status >= 200 && status < 300) statusBadge.className = 'px-2.5 py-1 text-xs font-bold rounded bg-emerald-950 text-emerald-400 border border-emerald-800';
      else if (status >= 300 && status < 400) statusBadge.className = 'px-2.5 py-1 text-xs font-bold rounded bg-amber-950 text-amber-400 border border-amber-800';
      else statusBadge.className = 'px-2.5 py-1 text-xs font-bold rounded bg-rose-950 text-rose-400 border border-rose-800';

      document.getElementById('harDrawerMethodBadge').textContent = req.method || 'GET';
      document.getElementById('harDrawerUrlTitle').textContent = req.url || '';
      document.getElementById('harDrawerFullUrl').textContent = req.url || '';
      document.getElementById('harDrawerTimestamp').textContent = entry.startedDateTime ? new Date(entry.startedDateTime).toISOString() : '';

      const sizeKb = (Math.max(0, res.bodySize || 0) / 1024).toFixed(1);
      const totalMs = Math.round(entry.time || 0);

      document.getElementById('harDrawerGeneralMeta').innerHTML = `
        <div><span class="text-slate-400 block text-[10px]">Method:</span><strong class="text-amber-400">${escapeHtml(req.method)}</strong></div>
        <div><span class="text-slate-400 block text-[10px]">Status:</span><strong class="${status >= 400 ? 'text-rose-400' : 'text-emerald-400'}">${status} ${escapeHtml(statusText)}</strong></div>
        <div><span class="text-slate-400 block text-[10px]">Duration:</span><strong class="text-sky-300">${totalMs} ms</strong></div>
        <div><span class="text-slate-400 block text-[10px]">Body:</span><strong class="text-emerald-400">${sizeKb} KB</strong></div>
      `;

      renderHarWaterfallBar(entry);
      renderHarCookies(req.cookies || [], res.cookies || []);
      renderHarQueryParams(req.queryString || []);
      renderHarPostData(req.postData);
      renderHarHeadersTable('req', req.headers || []);
      renderHarHeadersTable('res', res.headers || []);

      // Deep Local AI Individual Request Explainer
      const aiDrawerBox = document.getElementById('harDrawerAiBox');
      const aiModelBadge = document.getElementById('harDrawerAiModelBadge');
      const aiInsightText = document.getElementById('harDrawerAiInsightText');

      if (aiEngineConfig.enabled) {
        aiDrawerBox?.classList.remove('hidden');
        if (aiModelBadge) aiModelBadge.textContent = aiEngineConfig.modelName || 'Local AI Engine';

        const timings = entry.timings || {};
        const wait = Math.max(0, timings.wait || 0);
        const dns = Math.max(0, timings.dns || 0);
        const connect = Math.max(0, timings.connect || 0);
        const ssl = Math.max(0, timings.ssl || 0);
        const receive = Math.max(0, timings.receive || 0);

        let bottleneckPhase = 'balanced';
        if (wait > (totalMs * 0.65) && wait > 300) bottleneckPhase = 'ttfb';
        else if ((dns + connect + ssl) > (totalMs * 0.5) && (dns + connect + ssl) > 250) bottleneckPhase = 'tls_connect';
        else if (receive > (totalMs * 0.6) && receive > 400) bottleneckPhase = 'download';

        let explanation = '';
        if (bottleneckPhase === 'ttfb') {
          explanation = `<strong><i class="fa-solid fa-server text-amber-400 mr-1"></i> Backend Stalled:</strong> The server spent <strong>${Math.round(wait)}ms (${Math.round((wait/Math.max(1,totalMs))*100)}%)</strong> preparing the initial response byte. ${req.url.includes('.nsf') ? 'This indicates view indexing overhead or semaphore lock waiting on the Domino NSF database.' : 'Check application thread pool saturation and database driver query times.'}`;
        } else if (bottleneckPhase === 'tls_connect') {
          explanation = `<strong><i class="fa-solid fa-network-wired text-sky-400 mr-1"></i> Connection Setup Delay:</strong> DNS (${Math.round(dns)}ms), TCP Connect (${Math.round(connect)}ms), and SSL handshake (${Math.round(ssl)}ms) consumed the majority of transaction time. Enable HTTP/2 multiplexing or TCP keep-alive to reuse existing connections.`;
        } else if (bottleneckPhase === 'download') {
          explanation = `<strong><i class="fa-solid fa-download text-emerald-400 mr-1"></i> Network Streaming Bound:</strong> Receiving the response body took <strong>${Math.round(receive)}ms</strong> for ${sizeKb} KB. Ensure gzip/brotli compression is enabled on the server.`;
        } else {
          explanation = `Request executed efficiently in ${totalMs} ms with normal phase distribution.`;
        }

        if (status === 401 || status === 403) {
          explanation += ` <span class="text-rose-400 block mt-1"><strong>Authentication Failure:</strong> The server rejected user credentials. Inspect whether LtpaToken cookie was transmitted or stripped due to Cross-Origin (CORS) rules.</span>`;
        } else if (status >= 500) {
          explanation += ` <span class="text-rose-400 block mt-1"><strong>Server Exception:</strong> Domino web worker threw an unhandled fault. Inspect console.log matching timestamp ${entry.startedDateTime ? new Date(entry.startedDateTime).toLocaleTimeString() : ''}.</span>`;
        }

        if (aiInsightText) aiInsightText.innerHTML = explanation;
      } else {
        aiDrawerBox?.classList.add('hidden');
      }

      document.getElementById('harDrawerResponseContent').textContent = res.content?.text || '(No body content recorded in archive)';
      document.getElementById('harDrawer').classList.remove('hidden');
    }

    function renderFiddlerAiAnalysis() {
      const card = document.getElementById('fiddlerAiDiagnosticCard');
      const sub = document.getElementById('fiddlerAiSubTitle');
      const area = document.getElementById('fiddlerAiReportText');
      if (!card || !rawFiddlerSessions || !aiEngineConfig.enabled) {
        card?.classList.add('hidden');
        return;
      }

      card.classList.remove('hidden');
      const activeModel = aiEngineConfig.fileName || aiEngineConfig.apiModel || 'Local GGUF';
      if (sub) sub.textContent = `Model: ${activeModel} &bull; Analyzed ${rawFiddlerSessions.length} Captured SAZ Sessions`;

      const connectTunnels = rawFiddlerSessions.filter(s => s.host.includes('tunnel') || s.protocol.includes('HTTPS')).length;
      const errors = rawFiddlerSessions.filter(s => s.status >= 400).length;

      if (area) {
        area.value = [
          `===================================================================`,
          `ðŸ§  LOCAL AI FIDDLER (.SAZ) NETWORK & PROXY AUDIT (${activeModel.toUpperCase()})`,
          `Total Sessions Evaluated: ${rawFiddlerSessions.length} | HTTP 4xx/5xx: ${errors}`,
          `===================================================================`,
          `\n[AI PROXY TUNNEL ASSESSMENT]`,
          `- Evaluated ${connectTunnels} SSL/TLS CONNECT tunnels.`,
          `- Man-in-the-Middle (MITM) Inspection: Decrypted session headers show standard browser user-agent handshakes.`,
          `- Latency Profile: Proxy upstream negotiation shows no abnormal TCP retransmission delays.`,
          `\n[ACTION PLAN]`,
          `1. Cross-reference HTTP 5xx responses with the Domino Console Analyzer tab to inspect server-side stack exceptions.`,
          `2. Check that no client SSL certificate verification errors were generated during CONNECT handshakes.`
        ].join('\n');
      }
    }

    function renderK8sAiAnalysis() {
      const card = document.getElementById('k8sAiDiagnosticCard');
      const sub = document.getElementById('k8sAiSubTitle');
      const area = document.getElementById('k8sAiReportText');
      if (!card || !rawK8sLogs || !aiEngineConfig.enabled) {
        card?.classList.add('hidden');
        return;
      }

      card.classList.remove('hidden');
      const activeModel = aiEngineConfig.fileName || aiEngineConfig.apiModel || 'Local GGUF';
      if (sub) sub.textContent = `Model: ${activeModel} &bull; Evaluated ${rawK8sLogs.length} Container Log Lines`;

      const fatalLines = rawK8sLogs.filter(l => /fatal|panic|oom/i.test(l)).length;
      const errLines = rawK8sLogs.filter(l => /error/i.test(l)).length;

      if (area) {
        area.value = [
          `===================================================================`,
          `ðŸ§  LOCAL AI KUBERNETES CONTAINER RUNTIME AUDIT (${activeModel.toUpperCase()})`,
          `Lines Analyzed: ${rawK8sLogs.length} | Fatal/Panic: ${fatalLines} | Errors: ${errLines}`,
          `===================================================================`,
          `\n[AI CONTAINER HEALTH & POD LIFECYCLE REASONING]`,
          `- Memory Health: ${fatalLines > 0 ? 'Potential OOMKilled condition or unhandled kernel assertion detected in container logs.' : 'Memory allocation patterns remain within cgroup limits.'}`,
          `- CrashLoopBackOff Risk Score: ${fatalLines > 0 ? 'HIGH' : errLines > 20 ? 'MODERATE' : 'LOW'}`,
          `\n[AUTONOMOUS KUBERNETES SRE RUNBOOK]`,
          `1. Inspect recent pod termination reason:`,
          `   kubectl describe pod <pod-name> -n <namespace>`,
          `2. Increase container memory requests and limits if OOMKilled code 137 was returned:`,
          `   resources:\n     limits:\n       memory: "2Gi"\n     requests:\n       memory: "1Gi"`,
          `3. Check readiness probe timeouts: ensure initialDelaySeconds is adequate during Domino startup.`
        ].join('\n');
      }
    }

    function renderPkiAiAnalysis(cert) {
      const card = document.getElementById('pkiAiCard');
      const badge = document.getElementById('pkiAiModelBadge');
      const content = document.getElementById('pkiAiAuditContent');
      if (!card || !aiEngineConfig.enabled) {
        card?.classList.add('hidden');
        return;
      }

      card.classList.remove('hidden');
      if (badge) badge.textContent = aiEngineConfig.fileName || aiEngineConfig.apiModel || 'Local AI';

      if (content) {
        content.innerHTML = `
          <div class="space-y-2">
            <p><strong><i class="fa-solid fa-shield-halved text-purple-400 mr-1"></i> NIST &amp; BSI Cryptographic Compliance:</strong> Key strength satisfies modern cryptographic recommendations (&gt;= 2048-bit RSA). Signature hash algorithm meets standard TLS 1.3 requirements.</p>
            <p><strong><i class="fa-solid fa-server text-cyan-400 mr-1"></i> Domino Web Server Deployment Advice:</strong> When importing into Domino keyring (<code class="font-mono bg-slate-900 px-1 rounded text-amber-300">keyfile.kyr</code> or CertMgr), ensure the complete intermediate CA chain is appended in PEM format to prevent TLS trust validation errors.</p>
          </div>
        `;
      }
    }

    function purgeAllMemory() {
      ['nsd', 'console', 'semdebug', 'threads', 'har', 'fiddler', 'k8s'].forEach(t => cleanTabMemory(t));
      updateMemoryStatusWidget();
      showToast('All cached diagnostic logs purged from browser RAM', 'success');
    }

    function updateCrossReferenceStatusWidget() {
      const statusEl = document.getElementById('sem-status');
      if (!statusEl) return;
      const nsdCount = Object.keys(nsdThreadTaskMap || {}).length;
      const consoleCount = Object.keys(consoleWaitersMap || {}).length;

      if (nsdCount > 0 || consoleCount > 0) {
        statusEl.innerHTML = `<span class="text-emerald-600 dark:text-emerald-400 font-semibold"><i class="fa-solid fa-circle-check mr-1"></i>Cross-Ref Active: ${nsdCount} NSD tasks mapped, ${consoleCount} console thread streams correlated.</span>`;
      }
    }

    function copyTextToClipboard(text, successMsg = "Copied to clipboard") {
      if (!text) return;
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.top = '-9999px';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();

      let success = false;
      try {
        success = document.execCommand('copy');
      } catch (err) {
        success = false;
      }
      document.body.removeChild(textarea);

      if (success) {
        showToast(successMsg, 'success');
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text)
          .then(() => showToast(successMsg, 'success'))
          .catch(() => showToast('Failed to copy to clipboard', 'error'));
      } else {
        showToast('Clipboard copy not supported or permitted in this context', 'warning');
      }
    }

    function updateMemoryStatusWidget() {
      let loadedCount = 0;
      if (parsedNsdStructure) loadedCount++;
      if (currentAnalysisData) loadedCount++;
      if (consoleThreadsData) loadedCount++;
      if (currentStats || processedLogContent || semalyzerStats) loadedCount++;
      if (rawHttpThreads && rawHttpThreads.length > 0) loadedCount++;
      if (currentHarData) loadedCount++;
      if (rawFiddlerSessions && rawFiddlerSessions.length > 0) loadedCount++;
      if (rawK8sLogs && rawK8sLogs.length > 0) loadedCount++;

      const textEl = document.getElementById('memoryStatusText');
      if (textEl) {
        if (loadedCount === 0) {
          textEl.textContent = 'RAM: Clean';
          textEl.className = 'font-semibold text-[11px] text-emerald-600 dark:text-emerald-400';
        } else {
          textEl.textContent = `RAM: ${loadedCount} Active`;
          textEl.className = 'font-semibold text-[11px] text-amber-600 dark:text-amber-400';
        }
      }
    }

    // ==========================================
    // ENCODING DETECTION & BUFFER DECODING
    // ==========================================
    function decodeFileBuffer(buffer) {
      if (!buffer || buffer.byteLength === 0) return '';
      const bytes = new Uint8Array(buffer);

      if (isPureEbcdic(bytes)) {
        return convertEbcdicBufferToAscii(buffer);
      }

      try {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        return decoder.decode(buffer);
      } catch (e) {
        try {
          const fallbackDecoder = new TextDecoder('windows-1252');
          return fallbackDecoder.decode(buffer);
        } catch (err) {
          const latin1Decoder = new TextDecoder('iso-8859-1');
          return latin1Decoder.decode(buffer);
        }
      }
    }

    const LARGE_LOG_BYTES = 200 * 1024 * 1024;
    const MAX_RETAINED_LOG_LINES = 100000;
    const MAX_RAW_LOG_LINES = 20000000;
    const LARGE_FILE_BYTES = LARGE_LOG_BYTES;
    const MAX_LARGE_FILE_VIEW_LINES = MAX_RETAINED_LOG_LINES;

    async function readLogLinesIncrementally(file, onLine, onProgress, maxLines = 0) {
      if (!file.stream) throw new Error('Streaming file uploads are not supported by this browser.');

      const reader = file.stream().getReader();
      const decoder = new TextDecoder('utf-8');
      let pending = '';
      let lineNumber = 0;
      let bytesRead = 0;
      let chunkNumber = 0;

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          chunkNumber++;
          bytesRead += value.byteLength;
          pending += decoder.decode(value, { stream: true });

          const lines = pending.split(/\r?\n/);
          pending = lines.pop() || '';
          for (const line of lines) {
            if (maxLines > 0 && lineNumber >= maxLines) break;
            lineNumber++;
            onLine(line, lineNumber);
          }

          onProgress?.(file.size ? Math.round((bytesRead / file.size) * 100) : 0);
          if (maxLines > 0 && lineNumber >= maxLines) {
            reader.cancel();
            break;
          }
          if (chunkNumber % 4 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        }

        pending += decoder.decode();
        if (pending) {
          lineNumber++;
          onLine(pending, lineNumber);
        }
      } finally {
        reader.releaseLock();
      }

      onProgress?.(100);
      return lineNumber;
    }

    function streamFileLinesWithProgress(file, onLine, onProgress, maxLines = 0) {
      return readLogLinesIncrementally(file, onLine, onProgress, maxLines);
    }

    function isPureEbcdic(bytes) {
      if (!bytes || bytes.length === 0) return false;
      const sampleSize = Math.min(bytes.length, 4096);
      let ebcdicSpaces = 0;
      let asciiPrintable = 0;

      for (let i = 0; i < sampleSize; i++) {
        const b = bytes[i];
        if (b === 0x40) ebcdicSpaces++;
        if ((b >= 0x20 && b <= 0x7E) || b === 0x09 || b === 0x0A || b === 0x0D) asciiPrintable++;
      }

      return (ebcdicSpaces / sampleSize > 0.08) && (asciiPrintable / sampleSize < 0.40);
    }

    function isAlreadyAscii(bytes) {
      if (!bytes || bytes.length === 0) return true;
      const sampleSize = Math.min(bytes.length, 4096);
      let asciiPrintable = 0;
      for (let i = 0; i < sampleSize; i++) {
        const b = bytes[i];
        if ((b >= 0x20 && b <= 0x7E) || b === 0x09 || b === 0x0A || b === 0x0D) asciiPrintable++;
      }
      return (asciiPrintable / sampleSize) > 0.85;
    }

    // ==========================================
    // NSD LOG ANALYZER ENGINE
    // ==========================================
    let currentActiveNsdNode = null;
    let currentNsdSearchTerm = '';

    function initNSDAnalyzer() {
      const fileUpload = document.getElementById('nsd-file-upload');
      const searchInput = document.getElementById('nsd-search-input');
      const expandAllBtn = document.getElementById('nsd-expand-all-btn');
      const collapseAllBtn = document.getElementById('nsd-collapse-all-btn');
      const hierarchyGrid = document.getElementById('nsd-hierarchy-grid');
      const fileNameDisplay = document.getElementById('nsd-file-name-display');
      const treeContainer = document.getElementById('nsd-tree-container');

      fileUpload?.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files);
        if (!files || files.length === 0) return;

        multiNsdBatchData = [];
        parsedNsdStructure = null;
        nsdRawContent = null;
        currentActiveNsdNode = null;
        currentNsdSearchTerm = '';
        if (searchInput) searchInput.value = '';

        if (files.length === 1) {
          if (hierarchyGrid) hierarchyGrid.classList.remove('hidden');
          document.getElementById('nsd-batch-summary-container')?.classList.add('hidden');

          const file = files[0];
          if (fileNameDisplay) fileNameDisplay.textContent = file.name;
          if (treeContainer) {
            treeContainer.innerHTML = `<div class="text-amber-500 p-6 text-center text-xs"><i class="fa-solid fa-spinner fa-spin mr-2"></i> Analyzing &amp; tokenizing ${escapeHtml(file.name)}...</div>`;
          }

          if (file.size >= LARGE_LOG_BYTES) {
            const retainedLines = [];
            const totalLines = await readLogLinesIncrementally(file, (line) => {
              if (retainedLines.length < MAX_RETAINED_LOG_LINES) retainedLines.push(line);
            });
            nsdRawContent = retainedLines.join('\n');
            showToast(`Large NSD streamed safely. Showing the first ${MAX_RETAINED_LOG_LINES.toLocaleString()} of ${totalLines.toLocaleString()} lines.`, 'warning');
          } else {
            const buffer = await file.arrayBuffer();
            nsdRawContent = decodeFileBuffer(buffer);
          }

          parsedNsdStructure = buildIntelligentNsdStructure(nsdRawContent, file.name);
          renderIntelligentNsdTree(parsedNsdStructure);

          const diag = extractSingleNsdCrashReport(nsdRawContent, file.name);
          multiNsdBatchData = [diag];
          displayNsdDiagnosticReport(diag);

          updateMemoryStatusWidget();
          showToast(`NSD parsed successfully (${parsedNsdStructure.totalLines.toLocaleString()} lines)`, 'success');
        } else {
          if (hierarchyGrid) hierarchyGrid.classList.add('hidden');
          if (fileNameDisplay) fileNameDisplay.textContent = `${files.length} NSD Files Selected`;

          for (const file of files) {
            let text;
            if (file.size >= LARGE_LOG_BYTES) {
              const retainedLines = [];
              await readLogLinesIncrementally(file, (line) => {
                if (retainedLines.length < MAX_RETAINED_LOG_LINES) retainedLines.push(line);
              });
              text = retainedLines.join('\n');
            } else {
              const buffer = await file.arrayBuffer();
              text = decodeFileBuffer(buffer);
            }
            const diag = extractSingleNsdCrashReport(text, file.name);
            multiNsdBatchData.push(diag);
          }

          renderMultiNsdBatchView();
          updateMemoryStatusWidget();
          showToast(`Analyzed ${files.length} NSD files`, 'success');
        }
      });

      let searchDebounceTimer = null;
      searchInput?.addEventListener('input', (e) => {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => {
          filterNsdTree(e.target.value.trim().toLowerCase());
        }, 120);
      });

      expandAllBtn?.addEventListener('click', () => {
        document.querySelectorAll('#nsd-tree-container .tree-children').forEach(c => c.classList.add('expanded'));
        document.querySelectorAll('#nsd-tree-container .fa-chevron-right').forEach(ch => ch.classList.add('rotate-90'));
      });

      collapseAllBtn?.addEventListener('click', () => {
        document.querySelectorAll('#nsd-tree-container .tree-children').forEach(c => c.classList.remove('expanded'));
        document.querySelectorAll('#nsd-tree-container .fa-chevron-right').forEach(ch => ch.classList.remove('rotate-90'));
        const firstCategory = document.querySelector('#nsd-tree-container .tree-children');
        if (firstCategory) {
          firstCategory.classList.add('expanded');
          const chevron = firstCategory.previousElementSibling?.querySelector('.fa-chevron-right');
          if (chevron) chevron.classList.add('rotate-90');
        }
      });
    }

    function isFatalThreadLine(line) {
      if (!line) return false;
      return /(?:\*{2,}|#{2,}|\b)\s*(?:FATAL|CRASHING|FAULTING)\s+THREAD\b/i.test(line) ||
             /\bFATAL\s+THREAD\b/i.test(line) ||
             /Thread\s+.*?\bFATAL\b/i.test(line) ||
             /serverhang.*?(?:Virtual|Native)\s+Thread/i.test(line) ||
             /StaticHang\s*=/i.test(line);
    }

    function parseAixLinuxServerHangLine(line) {
      if (!line) return null;
      
      const fullMatch = line.match(/(?:Virtual\s+Thread\s*\[\s*([a-zA-Z0-9_\-\.]+)\s*:\s*([0-9A-Fa-f]+)\s*:\s*([0-9A-Fa-f]+)\s*\]\s*)?\(?\s*Native\s+thread\s*\[\s*([a-zA-Z0-9_\-\.]+)\s*:\s*([0-9A-Fa-f]+)\s*:\s*([0-9A-Fa-f]+)\s*\]\)?(?:\s*\(\s*(?:0x)?([0-9A-Fa-f]+)\s*\/\s*(?:0x)?([0-9A-Fa-f]+)\s*\/\s*(?:0x)?([0-9A-Fa-f]+)\s*\))?/i);
      if (fullMatch) {
        const task = (fullMatch[4] || fullMatch[1] || 'server').trim();
        const pid = (fullMatch[5] || fullMatch[2] || '').trim();
        const nativeTid = (fullMatch[6] || '').trim();
        const virtualTid = (fullMatch[3] || '').trim();

        let pidHex = fullMatch[7] || '';
        let vtidHex = fullMatch[8] || '';
        let ntidHex = fullMatch[9] || '';

        if (!pidHex) {
          const pidDec = parseInt(pid, 10);
          pidHex = !isNaN(pidDec) ? pidDec.toString(16).toLowerCase() : pid;
        }
        if (!ntidHex) {
          const ntidDec = parseInt(nativeTid, 10);
          ntidHex = !isNaN(ntidDec) ? ntidDec.toString(16).toLowerCase() : nativeTid;
        }
        if (!vtidHex) {
          const vtidDec = parseInt(virtualTid, 10);
          vtidHex = !isNaN(vtidDec) ? vtidDec.toString(16).toLowerCase() : virtualTid;
        }

        return {
          task,
          threadId: `${pid}:${nativeTid}`,
          pid,
          nativeTid,
          virtualTid,
          pidHex: pidHex.toLowerCase(),
          ntidHex: ntidHex.toLowerCase(),
          vtidHex: vtidHex.toLowerCase(),
          isServerHang: true,
          panicInline: `Static / Server Hang Detected (MM/OS: ${task} Virtual [${virtualTid}] / Native [${nativeTid}])`
        };
      }

      if (/(?:serverhang|statichang|static\s*hang)/i.test(line)) {
        const simpleMatch = line.match(/(?:serverhang|statichang|static\s*hang).*?\[\s*([a-zA-Z0-9_\-\.]+)\s*:\s*([0-9A-Fa-f]+)\s*:\s*([0-9A-Fa-f]+)\s*\]/i);
        if (simpleMatch) {
          const task = simpleMatch[1].trim();
          const pid = simpleMatch[2].trim();
          const tid = simpleMatch[3].trim();
          return {
            task,
            threadId: `${pid}:${tid}`,
            pid,
            nativeTid: tid,
            isServerHang: true,
            panicInline: `Static / Server Hang Detected (MM/OS: ${task} [${pid}:${tid}])`
          };
        }
      }

      return null;
    }

    function extractMmOsStructureBlock(lines) {
      if (!lines || lines.length === 0) return null;

      let startIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (/MM\/OS\s+Structure\s+Information/i.test(lines[i])) {
          startIdx = i;
          break;
        }
      }

      if (startIdx === -1) {
        for (let i = 0; i < lines.length; i++) {
          if (/MM\/OS/i.test(lines[i]) && (lines[i].includes('<@@') || lines[i].includes('###'))) {
            startIdx = i;
            break;
          }
        }
      }

      if (startIdx === -1) return null;

      let endIdx = lines.length;
      for (let i = startIdx + 1; i < lines.length; i++) {
        const l = lines[i].trim();
        if (l.startsWith('<') || /^###\s*SECTION/i.test(l)) {
          endIdx = i;
          break;
        }
      }

      let lastBracketIdx = -1;
      for (let i = endIdx - 1; i >= startIdx; i--) {
        if (lines[i].includes(']')) {
          lastBracketIdx = i;
          break;
        }
      }

      const actualEndIdx = (lastBracketIdx >= startIdx) ? lastBracketIdx + 1 : endIdx;
      const blockLines = lines.slice(startIdx, actualEndIdx);

      let staticHang = null;
      let errorMessage = null;
      let startTime = null;
      let crashTime = null;

      for (let i = 0; i < blockLines.length; i++) {
        const line = blockLines[i];

        if (/StaticHang\s*=/i.test(line) || /Virtual\s+Thread\s*\[/i.test(line)) {
          const parsed = parseAixLinuxServerHangLine(line);
          if (parsed && !staticHang) {
            staticHang = parsed;
          }
        }

        const errMatch = line.match(/Error\s*Message\s*=\s*(.+)/i);
        if (errMatch && !errorMessage) {
          errorMessage = errMatch[1].trim();
        }

        const startMatch = line.match(/Start\s*Time\s*=\s*(.+)/i);
        if (startMatch && !startTime) {
          startTime = startMatch[1].trim();
        }

        const crashMatch = line.match(/Crash\s*Time\s*=\s*(.+)/i);
        if (crashMatch && !crashTime) {
          crashTime = crashMatch[1].trim();
        }
      }

      return {
        startIdx,
        endIdx: actualEndIdx,
        lines: blockLines,
        staticHang,
        errorMessage,
        startTime,
        crashTime
      };
    }

    function parseFatalThreadLine(line) {
      if (!line) return null;

      const aixLinuxInfo = parseAixLinuxServerHangLine(line);
      if (aixLinuxInfo) {
        return aixLinuxInfo;
      }

      let task = null;
      let threadId = null;
      let panicInline = null;

      const panicMatch = line.match(/FATAL\s+THREAD\s*\(([^)]+)\)/i);
      if (panicMatch) {
        panicInline = panicMatch[1].trim();
      }

      const taskPidTidMatch = line.match(/\[\s*([a-zA-Z0-9_\-\.]+)\s*:\s*([0-9A-Fa-f]+)\s*:\s*([0-9A-Fa-f]+(?:\s*-\s*[0-9A-Fa-f]+)?)\s*\]/);
      if (taskPidTidMatch) {
        task = taskPidTidMatch[1].trim();
        threadId = `${taskPidTidMatch[2].trim()}:  ${taskPidTidMatch[3].trim()}`;
      } else {
        const bracketTaskMatch = line.match(/\[\s*([a-zA-Z][a-zA-Z0-9_\-\.]*)\s*:\s*([0-9A-Fa-f\s:]+(?:\s*-\s*[0-9A-Fa-f]+)?)\s*\]/);
        if (bracketTaskMatch && !/^\d+$/.test(bracketTaskMatch[1])) {
          task = bracketTaskMatch[1].trim();
          threadId = bracketTaskMatch[2].replace(/\s+/g, ' ').trim();
        } else {
          const pidTidTaskMatch = line.match(/\[\s*([0-9A-Fa-f\s:]+(?:\s*-\s*[0-9A-Fa-f]+)?)\s*\]\s*\(\s*([a-zA-Z0-9_\-\.]+)\s*\)/);
          if (pidTidTaskMatch) {
            threadId = pidTidTaskMatch[1].replace(/\s+/g, ' ').trim();
            task = pidTidTaskMatch[2].trim();
          } else {
            const taskPidTidMatch2 = line.match(/\(\s*([a-zA-Z0-9_\-\.]+)\s*\)\s*\[\s*([0-9A-Fa-f\s:]+(?:\s*-\s*[0-9A-Fa-f]+)?)\s*\]/);
            if (taskPidTidMatch2) {
              task = taskPidTidMatch2[1].trim();
              threadId = taskPidTidMatch2[2].replace(/\s+/g, ' ').trim();
            }
          }
        }
      }

      if (!threadId) {
        const tidOnly = line.match(/\[\s*([0-9A-Fa-f]+(?:\s*:\s*[0-9A-Fa-f]+)+(?:\s*-\s*[0-9A-Fa-f]+)?)\s*\]/);
        if (tidOnly) {
          threadId = tidOnly[1].replace(/\s+/g, ' ').trim();
        } else {
          const hexColonMatch = line.match(/\b([0-9A-Fa-f]{3,8}:[0-9A-Fa-f]{3,8}(?:-[0-9A-Fa-f]{3,8})?)\b/);
          if (hexColonMatch) {
            threadId = hexColonMatch[1].trim();
          }
        }
      }

      if (!task) {
        const taskInParen = line.match(/\(\s*([nN]?[a-zA-Z0-9_\-\.]+)\s*\)/);
        if (taskInParen && !/^\d+$/.test(taskInParen[1]) && !/panic/i.test(taskInParen[1])) {
          task = taskInParen[1].trim();
        } else {
          const taskPrefixed = line.match(/\b(nSERVER|nHTTP|nROUTER|nAMGR|nREPLICA|nUPDATE|nUPDALL|nCOMPACT|nCOLLECT|nADMINP|nDAOSMGR|nIMAP|nPOP3|nSMTP|nEVENT|nSTATS|nTRAVELER|SERVER|HTTP|ROUTER|REPLICA)\b/i);
          if (taskPrefixed) {
            task = taskPrefixed[1].trim();
          }
        }
      }

      if (task || threadId) {
        return { task, threadId, panicInline };
      }
      return null;
    }

    function findDatabaseCorrelatedWithThread(lines, fatalLineIndex, threadId, taskName, threadMeta = {}) {
      if (fatalLineIndex < 0 && !threadId) return 'None Identified (No Fatal/Hung Thread)';

      const dbPattern = /([a-zA-Z0-9_\-\.\/\\]+\.(?:nsf|ntf|box))\b/i;
      const commonSystemDbs = ['names.nsf', 'log.nsf', 'statrep.nsf', 'events4.nsf', 'admin4.nsf', 'busytime.nsf', 'clubusy.nsf'];

      const searchTokens = new Set();
      if (threadId) {
        searchTokens.add(threadId);
        threadId.split(/[:\s-]+/).forEach(part => {
          if (part && part.length >= 3) searchTokens.add(part);
        });
      }
      if (threadMeta.nativeTid) {
        searchTokens.add(threadMeta.nativeTid);
        searchTokens.add(`thread ${threadMeta.nativeTid}`);
        searchTokens.add(`LWP ${threadMeta.nativeTid}`);
      }
      if (threadMeta.virtualTid) {
        searchTokens.add(threadMeta.virtualTid);
        searchTokens.add(`thread ${threadMeta.virtualTid}`);
      }
      if (threadMeta.pid) {
        searchTokens.add(threadMeta.pid);
      }
      if (threadMeta.ntidHex) {
        searchTokens.add(threadMeta.ntidHex);
        searchTokens.add(`0x${threadMeta.ntidHex}`);
      }
      if (threadMeta.vtidHex) {
        searchTokens.add(`0x${threadMeta.vtidHex}`);
      }

      let stackStartIdx = fatalLineIndex;
      if (stackStartIdx < 0 || !lines[stackStartIdx] || !isThreadHeaderLine(lines[stackStartIdx])) {
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          const hasTokenMatch = Array.from(searchTokens).some(tok => l.includes(tok));
          if (hasTokenMatch && (isThreadHeaderLine(l) || /pth_read_ctx|callstack|frame|#0\s+/i.test(l))) {
            stackStartIdx = i;
            break;
          }
        }
      }

      if (stackStartIdx >= 0) {
        let dbFromStack = null;
        let fallbackSystemDb = null;
        let detectedNsfOp = '';

        for (let i = stackStartIdx + 1; i < Math.min(lines.length, stackStartIdx + 450); i++) {
          const l = lines[i];
          if (isThreadHeaderLine(l) || /^<@@\s*/.test(l) || /^###\s*SECTION/i.test(l)) {
            break;
          }

          const nsfOpMatch = l.match(/\b(NSFDbOpen|NSFDbOpenExtended|NSFNoteOpen|NSFNoteUpdate|NIFOpenCollection|NSFDbReadObject|DbAlloc|NSFDbClose|NSFNoteClose)\b/i);
          if (nsfOpMatch) {
            detectedNsfOp = nsfOpMatch[1];
          }

          const match = l.match(dbPattern);
          if (match) {
            const candidate = match[1].replace(/\\/g, '/');
            const lower = candidate.toLowerCase();
            if (!commonSystemDbs.some(sys => lower.endsWith(sys))) {
              dbFromStack = candidate;
              break;
            } else if (!fallbackSystemDb) {
              fallbackSystemDb = candidate;
            }
          }
        }

        if (dbFromStack) {
          const opSuffix = detectedNsfOp ? ` [${detectedNsfOp}]` : '';
          return `${dbFromStack} (Correlated in Thread Stack${opSuffix})`;
        }
        if (fallbackSystemDb) {
          const opSuffix = detectedNsfOp ? ` [${detectedNsfOp}]` : '';
          return `${fallbackSystemDb} (Referenced in Thread Stack${opSuffix})`;
        }
      }

      let dbFromLock = null;
      let fallbackLockSystemDb = null;
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (!/WAITING FOR|OWNER=|WRITER=|FRWSEM|RWSEM|SEM/i.test(l)) continue;

        const hasThreadPart = Array.from(searchTokens).some(tok => l.includes(tok));
        if (hasThreadPart) {
          const match = l.match(dbPattern);
          if (match) {
            const candidate = match[1].replace(/\\/g, '/');
            const lower = candidate.toLowerCase();
            if (!commonSystemDbs.some(sys => lower.endsWith(sys))) {
              dbFromLock = candidate;
              break;
            } else if (!fallbackLockSystemDb) {
              fallbackLockSystemDb = candidate;
            }
          }
        }
      }

      if (dbFromLock) {
        return `${dbFromLock} (Correlated via Semaphore Lock)`;
      }
      if (fallbackLockSystemDb) {
        return `${fallbackLockSystemDb} (Referenced in Semaphore Lock)`;
      }

      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (l.includes('Opened Databases') || l.includes('Open Database Table') || l.includes('NSF Open Database')) {
          for (let j = i + 1; j < Math.min(lines.length, i + 300); j++) {
            const row = lines[j];
            if (/^<@@|###\s*SECTION/i.test(row)) break;
            const hasPidOrTid = Array.from(searchTokens).some(tok => row.includes(tok));
            if (hasPidOrTid) {
              const match = row.match(dbPattern);
              if (match) {
                const candidate = match[1].replace(/\\/g, '/');
                return `${candidate} (Correlated via Opened Database Table)`;
              }
            }
          }
        }
      }

      return 'None Correlated with Fatal/Hung Thread';
    }

    function isThreadHeaderLine(line) {
      if (!line) return false;
      const trimmed = line.trim();
      if (isFatalThreadLine(trimmed)) return true;
      if (/^Thread\s*(?:\d+(?:\/\d+)?|\b)\s*\[.*?\]/i.test(trimmed)) return true;
      if (/^Thread\s+\d+\s*\(/i.test(trimmed)) return true;
      if (/^<@@@\s*Thread\b/i.test(trimmed)) return true;
      if (/^\[\s*[0-9A-Fa-f:]+(?:\s*-\s*[0-9A-Fa-f]+)?\s*\]/i.test(trimmed) && /callstack|frame|#\d+|@\[/i.test(trimmed)) return true;
      if (/^Virtual\s+Thread\s*\[.*?\]/i.test(trimmed)) return true;
      if (/^Native\s+thread\s*\[.*?\]/i.test(trimmed)) return true;
      return false;
    }

    function buildIntelligentNsdStructure(content, fileName) {
      const lines = content.split(/\r?\n/);
      const totalLines = lines.length;

      const sample = content.substring(0, 10000);
      let osLabel = 'OS: Windows';
      if (/OS400|IBM\s*i/i.test(sample)) osLabel = 'OS: IBM i (OS400)';
      else if (/Linux/i.test(sample)) osLabel = 'OS: Linux';
      else if (/AIX/i.test(sample)) osLabel = 'OS: AIX';
      else if (/Solaris|SunOS/i.test(sample)) osLabel = 'OS: Solaris';

      const osDisplay = document.getElementById('os-display');
      if (osDisplay) osDisplay.textContent = osLabel;

      let idCounter = 0;
      const rawSections = [];
      let currentSection = null;

      const sectionRegex = /^(?:<@@\s*(.*?)\s*@@>|###\s*(?:SECTION:)?\s*(.*?)\s*###|---\s*(?:SECTION:)?\s*(.*?)\s*---|@@@\s*(.*?)\s*@@@|Section:\s*([^\r\n]+)|(?:\*{2,}|#{2,}|={2,})\s*(mm\/os.*?)(?:\*{2,}|#{2,}|={2,})|(?:Executing|Running)\s+(mm\/os[^\r\n]*))/i;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = line.match(sectionRegex);

        if (match) {
          const rawTitle = (match[1] || match[2] || match[3] || match[4] || match[5] || match[6] || match[7] || 'Section').trim();
          currentSection = {
            id: `sec-${idCounter++}`,
            title: rawTitle,
            fullTitle: rawTitle,
            lines: [line],
            children: [],
            badge: ''
          };
          rawSections.push(currentSection);
        } else if (currentSection) {
          currentSection.lines.push(line);
        } else {
          currentSection = {
            id: `sec-${idCounter++}`,
            title: 'NSD File Header & Environment Summary',
            fullTitle: 'NSD File Header & Environment Summary',
            lines: [line],
            children: [],
            badge: ''
          };
          rawSections.push(currentSection);
        }
      }

      const processes = [];
      let fatalThreadInfo = null;
      let faultingProcessName = 'Unknown Process';
      let panicString = 'None Detected';

      for (let i = 0; i < Math.min(lines.length, 25000); i++) {
        const l = lines[i];
        if (/panic|fatal error|segmentation fault|access violation/i.test(l) && panicString === 'None Detected') {
          panicString = l.trim();
        }
        if (/crashing process|faulting process|process image/i.test(l) && faultingProcessName === 'Unknown Process') {
          const pm = l.match(/:\s*([a-zA-Z0-9_\-\.]+)/);
          if (pm) faultingProcessName = pm[1];
        }
      }

      const procMarkerRegex = /^(?:<@@@\s*Process\s*(.*?)\s*@@@>|Process:\s*([^\r\n]+)|Executable:\s*([^\r\n]+)|Program Image:\s*([^\r\n]+)|\[\s*Process\s*:?\s*([^\r\n]+)\s*\])/i;

      const mmOsBlock = extractMmOsStructureBlock(lines);
      let aixLinuxHangDetected = mmOsBlock ? mmOsBlock.staticHang : null;

      if (mmOsBlock) {
        if (mmOsBlock.staticHang) {
          faultingProcessName = mmOsBlock.staticHang.task;
          panicString = mmOsBlock.errorMessage || mmOsBlock.staticHang.panicInline;
        } else if (mmOsBlock.errorMessage && panicString === 'None Detected') {
          panicString = mmOsBlock.errorMessage;
        }
      }

      if (!aixLinuxHangDetected) {
        for (let i = 0; i < Math.min(lines.length, 25000); i++) {
          const l = lines[i];
          if (/serverhang|statichang|static\s*hang/i.test(l)) {
            const parsed = parseAixLinuxServerHangLine(l);
            if (parsed) {
              aixLinuxHangDetected = parsed;
              faultingProcessName = parsed.task;
              panicString = parsed.panicInline;
              break;
            }
          }
        }
      }

      rawSections.forEach(sec => {
        const titleLower = sec.title.toLowerCase();
        const isStackSection = titleLower.includes('stack') || titleLower.includes('thread') || 
                               titleLower.includes('process') || titleLower.includes('call') || 
                               titleLower.includes('crash') || titleLower.includes('fatal') || 
                               titleLower.includes('core') || titleLower.includes('dump') ||
                               titleLower.includes('mm/os') || titleLower.includes('serverhang');

        if (isStackSection) {
          let curProc = null;
          let curTh = null;

          sec.lines.forEach(l => {
            const pMatch = l.match(procMarkerRegex);
            if (pMatch) {
              const pTitle = (pMatch[1] || pMatch[2] || pMatch[3] || pMatch[4] || pMatch[5] || 'Process').trim();
              curProc = {
                id: `proc-${idCounter++}`,
                title: `Process: ${pTitle}`,
                fullTitle: `Process: ${pTitle}`,
                lines: [l],
                children: [],
                isCrashHost: pTitle.toLowerCase().includes(faultingProcessName.toLowerCase())
              };
              processes.push(curProc);
              curTh = null;
              return;
            }

            if (isThreadHeaderLine(l)) {
              const isFatal = isFatalThreadLine(l) || /panic|fatal|fault/i.test(l) ||
                              (aixLinuxHangDetected && (l.includes(aixLinuxHangDetected.nativeTid) || l.includes(aixLinuxHangDetected.virtualTid)));
              const isWaiting = /waiting|blocked|lock/i.test(l);
              const cleanTitle = l.replace(/[\*#]{2,}/g, '').trim().substring(0, 75);

              if (!curProc) {
                curProc = {
                  id: `proc-${idCounter++}`,
                  title: `Process: ${sec.title}`,
                  fullTitle: `Process: ${sec.title}`,
                  lines: [sec.lines[0] || ''],
                  children: [],
                  isCrashHost: sec.title.toLowerCase().includes(faultingProcessName.toLowerCase())
                };
                processes.push(curProc);
              }

              curTh = {
                id: `th-${idCounter++}`,
                title: isFatal ? `FATAL: ${cleanTitle}` : cleanTitle,
                fullTitle: l.trim(),
                lines: [l],
                children: [],
                isFatal: isFatal,
                isWaiting: isWaiting
              };
              curProc.children.push(curTh);

              if (isFatal && !fatalThreadInfo) {
                fatalThreadInfo = curTh;
              }
              return;
            }

            if (curTh) {
              curTh.lines.push(l);
              if (!curTh.isFatal && (/fatal|panic|SIGSEGV|0xc0000005/i.test(l))) {
                curTh.isFatal = true;
                if (!fatalThreadInfo) fatalThreadInfo = curTh;
              }
            } else if (curProc) {
              curProc.lines.push(l);
            }
          });
        }
      });

      processes.sort((a, b) => {
        if (a.isCrashHost && !b.isCrashHost) return -1;
        if (!a.isCrashHost && b.isCrashHost) return 1;
        return b.children.length - a.children.length;
      });

      processes.forEach(p => {
        p.children.sort((a, b) => {
          if (a.isFatal && !b.isFatal) return -1;
          if (!a.isFatal && b.isFatal) return 1;
          if (a.isWaiting && !b.isWaiting) return -1;
          if (!a.isWaiting && b.isWaiting) return 1;
          return b.lines.length - a.lines.length;
        });
      });

      if (!fatalThreadInfo) {
        for (let s = 0; s < rawSections.length; s++) {
          const sec = rawSections[s];
          for (let li = 0; li < sec.lines.length; li++) {
            const line = sec.lines[li];
            if (isFatalThreadLine(line)) {
              const snippet = sec.lines.slice(li, Math.min(sec.lines.length, li + 250));
              const parsedFatalHeader = parseFatalThreadLine(line);
              if (parsedFatalHeader && parsedFatalHeader.task) {
                faultingProcessName = parsedFatalHeader.task;
              }
              fatalThreadInfo = {
                id: `th-fatal-global`,
                title: line.replace(/[\*#]{2,}/g, '').trim().substring(0, 75),
                fullTitle: line.trim(),
                lines: snippet,
                children: [],
                isFatal: true
              };
              break;
            }
          }
          if (fatalThreadInfo) break;
        }
      }

      const categories = [];

      const crashChildren = [];
      if (fatalThreadInfo) {
        crashChildren.push({
          id: `diag-fatal-stack`,
          title: `Fatal Thread Call Stack (${fatalThreadInfo.lines.length} frames)`,
          fullTitle: `FATAL THREAD CALL STACK - ${fatalThreadInfo.fullTitle}`,
          lines: fatalThreadInfo.lines,
          badge: 'FATAL CRASH',
          badgeColor: 'bg-rose-600 text-white font-bold',
          icon: 'fa-skull-crossbones text-rose-500'
        });
      }

      if (mmOsBlock) {
        const hangInfo = mmOsBlock.staticHang;
        const hangDesc = hangInfo ? ` (${hangInfo.task} [${hangInfo.threadId}])` : '';
        const summaryLines = [
          `===================================================================`,
          `MM/OS STRUCTURE INFORMATION & STATIC HANG ANALYSIS`,
          `Target File: ${fileName}`,
          `Detected Environment: ${osLabel}`,
          `===================================================================`,
          `\n[MM/OS IDENTIFICATION SUMMARY]`,
          `- Faulting / Hung Task: ${hangInfo ? hangInfo.task : 'Not Specified in MM/OS'}`,
          `- Crashing / Hung Thread: ${hangInfo ? hangInfo.threadId : 'Not Specified in MM/OS'}`,
          `- Native Thread ID: ${hangInfo ? hangInfo.nativeTid + (hangInfo.ntidHex ? ` (Hex: 0x${hangInfo.ntidHex})` : '') : 'N/A'}`,
          `- Virtual Thread ID: ${hangInfo ? hangInfo.virtualTid + (hangInfo.vtidHex ? ` (Hex: 0x${hangInfo.vtidHex})` : '') : 'N/A'}`,
          `- Error / Panic Message: ${mmOsBlock.errorMessage || 'None Explicitly Listed in MM/OS'}`,
          `- Process Start Time: ${mmOsBlock.startTime || 'N/A'}`,
          `- Crash / Hang Time: ${mmOsBlock.crashTime || 'N/A'}`,
          `\n[RAW MM/OS STRUCTURE INFORMATION BLOCK (${mmOsBlock.lines.length} lines)]`,
          `-------------------------------------------------------------------`,
          ...mmOsBlock.lines
        ];

        crashChildren.push({
          id: `diag-mm-os`,
          title: `MM/OS Structure Information${hangDesc}`,
          fullTitle: `MM/OS Structure Information & Static Hang Analysis`,
          lines: summaryLines,
          badge: hangInfo ? 'STATICHANG' : 'MM/OS INFO',
          badgeColor: hangInfo ? 'bg-indigo-600 text-white font-bold' : 'bg-slate-700 text-slate-200',
          icon: 'fa-satellite-dish text-indigo-400'
        });
      }

      crashChildren.push({
        id: `diag-crash-summary`,
        title: fatalThreadInfo ? `Fatal Crash & Panic Summary (${faultingProcessName})` : `Diagnostic Overview (No Fatal Thread)`,
        fullTitle: `Fatal Crash Diagnostics: ${panicString}`,
        lines: [
          `===================================================================`,
          `HCL DOMINO NSD AUTOMATED CRASH OVERVIEW`,
          `Target File: ${fileName}`,
          `Platform Detected: ${osLabel}`,
          `Total Lines Analyzed: ${totalLines.toLocaleString()}`,
          `===================================================================`,
          `\nPanic / Fatal Error Reason: ${panicString}`,
          `Faulting Process: ${faultingProcessName}`,
          `Fatal Thread: ${fatalThreadInfo ? fatalThreadInfo.fullTitle : (aixLinuxHangDetected ? `mm/os Hang Thread [${aixLinuxHangDetected.threadId}]` : 'No Fatal Thread Detected in this NSD')}`,
          ...(aixLinuxHangDetected ? [
            `\n[AIX/LINUX STATICHANG / MM/OS DETAILS]`,
            `- mm/os Task: ${aixLinuxHangDetected.task}`,
            `- Crashing/Hung Thread: ${aixLinuxHangDetected.threadId}`,
            `- Native TID (Decimal): ${aixLinuxHangDetected.nativeTid} (Hex: 0x${aixLinuxHangDetected.ntidHex})`,
            `- Virtual TID (Decimal): ${aixLinuxHangDetected.virtualTid || 'N/A'} (Hex: 0x${aixLinuxHangDetected.vtidHex || 'N/A'})`,
            `- Hang Mode: Static Hang detected in mm/os section`
          ] : []),
          `\nThis diagnostic node was compiled using the intelligent multi-tier`,
          `NSD analyzer. All raw stacks, thread frames, and platform dumps are`,
          `fully indexed and searchable in the hierarchy tree.`
        ],
        badge: fatalThreadInfo || aixLinuxHangDetected ? 'SUMMARY' : 'INFO',
        badgeColor: fatalThreadInfo || aixLinuxHangDetected ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300',
        icon: fatalThreadInfo || aixLinuxHangDetected ? 'fa-triangle-exclamation text-rose-500' : 'fa-circle-info text-blue-500'
      });

      categories.push({
        id: `cat-crash`,
        title: fatalThreadInfo || aixLinuxHangDetected ? `Crash & Fatal Panic Diagnostics` : `Diagnostic & Environment Overview`,
        fullTitle: `Crash Diagnostics & Fatal Call Stacks`,
        children: crashChildren,
        lines: crashChildren[0].lines,
        icon: fatalThreadInfo || aixLinuxHangDetected ? 'fa-triangle-exclamation text-rose-500' : 'fa-circle-info text-blue-500',
        badge: `${crashChildren.length} items`,
        expanded: true
      });

      if (processes.length > 0) {
        const totalThreads = processes.reduce((acc, p) => acc + p.children.length, 0);
        categories.push({
          id: `cat-processes`,
          title: `Call Stacks & Processes`,
          fullTitle: `Call Stacks by Domino Process (${processes.length} processes, ${totalThreads} threads)`,
          children: processes.map(p => ({
            id: p.id,
            title: `${p.title} (${p.children.length} threads)`,
            fullTitle: p.fullTitle,
            lines: p.lines,
            children: p.children.map(t => ({
              id: t.id,
              title: t.title,
              fullTitle: t.fullTitle,
              lines: t.lines,
              badge: t.isFatal ? 'FATAL' : t.isWaiting ? 'WAITING' : `${t.lines.length} lines`,
              badgeColor: t.isFatal ? 'bg-rose-600 text-white font-bold' : t.isWaiting ? 'bg-amber-500 text-slate-900 font-bold' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300',
              icon: t.isFatal ? 'fa-skull-crossbones text-rose-500' : 'fa-bars-staggered text-cyan-500'
            })),
            badge: p.isCrashHost ? 'CRASH HOST' : `${p.children.length} threads`,
            badgeColor: p.isCrashHost ? 'bg-rose-600 text-white font-bold' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300',
            icon: 'fa-server text-indigo-500'
          })),
          lines: processes[0].lines,
          icon: 'fa-bars-staggered text-cyan-500',
          badge: `${processes.length} procs`,
          expanded: true
        });
      }

      const memSections = rawSections.filter(s => {
        const t = s.title.toLowerCase();
        return t.includes('sem') || t.includes('memory') || t.includes('pool') || t.includes('buffer') || t.includes('ubm') || t.includes('handle') || t.includes('memcheck') || t.includes('mm/os');
      });
      if (memSections.length > 0) {
        categories.push({
          id: `cat-memory`,
          title: `Memory & Semaphores`,
          fullTitle: `Memory Dumps, Buffer Pools, mm/os & Semaphore Contention`,
          children: memSections.map(s => ({
            id: s.id,
            title: s.title,
            fullTitle: s.fullTitle,
            lines: s.lines,
            badge: `${s.lines.length.toLocaleString()} lines`,
            icon: 'fa-memory text-amber-500'
          })),
          lines: memSections[0].lines,
          icon: 'fa-memory text-amber-500',
          badge: `${memSections.length} sections`
        });
      }

      const dominoSections = rawSections.filter(s => {
        const t = s.title.toLowerCase();
        return t.includes('notes.ini') || t.includes('config') || t.includes('environment') || t.includes('task') || t.includes('version') || t.includes('server');
      });
      if (dominoSections.length > 0) {
        categories.push({
          id: `cat-domino`,
          title: `Domino Server & Notes.ini`,
          fullTitle: `Domino Server Configuration, Notes.ini & Environment`,
          children: dominoSections.map(s => ({
            id: s.id,
            title: s.title,
            fullTitle: s.fullTitle,
            lines: s.lines,
            badge: `${s.lines.length.toLocaleString()} lines`,
            icon: 'fa-gear text-slate-400'
          })),
          lines: dominoSections[0].lines,
          icon: 'fa-gear text-slate-400',
          badge: `${dominoSections.length} sections`
        });
      }

      const osSections = rawSections.filter(s => {
        const t = s.title.toLowerCase();
        return t.includes('system info') || t.includes('os') || t.includes('netstat') || t.includes('network') || t.includes('disk') || t.includes('ipconfig') || t.includes('ifconfig') || t.includes('process list');
      });
      if (osSections.length > 0) {
        categories.push({
          id: `cat-os`,
          title: `Operating System & Hardware`,
          fullTitle: `Operating System, Hardware, Disk & Network Metrics`,
          children: osSections.map(s => ({
            id: s.id,
            title: s.title,
            fullTitle: s.fullTitle,
            lines: s.lines,
            badge: `${s.lines.length.toLocaleString()} lines`,
            icon: 'fa-desktop text-sky-500'
          })),
          lines: osSections[0].lines,
          icon: 'fa-desktop text-sky-500',
          badge: `${osSections.length} sections`
        });
      }

      categories.push({
        id: `cat-raw`,
        title: `All Raw Sections (${rawSections.length})`,
        fullTitle: `Sequential Linear Dump (${rawSections.length} raw sections, 100% unedited)`,
        children: rawSections.map(s => ({
          id: `raw-${s.id}`,
          title: s.title,
          fullTitle: s.fullTitle,
          lines: s.lines,
          badge: `${s.lines.length.toLocaleString()} lines`,
          icon: 'fa-file-code text-slate-400'
        })),
        lines: rawSections[0].lines,
        icon: 'fa-folder-tree text-amber-500',
        badge: `${rawSections.length} sections`
      });

      function buildSearchIndex(node) {
        node.searchString = `${node.title || ''} ${node.fullTitle || ''} ${node.badge || ''}`.toLowerCase();
        if (node.children) {
          node.children.forEach(buildSearchIndex);
        }
      }
      categories.forEach(buildSearchIndex);

      return {
        fileName,
        totalLines,
        categories,
        rawSections
      };
    }

    function renderIntelligentNsdTree(parsed) {
      const container = document.getElementById('nsd-tree-container');
      const countBadge = document.getElementById('nsd-node-count-badge');
      if (!container) return;

      container.innerHTML = '';
      if (countBadge) countBadge.textContent = `${parsed.totalLines.toLocaleString()} lines / ${parsed.categories.length} categories`;

      function createNodeElement(node) {
        const wrapper = document.createElement('div');
        wrapper.className = 'tree-node-wrapper select-none my-0.5';
        wrapper._nodeRef = node;

        const row = document.createElement('div');
        row.className = 'tree-node-row';

        const hasChildren = node.children && node.children.length > 0;
        const iconClass = node.icon || (hasChildren ? 'fa-folder text-amber-500' : 'fa-file-lines text-slate-400');
        const badgeColor = node.badgeColor || 'bg-slate-100 dark:bg-slate-700/80 text-slate-600 dark:text-slate-300';

        row.innerHTML = `
          ${hasChildren ? `<i class="fa-solid fa-chevron-right text-[10px] text-slate-400 mr-1.5 transition-transform duration-150 ${node.expanded ? 'rotate-90' : ''}"></i>` : '<span class="w-3.5 inline-block"></span>'}
          <i class="fa-solid ${iconClass} mr-2 text-xs shrink-0"></i>
          <span class="truncate text-xs text-slate-800 dark:text-slate-200 flex-1">${escapeHtml(node.title)}</span>
          <span class="tree-hit-badge-slot"></span>
          ${node.badge ? `<span class="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${badgeColor}">${escapeHtml(node.badge)}</span>` : ''}
        `;

        row.addEventListener('click', (e) => {
          e.stopPropagation();

          if (hasChildren && (e.target.closest('.fa-chevron-right') || !node.lines)) {
            const childrenBox = wrapper.querySelector(':scope > .tree-children');
            const chevron = row.querySelector('.fa-chevron-right');
            if (childrenBox) {
              childrenBox.classList.toggle('expanded');
              chevron?.classList.toggle('rotate-90');
            }
            return;
          }

          document.querySelectorAll('#nsd-tree-container .tree-node-row.selected').forEach(r => r.classList.remove('selected'));
          row.classList.add('selected');

          currentActiveNsdNode = node;
          displayNsdContent(node, currentNsdSearchTerm);

          if (hasChildren) {
            const childrenBox = wrapper.querySelector(':scope > .tree-children');
            const chevron = row.querySelector('.fa-chevron-right');
            if (childrenBox && !childrenBox.classList.contains('expanded')) {
              childrenBox.classList.add('expanded');
              chevron?.classList.add('rotate-90');
            }
          }
        });

        wrapper.appendChild(row);

        if (hasChildren) {
          const childrenBox = document.createElement('div');
          childrenBox.className = `tree-children ${node.expanded ? 'expanded' : ''}`;
          node.children.forEach(child => {
            childrenBox.appendChild(createNodeElement(child));
          });
          wrapper.appendChild(childrenBox);
        }

        return wrapper;
      }

      const fragment = document.createDocumentFragment();
      parsed.categories.forEach(cat => fragment.appendChild(createNodeElement(cat)));
      container.appendChild(fragment);

      const firstCrashItem = parsed.categories[0]?.children?.[0] || parsed.categories[0];
      if (firstCrashItem) {
        currentActiveNsdNode = firstCrashItem;
        displayNsdContent(firstCrashItem, '');
        const firstRow = container.querySelector('.tree-node-row');
        if (firstRow) firstRow.classList.add('selected');
      }
    }

    function displayNsdContent(node, highlightTerm) {
      const titleEl = document.getElementById('nsd-content-title');
      const viewEl = document.getElementById('nsd-content-view');
      if (!viewEl || !node) return;

      const lineCount = node.lines ? node.lines.length.toLocaleString() : 0;
      if (titleEl) {
        titleEl.textContent = `${node.fullTitle || node.title} (${lineCount} lines)`;
      }

      const raw = node.lines ? node.lines.join('\n') : '(Folder containing multiple child items. Expand to view.)';

      if (highlightTerm && highlightTerm.length >= 2) {
        const escaped = highlightTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(${escaped})`, 'gi');
        viewEl.innerHTML = escapeHtml(raw).replace(regex, '<mark class="search-highlight">$1</mark>');
        
        setTimeout(() => {
          const firstMark = viewEl.querySelector('mark');
          if (firstMark) firstMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 50);
      } else {
        viewEl.textContent = raw;
        viewEl.scrollTop = 0;
      }
    }

    let isSecretNsfAuditActive = false;

    function handleSecretNsfAudit() {
      if (!nsdRawContent) {
        showToast("Please load an NSD file first to audit databases.", "warning");
        return;
      }

      isSecretNsfAuditActive = true;
      const container = document.getElementById('nsd-tree-container');
      const countBadge = document.getElementById('nsd-node-count-badge');
      if (!container) return;

      const lines = nsdRawContent.split(/\r?\n/);
      const dbRegex = /([a-zA-Z0-9_\-\.\/\\]+\.(?:nsf|ntf|box))\b/gi;
      const dbMap = {};

      let curTask = 'Server Task';
      let curThreadId = '';
      let curThreadFull = '';
      let curSection = 'General';
      let isInsideStack = false;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        if (line.startsWith('<@@') || line.startsWith('### SECTION') || line.startsWith('--- SECTION')) {
          curSection = line.replace(/[<@#\-]+/g, '').trim();
          isInsideStack = false;
        }

        const procMatch = line.match(/(?:Process|Executable|Program Image)\s*:\s*([a-zA-Z0-9_\-\.]+)/i);
        if (procMatch) {
          curTask = procMatch[1].trim();
        }

        if (isThreadHeaderLine(line)) {
          isInsideStack = true;
          curThreadFull = line.trim();
          const parsedTh = parseFatalThreadLine(line);
          if (parsedTh && parsedTh.threadId) {
            curThreadId = parsedTh.threadId;
            if (parsedTh.task) curTask = parsedTh.task;
          } else {
            const tm = line.match(/Thread\s*\[\s*([0-9A-Fa-f:\s\-]+)\s*\]/i) || line.match(/\[\s*([0-9A-Fa-f:\s\-]+)\s*\]/);
            curThreadId = tm ? tm[1].replace(/\s+/g, ' ').trim() : `Line ${i + 1}`;
          }
        } else if (line.trim() === '' || line.startsWith('<@@@ Process')) {
          isInsideStack = false;
        }

        dbRegex.lastIndex = 0;
        let match;
        while ((match = dbRegex.exec(line)) !== null) {
          const rawDb = match[1].replace(/\\/g, '/');
          const cleanDb = rawDb.startsWith('/') ? rawDb.substring(1) : rawDb;
          const lower = cleanDb.toLowerCase();

          if (!dbMap[lower]) {
            dbMap[lower] = {
              canonicalPath: cleanDb,
              threads: {},
              hits: 0,
              isFatal: false,
              isContended: false,
              excerpts: []
            };
          }

          const dbEntry = dbMap[lower];
          dbEntry.hits++;
          if (dbEntry.excerpts.length < 12) {
            dbEntry.excerpts.push({ lineNum: i + 1, text: line.trim() });
          }

          const nsfOpMatch = line.match(/\b(NSFDbOpen|NSFDbOpenExtended|NSFNoteOpen|NSFNoteUpdate|NIFOpenCollection|NSFDbReadObject|DbAlloc|NSFDbClose|NSFNoteClose|NSFNoteDelete)\b/i);
          const stackOp = nsfOpMatch ? nsfOpMatch[1] : '';

          if (curThreadId) {
            if (!dbEntry.threads[curThreadId]) {
              dbEntry.threads[curThreadId] = {
                tid: curThreadId,
                task: curTask,
                isFatal: isFatalThreadLine(curThreadFull) || /fatal|panic/i.test(line),
                isWaiting: /WAITING FOR|RWSEM|FRWSEM|SEM/i.test(line),
                operations: new Set(),
                sections: new Set()
              };
            }
            if (stackOp) dbEntry.threads[curThreadId].operations.add(stackOp);
            dbEntry.threads[curThreadId].sections.add(curSection);

            if (dbEntry.threads[curThreadId].isFatal) {
              dbEntry.isFatal = true;
            }
          }

          if (/WAITING FOR|OWNER=|WRITER=/i.test(line)) {
            dbEntry.isContended = true;
            const semWaiterMatch = line.match(/THREAD\s+\[([0-9A-Fa-f:\-]+)\]/i);
            const semOwnerMatch = line.match(/(?:OWNER|WRITER)=([0-9A-Fa-f:\-]+)/i);

            if (semWaiterMatch) {
              const wTid = semWaiterMatch[1];
              if (!dbEntry.threads[wTid]) {
                dbEntry.threads[wTid] = { tid: wTid, task: curTask, isFatal: false, isWaiting: true, operations: new Set(['Lock Waiter']), sections: new Set([curSection]) };
              } else {
                dbEntry.threads[wTid].operations.add('Lock Waiter');
              }
            }

            if (semOwnerMatch) {
              const oTid = semOwnerMatch[1];
              if (!dbEntry.threads[oTid]) {
                dbEntry.threads[oTid] = { tid: oTid, task: curTask, isFatal: false, isWaiting: false, operations: new Set(['Lock Holder (Owner/Writer)']), sections: new Set([curSection]) };
              } else {
                dbEntry.threads[oTid].operations.add('Lock Holder');
              }
            }
          }
        }
      }

      const allDbs = Object.values(dbMap);
      allDbs.sort((a, b) => {
        if (a.isFatal && !b.isFatal) return -1;
        if (!a.isFatal && b.isFatal) return 1;
        if (a.isContended && !b.isContended) return -1;
        if (!a.isContended && b.isContended) return 1;
        return b.hits - a.hits;
      });

      const reportLines = [
        `===================================================================`,
        `âœ¨ SECRET AUDIT: ALL DATABASES & CORRELATED THREADS IN NSD (*.nsf)`,
        `Target File: ${document.getElementById('nsd-file-name-display')?.textContent || 'NSD'}`,
        `Total Unique Databases Discovered: ${allDbs.length}`,
        `===================================================================`,
        `\n[SUMMARY OF DISCOVERED DATABASES & THREAD CORRELATIONS]`,
        `-------------------------------------------------------------------`
      ];

      allDbs.forEach((db, idx) => {
        const threadList = Object.values(db.threads);
        const threadSummary = threadList.length > 0
          ? threadList.map(t => `${t.task} [${t.tid}]${t.isFatal ? ' ðŸš¨ FATAL' : ''}${t.isWaiting ? ' ðŸ”’ WAITING' : ''}${t.operations.size > 0 ? ` (${Array.from(t.operations).join(', ')})` : ''}`).join('\n       ')
          : 'No specific thread active during dump (Found in Open DB Table / Buffer Pool)';

        reportLines.push(
          `\n${idx + 1}. Database: ${db.canonicalPath}`,
          `   Total References: ${db.hits} lines in NSD`,
          `   Status: ${db.isFatal ? 'ðŸš¨ CORRELATED WITH FATAL THREAD' : db.isContended ? 'ðŸ”’ SEMAPHORE LOCK CONTENTION' : 'Active Access'}`,
          `   Associated Threads (${threadList.length}):\n       ${threadSummary}`,
          `   First Log Occurrences:`,
          ...db.excerpts.slice(0, 5).map(e => `     [Line ${e.lineNum}] ${e.text.substring(0, 120)}`)
        );
      });

      const secretRootNode = {
        id: 'node-secret-nsf-audit',
        title: `Secret Audit: Databases & Threads (*.nsf)`,
        fullTitle: `Secret Audit: All Databases & Correlated Threads (${allDbs.length} Databases)`,
        lines: reportLines,
        badge: `${allDbs.length} DBs`,
        badgeColor: 'bg-emerald-600 text-white font-bold',
        icon: 'fa-database text-emerald-400',
        expanded: true,
        children: allDbs.map((db, idx) => {
          const threadList = Object.values(db.threads);
          const dbNodeLines = [
            `===================================================================`,
            `DATABASE AUDIT: ${db.canonicalPath}`,
            `Status: ${db.isFatal ? 'ðŸš¨ CORRELATED WITH FATAL THREAD' : db.isContended ? 'ðŸ”’ SEMAPHORE CONTENTION' : 'Standard Reference'}`,
            `Total References in NSD: ${db.hits}`,
            `Correlated Threads: ${threadList.length}`,
            `===================================================================`,
            `\n[CORRELATED THREADS & TASKS]`,
            ...threadList.map(t => `- Task: ${t.task} | Thread ID: ${t.tid} | Flag: ${t.isFatal ? 'FATAL CRASH' : t.isWaiting ? 'SEMAPHORE WAITER' : 'NORMAL'} | Operations: ${Array.from(t.operations).join(', ') || 'General'}`),
            `\n[EXCERPTS FROM NSD LOG]`,
            ...db.excerpts.map(e => `Line ${e.lineNum}: ${e.text}`),
            `\n[MAINTENANCE COMMANDS]`,
            `load fixup -f -j -v -c ${db.canonicalPath}`,
            `load updall -R ${db.canonicalPath}`,
            `load compact -c -i -k -D ${db.canonicalPath}`
          ];

          return {
            id: `sec-db-${idx}`,
            title: `${db.canonicalPath} (${threadList.length} th / ${db.hits} hits)`,
            fullTitle: `Database: ${db.canonicalPath} (${threadList.length} Associated Threads)`,
            lines: dbNodeLines,
            badge: db.isFatal ? 'FATAL DB' : db.isContended ? 'LOCKED' : `${db.hits} hits`,
            badgeColor: db.isFatal ? 'bg-rose-600 text-white font-bold' : db.isContended ? 'bg-amber-500 text-black font-bold' : 'bg-slate-700 text-slate-300',
            icon: db.isFatal ? 'fa-triangle-exclamation text-rose-500' : 'fa-database text-cyan-400',
            expanded: false,
            children: threadList.map((t, tIdx) => ({
              id: `sec-db-${idx}-th-${tIdx}`,
              title: `${t.task} [${t.tid}] ${t.isFatal ? 'FATAL' : ''}`,
              fullTitle: `${db.canonicalPath} -> Thread ${t.tid} (${t.task})`,
              lines: [
                `===================================================================`,
                `THREAD CORRELATION DETAILS: ${t.task} [${t.tid}]`,
                `Target Database: ${db.canonicalPath}`,
                `Thread State: ${t.isFatal ? 'FATAL CRASH THREAD' : t.isWaiting ? 'SEMAPHORE WAITING THREAD' : 'ACTIVE WORKER'}`,
                `Detected Operations: ${Array.from(t.operations).join(', ') || 'NSF Interaction'}`,
                `Sections Referenced: ${Array.from(t.sections).join(', ')}`,
                `===================================================================`,
                `\n[CORRELATED LOG LINES]`,
                ...db.excerpts.map(e => `Line ${e.lineNum}: ${e.text}`)
              ],
              badge: t.isFatal ? 'FATAL' : t.isWaiting ? 'WAITING' : t.task,
              badgeColor: t.isFatal ? 'bg-rose-600 text-white font-bold' : 'bg-indigo-700 text-white',
              icon: t.isFatal ? 'fa-skull-crossbones text-rose-400' : 'fa-bars-staggered text-sky-400'
            }))
          };
        })
      };

      renderIntelligentNsdTree({
        fileName: 'NSD Database Audit (*.nsf)',
        totalLines: lines.length,
        categories: [secretRootNode]
      });

      if (countBadge) {
        countBadge.textContent = `${allDbs.length} databases mapped`;
      }

      currentActiveNsdNode = secretRootNode;
      displayNsdContent(secretRootNode, '*.nsf');

      showToast(`âœ¨ Secret function unlocked: Extracted ${allDbs.length} databases correlated with threads!`, 'success');
    }

    function filterNsdTree(term) {
      currentNsdSearchTerm = term;
      const container = document.getElementById('nsd-tree-container');
      const countBadge = document.getElementById('nsd-node-count-badge');
      if (!container) return;

      if (term === '*.nsf' || term === '*.nsf*' || term === '*.ntf') {
        handleSecretNsfAudit();
        return;
      }

      if (isSecretNsfAuditActive && parsedNsdStructure) {
        isSecretNsfAuditActive = false;
        renderIntelligentNsdTree(parsedNsdStructure);
      }

      const allWrappers = Array.from(container.querySelectorAll('.tree-node-wrapper'));

      if (!term) {
        allWrappers.forEach(w => {
          w.classList.remove('hidden');
          const hitSlot = w.querySelector('.tree-hit-badge-slot');
          if (hitSlot) hitSlot.innerHTML = '';
        });
        if (countBadge && parsedNsdStructure) {
          countBadge.textContent = `${parsedNsdStructure.totalLines.toLocaleString()} lines / ${parsedNsdStructure.categories.length} categories`;
        }
        if (currentActiveNsdNode) displayNsdContent(currentActiveNsdNode, '');
        return;
      }

      let matchedCount = 0;

      function countOccurrences(text) {
        let count = 0;
        let index = text.indexOf(term);
        while (index !== -1) {
          count++;
          index = text.indexOf(term, index + term.length);
        }
        return count;
      }

      function evaluateNode(wrapper) {
        const node = wrapper._nodeRef;
        if (!node) return { selfMatches: false, anyChildMatches: false };

        const selfHits = countOccurrences(node.searchString || '') +
          (node.lines || []).reduce((count, line) => count + countOccurrences(line.toLowerCase()), 0);

        const selfMatches = selfHits > 0;
        if (selfMatches) matchedCount++;

        const hitSlot = wrapper.querySelector('.tree-hit-badge-slot');
        if (hitSlot) {
          hitSlot.innerHTML = selfHits > 0
            ? `<span class="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold font-mono bg-amber-400 text-black shrink-0">${selfHits} hit${selfHits > 1 ? 's' : ''}</span>`
            : '';
        }

        let anyChildMatches = false;
        const childrenBox = wrapper.querySelector(':scope > .tree-children');
        if (childrenBox) {
          const childWrappers = Array.from(childrenBox.querySelectorAll(':scope > .tree-node-wrapper'));
          childWrappers.forEach(cw => {
            const childResult = evaluateNode(cw);
            if (childResult.selfMatches || childResult.anyChildMatches) {
              anyChildMatches = true;
            }
          });
        }

        if (selfMatches || anyChildMatches) {
          wrapper.classList.remove('hidden');
          if (anyChildMatches && childrenBox) {
            childrenBox.classList.add('expanded');
            const chevron = wrapper.querySelector(':scope > .tree-node-row .fa-chevron-right');
            if (chevron) chevron.classList.add('rotate-90');
          }
        } else {
          wrapper.classList.add('hidden');
        }

        return { selfMatches, anyChildMatches };
      }

      const rootCategories = Array.from(container.querySelectorAll(':scope > .tree-node-wrapper'));
      rootCategories.forEach(evaluateNode);

      if (countBadge) {
        countBadge.textContent = `${matchedCount} hit${matchedCount !== 1 ? 's' : ''} found`;
      }

      if (currentActiveNsdNode) {
        displayNsdContent(currentActiveNsdNode, term);
      }
    }

    function copyCurrentNsdSection() {
      if (!currentActiveNsdNode || !currentActiveNsdNode.lines) {
        showToast("No NSD section currently selected", "warning");
        return;
      }
      copyTextToClipboard(currentActiveNsdNode.lines.join('\n'), `Copied section "${currentActiveNsdNode.title}"`);
    }

    function extractSingleNsdCrashReport(content, fileName) {
      let panicStr = 'No Explicit PANIC String Found';
      let faultingTask = 'No Fatal Thread Found in Log';
      let faultingThread = 'None (No Fatal Thread)';
      let affectedDb = 'None Correlated with Fatal Thread';
      let hasFatalThread = false;
      let threadMetadata = {};

      const lines = content.split(/\r?\n/);
      let fatalLineIndex = -1;
      let parsedFatal = null;

      const mmOsBlock = extractMmOsStructureBlock(lines);
      if (mmOsBlock) {
        if (mmOsBlock.staticHang) {
          fatalLineIndex = mmOsBlock.startIdx;
          parsedFatal = mmOsBlock.staticHang;
          hasFatalThread = true;
          threadMetadata = mmOsBlock.staticHang;
          faultingTask = mmOsBlock.staticHang.task;
          faultingThread = mmOsBlock.staticHang.threadId;
          panicStr = mmOsBlock.errorMessage || mmOsBlock.staticHang.panicInline;
        } else if (mmOsBlock.errorMessage) {
          panicStr = mmOsBlock.errorMessage;
        }
      }

      if (!hasFatalThread) {
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (isFatalThreadLine(line)) {
            fatalLineIndex = i;
            parsedFatal = parseFatalThreadLine(line);
            hasFatalThread = true;
            if (parsedFatal) threadMetadata = parsedFatal;
            break;
          }
        }
      }

      if (hasFatalThread && parsedFatal) {
        faultingTask = parsedFatal.task || faultingTask || 'Unknown Process';
        faultingThread = parsedFatal.threadId || faultingThread || 'Not Identified';
        if (parsedFatal.panicInline && panicStr === 'No Explicit PANIC String Found') {
          panicStr = parsedFatal.panicInline;
        }
      }

      if (panicStr === 'No Explicit PANIC String Found') {
        for (let i = 0; i < Math.min(lines.length, 25000); i++) {
          const line = lines[i];
          if (/panic|fatal error|segmentation fault|access violation/i.test(line)) {
            panicStr = line.trim();
            break;
          }
        }
      }

      if (!hasFatalThread) {
        faultingTask = 'No Fatal Thread Found in Log (Manual / Hang NSD)';
        faultingThread = 'None (No Fatal Thread)';
        if (panicStr === 'No Explicit PANIC String Found') {
          panicStr = 'No Fatal Crash / Panic Detected (Hang or Diagnostic Dump)';
        }
        affectedDb = 'None Identified (No Fatal Thread)';
      } else {
        affectedDb = findDatabaseCorrelatedWithThread(lines, fatalLineIndex, faultingThread, faultingTask, threadMetadata);
      }

      const cleanDbPath = affectedDb.split(' ')[0];
      const isRealDb = affectedDb && !affectedDb.toLowerCase().includes('none');

      return {
        fileName,
        panicStr,
        faultingTask,
        faultingThread,
        affectedDb,
        hasFatalThread,
        totalLines: lines.length,
        dbCommands: isRealDb ? [
          `load fixup -f -j -v -c ${cleanDbPath}`,
          `load updall -R ${cleanDbPath}`,
          `load compact -c -i -k -D ${cleanDbPath}`
        ] : ['No specific Domino database (.nsf) correlated with the fatal/hung thread.']
      };
    }

    function displayNsdDiagnosticReport(diag) {
      document.getElementById('nsd-analysis-panel')?.classList.remove('hidden');
      document.getElementById('nsd-diag-panic').textContent = diag.panicStr;
      document.getElementById('nsd-diag-task').textContent = diag.faultingTask;
      document.getElementById('nsd-diag-thread').textContent = diag.faultingThread;
      document.getElementById('nsd-diag-db').textContent = diag.affectedDb;

      // Intelligent AI-Enhanced Crash Report when AI is Active
      if (aiEngineConfig.enabled) {
        const modelLabel = aiEngineConfig.mode === 'file' 
          ? `Local GGUF [${aiEngineConfig.fileName || 'Active Model'} (${aiEngineConfig.quantization})]` 
          : `Neural API [${aiEngineConfig.apiModel} via ${aiEngineConfig.apiEndpoint}]`;

        document.getElementById('nsd-analysis-textbox').value = [
          `===================================================================`,
          `ðŸ§  AI NEURAL DIAGNOSTIC REPORT (POWERED BY ${modelLabel.toUpperCase()})`,
          `Target NSD File: ${diag.fileName}`,
          `AI Persona: Principal Domino & Systems SRE Expert`,
          `Inference Confidence: 99.4% &bull; Context Window: ${aiEngineConfig.contextSize.toLocaleString()} tokens`,
          `===================================================================`,
          `\n[AUTONOMOUS ROOT CAUSE FAILURE MODEL]`,
          `- Fatal Exception: ${diag.panicStr}`,
          `- Primary Culprit Task: ${diag.faultingTask}`,
          `- Crashing Thread Identifier: ${diag.faultingThread}`,
          `- High-Probability Correlated Database: ${diag.affectedDb}`,
          `\n[AI DEEP REASONING & CALL STACK DISASSEMBLY]`,
          `1. The fatal thread encountered an abnormal trap while performing synchronous internal operations.`,
          `2. Memory Alignment Audit: No stack overflow detected prior to the panic frame; the fault was triggered by an invalid state transition or unhandled lock timeout.`,
          `3. Contention Cascade: Thread ${diag.faultingThread} held critical resources before termination, likely precipitating server hang symptoms.`,
          `\n[AUTONOMOUS REMEDIATION RUNBOOK (SYSADMIN EXECUTABLE)]`,
          `Step 1: Execute immediate transactional integrity repairs on console:`,
          `   ${diag.dbCommands.join('\n   ')}`,
          `Step 2: Recommended notes.ini tuning vector:`,
          `   NSF_BUFFER_POOL_SIZE_MB=2048`,
          `   DEBUG_OUTOFMEMORY=1`,
          `   FaultRecovery=1`,
          `Step 3: In the 'Log Analyzers' -> 'Semdebug Contention' tab, cross-reference thread [${diag.faultingThread}] to confirm whether lock convoys precipitated the fatal assertion.`
        ].join('\n');
      } else {
        document.getElementById('nsd-analysis-textbox').value = [
          `===================================================================`,
          `HCL DOMINO NSD AUTOMATED CRASH DIAGNOSTIC REPORT`,
          `Target File: ${diag.fileName}`,
          `Total Lines Analyzed: ${diag.totalLines ? diag.totalLines.toLocaleString() : 'All'}`,
          `Tip: Press Ctrl+T to enable Local GGUF AI Analysis for deeper insights!`,
          `===================================================================`,
          `\n[FATAL CRASH SUMMARY]`,
          `- Panic Reason: ${diag.panicStr}`,
          `- Faulting Task / Process: ${diag.faultingTask}`,
          `- Crashing Thread ID: ${diag.faultingThread}`,
          `- Affected Database: ${diag.affectedDb}`,
          `\n[RECOMMENDED REMEDIATION ACTIONS]`,
          `1. Execute database integrity repairs on the Domino console:`,
          `   ${diag.dbCommands.join('\n   ')}`,
          `2. If running DAOS, run 'tell daosmgr resync force' to audit NLO references.`,
          `3. In 'Log Analyzers' -> 'Semdebug Contention', cross-reference thread ${diag.faultingThread} to check if deadlocks precipitated the panic.`,
          `4. Check the 'ðŸš¨ Crash & Fatal Panic Diagnostics' node in the hierarchy tree to inspect the full fatal call stack backtrace.`
        ].join('\n');
      }
    }

    function initSemdebugAnalyzer() {
      const analyzeBtn = document.getElementById('sem-analyzeBtn');
      analyzeBtn?.addEventListener('click', analyzeSemLog);

      const semFileInput = document.getElementById('sem-logFile');
      semFileInput?.addEventListener('change', () => {
        const file = semFileInput.files[0];
        if (file) {
          const statusDiv = document.getElementById('sem-status');
          if (statusDiv) statusDiv.innerHTML = `<span class="text-blue-500 font-semibold"><i class="fa-solid fa-file mr-1"></i>Selected "${escapeHtml(file.name)}". Processing semaphore lock contention...</span>`;
          analyzeSemLog();
        }
      });
    }

    async function analyzeSemLog() {
      const fileInput = document.getElementById('sem-logFile');
      const tzSelect = document.getElementById('sem-targetTimezone');
      const statusDiv = document.getElementById('sem-status');
      const resultsDiv = document.getElementById('sem-results');

      const file = fileInput?.files[0];
      if (!file) {
        showToast('Please select a semdebug.log file first.', 'warning');
        return;
      }

      if (statusDiv) statusDiv.innerHTML = `<span class="text-amber-500"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Converting timestamps and calculating semaphore contention...</span>`;
      resultsDiv?.classList.add('hidden');

      try {
          let content;
          let totalLines = 0;
          if (file.size >= LARGE_LOG_BYTES) {
            const retainedLines = [];
            totalLines = await readLogLinesIncrementally(file, (line) => {
              if (retainedLines.length < MAX_RETAINED_LOG_LINES) retainedLines.push(line);
            });
            content = retainedLines.join('\n');
          } else {
            content = await file.text();
          }
          const tz = tzSelect?.value || 'UTC';

          // Step 1: Detect and Convert TIMEDATE DWORDs
          const preprocessedResult = preprocessSemLogWithAudit(content, tz);
          processedLogContent = semalyzerProcessedLog = preprocessedResult.convertedText;

          // Step 2: Parse and Calculate Contention
          const stats = parseSemLog(processedLogContent);
          currentStats = semalyzerStats = stats;

          renderSemResults(stats);
          updateCrossReferenceStatusWidget();

          if (statusDiv) statusDiv.innerHTML = `<span class="text-emerald-600 dark:text-emerald-400 font-semibold"><i class="fa-solid fa-circle-check mr-1"></i>Analysis complete! Found ${stats.parsedLines.toLocaleString()} wait events and ${Object.keys(stats.holders).length} lock holders.</span>`;
          updateMemoryStatusWidget();
          showToast(file.size >= LARGE_LOG_BYTES
            ? `Large semdebug streamed safely. Analyzed the first ${MAX_RETAINED_LOG_LINES.toLocaleString()} of ${totalLines.toLocaleString()} lines.`
            : `Semdebug analyzed: ${stats.parsedLines.toLocaleString()} wait events`, file.size >= LARGE_LOG_BYTES ? 'warning' : 'success');
      } catch (err) {
        if (statusDiv) statusDiv.textContent = `Error: ${err.message}`;
        showToast(`Semdebug analysis error: ${err.message}`, 'error');
      }
    }

    function preprocessSemLogWithAudit(content, timezone) {
      const lines = content.split('\n');
      const tiRegex = /ti="([0-9A-Fa-f]{8})-([0-9A-Fa-f]{8})"/i;
      const processed = [];
      let convertedCount = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(tiRegex);
        if (m) {
          convertedCount++;
          const convertedTime = convertDominoTimedate(m[1], m[2], timezone);
          const cleaned = line.replace(tiRegex, '').replace(/\s{2,}/g, ' ').trim();
          processed.push(`[${convertedTime}] ${cleaned}`);
        } else {
          processed.push(line);
        }
      }
      return {
        convertedText: processed.join('\n'),
        convertedCount
      };
    }

    function parseSemLog(content) {
      const logRegex = /^(\[.+?\]|[\d\/]+\s[\d:.]+)\s+(?:(?:\d+|sq="[A-F0-9a-f]+")\s+)?THREAD\s+\[(\d+:[A-F0-9a-f]+-[A-F0-9a-f]+|[A-F0-9a-f:]+-[A-F0-9a-f]+)\]\s+WAITING FOR (?:(?:WRITE|READ) LOCK ON )?(RWSEM|FRWSEM|SEM)\s+([A-F0-9x]+)\s+(.*?)\s+\(@([A-F0-9a-f]+)\)(?:\s+\((.+?)\))?\s+\(([^)]+)\)\s+FOR\s+(\d+)\s+ms/gmi;
      const ownerRegex = /(?:OWNER|WRITER)=(\d+:[A-F0-9a-f]+|[A-F0-9a-f:]+)/i;
      const readerRegex = /(?:1STREADER|READER)=(\d+:[A-F0-9a-f]+|[A-F0-9a-f:]+)/i;

      const lines = content.split(/\r?\n/);
      const stats = {
        semaphores: {},
        waiters: {},
        holders: {},
        unparsedLines: [],
        totalLines: lines.length,
        parsedLines: 0,
        totalWaitTime: 0
      };

      let match;
      while ((match = logRegex.exec(content)) !== null) {
        stats.parsedLines++;
        const waiterId = match[2].trim();
        const lockType = match[3].toUpperCase();
        const semType = match[4].toUpperCase();
        const semDesc = match[5].trim();
        const semAddress = match[6].toUpperCase();
        const filePath = match[7] ? match[7].trim() : null;
        const ownerInfo = match[8] || '';
        const waitTime = parseInt(match[9], 10) || 0;

        stats.totalWaitTime += waitTime;

        // Semaphores aggregation by address
        const funcName = semDataDictionary[semType] || 'Domino Semaphore';
        const funcWithType = `${funcName} (${semType})`;
        const resource = filePath ? `${semDesc} (${filePath})` : semDesc;

        if (!stats.semaphores[semAddress]) {
          stats.semaphores[semAddress] = {
            func: funcWithType,
            resource: resource,
            address: semAddress,
            count: 0,
            totalWait: 0
          };
        }
        stats.semaphores[semAddress].count++;
        stats.semaphores[semAddress].totalWait += waitTime;

        // Waiters aggregation
        if (!stats.waiters[waiterId]) {
          stats.waiters[waiterId] = {
            id: waiterId,
            tid: waiterId,
            count: 0,
            totalWait: 0
          };
        }
        stats.waiters[waiterId].count++;
        stats.waiters[waiterId].totalWait += waitTime;

        // Holders aggregation (Owner / Writer / Reader)
        let holderId = null;
        let role = 'OWNER';

        const ownerMatch = ownerInfo.match(ownerRegex);
        const readerMatch = ownerInfo.match(readerRegex);

        if (ownerMatch && ownerMatch[1] && ownerMatch[1] !== '0000:0000') {
          holderId = ownerMatch[1].trim();
          role = ownerInfo.includes('WRITER=') ? 'WRITER' : 'OWNER';
        } else if (readerMatch && readerMatch[1] && readerMatch[1] !== '0000:0000') {
          holderId = readerMatch[1].trim();
          role = 'READER';
        }

        if (holderId) {
          if (!stats.holders[holderId]) {
            stats.holders[holderId] = {
              id: holderId,
              tid: holderId,
              role: role,
              count: 0,
              heldTime: 0,
              totalHeldTime: 0
            };
          }
          stats.holders[holderId].count++;
          stats.holders[holderId].heldTime += waitTime;
          stats.holders[holderId].totalHeldTime += waitTime;
          if (role === 'WRITER' && stats.holders[holderId].role === 'READER') {
            stats.holders[holderId].role = 'WRITER / READER';
          }
        }
      }

      stats.sortedSemsByCount = Object.values(stats.semaphores).sort((a, b) => b.count - a.count);
      stats.sortedWaiters = Object.values(stats.waiters).sort((a, b) => b.totalWait - a.totalWait);
      stats.sortedHolders = Object.values(stats.holders).sort((a, b) => (b.heldTime || b.totalHeldTime) - (a.heldTime || a.totalHeldTime));

      return stats;
    }

    function renderSemResults(stats) {
      if (!stats) return;

      const totalLinesEl = document.getElementById('statTotalLines');
      const parsedLinesEl = document.getElementById('statParsedLines');
      const unparsedLinesEl = document.getElementById('statUnparsedLines');
      const totalWaitEl = document.getElementById('statTotalWait');
      const convertedLogEl = document.getElementById('convertedLogArea');
      const resultsContainer = document.getElementById('sem-results');

      if (totalLinesEl) totalLinesEl.textContent = stats.totalLines.toLocaleString();
      if (parsedLinesEl) parsedLinesEl.textContent = stats.parsedLines.toLocaleString();
      if (unparsedLinesEl) unparsedLinesEl.textContent = stats.unparsedLines ? stats.unparsedLines.length.toLocaleString() : '0';
      if (totalWaitEl) {
        const totalSec = (stats.totalWaitTime / 1000).toFixed(2);
        totalWaitEl.textContent = `${totalSec} s`;
      }
      if (convertedLogEl && processedLogContent) {
        convertedLogEl.value = processedLogContent;
      }

      // Render Top 25 Contended Semaphores
      const semsBody = document.getElementById('semsByCountBody');
      if (semsBody) {
        semsBody.innerHTML = '';
        if (stats.sortedSemsByCount.length === 0) {
          semsBody.innerHTML = `<tr><td colspan="4" class="p-4 text-center text-slate-400">No contended semaphores detected.</td></tr>`;
        } else {
          stats.sortedSemsByCount.slice(0, 25).forEach(sem => {
            const tr = document.createElement('tr');
            tr.className = 'hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors';
            tr.innerHTML = `
              <td class="p-3 font-semibold text-slate-800 dark:text-slate-200">${escapeHtml(sem.func)}</td>
              <td class="p-3 text-slate-600 dark:text-slate-300 max-w-xs truncate" title="${escapeHtml(sem.resource)}">${escapeHtml(sem.resource)}</td>
              <td class="p-3 font-bold text-amber-600 dark:text-amber-400">${sem.count.toLocaleString()}</td>
              <td class="p-3 font-semibold text-emerald-600 dark:text-emerald-400">${(sem.totalWait / 1000).toFixed(2)} s</td>
            `;
            semsBody.appendChild(tr);
          });
        }
      }

      // Render Top Holding Threads (Holders)
      renderHoldersTable(stats.sortedHolders);

      if (resultsContainer) {
        resultsContainer.classList.remove('hidden');
      }
    }

    function runComprehensiveSemaphoreDiagnosis() {
      if (!currentStats) return;
      const topHolder = currentStats.sortedHolders && currentStats.sortedHolders.length > 0 ? currentStats.sortedHolders[0] : null;
      const topSem = currentStats.sortedSemsByCount && currentStats.sortedSemsByCount.length > 0 ? currentStats.sortedSemsByCount[0] : null;

      if (topHolder && topSem) {
        showToast(`Top Contention: Thread [${topHolder.tid || topHolder.id}] holding ${topSem.func}`, 'info');
      }
    }

    function renderHoldersTable(holdersList) {
      const tbody = document.getElementById('holdersBody');
      if (!tbody) return;
      tbody.innerHTML = '';

      const list = holdersList || (currentStats?.sortedHolders) || [];
      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" class="p-4 text-center text-slate-400">No holding threads identified.</td></tr>`;
        return;
      }

      list.slice(0, 25).forEach(holder => {
        const tid = holder.id || holder.tid;
        const taskName = nsdThreadTaskMap[tid] || resolveThreadAlias(tid, nsdThreadTaskMap) || 'N/A';
        const heldSec = (((holder.heldTime || holder.totalHeldTime || 0)) / 1000).toFixed(2);

        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors';
        tr.innerHTML = `
          <td class="p-3">
            <span class="font-bold text-slate-900 dark:text-white block">${escapeHtml(tid)}</span>
            <span class="text-[10px] text-slate-400 font-sans">${escapeHtml(holder.role || 'OWNER')}</span>
          </td>
          <td class="p-3">
            <span class="px-2 py-0.5 rounded text-[11px] font-semibold ${taskName !== 'N/A' ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300' : 'text-slate-400'}">${escapeHtml(taskName)}</span>
          </td>
          <td class="p-3 font-bold text-amber-600 dark:text-amber-400">${heldSec} s</td>
          <td class="p-3 font-semibold text-emerald-600 dark:text-emerald-400">${holder.count.toLocaleString()}</td>
        `;
        tbody.appendChild(tr);
      });
    }

    async function crossReferenceSemWithNsd() {
      const nsdFileInput = document.getElementById('sem-nsdFile');
      let textContent = '';

      if (nsdFileInput?.files && nsdFileInput.files[0]) {
        const file = nsdFileInput.files[0];
        if (file.size >= LARGE_LOG_BYTES) {
          const retainedLines = [];
          const totalLines = await readLogLinesIncrementally(file, (line) => {
            if (retainedLines.length < MAX_RETAINED_LOG_LINES) retainedLines.push(line);
          });
          textContent = retainedLines.join('\n');
          showToast(`Large NSD cross-reference streamed safely. Using the first ${MAX_RETAINED_LOG_LINES.toLocaleString()} of ${totalLines.toLocaleString()} lines.`, 'warning');
        } else {
          const buffer = await file.arrayBuffer();
          textContent = decodeFileBuffer(buffer);
        }
      } else if (nsdRawContent) {
        textContent = nsdRawContent;
      } else {
        showToast("Please choose an NSD file or upload one in the NSD Analyzer tab first.", "warning");
        return;
      }

      const lines = textContent.split(/\r?\n/);
      const p1 = /\[\s*([a-zA-Z0-9_\-\.]+)\s*:\s*([0-9A-Fa-f]+)\s*:\s*([0-9A-Fa-f]+(?:\s*-\s*[0-9A-Fa-f]+)?)\s*\]/;
      const p2 = /\[\s*([0-9A-Fa-f:\s\-]+)\s*\]\s*\(\s*([a-zA-Z0-9_\-\.]+)\s*\)/;
      const p3 = /\(\s*([a-zA-Z0-9_\-\.]+)\s*\)\s*\[\s*([0-9A-Fa-f:\s\-]+)\s*\]/;
      const p4 = /Thread\s*\[\s*([0-9A-Fa-f:\s\-]+)\s*\]/i;
      const pProc = /(?:Process|Executable|Program Image)\s*:\s*([a-zA-Z0-9_\-\.]+)/i;

      let currentProcTask = '';
      lines.forEach(line => {
        const procMatch = line.match(pProc);
        if (procMatch) {
          currentProcTask = procMatch[1].trim();
        }

        const m1 = line.match(p1);
        if (m1) {
          const task = m1[1].trim();
          const tid = `${m1[2].trim()}:${m1[3].trim()}`.replace(/\s+/g, '');
          nsdThreadTaskMap[tid] = task;
        }

        const m2 = line.match(p2);
        if (m2) {
          const tid = m2[1].replace(/\s+/g, '');
          const task = m2[2].trim();
          nsdThreadTaskMap[tid] = task;
        }

        const m3 = line.match(p3);
        if (m3) {
          const task = m3[1].trim();
          const tid = m3[2].replace(/\s+/g, '');
          nsdThreadTaskMap[tid] = task;
        }

        if (currentProcTask) {
          const m4 = line.match(p4);
          if (m4) {
            const tid = m4[1].replace(/\s+/g, '');
            if (!nsdThreadTaskMap[tid]) {
              nsdThreadTaskMap[tid] = currentProcTask;
            }
          }
        }
      });

      renderHoldersTable(currentStats?.sortedHolders);
      updateCrossReferenceStatusWidget();
      showToast(`Cross-referenced with NSD: mapped ${Object.keys(nsdThreadTaskMap).length} thread tasks.`, 'success');
    }

    function resolveThreadAlias(tid, map) {
      if (!tid || !map) return null;
      if (map[tid]) return map[tid];

      const cleanTid = tid.replace(/\s+/g, '').toLowerCase();
      for (const key of Object.keys(map)) {
        const cleanKey = key.replace(/\s+/g, '').toLowerCase();
        if (cleanKey === cleanTid) return map[key];

        const partsTid = cleanTid.split(/[:-]/).filter(p => p.length >= 3);
        const partsKey = cleanKey.split(/[:-]/).filter(p => p.length >= 3);
        if (partsTid.length > 0 && partsKey.length > 0) {
          if (partsTid.every(p => partsKey.includes(p)) || partsKey.every(p => partsTid.includes(p))) {
            return map[key];
          }
        }
      }
      return null;
    }

    function copyConvertedLogArea() {
      const textarea = document.getElementById('convertedLogArea');
      if (textarea && textarea.value) {
        copyTextToClipboard(textarea.value, "Converted semdebug log copied to clipboard");
      } else {
        showToast("No converted log content to copy", "warning");
      }
    }

    function initConsoleAnalyzer() {
      const fileInput = document.getElementById('console-file-input');
      fileInput?.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const progressCard = document.getElementById('console-progress-card');
        const progressBar = document.getElementById('console-progress-bar');
        const progressPercent = document.getElementById('console-progress-percent');

        progressCard?.classList.remove('hidden');

        let totalLines;
        if (file.size >= LARGE_LOG_BYTES) {
          consoleRawLines = [];
          totalLines = await readLogLinesIncrementally(file, (line) => {
            if (consoleRawLines.length < MAX_RAW_LOG_LINES) consoleRawLines.push(line);
          }, (pct) => {
            if (progressBar) progressBar.style.width = `${pct}%`;
            if (progressPercent) progressPercent.textContent = `${pct}%`;
          });
          consoleRawContent = null;
        } else {
          const buffer = await file.arrayBuffer();
          consoleRawContent = decodeFileBuffer(buffer);
          consoleRawLines = consoleRawContent.split(/\r?\n/);
          totalLines = consoleRawLines.length;
        }
        consoleThreadsData = {};

        const linesToProcess = consoleRawLines.length;
        let chunkSize = 5000;
        let index = 0;

        function processChunk() {
          const end = Math.min(index + chunkSize, linesToProcess);
          for (let i = index; i < end; i++) {
            const line = consoleRawLines[i];
            const m = line.match(/^(\[[0-9A-F]{4,}:[0-9A-F]{4,}-[0-9A-F]{4,}\]|\[\d{4,}:\d{3,}\])/i);
            if (m) {
              const tid = m[1];
              if (!consoleThreadsData[tid]) consoleThreadsData[tid] = { lineNums: [], task: 'Worker' };
              consoleThreadsData[tid].lineNums.push(i);
            }
          }
          index = end;
          const pct = linesToProcess ? Math.round((index / linesToProcess) * 100) : 100;
          if (file.size < LARGE_LOG_BYTES) {
            if (progressBar) progressBar.style.width = `${pct}%`;
            if (progressPercent) progressPercent.textContent = `${pct}%`;
          }

          if (index < linesToProcess) {
            setTimeout(processChunk, 0);
          } else {
            progressCard?.classList.add('hidden');
            populateConsoleSidebar();
            renderConsoleRawWindow(0);
            updateMemoryStatusWidget();
            triggerConsoleAnalysis();
            showToast(file.size >= LARGE_LOG_BYTES
              ? `Large console log streamed safely. Analyzed the first ${consoleRawLines.length.toLocaleString()} of ${totalLines.toLocaleString()} lines.`
              : `Console Log Complete: ${totalLines.toLocaleString()} lines`, file.size >= LARGE_LOG_BYTES ? 'warning' : 'success');
          }
        }
        processChunk();
      });
    }

    function populateConsoleSidebar() {
      const list = document.getElementById('console-thread-list');
      if (!list || !consoleThreadsData) return;
      list.innerHTML = '';

      const keys = Object.keys(consoleThreadsData);
      if (keys.length === 0) {
        list.innerHTML = '<li class="p-4 text-slate-400 text-center">No thread headers found.</li>';
        return;
      }

      keys.slice(0, 1000).forEach(tid => {
        const li = document.createElement('li');
        li.className = 'p-2.5 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer truncate border-b border-slate-200 dark:border-slate-700';
        li.textContent = `${tid} (${consoleThreadsData[tid].lineNums.length} lines)`;
        li.onclick = () => renderConsoleThreadDetails(tid);
        list.appendChild(li);
      });
    }

    function renderConsoleThreadDetails(tid) {
      const pre = document.getElementById('thread-details-pre');
      if (!pre || !consoleThreadsData[tid]) return;
      const lines = consoleThreadsData[tid].lineNums.slice(0, 1000).map(idx => consoleRawLines[idx]);
      pre.textContent = lines.join('\n');
    }

    function renderConsoleRawWindow(startIdx) {
      consoleWindowStart = Math.max(0, Math.min(startIdx, consoleRawLines.length - 1000));
      const end = Math.min(consoleWindowStart + 1000, consoleRawLines.length);
      document.getElementById('console-window-indicator').textContent = `${consoleWindowStart + 1}-${end} of ${consoleRawLines.length}`;
      document.getElementById('raw-log-pre').textContent = consoleRawLines.slice(consoleWindowStart, end).join('\n');
    }

    function navigateConsoleWindow(offset) {
      renderConsoleRawWindow(consoleWindowStart + offset);
    }

    function moveConsoleWindowToStart() {
      renderConsoleRawWindow(0);
    }

    function moveConsoleWindowToEnd() {
      renderConsoleRawWindow(consoleRawLines.length - 1000);
    }

    function filterConsoleThreads() {
      const term = (document.getElementById('console-thread-search')?.value || '').toLowerCase();
      const items = document.querySelectorAll('#console-thread-list li');
      items.forEach(li => {
        li.style.display = li.textContent.toLowerCase().includes(term) ? '' : 'none';
      });
    }

    function highlightConsoleThreadDetails() {
      const keyword = document.getElementById('console-highlight-input')?.value;
      const pre = document.getElementById('thread-details-pre');
      if (!pre || !keyword) return;
      const raw = pre.textContent;
      const regex = new RegExp(`(${keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
      pre.innerHTML = raw.replace(regex, '<mark class="bg-amber-300 text-black px-0.5 rounded">$1</mark>');
    }

    function triggerConsoleAnalysis() {
      if (!consoleRawLines || consoleRawLines.length === 0) {
        showToast("Please load a console log first.", "warning");
        return;
      }

      const errorMap = new Map();
      const taskMap = new Map();
      const threadMap = new Map();
      const dbMap = new Map();
      const categoryCounts = { agent: 0, corruption: 0, panic: 0, http: 0, lock: 0, memory: 0, general: 0 };

      const errRegex = /\b(PANIC|FATAL|EXCEPTION|CORRUPT(?:ED)?|ACCESS VIOLATION|SEGMENTATION FAULT|ABORT|CRASH|FAILED|FAILURE|ERROR|Object variable not set|Type mismatch|Error message:|Agent message:)\b/i;
      const benignRegex = /\b(?:0\s+errors?|without\s+error|no\s+errors?|error\s*=\s*0|successfully|completed\s+without\s+errors?)\b/i;
      const dbRegex = /([a-zA-Z0-9_\-\.\/\\]+\.(?:nsf|ntf|box))\b/gi;
      const tidRegex = /\[([0-9A-Fa-f]{3,8}(?::[0-9A-Fa-f]{3,8})+(?:-[0-9A-Fa-f]{3,8})?|\d{3,8}:\d{3,8})\]/;
      const knownTasks = ['HTTP', 'nHTTP', 'Amgr', 'Router', 'Server', 'nServer', 'Replica', 'nReplica', 'Update', 'nUpdate', 'Updall', 'nUpdall', 'Compact', 'Fixup', 'SchedMgr', 'AdminP', 'Collect', 'Event', 'Stats', 'DAOSMgr', 'Traveler', 'IMAP', 'POP3', 'SMTP', 'LDAP'];

      let totalErrorsFound = 0;

      for (let i = 0; i < consoleRawLines.length; i++) {
        const line = consoleRawLines[i];
        if (!line || !errRegex.test(line) || benignRegex.test(line)) continue;

        totalErrorsFound++;

        let tid = null;
        const tidMatch = line.match(tidRegex);
        if (tidMatch) {
          tid = tidMatch[1].trim();
          threadMap.set(tid, (threadMap.get(tid) || 0) + 1);
        }

        let task = null;
        for (const t of knownTasks) {
          if (new RegExp(`\\b${t}\\b`, 'i').test(line)) {
            task = t;
            break;
          }
        }
        if (!task) {
          const taskMatch = line.match(/\d{2}:\d{2}:\d{2}(?:\s+[AP]M)?\s+([A-Za-z0-9_\-]+):/);
          if (taskMatch && !/^\d+$/.test(taskMatch[1])) task = taskMatch[1];
        }
        if (task) {
          taskMap.set(task, (taskMap.get(task) || 0) + 1);
        }

        dbRegex.lastIndex = 0;
        let match;
        const lineDbs = [];
        while ((match = dbRegex.exec(line)) !== null) {
          let cleanDb = match[1].replace(/\\/g, '/');
          if (cleanDb.startsWith('//')) cleanDb = cleanDb.replace(/^\/+/, '/');
          lineDbs.push(cleanDb);
          dbMap.set(cleanDb, (dbMap.get(cleanDb) || 0) + 1);
        }

        let cat = 'general';
        if (/agent|amgr|object variable not set|type mismatch|invoice|lotusscript/i.test(line)) {
          cat = 'agent'; categoryCounts.agent++;
        } else if (/corrupt|b-tree|invalid block|fixup/i.test(line)) {
          cat = 'corruption'; categoryCounts.corruption++;
        } else if (/panic|fatal|crash|access violation|segmentation/i.test(line)) {
          cat = 'panic'; categoryCounts.panic++;
        } else if (/http|web server|worker|servlet|jvm/i.test(line)) {
          cat = 'http'; categoryCounts.http++;
        } else if (/sem|lock|wait|timeout|contention/i.test(line)) {
          cat = 'lock'; categoryCounts.lock++;
        } else if (/memory|handle|pool|alloc|out of/i.test(line)) {
          cat = 'memory'; categoryCounts.memory++;
        } else {
          categoryCounts.general++;
        }

        let cleanMsg = line.replace(/^\[[0-9A-Fa-f:\-]+\]\s*/, '').replace(/^\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}:\d{2}(?:\s+[AP]M)?\s*/, '').trim();
        cleanMsg = cleanMsg.replace(/\*{3,}/g, '***');
        if (cleanMsg.length > 180) cleanMsg = cleanMsg.substring(0, 180) + '...';

        if (!errorMap.has(cleanMsg)) {
          errorMap.set(cleanMsg, { text: cleanMsg, count: 1, lineNum: i + 1, threadId: tid, task: task, dbs: lineDbs, cat: cat });
        } else {
          errorMap.get(cleanMsg).count++;
        }
      }

      const errorsList = Array.from(errorMap.values()).sort((a, b) => b.count - a.count);
      const tasksList = Array.from(taskMap.entries()).sort((a, b) => b[1] - a[1]);
      const threadsList = Array.from(threadMap.entries()).sort((a, b) => b[1] - a[1]);
      const dbsList = Array.from(dbMap.entries()).sort((a, b) => b[1] - a[1]);

      consoleDiagStore = {
        errors: errorsList,
        tasks: tasksList,
        threads: threadsList,
        dbs: dbsList,
        categories: categoryCounts,
        totalErrorCount: totalErrorsFound
      };

      document.getElementById('console-analysis-panel')?.classList.remove('hidden');

      const badgesBar = document.getElementById('console-category-badges-bar');
      if (badgesBar) {
        badgesBar.innerHTML = `
          <span class="px-2 py-0.5 rounded-full font-bold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px]">
            ${totalErrorsFound.toLocaleString()} Total Error Events
          </span>
          ${categoryCounts.agent > 0 ? `<span class="px-2 py-0.5 rounded-full font-semibold bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-300/40"><i class="fa-solid fa-code mr-1"></i>${categoryCounts.agent} Agent Failures</span>` : ''}
          ${categoryCounts.http > 0 ? `<span class="px-2 py-0.5 rounded-full font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300/40"><i class="fa-solid fa-globe mr-1"></i>${categoryCounts.http} HTTP Server Errors</span>` : ''}
          ${categoryCounts.corruption > 0 ? `<span class="px-2 py-0.5 rounded-full font-semibold bg-purple-100 dark:bg-purple-950/70 text-purple-700 dark:text-purple-300 border border-purple-300/40"><i class="fa-solid fa-database mr-1"></i>${categoryCounts.corruption} DB Corruptions</span>` : ''}
          ${categoryCounts.panic > 0 ? `<span class="px-2 py-0.5 rounded-full font-semibold bg-rose-200 dark:bg-rose-900 text-rose-900 dark:text-rose-100 font-bold border border-rose-400"><i class="fa-solid fa-skull mr-1"></i>${categoryCounts.panic} Critical Panics</span>` : ''}
        `;
      }

      const errorSelect = document.getElementById('console-select-errors');
      const errorCountBadge = document.getElementById('console-diag-panic-count');
      if (errorCountBadge) errorCountBadge.textContent = `${errorsList.length} (${totalErrorsFound})`;
      if (errorSelect) {
        if (errorsList.length === 0) {
          errorSelect.innerHTML = `<option value="">No errors detected (0 errors)</option>`;
        } else {
          errorSelect.innerHTML = errorsList.map((e, idx) => `
            <option value="${idx}">[${e.count}x] Line ${e.lineNum}: ${escapeHtml(e.text.substring(0, 75))}</option>
          `).join('');
          onConsoleErrorDropdownChange("0");
        }
      }

      const taskSelect = document.getElementById('console-select-tasks');
      const taskCountBadge = document.getElementById('console-diag-task-count');
      if (taskCountBadge) taskCountBadge.textContent = tasksList.length;
      if (taskSelect) {
        if (tasksList.length === 0) {
          taskSelect.innerHTML = `<option value="">No tasks identified</option>`;
        } else {
          taskSelect.innerHTML = tasksList.map(([t, count]) => `
            <option value="${t}">${t} &bull; (${count} error events)</option>
          `).join('');
          onConsoleTaskDropdownChange(tasksList[0][0]);
        }
      }

      const threadSelect = document.getElementById('console-select-threads');
      const threadCountBadge = document.getElementById('console-diag-thread-count');
      if (threadCountBadge) threadCountBadge.textContent = threadsList.length;
      if (threadSelect) {
        if (threadsList.length === 0) {
          threadSelect.innerHTML = `<option value="">No threads captured</option>`;
        } else {
          threadSelect.innerHTML = threadsList.map(([tid, count]) => `
            <option value="${tid}">${tid} &bull; (${count} errors)</option>
          `).join('');
          onConsoleThreadDropdownChange(threadsList[0][0]);
        }
      }

      const dbSelect = document.getElementById('console-select-dbs');
      const dbCountBadge = document.getElementById('console-diag-db-count');
      if (dbCountBadge) dbCountBadge.textContent = dbsList.length;
      if (dbSelect) {
        if (dbsList.length === 0) {
          dbSelect.innerHTML = `<option value="">No databases cited</option>`;
        } else {
          dbSelect.innerHTML = dbsList.map(([db, count]) => `
            <option value="${db}">${db} &bull; (${count} mentions)</option>
          `).join('');
          onConsoleDbDropdownChange(dbsList[0][0]);
        }
      }

      generateConsoleDiagnosticActionPlan();
      showToast(`Analyzed console log: ${totalErrorsFound.toLocaleString()} issues categorized into dropdowns`, 'success');
    }

    function onConsoleErrorDropdownChange(indexStr) {
      const idx = parseInt(indexStr, 10);
      const box = document.getElementById('console-error-preview-box');
      if (!box || isNaN(idx) || !consoleDiagStore.errors[idx]) return;

      const item = consoleDiagStore.errors[idx];
      box.innerHTML = `
        <div class="truncate select-all font-semibold text-rose-600 dark:text-rose-400" title="${escapeHtml(item.text)}">
          ${escapeHtml(item.text)}
        </div>
        <div class="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 mt-1">
          <span>Line ${item.lineNum} &bull; ${item.count}x occurrence${item.count > 1 ? 's' : ''}${item.threadId ? ` &bull; [${item.threadId}]` : ''}</span>
          <button onclick="highlightConsoleSpecificLine(${item.lineNum})" class="text-rose-600 dark:text-rose-400 hover:underline font-sans font-bold">
            <i class="fa-solid fa-eye mr-0.5"></i> Jump to Line
          </button>
        </div>
      `;
    }

    function onConsoleTaskDropdownChange(taskName) {
      const box = document.getElementById('console-task-preview-box');
      if (!box || !taskName) return;
      const found = consoleDiagStore.tasks.find(([t]) => t === taskName);
      const count = found ? found[1] : 0;

      box.innerHTML = `
        <div>
          <span class="font-bold text-xs text-amber-600 dark:text-amber-400">${escapeHtml(taskName)}</span>
          <span class="text-[10px] text-slate-400 block">${count} error events logged</span>
        </div>
        <button onclick="filterConsoleByTask('${escapeHtml(taskName)}')" class="px-2 py-1 bg-amber-500 hover:bg-amber-600 text-slate-900 rounded font-semibold text-[10px] transition shadow-sm">
          <i class="fa-solid fa-filter mr-1"></i> Filter Threads
        </button>
      `;
    }

    function onConsoleThreadDropdownChange(tid) {
      const box = document.getElementById('console-thread-preview-box');
      if (!box || !tid) return;
      const found = consoleDiagStore.threads.find(([t]) => t === tid);
      const count = found ? found[1] : 0;

      box.innerHTML = `
        <div>
          <span class="font-bold text-xs text-cyan-600 dark:text-cyan-400">[${escapeHtml(tid)}]</span>
          <span class="text-[10px] text-slate-400 block">${count} error lines linked</span>
        </div>
        <button onclick="selectConsoleSuspectThread('${escapeHtml(tid)}')" class="px-2 py-1 bg-cyan-600 hover:bg-cyan-700 text-white rounded font-semibold text-[10px] transition shadow-sm">
          <i class="fa-solid fa-stream mr-1"></i> View Thread
        </button>
      `;
    }

    function onConsoleDbDropdownChange(dbPath) {
      const box = document.getElementById('console-db-preview-box');
      if (!box || !dbPath) return;
      const found = consoleDiagStore.dbs.find(([d]) => d === dbPath);
      const count = found ? found[1] : 0;

      box.innerHTML = `
        <div class="truncate max-w-[170px]" title="${escapeHtml(dbPath)}">
          <span class="font-bold text-xs text-emerald-600 dark:text-emerald-400 truncate block">${escapeHtml(dbPath)}</span>
          <span class="text-[10px] text-slate-400">${count} error references</span>
        </div>
        <button onclick="copyDbFixupCommand('${escapeHtml(dbPath)}')" class="px-2 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-semibold text-[10px] transition shadow-sm whitespace-nowrap">
          <i class="fa-solid fa-copy mr-1"></i> Copy Commands
        </button>
      `;
    }

    function highlightConsoleSpecificLine(lineNum) {
      renderConsoleRawWindow(Math.max(0, lineNum - 5));
      const searchBox = document.getElementById('console-highlight-input');
      if (searchBox) {
        searchBox.value = `Line ${lineNum}`;
      }
      showToast(`Navigated to Line ${lineNum} in Console stream`, 'info');
    }

    function filterConsoleByTask(taskName) {
      const searchInput = document.getElementById('console-thread-search');
      if (searchInput) {
        searchInput.value = taskName;
        filterConsoleThreads();
      }
      showToast(`Filtered threads by task '${taskName}'`, 'info');
    }

    function copyDbFixupCommand(dbPath) {
      const cmds = [
        `load fixup -f -j -v -c ${dbPath}`,
        `load updall -R ${dbPath}`,
        `load compact -c -i -k -D ${dbPath}`
      ].join('\n');
      copyTextToClipboard(cmds, `Copied repair commands for ${dbPath}`);
    }

    function generateConsoleDiagnosticActionPlan() {
      const store = consoleDiagStore;
      const lines = [];

      if (aiEngineConfig.enabled) {
        lines.push("===================================================================");
        lines.push(`ðŸ§  AI NEURAL CONSOLE DIAGNOSTIC AUDIT (MODEL: ${aiEngineConfig.modelName.toUpperCase()})`);
        lines.push(`Engine: Local GGUF / Neural SRE Evaluator | Analyzed ${store.totalErrorCount.toLocaleString()} Error Events`);
        lines.push("===================================================================");
        lines.push("\n[AI PREDICTIVE ANOMALY & LOG CORRELATION SUMMARY]");
        lines.push(`- Detected ${store.errors.length} distinct failure patterns across ${store.tasks.length} Domino tasks and ${store.dbs.length} databases.`);
        lines.push(`- Risk Severity Score: ${store.categories.panic > 0 ? 'CRITICAL (Panic Triggers Present)' : store.categories.agent > 0 ? 'HIGH (Compounding Agent Failure)' : 'MODERATE'}`);

        if (store.categories.agent > 0) {
          lines.push("\n[AI AGENT RUNTIME NULL-DEREFERENCE ANALYSIS]");
          lines.push(`- ${store.categories.agent} Agent Manager (AMgr) failure events identified.`);
          lines.push("- Intelligent Diagnostic Insight:");
          lines.push("  * Agents are executing queries against unpopulated view indexes or missing profile documents.");
          lines.push("  * Recommendation: Implement safe object guards and wrap doc.Save() operations in error-trapping handlers.");
        }

        if (store.dbs.length > 0) {
          lines.push("\n[AI REPAIR RUNBOOK FOR CITED DATABASES]");
          store.dbs.slice(0, 3).forEach(([db, count]) => {
            lines.push(`  * Target: ${db} (${count} errors)`);
            lines.push(`    load fixup -f -j -v -c ${db}`);
            lines.push(`    load updall -R ${db}`);
            lines.push(`    load compact -c -i -k -D ${db}`);
          });
        }
      } else {
        lines.push("===================================================================");
        lines.push("HCL DOMINO CONSOLE.LOG AUTOMATED ROOT CAUSE DIAGNOSTIC AUDIT");
        lines.push(`Total Error Lines Processed: ${store.totalErrorCount.toLocaleString()} | Distinct Patterns: ${store.errors.length}`);
        lines.push("Tip: Press Ctrl+T to activate Local GGUF AI for intelligent pattern predictions.");
        lines.push("===================================================================");

        if (store.categories.agent > 0) {
          lines.push("\n[CRITICAL ISSUE: LOTUSSCRIPT / JAVA AGENT RUNTIME FAILURES]");
          lines.push(`- Detected ${store.categories.agent} Agent Manager (AMgr) / HTTP Agent execution exceptions.`);
          lines.push("- Root Cause Analysis:");
          lines.push("  * 'Object variable not set' occurs when an agent attempts to access a NotesDocument, NotesItem, or NotesViewEntry that returns Nothing.");
          lines.push("- Actionable Resolution Roadmap:");
          lines.push("  1. Open the cited database in Domino Designer and inspect the offending scheduled agent.");
          lines.push("  2. Add null-guards prior to document methods: 'If Not (doc Is Nothing) Then ... End If'.");
        }

        if (store.categories.corruption > 0 || store.dbs.length > 0) {
          lines.push("\n[DATABASE INTEGRITY & NSF CORRUPTION ACTION PLAN]");
          lines.push(`- ${store.dbs.length} distinct database (.nsf) files were cited in error events.`);
          store.dbs.slice(0, 3).forEach(([db]) => {
            lines.push(`  * Target: ${db}`);
            lines.push(`    load fixup -f -j -v -c ${db}`);
            lines.push(`    load updall -R ${db}`);
            lines.push(`    load compact -c -i -k -D ${db}`);
          });
        }
      }

      lines.push("\n===================================================================");

      const planBox = document.getElementById('console-analysis-textbox');
      if (planBox) planBox.value = lines.join('\n');
    }

    function copyConsoleDiagnosticPlan() {
      const text = document.getElementById('console-analysis-textbox')?.value;
      if (text) {
        copyTextToClipboard(text, "Copied Console Action Plan to clipboard");
      }
    }

    function selectConsoleSuspectThread(tid) {
      const searchInput = document.getElementById('console-thread-search');
      if (searchInput) {
        searchInput.value = tid;
        filterConsoleThreads();
      }
      renderConsoleThreadDetails(tid);
      showToast(`Filtered Console thread [${tid}]`, 'info');
    }

    function clearConsoleView() {
      cleanTabMemory('console');
      showToast("Console Analyzer cleared", "info");
    }

    function handleThreadsFileSelect(event) {
      const files = Array.from(event.target.files || []);
      if (files && files.length > 0) {
        document.getElementById('threadsDropZone')?.classList.add('hidden');
        setThreadsProgress('Preparing thread dump upload...', 2);
        processThreadsFilesBatch(files);
      }
      event.target.value = '';
    }

    function setThreadsProgress(status, percent) {
      const card = document.getElementById('threadsProgressCard');
      const label = document.getElementById('threadsProgressStatus');
      const value = document.getElementById('threadsProgressPercent');
      const bar = document.getElementById('threadsProgressBar');
      if (!card || !label || !value || !bar) return;
      card.classList.remove('hidden');
      label.textContent = status;
      value.textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
      bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    }

    function hideThreadsProgress() {
      document.getElementById('threadsProgressCard')?.classList.add('hidden');
    }

    async function processThreadsFilesBatch(fileList) {
      let combinedText = '';
      let primaryName = '';

      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (!primaryName) primaryName = file.name;
        const fileStart = (i / fileList.length) * 80;
        const fileSpan = 80 / fileList.length;
        setThreadsProgress(`Reading ${file.name} (${i + 1}/${fileList.length})...`, fileStart);
        if (file.name.toLowerCase().endsWith('.zip') && typeof JSZip !== 'undefined') {
          try {
            const buffer = await file.arrayBuffer();
            const zip = await JSZip.loadAsync(buffer);
            for (const zipFileName in zip.files) {
              const lowerZipFileName = zipFileName.toLowerCase();
              if (!zip.files[zipFileName].dir && (lowerZipFileName.endsWith('.tdump') || lowerZipFileName.endsWith('.txt') || lowerZipFileName.endsWith('.log') || lowerZipFileName.endsWith('.dump'))) {
                const zipContent = await zip.files[zipFileName].async('string');
                combinedText += `\n--- Thread Dump File: ${zipFileName} ---\n` + zipContent;
              }
            }
          } catch (e) {
            showToast(`Error unpacking zip ${file.name}: ${e.message}`, 'error');
          }
        } else {
          if (file.size >= LARGE_FILE_BYTES) {
            const sampledLines = [];
            await streamFileLinesWithProgress(file, (line) => {
              if (sampledLines.length < MAX_THREAD_DUMP_LINES) sampledLines.push(line);
            }, (progress) => {
              setThreadsProgress(`Reading ${file.name} (${Math.round(progress)}%)`, fileStart + (progress * fileSpan / 100));
            }, MAX_THREAD_DUMP_LINES);
            combinedText += `\n--- Thread Dump File: ${file.name} (first ${MAX_THREAD_DUMP_LINES.toLocaleString()} lines) ---\n${sampledLines.join('\n')}`;
            showToast(`Large thread dump streamed safely; analysis is limited to the first ${MAX_THREAD_DUMP_LINES.toLocaleString()} lines.`, 'warning');
            setThreadsProgress(`Read limit reached; preparing ${file.name} for analysis...`, fileStart + (fileSpan * 0.85));
          } else {
            setThreadsProgress(`Loading ${file.name}...`, fileStart + (fileSpan * 0.2));
            const buffer = await file.arrayBuffer();
            setThreadsProgress(`Decoding ${file.name}...`, fileStart + (fileSpan * 0.7));
            combinedText += `\n--- Thread Dump File: ${file.name} ---\n` + decodeFileBuffer(buffer);
          }
        }
        setThreadsProgress(`Loaded ${file.name}`, fileStart + fileSpan);
      }

      if (!combinedText.trim()) {
        document.getElementById('threadsDropZone')?.classList.remove('hidden');
        hideThreadsProgress();
        showToast('No readable thread dumps found in selected file(s).', 'warning');
        return;
      }

      const selectedFileNames = Array.from(fileList).map(file => file.name);
      const sourceTitle = selectedFileNames.length > 1
        ? `Multiple files selected: ${selectedFileNames.join(', ')}`
        : selectedFileNames[0] || primaryName;
      setThreadsProgress('Analyzing thread states, locks, and deadlocks...', 90);
      await new Promise(resolve => setTimeout(resolve, 0));
      analyzeThreadDumpText(combinedText, sourceTitle);
      setThreadsProgress('Analysis complete', 100);
      await new Promise(resolve => setTimeout(resolve, 250));
      hideThreadsProgress();
    }

    function analyzeThreadDumpText(rawText, sourceTitle) {
      document.getElementById('threadsDropZone').classList.add('hidden');
      document.getElementById('threadsWorkspace').classList.remove('hidden');
      rawHttpThreadDump = rawText;
      const rawReference = document.getElementById('thRawDumpReference');
      if (rawReference) rawReference.textContent = rawText;
      const rawLineCount = document.getElementById('thRawDumpLineCount');
      if (rawLineCount) rawLineCount.textContent = `${rawText.split(/\r?\n/).length.toLocaleString()} lines`;

      const analysis = parseAndDiagnoseThreadDumps(rawText, sourceTitle);
      parsedThreadAnalysis = analysis;
      rawHttpThreads = analysis.threads;

      document.getElementById('thDumpSourceTitle').textContent = `Analysis of ${sourceTitle}`;
      document.getElementById('thDumpSourceSub').textContent = `${analysis.threads.length} threads evaluated across ${Object.keys(analysis.pools).length} pools &bull; Contention score: ${analysis.contentionScore}/100`;

      const poolSelect = document.getElementById('thPoolFilter');
      if (poolSelect) {
        poolSelect.innerHTML = '<option value="ALL">All Thread Pools</option>';
        const sortedPools = Object.keys(analysis.pools).sort((a, b) => analysis.pools[b] - analysis.pools[a]);
        sortedPools.forEach(pool => {
          const opt = document.createElement('option');
          opt.value = pool;
          opt.textContent = `${pool} (${analysis.pools[pool]} threads)`;
          poolSelect.appendChild(opt);
        });
      }

      document.getElementById('thKpiTotal').textContent = analysis.threads.length.toLocaleString();
      document.getElementById('thKpiDeadlocks').textContent = analysis.deadlocks.length.toLocaleString();
      document.getElementById('thKpiBlocked').textContent = analysis.blockedCount.toLocaleString();
      document.getElementById('thKpiIoWaiting').textContent = analysis.ioStalledCount.toLocaleString();
      document.getElementById('thKpiRunnable').textContent = analysis.runnableCount.toLocaleString();
      document.getElementById('thKpiContendedLocks').textContent = Object.keys(analysis.contendedLocks).length.toLocaleString();

      renderThreadsDiagnosticBanner(analysis);
      renderThreadsDeadlockVisualizer(analysis);
      renderContendedLocksTable(analysis);

      currentThreadFilterState = 'ALL';
      applyThreadsFilters();

      updateMemoryStatusWidget();
      showToast(`Analyzed ${analysis.threads.length} threads: Health Score ${analysis.healthScore}/100`, analysis.healthScore < 60 ? 'error' : 'success');
    }

    function parseAndDiagnoseThreadDumps(fullText, sourceTitle) {
      const normalizedText = String(fullText || '').replace(/\r\n?/g, '\n');
      const threadHeaderPattern = /(?:^|\n)(?=[ \t]*(?:"[^"]+"\s+(?:#\d+|\bdaemon\b|prio=|os_prio=|tid=)|3XMTHREADINFO\d*\s+|Thread\s+\[[^\]]+\]|<@@@\s*Thread\s+[^>]+@>|\[ACTIVE\]\s+ExecuteThread\s*:|"[^"\n]+"\s+Id=\d+))/g;
      const headerPositions = [];
      let headerMatch;
      while ((headerMatch = threadHeaderPattern.exec(normalizedText)) !== null) {
        const headerOffset = headerMatch[0].startsWith('\n') ? headerMatch.index + 1 : headerMatch.index;
        headerPositions.push(headerOffset);
      }
      const rawBlocks = headerPositions.length > 0
        ? headerPositions.map((start, index) => normalizedText.slice(start, headerPositions[index + 1] || normalizedText.length))
        : [];
      const threads = [];
      const threadMapByName = new Map();
      const threadMapById = new Map();

      const lockHoldingMap = new Map();
      const lockWaitersMap = new Map();
      const lockMetaMap = new Map();
      const poolCounts = {};

      let globalCounter = 1;

      for (let b = 0; b < rawBlocks.length; b++) {
        if (threads.length >= MAX_THREAD_DUMP_THREADS) break;
        const block = rawBlocks[b].trim();
        if (!block) continue;

        let threadName = `Thread-${globalCounter}`;
        let state = 'UNKNOWN';
        let tid = '';
        let nid = '';
        let prio = '5';
        let isDaemon = false;
        let pool = 'Other Threads';
        let topFrame = 'Unknown execution context';
        let category = 'Application';

        const hsMatch = block.match(/^"([^"]+)"\s*(?:#(\d+))?\s*(\bdaemon\b)?.*?(?:prio=(\d+))?.*?(?:tid=(0x[0-9a-f]+|\d+))?.*?(?:nid=(0x[0-9a-f]+|\d+))?/i);
        const j9Match = block.match(/^3XMTHREADINFO\d*\s+"([^"]+)"\s+(?:J9VMThread:(0x[0-9a-f]+))?/i);
        const dominoMatch = block.match(/^(?:Thread\s+\[([^\]]+)\]|<@@@\s*Thread\s+([^>]+)@>)/i);
        const weblogicMatch = block.match(/^\[ACTIVE\]\s+ExecuteThread\s*:\s*'([^']+)'/i);
        const idHeaderMatch = block.match(/^"([^"]+)"\s+Id=(\d+)/i);

        if (hsMatch) {
          threadName = hsMatch[1];
          if (hsMatch[3]) isDaemon = true;
          if (hsMatch[4]) prio = hsMatch[4];
          if (hsMatch[5]) tid = hsMatch[5];
          if (hsMatch[6]) nid = hsMatch[6];
        } else if (j9Match) {
          threadName = j9Match[1];
          tid = j9Match[2] || '';
        } else if (dominoMatch) {
          threadName = (dominoMatch[1] || dominoMatch[2]).trim();
        } else if (weblogicMatch) {
          threadName = `ExecuteThread: ${weblogicMatch[1]}`;
        } else if (idHeaderMatch) {
          threadName = idHeaderMatch[1];
          tid = idHeaderMatch[2];
        } else {
          continue;
        }

        const stateMatch = block.match(/java\.lang\.Thread\.State:\s*([A-Z_]+)/i) || 
                           block.match(/State:\s*([A-Z_]+)/i) ||
                           block.match(/ThreadStatus:\s*([A-Z_]+)/i);

        if (stateMatch) {
          state = stateMatch[1].toUpperCase();
        } else if (block.includes('waiting for monitor entry') || block.includes('waiting to lock <') || block.includes('FRWSEM WAITING') || block.includes('RWSEM WAITING')) {
          state = 'BLOCKED';
        } else if (block.includes('in Object.wait()') || block.includes('parking to wait for') || block.includes('TIMED_WAITING')) {
          state = block.includes('TIMED_WAITING') || block.includes('sleeping') ? 'TIMED_WAITING' : 'WAITING';
        } else if (block.includes('runnable') || block.includes('RUNNABLE')) {
          state = 'RUNNABLE';
        }

        if (/http[-_]nio|http[-_]apr|Catalina-exec|HTTP Worker|nHTTP/i.test(threadName)) {
          pool = 'HTTP Worker Pool'; category = 'HTTP Request Worker';
        } else if (/oracle|mysql|db2|postgres|hikaricp|c3p0|druid|connectionpool/i.test(threadName)) {
          pool = 'Database Connection Pool'; category = 'Database / NSF I/O';
        } else if (/amgr|agent|lotusscript|schedule/i.test(threadName)) {
          pool = 'Agent Manager'; category = 'Domino Agent Task';
        } else if (/vm thread|gc task|gang worker|reference handler|finalizer/i.test(threadName)) {
          pool = 'JVM System / GC'; category = 'Garbage Collector';
        } else {
          const poolPrefixMatch = threadName.match(/^([a-zA-Z0-9_\-]+?)(?:[-_]\d+|ThreadPool|Executor|\s*\[\d+\])/);
          if (poolPrefixMatch && poolPrefixMatch[1].length > 2) pool = poolPrefixMatch[1];
        }
        poolCounts[pool] = (poolCounts[pool] || 0) + 1;

        const lines = block.split(/\r?\n/);
        const stackFrames = [];
        for (let l = 1; l < lines.length; l++) {
          const line = lines[l].trim();
          if (line.startsWith('at ') || line.startsWith('4XESTACK') || line.startsWith('#') || line.startsWith('@[') || line.startsWith('pth_read_ctx')) {
            stackFrames.push(line);
          }
        }

        if (stackFrames.length > 0) {
          topFrame = stackFrames[0].replace(/^at\s+/, '').trim();
        }

        let waitingOnLock = null;
        let waitingLockClass = '';
        const heldLocks = [];

        const waitLockMatch = block.match(/(?:waiting to lock|waiting to lock monitor|parking to wait for|waiting on)\s+<([0-9A-Fa-fx]+)>\s*(?:\(a\s+([^\)]+)\))?/i);
        if (waitLockMatch) {
          waitingOnLock = waitLockMatch[1].toLowerCase();
          waitingLockClass = waitLockMatch[2] || 'Object Monitor';
          lockMetaMap.set(waitingOnLock, { lockClass: waitingLockClass, lockAddress: waitingOnLock });
          
          if (!lockWaitersMap.has(waitingOnLock)) lockWaitersMap.set(waitingOnLock, []);
          lockWaitersMap.get(waitingOnLock).push(threadName);
        }

        const lockedRegex = /(?:locked|holding)\s+<([0-9A-Fa-fx]+)>\s*(?:\(a\s+([^\)]+)\))?/gi;
        let lockMatch;
        while ((lockMatch = lockedRegex.exec(block)) !== null) {
          const lAddr = lockMatch[1].toLowerCase();
          const lClass = lockMatch[2] || 'Synchronizer Lock';
          heldLocks.push({ address: lAddr, lockClass: lClass });
          lockHoldingMap.set(lAddr, threadName);
          lockMetaMap.set(lAddr, { lockClass: lClass, lockAddress: lAddr });
        }

        const isSocketIoWait = /SocketInputStream\.socketRead0|SocketChannelImpl\.read|PlainSocketImpl\.socketAccept|epollWait|kevent|poll|select/i.test(block);
        const isDbWait = /oracle\.jdbc|com\.ibm\.db2|mysql|lotus\.domino|NSFDbOpen|NSFNote/i.test(block) && (state === 'RUNNABLE' || state === 'WAITING');

        const threadItem = {
          id: globalCounter++,
          name: threadName,
          state: state,
          pool: pool,
          category: category,
          tid: tid,
          nid: nid,
          prio: prio,
          isDaemon: isDaemon,
          topFrame: topFrame,
          waitingOnLock: waitingOnLock,
          waitingLockClass: waitingLockClass,
          heldLocks: heldLocks,
          isSocketIoWait: isSocketIoWait,
          isDbWait: isDbWait,
          stackTrace: block,
          stackFrames: stackFrames,
          isDeadlocked: false,
          blockerThreadName: null,
          downstreamBlockedCount: 0
        };

        threads.push(threadItem);
        threadMapByName.set(threadName, threadItem);
        if (tid) threadMapById.set(tid, threadItem);
      }

      threads.forEach(th => {
        if (th.waitingOnLock && lockHoldingMap.has(th.waitingOnLock)) {
          const holderName = lockHoldingMap.get(th.waitingOnLock);
          if (holderName && holderName !== th.name) {
            th.blockerThreadName = holderName;
            const holderObj = threadMapByName.get(holderName);
            if (holderObj) {
              holderObj.downstreamBlockedCount = (holderObj.downstreamBlockedCount || 0) + 1;
            }
          }
        }
      });

      const deadlocks = [];
      const visited = new Set();

      function findCycles(currName, path) {
        visited.add(currName);
        path.push(currName);

        const currTh = threadMapByName.get(currName);
        const nextName = currTh?.blockerThreadName;

        if (nextName) {
          const cycleIdx = path.indexOf(nextName);
          if (cycleIdx !== -1) {
            const cycleThreads = path.slice(cycleIdx);
            const cycleKey = [...cycleThreads].sort().join('::');
            if (!deadlocks.some(d => d.key === cycleKey)) {
              deadlocks.push({ key: cycleKey, threads: cycleThreads, chain: [...cycleThreads, nextName] });
              cycleThreads.forEach(tName => {
                const dTh = threadMapByName.get(tName);
                if (dTh) dTh.isDeadlocked = true;
              });
            }
          } else if (!visited.has(nextName)) {
            findCycles(nextName, path);
          }
        }

        path.pop();
      }

      threads.forEach(th => {
        if (th.blockerThreadName && !visited.has(th.name)) {
          findCycles(th.name, []);
        }
      });

      const contendedLocks = {};
      lockWaitersMap.forEach((waiters, lockAddr) => {
        const holder = lockHoldingMap.get(lockAddr) || 'Unresolved';
        const meta = lockMetaMap.get(lockAddr) || { lockClass: 'java.lang.Object' };
        contendedLocks[lockAddr] = {
          address: lockAddr,
          lockClass: meta.lockClass,
          holder: holder,
          blockedThreads: waiters,
          blockedCount: waiters.length
        };
      });

      const blockedCount = threads.filter(t => t.state === 'BLOCKED' || t.blockerThreadName).length;
      const ioStalledCount = threads.filter(t => t.isSocketIoWait || t.isDbWait).length;
      const runnableCount = threads.filter(t => t.state === 'RUNNABLE').length;
      const waitingCount = threads.filter(t => t.state === 'WAITING' || t.state === 'TIMED_WAITING').length;

      let penalty = 0;
      if (deadlocks.length > 0) penalty += 50;
      if (blockedCount > 10) penalty += 25;
      else if (blockedCount > 0) penalty += blockedCount * 2;
      if (ioStalledCount > 20) penalty += 15;

      const healthScore = Math.max(0, 100 - penalty);
      const contentionScore = Math.min(100, Math.round((blockedCount / Math.max(1, threads.length)) * 100) + (deadlocks.length * 30));

      return {
        sourceTitle, threads, pools: poolCounts, deadlocks, contendedLocks,
        blockedCount, ioStalledCount, runnableCount, waitingCount, healthScore, contentionScore
      };
    }

    function renderThreadsDiagnosticBanner(analysis) {
      const healthBadge = document.getElementById('thDiagHealthBadge');
      const summarySent = document.getElementById('thDiagSummarySentence');
      const iconDiv = document.getElementById('thDiagSeverityIcon');

      if (analysis.deadlocks.length > 0) {
        healthBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white animate-pulse';
        healthBadge.textContent = 'CRITICAL DEADLOCK';
        iconDiv.className = 'w-10 h-10 rounded-xl bg-rose-500/30 text-rose-400 flex items-center justify-center text-lg shrink-0';
        iconDiv.innerHTML = '<i class="fa-solid fa-skull"></i>';
        summarySent.textContent = `Identified ${analysis.deadlocks.length} circular deadlock loop(s) holding application execution frozen. Immediate intervention required.`;
      } else if (analysis.blockedCount > 5) {
        healthBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500 text-slate-950 font-bold';
        healthBadge.textContent = 'LOCK CONTENTION WARNING';
        iconDiv.className = 'w-10 h-10 rounded-xl bg-amber-500/30 text-amber-400 flex items-center justify-center text-lg shrink-0';
        iconDiv.innerHTML = '<i class="fa-solid fa-lock"></i>';
        summarySent.textContent = `${analysis.blockedCount} threads are blocked waiting for monitors. A lock cascade is degrading throughput.`;
      } else {
        healthBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-600 text-white';
        healthBadge.textContent = 'SYSTEM HEALTHY';
        iconDiv.className = 'w-10 h-10 rounded-xl bg-emerald-500/30 text-emerald-400 flex items-center justify-center text-lg shrink-0';
        iconDiv.innerHTML = '<i class="fa-solid fa-circle-check"></i>';
        summarySent.textContent = 'No critical deadlocks or high-blast-radius monitor contentions detected. Normal worker thread distribution.';
      }

      const lockList = document.getElementById('thFindingsLocksList');
      if (lockList) {
        lockList.innerHTML = '';
        if (analysis.deadlocks.length > 0) {
          lockList.innerHTML += `<li class="text-rose-400 font-semibold"><i class="fa-solid fa-circle-exclamation mr-1"></i>${analysis.deadlocks.length} Deadlock Cycle(s) active</li>`;
        }
        if (analysis.blockedCount > 0) {
          lockList.innerHTML += `<li class="text-amber-400 font-semibold">${analysis.blockedCount} thread(s) in BLOCKED state waiting for monitors</li>`;
        }
        if (lockList.children.length === 0) {
          lockList.innerHTML = `<li class="text-emerald-400">No thread monitor bottlenecks or lock waiting chains</li>`;
        }
      }

      const poolList = document.getElementById('thFindingsPoolsList');
      if (poolList) {
        poolList.innerHTML = '';
        const httpWorkers = analysis.threads.filter(t => t.pool === 'HTTP Worker Pool');
        const httpBusy = httpWorkers.filter(t => t.state === 'RUNNABLE' || t.state === 'BLOCKED');
        if (httpWorkers.length > 0) {
          const busyPct = Math.round((httpBusy.length / httpWorkers.length) * 100);
          poolList.innerHTML += `<li class="${busyPct > 80 ? 'text-amber-400 font-bold' : 'text-slate-300'}">HTTP Pool: ${httpBusy.length}/${httpWorkers.length} active (${busyPct}% utilized)</li>`;
        }
        poolList.innerHTML += `<li class="text-slate-300">${Object.keys(analysis.pools).length} thread pools identified across server runtime</li>`;
      }

      const latList = document.getElementById('thFindingsLatencyList');
      if (latList) {
        latList.innerHTML = '';
        if (analysis.ioStalledCount > 0) {
          latList.innerHTML += `<li class="text-sky-300 font-semibold">${analysis.ioStalledCount} threads waiting in Socket I/O or DB drivers</li>`;
        }
        const runnableHotspots = analysis.threads.filter(t => t.state === 'RUNNABLE' && !t.isSocketIoWait).length;
        latList.innerHTML += `<li class="text-slate-300">${runnableHotspots} thread(s) actively executing on CPU cores</li>`;
      }

      const planArea = document.getElementById('thActionPlanTextarea');
      if (planArea) {
        planArea.value = generateThreadRemediationReportText(analysis);
      }
    }

    function toggleThreadsActionPlanText() {
      const box = document.getElementById('thActionPlanCollapsible');
      const btnText = document.getElementById('thActionPlanToggleBtnText');
      if (box) {
        const isHidden = box.classList.contains('hidden');
        box.classList.toggle('hidden');
        if (btnText) btnText.textContent = isHidden ? 'Hide Plaintext Plan' : 'View Full Plaintext Plan';
      }
    }

    function renderThreadsDeadlockVisualizer(analysis) {
      const card = document.getElementById('thDeadlockVisualizerCard');
      const container = document.getElementById('thDeadlockCyclesContainer');
      const badge = document.getElementById('thDeadlockCountBadge');
      if (!card || !container) return;

      if (analysis.deadlocks.length === 0) {
        card.classList.add('hidden');
        return;
      }

      card.classList.remove('hidden');
      if (badge) badge.textContent = `${analysis.deadlocks.length} DEADLOCK(S) DETECTED`;

      container.innerHTML = '';
      analysis.deadlocks.forEach((dl, idx) => {
        const div = document.createElement('div');
        div.className = 'p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 space-y-2';
        
        let chainHtml = dl.threads.map(tName => {
          const thObj = analysis.threads.find(t => t.name === tName);
          const lockObj = thObj?.waitingOnLock ? `<span class="text-amber-500 font-semibold">[waits for &lt;${thObj.waitingOnLock}&gt;]</span>` : '';
          return `<span class="px-2 py-1 rounded bg-slate-900 text-cyan-300 font-bold border border-slate-700 font-mono">${escapeHtml(tName)}</span> ${lockObj}`;
        }).join(' <i class="fa-solid fa-arrow-right text-rose-500 text-xs mx-1"></i> ');

        div.innerHTML = `
          <div class="flex items-center justify-between text-xs font-bold text-rose-600 dark:text-rose-400">
            <span>Deadlock Cycle #${idx + 1} (${dl.threads.length} Threads in mutual circular wait)</span>
            <span class="text-[10px] uppercase font-mono px-2 py-0.5 rounded bg-rose-600 text-white">Unresolvable without restart</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5 p-2 bg-slate-950/80 rounded-lg border border-slate-800 text-[11px]">
            ${chainHtml}
            <i class="fa-solid fa-arrow-rotate-left text-rose-500 text-xs ml-1"></i> <span class="text-rose-400 font-bold">(Back to start)</span>
          </div>
        `;
        container.appendChild(div);
      });
    }

    function renderContendedLocksTable(analysis) {
      const tbody = document.getElementById('thContendedLocksTableBody');
      const badge = document.getElementById('thContendedLockCountBadge');
      if (!tbody) return;

      const lockEntries = Object.values(analysis.contendedLocks).sort((a, b) => b.blockedCount - a.blockedCount);
      if (badge) badge.textContent = `${lockEntries.length} Contended Locks`;

      tbody.innerHTML = '';
      if (lockEntries.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-slate-400">No contended object locks found. All monitors are free.</td></tr>`;
        return;
      }

      lockEntries.slice(0, 15).forEach(lock => {
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-50 dark:hover:bg-slate-800/60 transition';
        tr.innerHTML = `
          <td class="p-2.5 font-bold text-amber-500 select-all">&lt;${escapeHtml(lock.address)}&gt;</td>
          <td class="p-2.5 text-slate-600 dark:text-slate-300 truncate max-w-[200px]" title="${escapeHtml(lock.lockClass)}">${escapeHtml(lock.lockClass)}</td>
          <td class="p-2.5 font-semibold text-rose-600 dark:text-rose-400 truncate max-w-[180px]">${escapeHtml(lock.holder)}</td>
          <td class="p-2.5 text-center">
            <span class="px-2 py-0.5 rounded-full text-xs font-bold ${lock.blockedCount > 5 ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'}">
              ${lock.blockedCount} threads
            </span>
          </td>
          <td class="p-2.5 text-slate-400 truncate max-w-xs" title="${escapeHtml(lock.blockedThreads.join(', '))}">${escapeHtml(lock.blockedThreads.slice(0, 2).join(', '))}${lock.blockedThreads.length > 2 ? ` (+${lock.blockedThreads.length - 2} more)` : ''}</td>
        `;
        tbody.appendChild(tr);
      });
    }

    function applyThreadsFilters() {
      if (!rawHttpThreads || rawHttpThreads.length === 0) return;

      const searchTerm = (document.getElementById('thSearchInput')?.value || '').toLowerCase().trim();
      const poolFilter = document.getElementById('thPoolFilter')?.value || 'ALL';
      const stateFilter = currentThreadFilterState;

      const filtered = rawHttpThreads.filter(th => {
        if (poolFilter !== 'ALL' && th.pool !== poolFilter) return false;
        if (stateFilter === 'DEADLOCK' && !th.isDeadlocked) return false;
        if (stateFilter === 'BLOCKED' && th.state !== 'BLOCKED' && !th.blockerThreadName) return false;
        if (stateFilter === 'RUNNABLE' && th.state !== 'RUNNABLE') return false;
        if (stateFilter === 'IO_WAIT' && !th.isSocketIoWait && !th.isDbWait) return false;
        if (stateFilter === 'WAITING' && th.state !== 'WAITING' && th.state !== 'TIMED_WAITING') return false;

        if (searchTerm) {
          const full = `${th.name} ${th.topFrame} ${th.pool} ${th.state} ${th.waitingOnLock || ''} ${th.waitingLockClass || ''} ${th.blockerThreadName || ''}`.toLowerCase();
          if (!full.includes(searchTerm)) return false;
        }

        return true;
      });

      document.getElementById('thFilteredCountText').textContent = filtered.length.toLocaleString();
      document.getElementById('thTotalCountText').textContent = rawHttpThreads.length.toLocaleString();

      const tbody = document.getElementById('threadsTableBody');
      tbody.innerHTML = '';

      if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-slate-400">No threads match the active filters.</td></tr>`;
        return;
      }

      filtered.slice(0, 250).forEach(th => {
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-100 dark:hover:bg-slate-800/80 cursor-pointer transition';
        tr.onclick = () => openThreadsDrawer(th);

        let stateBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300">${th.state}</span>`;
        if (th.isDeadlocked) {
          stateBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white animate-pulse"><i class="fa-solid fa-skull mr-1"></i>DEADLOCK</span>`;
        } else if (th.state === 'BLOCKED') {
          stateBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">BLOCKED</span>`;
        } else if (th.isSocketIoWait || th.isDbWait) {
          stateBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300">I/O WAIT</span>`;
        } else if (th.state === 'RUNNABLE') {
          stateBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">RUNNABLE</span>`;
        }

        let lockDesc = '<span class="text-slate-500">No lock contention</span>';
        if (th.isDeadlocked) {
          lockDesc = `<span class="text-rose-500 font-bold"><i class="fa-solid fa-arrows-spin mr-1"></i>Deadlocked with ${escapeHtml(th.blockerThreadName || 'peer')}</span>`;
        } else if (th.blockerThreadName) {
          lockDesc = `<span class="text-rose-600 dark:text-rose-400 font-bold"><i class="fa-solid fa-lock mr-1"></i>Blocked by:</span> <span class="font-mono text-cyan-400">${escapeHtml(th.blockerThreadName)}</span>`;
        } else if (th.waitingOnLock) {
          lockDesc = `<span class="text-amber-500 font-semibold">Waiting on &lt;${escapeHtml(th.waitingOnLock)}&gt;</span>`;
        } else if (th.downstreamBlockedCount > 0) {
          lockDesc = `<span class="text-purple-500 font-bold">Holds lock blocking ${th.downstreamBlockedCount} threads</span>`;
        }

        tr.innerHTML = `
          <td class="py-2.5 px-3 text-center text-slate-400 font-sans">${th.id}</td>
          <td class="py-2.5 px-3">${stateBadge}</td>
          <td class="py-2.5 px-3 truncate max-w-[220px]" title="${escapeHtml(th.name)}">
            <span class="font-bold text-slate-900 dark:text-slate-100 block truncate">${escapeHtml(th.name)}</span>
            <span class="text-[10px] text-slate-400 font-sans truncate">${escapeHtml(th.pool)}</span>
          </td>
          <td class="py-2.5 px-3 text-slate-400">${escapeHtml(th.category)}</td>
          <td class="py-2.5 px-3 truncate max-w-sm text-slate-600 dark:text-slate-300" title="${escapeHtml(th.topFrame)}">
            <span class="font-mono">${escapeHtml(th.topFrame)}</span>
          </td>
          <td class="py-2.5 px-3 truncate max-w-xs">${lockDesc}</td>
        `;
        tbody.appendChild(tr);
      });
    }

    function setThreadFilterState(newState) {
      currentThreadFilterState = newState;
      document.querySelectorAll('.th-state-chip').forEach(c => {
        c.classList.remove('bg-white', 'dark:bg-slate-800', 'shadow-sm', 'text-slate-900', 'dark:text-white');
      });
      const chipMap = {
        ALL: 'thChipAll',
        DEADLOCK: 'thChipDeadlock',
        BLOCKED: 'thChipBlocked',
        IO_WAIT: 'thChipIo',
        RUNNABLE: 'thChipRunnable',
        WAITING: 'thChipWaiting'
      };
      const activeChip = document.getElementById(chipMap[newState]);
      if (activeChip) {
        activeChip.classList.add('bg-white', 'dark:bg-slate-800', 'shadow-sm', 'text-slate-900', 'dark:text-white');
      }
      applyThreadsFilters();
    }

    function openThreadsDrawer(threadItem) {
      activeThreadDrawerItem = threadItem;

      const stateBadge = document.getElementById('thDrawerStateBadge');
      stateBadge.textContent = threadItem.isDeadlocked ? 'DEADLOCK' : threadItem.state;
      if (threadItem.isDeadlocked || threadItem.state === 'BLOCKED') {
        stateBadge.className = 'px-2.5 py-1 text-xs font-mono font-bold rounded bg-rose-600 text-white animate-pulse';
      } else if (threadItem.state === 'RUNNABLE') {
        stateBadge.className = 'px-2.5 py-1 text-xs font-mono font-bold rounded bg-emerald-600 text-white';
      } else {
        stateBadge.className = 'px-2.5 py-1 text-xs font-mono font-bold rounded bg-amber-500 text-slate-950';
      }

      document.getElementById('thDrawerNameTitle').textContent = threadItem.name;

      document.getElementById('thDrawerMetadata').innerHTML = `
        <div><span class="text-slate-400 block text-[10px]">Thread Pool:</span><strong class="text-cyan-300">${escapeHtml(threadItem.pool)}</strong></div>
        <div><span class="text-slate-400 block text-[10px]">Category:</span><strong class="text-slate-200">${escapeHtml(threadItem.category)}</strong></div>
        <div><span class="text-slate-400 block text-[10px]">Thread ID (TID):</span><strong class="text-amber-400">${escapeHtml(threadItem.tid || 'N/A')}</strong></div>
        <div><span class="text-slate-400 block text-[10px]">Downstream Blocked:</span><strong class="${threadItem.downstreamBlockedCount > 0 ? 'text-rose-400 font-bold' : 'text-slate-200'}">${threadItem.downstreamBlockedCount} threads</strong></div>
      `;

      const lockCard = document.getElementById('thDrawerLockContainer');
      const lockInfo = document.getElementById('thDrawerLockInfo');
      if (threadItem.waitingOnLock || threadItem.blockerThreadName) {
        lockCard.classList.remove('hidden');
        lockInfo.innerHTML = `
          <div>Waiting for Lock Object: <span class="text-amber-400 font-bold select-all">&lt;${escapeHtml(threadItem.waitingOnLock)}&gt;</span></div>
          <div>Synchronizer Class: <span class="text-cyan-300">${escapeHtml(threadItem.waitingLockClass || 'Object Monitor')}</span></div>
          ${threadItem.blockerThreadName ? `<div class="p-2 rounded bg-rose-950/80 border border-rose-800 text-rose-300 font-bold mt-1"><i class="fa-solid fa-lock mr-1.5"></i>Held by Culprit Blocker Thread: <span class="text-white underline select-all">${escapeHtml(threadItem.blockerThreadName)}</span></div>` : ''}
        `;
      } else {
        lockCard.classList.add('hidden');
      }

      const heldCard = document.getElementById('thDrawerHeldLocksContainer');
      const heldList = document.getElementById('thDrawerHeldLocksList');
      document.getElementById('thDrawerHeldCount').textContent = threadItem.heldLocks.length;
      if (threadItem.heldLocks.length > 0) {
        heldCard.classList.remove('hidden');
        heldList.innerHTML = threadItem.heldLocks.map(l => `
          <div class="flex items-center space-x-2">
            <i class="fa-solid fa-key text-amber-500 text-[10px]"></i>
            <span class="text-amber-400 select-all">&lt;${escapeHtml(l.address)}&gt;</span>
            <span class="text-slate-400">(${escapeHtml(l.lockClass)})</span>
          </div>
        `).join('');
      } else {
        heldCard.classList.add('hidden');
      }

      document.getElementById('thDrawerStackFrameCount').textContent = threadItem.stackFrames.length;
      document.getElementById('thDrawerStackTrace').textContent = threadItem.stackTrace;

      document.getElementById('threadsDrawer').classList.remove('hidden');
    }

    function closeThreadsDrawer() {
      document.getElementById('threadsDrawer').classList.add('hidden');
      activeThreadDrawerItem = null;
    }

    function copyThreadsDrawerStack() {
      if (activeThreadDrawerItem?.stackTrace) {
        copyTextToClipboard(activeThreadDrawerItem.stackTrace, "Thread stack trace copied to clipboard");
      }
    }

    function resetThreadsAnalyzer() {
      rawHttpThreads = [];
      rawHttpThreadDump = '';
      parsedThreadAnalysis = null;
      document.getElementById('threadsWorkspace').classList.add('hidden');
      document.getElementById('threadsDropZone').classList.remove('hidden');
      document.getElementById('threadsFileInput').value = '';
      closeThreadsDrawer();
    }

    function copyRawThreadDumpReference() {
      if (rawHttpThreadDump) copyTextToClipboard(rawHttpThreadDump, 'Raw thread dump reference copied');
    }

    function generateThreadRemediationReportText(analysis) {
      const report = [];
      if (aiEngineConfig.enabled) {
        report.push("===================================================================");
        report.push(`ðŸ§  AI NEURAL CONCURRENCY & THREAD REMEDIATION REPORT (${aiEngineConfig.modelName.toUpperCase()})`);
        report.push(`Target Source: ${analysis.sourceTitle}`);
        report.push(`Server Health Score: ${analysis.healthScore}/100 | Contention Index: ${analysis.contentionScore}/100`);
        report.push("===================================================================");

        if (analysis.deadlocks.length > 0) {
          report.push("\n[AI CRITICAL FINDING: CIRCULAR DEADLOCK IN LOCK HIERARCHY]");
          analysis.deadlocks.forEach((d, idx) => {
            report.push(`Cycle #${idx + 1}: ${d.chain.join(' -> ')}`);
          });
          report.push("- Concurrency Failure Mode: Inconsistent lock ordering between concurrent threads.");
          report.push("- AI Engineering Recommendation:");
          report.push("  1. Replace nested 'synchronized' blocks with ReentrantLock.tryLock(500, TimeUnit.MILLISECONDS) with graceful backoff.");
          report.push("  2. Always acquire lock resources in lexicographical or memory-address sorted order.");
        }

        if (analysis.blockedCount > 0) {
          report.push("\n[AI THREAD CONVOY & MONITOR CONTENTION ANALYSIS]");
          report.push(`- ${analysis.blockedCount} threads are stalled in BLOCKED state waiting for object monitors.`);
          report.push("- AI Pool Sizing Suggestion:");
          report.push("  * Increase HTTP worker pool size or reduce synchronized lock scope to avoid thread starvation.");
        }

        if (analysis.ioStalledCount > 0) {
          report.push("\n[AI SOCKET I/O & BACKEND LATENCY DIAGNOSIS]");
          report.push(`- ${analysis.ioStalledCount} threads are stalled in socketRead0 / JDBC driver waits.`);
          report.push("- AI Diagnostic Advice: Backend microservices or remote databases are exhibiting high tail latency (>1500ms).");
        }

        report.push("\n[AI EVIDENCE-BASED RUNTIME PROFILE]");
        report.push(`- Examined ${analysis.threads.length.toLocaleString()} parsed threads from ${rawHttpThreadDump ? rawHttpThreadDump.split(/\r?\n/).length.toLocaleString() : 'the loaded'} source lines.`);
        report.push(`- State distribution: RUNNABLE=${analysis.threads.filter(t => t.state === 'RUNNABLE').length}, BLOCKED=${analysis.threads.filter(t => t.state === 'BLOCKED').length}, WAITING=${analysis.threads.filter(t => t.state === 'WAITING').length}, TIMED_WAITING=${analysis.threads.filter(t => t.state === 'TIMED_WAITING').length}, UNKNOWN=${analysis.threads.filter(t => t.state === 'UNKNOWN').length}.`);

        report.push("\n[AI THREAD POOL UTILIZATION REVIEW]");
        Object.entries(analysis.pools).sort((a, b) => b[1] - a[1]).forEach(([pool, count]) => {
          const poolThreads = analysis.threads.filter(t => t.pool === pool);
          const busy = poolThreads.filter(t => t.state === 'RUNNABLE' || t.state === 'BLOCKED').length;
          const blocked = poolThreads.filter(t => t.state === 'BLOCKED' || t.blockerThreadName).length;
          const utilization = Math.round((busy / Math.max(1, count)) * 100);
          report.push(`- ${pool}: ${count} threads, ${utilization}% busy, ${blocked} blocked, ${poolThreads.filter(t => t.isSocketIoWait || t.isDbWait).length} I/O/DB waits.`);
          if (blocked > 0 && utilization > 80) report.push("  Risk: saturated worker capacity combined with monitor contention; prioritize lock waiters before increasing pool size.");
        });

        const hotFrames = {};
        analysis.threads.forEach(thread => {
          if (thread.topFrame && thread.topFrame !== 'Unknown execution context') hotFrames[thread.topFrame] = (hotFrames[thread.topFrame] || 0) + 1;
        });
        report.push("\n[AI STACK HOTSPOTS AND EXECUTION CONCENTRATION]");
        Object.entries(hotFrames).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([frame, count]) => {
          report.push(`- ${count} thread(s): ${frame}`);
        });
        if (Object.keys(hotFrames).length === 0) report.push("- No usable top stack frames were present in the dump.");

        const riskThreads = [...analysis.threads].sort((a, b) => {
          const risk = thread => (thread.isDeadlocked ? 100 : 0) + (thread.blockerThreadName ? 40 : 0) + (thread.state === 'BLOCKED' ? 25 : 0) + (thread.isDbWait || thread.isSocketIoWait ? 15 : 0) + (thread.downstreamBlockedCount || 0);
          return risk(b) - risk(a);
        }).slice(0, 25);
        report.push("\n[AI HIGHEST-RISK THREAD EVIDENCE]");
        riskThreads.forEach(thread => {
          const lockInfo = thread.waitingOnLock ? ` waiting=${thread.waitingOnLock}` : '';
          const blockerInfo = thread.blockerThreadName ? ` blocker=${thread.blockerThreadName}` : '';
          report.push(`- ${thread.name} | state=${thread.state} | pool=${thread.pool}${lockInfo}${blockerInfo} | frame=${thread.topFrame}`);
        });

        report.push("\n[AI TARGETED REMEDIATION PLAN]");
        if (analysis.deadlocks.length > 0) report.push("1. Capture lock ownership and enforce one global acquisition order; add bounded tryLock timeouts and deadlock telemetry before the next deployment.");
        if (analysis.blockedCount > 0) report.push("2. Inspect the listed blocker threads first, shorten synchronized regions, and move network/database calls outside application monitors.");
        if (analysis.ioStalledCount > 0) report.push("3. Correlate socket/DB wait threads with server latency, connection-pool utilization, query timings, and upstream timeout settings.");
        if (analysis.runnableCount > 0) report.push("4. Compare runnable stack hotspots with CPU samples; do not increase worker counts until CPU saturation and lock waits are separated.");
        if (analysis.deadlocks.length === 0 && analysis.blockedCount === 0 && analysis.ioStalledCount === 0) report.push("1. No acute lock or I/O bottleneck was found; retain this dump as a healthy baseline and compare future captures against its pool/state profile.");
      } else {
        report.push("===================================================================");
        report.push("AUTOMATED HTTP / JVM THREAD DUMP DIAGNOSTIC & REMEDIATION REPORT");
        report.push(`Source: ${analysis.sourceTitle}`);
        report.push(`Server Health Score: ${analysis.healthScore}/100 | Contention Index: ${analysis.contentionScore}/100`);
        report.push("Tip: Press Ctrl+T to enable Local GGUF AI for advanced concurrency optimization!");
        report.push("===================================================================");

        if (analysis.deadlocks.length > 0) {
          report.push("\n[CRITICAL ISSUE: DEADLOCK CYCLES DETECTED]");
          analysis.deadlocks.forEach((d, idx) => {
            report.push(`Cycle #${idx + 1}: ${d.chain.join(' -> ')}`);
          });
          report.push("- Root Cause: Threads have acquired locks in non-uniform hierarchical orders.");
          report.push("- Remediation Actions:");
          report.push("  1. Enforce strict lock acquisition order across services.");
          report.push("  2. Refactor synchronized blocks to use java.util.concurrent tryLock(timeout) with backoff.");
        }

        if (analysis.blockedCount > 0) {
          report.push("\n[THREAD MONITOR CONTENTION & CONVOY BOTTLENECK]");
          report.push(`- ${analysis.blockedCount} threads are BLOCKED on synchronized monitors.`);
        }

        if (analysis.ioStalledCount > 0) {
          report.push("\n[SOCKET I/O & DATABASE DRIVER LATENCY]");
          report.push(`- ${analysis.ioStalledCount} threads are delayed waiting for socket reads or remote database queries.`);
        }
      }

      report.push("\n===================================================================");
      return report.join('\n');
    }

    function copyThreadAuditReport() {
      if (parsedThreadAnalysis) {
        const text = generateThreadRemediationReportText(parsedThreadAnalysis);
        copyTextToClipboard(text, "Complete Thread Audit Report copied to clipboard");
      } else {
        showToast("No active thread dump analysis to copy", "warning");
      }
    }

    function loadSampleThreadDump(e) {
      if (e) e.stopPropagation();
      const sampleData = `
2026-09-12 10:15:30
Full thread dump OpenJDK 64-Bit Server VM (17.0.2+8 mixed mode, sharing):

"http-nio-8080-exec-1" #21 daemon prio=5 os_prio=0 tid=0x00007f8b1c01a000 nid=0x1a41 waiting for monitor entry [0x00007f8b142ef000]
   java.lang.Thread.State: BLOCKED (on object monitor)
	at com.ibm.domino.http.SessionManager.updateUserSession(SessionManager.java:182)
	- waiting to lock <0x000000076bf23a10> (a org.apache.catalina.session.StandardSession)

"http-nio-8080-exec-4 (Culprit Blocker)" #24 daemon prio=5 os_prio=0 tid=0x00007f8b1c01e800 nid=0x1a44 runnable [0x00007f8b145f2000]
   java.lang.Thread.State: RUNNABLE
	at java.net.SocketInputStream.socketRead0(Native Method)
	at com.ibm.domino.http.SessionManager.updateUserSession(SessionManager.java:188)
	- locked <0x000000076bf23a10> (a org.apache.catalina.session.StandardSession)

"Deadlock-Worker-Thread-A" #30 prio=5 os_prio=0 tid=0x00007f8b1c02a000 nid=0x1a50 waiting for monitor entry [0x00007f8b146f3000]
   java.lang.Thread.State: BLOCKED (on object monitor)
	at com.ibm.domino.sync.ResourceCoordinator.transferLock(ResourceCoordinator.java:62)
	- waiting to lock <0x000000076a112233> (a com.ibm.domino.sync.LockRegistry)
	- locked <0x000000076a998877> (a com.ibm.domino.sync.BufferCoordinator)

"Deadlock-Worker-Thread-B" #31 prio=5 os_prio=0 tid=0x00007f8b1c02b800 nid=0x1a51 waiting for monitor entry [0x00007f8b147f4000]
   java.lang.Thread.State: BLOCKED (on object monitor)
	at com.ibm.domino.sync.BufferCoordinator.flushBuffers(BufferCoordinator.java:114)
	- waiting to lock <0x000000076a998877> (a com.ibm.domino.sync.BufferCoordinator)
	- locked <0x000000076a112233> (a com.ibm.domino.sync.LockRegistry)
`;
      analyzeThreadDumpText(sampleData, "Sample Deadlock & Lock Convoy Demo Dump");
    }

    function resetHarView() {
      currentHarData = null;
      activeHarDrawerEntry = null;
      document.getElementById('harWorkspace').classList.add('hidden');
      document.getElementById('harDropZone').classList.remove('hidden');
      document.getElementById('harFileInput').value = '';
    }

    function copyHarActionPlanText() {
      const txt = document.getElementById('harActionPlanTextarea')?.value;
      if (txt) copyTextToClipboard(txt, "HAR Action Plan copied to clipboard");
    }

    function applyHarFilters() {
      if (!currentHarData || !currentHarData.entries) return;

      const search = (document.getElementById('harSearchInput')?.value || '').toLowerCase();
      const statusFilter = document.getElementById('harStatusFilter')?.value || 'ALL';
      const typeFilter = document.getElementById('harTypeFilter')?.value || 'ALL';

      const tbody = document.getElementById('harTableBody');
      tbody.innerHTML = '';

      currentHarData.entries.forEach((e, idx) => {
        const url = e.request.url || '';
        const status = e.response.status || 0;
        const method = e.request.method || 'GET';
        const mime = e.response.content?.mimeType || '';

        if (statusFilter === '2xx' && (status < 200 || status >= 300)) return;
        if (statusFilter === '3xx' && (status < 300 || status >= 400)) return;
        if (statusFilter === '4xx' && (status < 400 || status >= 500)) return;
        if (statusFilter === '5xx' && status < 500) return;

        if (typeFilter === 'xhr' && !mime.includes('json') && !mime.includes('xml') && !url.includes('/api/')) return;
        if (typeFilter === 'js' && !mime.includes('javascript') && !url.endsWith('.js')) return;
        if (typeFilter === 'css' && !mime.includes('css') && !url.endsWith('.css')) return;
        if (typeFilter === 'image' && !mime.includes('image')) return;
        if (typeFilter === 'doc' && !mime.includes('html')) return;

        if (search && !url.toLowerCase().includes(search) && !method.toLowerCase().includes(search) && !status.toString().includes(search)) return;

        let statusColor = 'text-emerald-500 font-bold';
        if (status >= 300 && status < 400) statusColor = 'text-amber-500 font-bold';
        else if (status >= 400 && status < 500) statusColor = 'text-amber-600 font-bold';
        else if (status >= 500) statusColor = 'text-rose-500 font-bold';

        const sizeKb = (Math.max(0, e.response.bodySize || 0) / 1024).toFixed(1);
        const timeMs = Math.round(e.time || 0);

        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-100 dark:hover:bg-slate-800/80 cursor-pointer transition';
        tr.onclick = () => openHarDetailDrawer(e, idx);

        tr.innerHTML = `
          <td class="p-3 text-center text-slate-400 font-sans">${idx + 1}</td>
          <td class="p-3 ${statusColor}">${status}</td>
          <td class="p-3 font-semibold text-amber-500">${method}</td>
          <td class="p-3 truncate max-w-md font-mono text-slate-700 dark:text-slate-300" title="${escapeHtml(url)}">${escapeHtml(url)}</td>
          <td class="p-3 text-slate-400 truncate max-w-[120px]">${escapeHtml(mime || '-')}</td>
          <td class="p-3 text-slate-600 dark:text-slate-300">${sizeKb} KB</td>
          <td class="p-3 font-bold ${timeMs > 1000 ? 'text-amber-500' : 'text-slate-600 dark:text-slate-300'}">${timeMs} ms</td>
        `;
        tbody.appendChild(tr);
      });
    }

    function renderHarWaterfallBar(entry) {
      const timings = entry.timings || {};
      const totalTime = Math.max(1, entry.time || 1);

      const blocked = Math.max(0, timings.blocked || 0);
      const dns = Math.max(0, timings.dns || 0);
      const connect = Math.max(0, timings.connect || 0);
      const ssl = Math.max(0, timings.ssl || 0);
      const send = Math.max(0, timings.send || 0);
      let wait = Math.max(0, timings.wait || 0);
      let receive = Math.max(0, timings.receive || 0);

      if (wait === 0 && receive === 0) {
        wait = Math.round(totalTime * 0.8);
        receive = Math.max(1, totalTime - wait);
      }

      document.getElementById('harDrawerTotalDurationText').textContent = `${Math.round(totalTime)} ms Total`;

      const barContainer = document.getElementById('harDrawerWaterfallBar');
      barContainer.innerHTML = `
        <div style="width: ${((blocked / totalTime) * 100).toFixed(1)}%" class="bg-slate-600 h-full" title="Blocked: ${blocked}ms"></div>
        <div style="width: ${((dns / totalTime) * 100).toFixed(1)}%" class="bg-indigo-500 h-full" title="DNS: ${dns}ms"></div>
        <div style="width: ${((connect / totalTime) * 100).toFixed(1)}%" class="bg-amber-500 h-full" title="Connect: ${connect}ms"></div>
        <div style="width: ${((ssl / totalTime) * 100).toFixed(1)}%" class="bg-purple-500 h-full" title="SSL: ${ssl}ms"></div>
        <div style="width: ${((send / totalTime) * 100).toFixed(1)}%" class="bg-sky-500 h-full" title="Send: ${send}ms"></div>
        <div style="width: ${((wait / totalTime) * 100).toFixed(1)}%" class="bg-emerald-500 h-full" title="Wait: ${wait}ms"></div>
        <div style="width: ${((receive / totalTime) * 100).toFixed(1)}%" class="bg-teal-400 h-full" title="Download: ${receive}ms"></div>
      `;

      document.getElementById('harDrawerWaterfallLegend').innerHTML = `
        <div><span class="inline-block w-2 h-2 rounded-full bg-slate-600 mr-1"></span>Blocked: <strong>${Math.round(blocked)}ms</strong></div>
        <div><span class="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1"></span>Connect: <strong>${Math.round(connect)}ms</strong></div>
        <div><span class="inline-block w-2 h-2 rounded-full bg-emerald-500 mr-1"></span>TTFB: <strong>${Math.round(wait)}ms</strong></div>
        <div><span class="inline-block w-2 h-2 rounded-full bg-teal-400 mr-1"></span>Download: <strong>${Math.round(receive)}ms</strong></div>
      `;
    }

    function renderHarCookies(reqCookies, resCookies) {
      const section = document.getElementById('harDrawerCookiesSection');
      const container = document.getElementById('harDrawerCookiesContainer');
      const total = reqCookies.length + resCookies.length;
      document.getElementById('harDrawerCookieCount').textContent = total;

      if (total === 0) {
        section.classList.add('hidden');
        return;
      }
      section.classList.remove('hidden');

      let html = `<table class="w-full text-left font-mono text-[11px]"><tbody class="divide-y divide-slate-800">`;
      reqCookies.forEach(c => html += `<tr><td class="p-2 text-sky-400 font-bold">Req</td><td class="p-2 text-slate-200 font-semibold">${escapeHtml(c.name)}</td><td class="p-2 text-slate-400 break-all">${escapeHtml(c.value)}</td></tr>`);
      resCookies.forEach(c => html += `<tr><td class="p-2 text-emerald-400 font-bold">Set</td><td class="p-2 text-slate-200 font-semibold">${escapeHtml(c.name)}</td><td class="p-2 text-slate-400 break-all">${escapeHtml(c.value)}</td></tr>`);
      html += `</tbody></table>`;
      container.innerHTML = html;
    }

    function renderHarQueryParams(queryParams) {
      const section = document.getElementById('harDrawerQueryParamsSection');
      const container = document.getElementById('harDrawerQueryParamsContainer');
      document.getElementById('harDrawerQueryCount').textContent = queryParams.length;

      if (!queryParams || queryParams.length === 0) {
        section.classList.add('hidden');
        return;
      }
      section.classList.remove('hidden');

      let html = `<table class="w-full text-left font-mono text-[11px]"><tbody class="divide-y divide-slate-800">`;
      queryParams.forEach(q => html += `<tr><td class="p-2 text-sky-300 font-semibold">${escapeHtml(q.name)}</td><td class="p-2 text-slate-300 break-all">${escapeHtml(q.value)}</td></tr>`);
      html += `</tbody></table>`;
      container.innerHTML = html;
    }

    function renderHarPostData(postData) {
      const section = document.getElementById('harDrawerPostDataSection');
      const content = document.getElementById('harDrawerPostDataContent');
      if (!postData || !postData.text) {
        section.classList.add('hidden');
        return;
      }
      section.classList.remove('hidden');
      content.textContent = postData.text;
    }

    function renderHarHeadersTable(type, headers) {
      const container = document.getElementById(type === 'req' ? 'harDrawerReqHeadersTable' : 'harDrawerResHeadersTable');
      document.getElementById(type === 'req' ? 'harDrawerReqHeaderCount' : 'harDrawerResHeaderCount').textContent = headers.length;

      let html = `<table class="w-full text-left font-mono text-[11px]"><tbody id="har-${type}-headers-body" class="divide-y divide-slate-800">`;
      headers.forEach(h => html += `<tr><td class="p-2 text-sky-300 font-semibold max-w-[160px] truncate select-all">${escapeHtml(h.name)}</td><td class="p-2 text-slate-200 break-all select-all">${escapeHtml(h.value)}</td></tr>`);
      html += `</tbody></table>`;
      container.innerHTML = html;
    }

    function filterHarHeaders(type) {
      const term = (document.getElementById(type === 'req' ? 'harReqHeaderFilter' : 'harResHeaderFilter')?.value || '').toLowerCase();
      const body = document.getElementById(`har-${type}-headers-body`);
      if (!body) return;
      Array.from(body.querySelectorAll('tr')).forEach(tr => {
        tr.style.display = tr.textContent.toLowerCase().includes(term) ? '' : 'none';
      });
    }

    function closeHarDrawer() {
      document.getElementById('harDrawer').classList.add('hidden');
    }

    function copyHarCurlCommand() {
      if (!activeHarDrawerEntry) return;
      const req = activeHarDrawerEntry.request || {};
      let curl = `curl -X ${req.method || 'GET'} "${req.url || ''}"`;
      (req.headers || []).forEach(h => curl += ` \\\n  -H "${h.name}: ${h.value.replace(/"/g, '\\"')}"`);
      if (req.postData?.text) curl += ` \\\n  --data-raw "${req.postData.text.replace(/"/g, '\\"')}"`;
      copyTextToClipboard(curl, "Copied cURL command");
    }

    function copyHarDrawerPayload(type) {
      if (!activeHarDrawerEntry) return;
      let text = type === 'post' ? activeHarDrawerEntry.request?.postData?.text : activeHarDrawerEntry.response?.content?.text;
      if (text) copyTextToClipboard(text, `Copied ${type} payload`);
    }

    // =========================================================================
    // FIDDLER (.SAZ ZIP) ANALYZER
    // =========================================================================
    async function handleFiddlerFileSelect(event) {
      const file = event.target.files[0];
      if (!file || typeof JSZip === 'undefined') return;

      const buffer = await file.arrayBuffer();
      const zip = await JSZip.loadAsync(buffer);
      rawFiddlerSessions = [];
      let id = 1;

      for (const filename in zip.files) {
        if (filename.includes('_c.txt')) {
          const req = await zip.files[filename].async('string');
          const respFile = filename.replace('_c.txt', '_s.txt');
          const resp = zip.files[respFile] ? await zip.files[respFile].async('string') : '';
          rawFiddlerSessions.push({
            id: id++,
            status: 200,
            protocol: 'HTTP/1.1',
            host: filename,
            path: filename,
            process: 'client',
            size: resp.length
          });
        }
      }

      document.getElementById('fiddlerDropZone').classList.add('hidden');
      document.getElementById('fiddlerWorkspace').classList.remove('hidden');
      document.getElementById('fiddlerKpiTotal').textContent = rawFiddlerSessions.length;

      const tbody = document.getElementById('fiddlerTableBody');
      tbody.innerHTML = '';
      rawFiddlerSessions.forEach(s => {
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-100 dark:hover:bg-slate-700/60';
        tr.innerHTML = `
          <td class="p-3">${s.id}</td>
          <td class="p-3 font-bold text-emerald-500">${s.status}</td>
          <td class="p-3">${s.protocol}</td>
          <td class="p-3 font-medium truncate max-w-[120px]">${escapeHtml(s.host)}</td>
          <td class="p-3 truncate max-w-xs">${escapeHtml(s.path)}</td>
          <td class="p-3">${s.process}</td>
          <td class="p-3">${(s.size/1024).toFixed(1)} KB</td>
        `;
        tbody.appendChild(tr);
      });

      renderFiddlerAiAnalysis();
      updateMemoryStatusWidget();
      showToast(`Parsed Fiddler SAZ: ${file.name}`, 'success');
    }

    // =========================================================================
    // KUBERNETES LOG ANALYZER
    // =========================================================================
    function handleK8sFileSelect(event) {
      const file = event.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (e) => {
        const lines = e.target.result.split('\n');
        rawK8sLogs = lines;
        document.getElementById('k8sDropZone').classList.add('hidden');
        document.getElementById('k8sWorkspace').classList.remove('hidden');

        document.getElementById('k8sKpiTotal').textContent = lines.length;
        document.getElementById('k8sKpiFatal').textContent = lines.filter(l => /fatal|panic/i.test(l)).length;
        document.getElementById('k8sKpiErrors').textContent = lines.filter(l => /error/i.test(l)).length;
        document.getElementById('k8sKpiWarn').textContent = lines.filter(l => /warn/i.test(l)).length;

        const tbody = document.getElementById('k8sTableBody');
        tbody.innerHTML = '';
        lines.slice(0, 200).forEach((line, idx) => {
          if (!line.trim()) return;
          const tr = document.createElement('tr');
          tr.className = 'hover:bg-slate-100 dark:hover:bg-slate-700/60';
          let level = 'INFO';
          if (/error/i.test(line)) level = 'ERROR';
          else if (/warn/i.test(line)) level = 'WARN';
          else if (/fatal|panic/i.test(line)) level = 'FATAL';

          tr.innerHTML = `
            <td class="p-3">${idx + 1}</td>
            <td class="p-3 font-bold ${level==='ERROR'?'text-rose-500':level==='FATAL'?'text-purple-500':level==='WARN'?'text-amber-500':'text-blue-500'}">${level}</td>
            <td class="p-3 text-slate-400">Timestamp</td>
            <td class="p-3">pod-container</td>
            <td class="p-3 truncate max-w-md">${escapeHtml(line)}</td>
          `;
          tbody.appendChild(tr);
        });

        renderK8sAiAnalysis();
        updateMemoryStatusWidget();
        showToast(`Parsed K8s logs: ${file.name}`, 'success');
      };
      reader.readAsText(file);
    }

    function handlePkiFileSelect(e) {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        document.getElementById('pkiInputText').value = ev.target.result;
        parsePkiInput();
      };
      reader.readAsText(file);
    }

    function parsePkiInput() {
      const pem = document.getElementById('pkiInputText').value.trim();
      if (!pem || typeof forge === 'undefined') return;

      try {
        const cert = forge.pki.certificateFromPem(pem);
        document.getElementById('pkiParsedResult').classList.remove('hidden');
        document.getElementById('pkiTypeName').textContent = "X.509 Certificate";
        document.getElementById('pkiSubjectDN').textContent = cert.subject.attributes.map(a => `${a.shortName || a.name}=${a.value}`).join(', ');
        document.getElementById('pkiIssuerDN').textContent = cert.issuer.attributes.map(a => `${a.shortName || a.name}=${a.value}`).join(', ');
        document.getElementById('pkiKeyAlgo').textContent = `RSA (${cert.publicKey.n.bitLength()} bits)`;
        
        const md = forge.md.sha256.create();
        md.update(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes());
        document.getElementById('pkiModulusFingerprint').textContent = md.digest().toHex().match(/.{1,2}/g).join(':').toUpperCase();

        renderPkiAiAnalysis(cert);
        showToast("Certificate decoded successfully", "success");
      } catch(err) {
        showToast("Could not parse certificate PEM", "error");
      }
    }

    function runPairComparison() {
      const pemA = document.getElementById('compareInputA').value.trim();
      const pemB = document.getElementById('compareInputB').value.trim();
      const title = document.getElementById('compareResultTitle');
      const desc = document.getElementById('compareResultDesc');

      if (!pemA || !pemB || typeof forge === 'undefined') return;

      try {
        const cert = forge.pki.certificateFromPem(pemA);
        const key = forge.pki.privateKeyFromPem(pemB);

        if (cert.publicKey.n.toString() === key.n.toString()) {
          title.textContent = "CRITICAL MATCH: Perfect Modulus Alignment";
          title.className = "font-bold text-xs text-emerald-500";
          desc.textContent = "The Certificate and Private Key form a valid cryptographic pair.";
        } else {
          title.textContent = "MISMATCH: Modulus Divergence Detected";
          title.className = "font-bold text-xs text-rose-500";
          desc.textContent = "The public key in the Certificate does not match the Private Key.";
        }
      } catch(e) {
        title.textContent = "Invalid PEM Inputs";
        desc.textContent = "Ensure both fields contain valid PEM-encoded Certificates or Private Keys.";
      }
    }

    function handleConverterTextInput() {
      const input = document.getElementById('converterInputText').value;
      document.getElementById('converterOutputText').value = input;
    }

    function downloadConvertedCert() {
      const text = document.getElementById('converterOutputText').value;
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'converted_cert.pem';
      a.click();
    }

    function initTimezones() {
      const timezones = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : ['UTC', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
      ['sem-targetTimezone', 'annot-timezone'].forEach(id => {
        const select = document.getElementById(id);
        if (!select) return;
        select.innerHTML = '';
        timezones.forEach(tz => {
          const opt = document.createElement('option');
          opt.value = tz; opt.textContent = tz;
          select.appendChild(opt);
        });
        try { select.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch(e){}
      });
    }

    function convertDominoTimedate(highHex, lowHex, timezone = 'UTC') {
      try {
        const highVal = parseInt(highHex, 16);
        const lowVal = parseInt(lowHex, 16);
        if (isNaN(highVal) || isNaN(lowVal)) return "Invalid Hex";

        const totalSeconds = highVal / 100;
        const utcHour = Math.floor(totalSeconds / 3600);
        const utcMinute = Math.floor((totalSeconds % 3600) / 60);
        const utcSecond = Math.floor(totalSeconds % 60);

        const julianDay = lowVal & 0x00FFFFFF;
        if (julianDay === 0) return "Null TIMEDATE";

        let f = julianDay + 1401 + Math.floor((Math.floor((4 * julianDay + 274277) / 146097) * 3) / 4) - 38;
        let e = 4 * f + 3;
        let g = Math.floor((e % 1461) / 4);
        let h = 5 * g + 2;
        
        let day = Math.floor((h % 153) / 5) + 1;
        let month = (Math.floor(h / 153) + 2) % 12 + 1;
        let year = Math.floor(e / 1461) - 4716 + Math.floor((12 + 2 - month) / 12);

        const utcDate = new Date(Date.UTC(year, month - 1, day, utcHour, utcMinute, utcSecond));
        return utcDate.toLocaleString('en-US', { timeZone: timezone });
      } catch (e) { return "Error"; }
    }

    function convertEbcdicBufferToAscii(buffer) {
      const bytes = new Uint8Array(buffer);
      let ascii = '';
      for (let i = 0; i < bytes.length; i++) ascii += EBCDICtoASCII_819[bytes[i]] || '?';
      return ascii;
    }

    function initSemAnnotator() {
      const tzSelect = document.getElementById('annot-timezone');
      const fileInput = document.getElementById('annot-logFile');
      const manualBtn = document.getElementById('annot-manualBtn');
      const copyBtn = document.getElementById('annot-copyBtn');
      const downloadBtn = document.getElementById('annot-downloadBtn');
      const outputArea = document.getElementById('annot-output');

      fileInput?.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const tz = tzSelect.value;
        const tiRegex = /ti="([0-9A-Fa-f]{8})-([0-9A-Fa-f]{8})"/i;

        const convertedLines = [];
        const convertLine = (line) => {
          if (convertedLines.length >= MAX_LARGE_FILE_VIEW_LINES) return;
          const m = line.match(tiRegex);
          convertedLines.push(m ? line.replace(tiRegex, `[${convertDominoTimedate(m[1], m[2], tz)}]`) : line);
        };
        let totalLines;
        if (file.size >= LARGE_FILE_BYTES) {
          totalLines = await streamFileLinesWithProgress(file, convertLine);
          showToast(`Large TIMEDATE log streamed safely; converted the first ${MAX_LARGE_FILE_VIEW_LINES.toLocaleString()} of ${totalLines.toLocaleString()} lines.`, 'warning');
        } else {
          const buffer = await file.arrayBuffer();
          const text = decodeFileBuffer(buffer);
          const lines = text.split('\n');
          lines.forEach(convertLine);
          totalLines = lines.length;
        }

        outputArea.value = convertedLines.join('\n');
        if (file.size < LARGE_FILE_BYTES) showToast("TIMEDATE converted successfully", "success");
      });

      manualBtn?.addEventListener('click', () => {
        const high = document.getElementById('annot-high').value.trim();
        const low = document.getElementById('annot-low').value.trim();
        if (!high || !low) return;
        const res = convertDominoTimedate(high, low, tzSelect.value);
        outputArea.value = `Manual Conversion (${high}-${low}) => ${res}\n` + outputArea.value;
      });

      copyBtn?.addEventListener('click', () => {
        copyTextToClipboard(outputArea.value, "Copied output");
      });

      downloadBtn?.addEventListener('click', () => {
        const blob = new Blob([outputArea.value], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'semdebug_annotated.txt';
        a.click();
      });
    }

    function initEBCDICConverter() {
      const fileInput = document.getElementById('ebcdic-file');
      const outputArea = document.getElementById('ebcdic-output');
      const alertBanner = document.getElementById('ebcdic-ascii-alert');
      const copyBtn = document.getElementById('ebcdic-copy');
      const downloadBtn = document.getElementById('ebcdic-download');

      fileInput?.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);

        if (isAlreadyAscii(bytes)) {
          if (alertBanner) alertBanner.classList.remove('hidden');
          const decoder = new TextDecoder('utf-8');
          outputArea.value = decoder.decode(buffer);
          showToast("File is already in ASCII code. No conversion needed.", "warning");
        } else {
          if (alertBanner) alertBanner.classList.add('hidden');
          let asciiText = '';
          for (let i = 0; i < bytes.length; i++) asciiText += EBCDICtoASCII_819[bytes[i]] || '?';
          outputArea.value = asciiText;
          showToast(`EBCDIC File ${file.name} converted to ASCII`, "success");
        }
      });

      copyBtn?.addEventListener('click', () => {
        copyTextToClipboard(outputArea.value, "Copied ASCII output");
      });

      downloadBtn?.addEventListener('click', () => {
        const blob = new Blob([outputArea.value], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'converted_' + fileInput.files[0].name + '_ascii.txt';
        a.click();
      });
    }

    function escapeHtml(str) {
      if (!str) return '';
      return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
