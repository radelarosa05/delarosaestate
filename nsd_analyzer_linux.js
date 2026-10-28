(function (global) {
  function findLinuxFatalThread(text, staticHangLastId, crashTid = null) {
    if (!text) return null;

    const headerPattern = /^\s*Thread\s+(\S+)\s+\(Thread\s+(.+?)\s+\(LWP\s+([^)]+)\)\)\s*:/i;
    const targetIds = [crashTid, staticHangLastId]
      .filter(Boolean)
      .map(id => String(id).replace(/^\//, '').toLowerCase());
    let fatalThread = null;
    let targetThread = null;
    let currentThread = null;

    const finishThread = endIndex => {
      if (!currentThread) return;
      currentThread.endIndex = endIndex;
      if (currentThread.hasFatalError && !fatalThread) fatalThread = currentThread;
      const ids = [
        currentThread.threadInfo.threadNumber,
        currentThread.threadInfo.threadId,
        currentThread.threadInfo.tid,
        currentThread.threadInfo.lwp
      ];
      if (!targetThread && targetIds.length && ids.some(id =>
        targetIds.includes(String(id || '').replace(/^\//, '').toLowerCase())
      )) {
        targetThread = currentThread;
      }
      currentThread = null;
    };

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const headerMatch = line.match(headerPattern);
      if (headerMatch) {
        finishThread(i);
        const threadNumber = headerMatch[1].trim();
        const threadId = headerMatch[2].trim();
        const lwp = headerMatch[3].trim();
        currentThread = {
          headerLine: line.trim(),
          threadInfo: { proc: null, pid: null, tid: lwp || threadId || threadNumber, threadNumber, threadId, lwp },
          startIndex: i,
          hasFatalError: false
        };
        continue;
      }

      if (!currentThread) continue;
      if (/^\s*(?:<@@|###\s*PASS\b)/i.test(line)) {
        finishThread(i);
        break;
      }
      if (/\b(?:Panic|fatal_error|OSFaultCleanupExt)\b/i.test(line)) currentThread.hasFatalError = true;
    }
    finishThread(lines.length);

    const selectedThread = fatalThread || targetThread;
    return selectedThread ? {
      ...selectedThread,
      lines: lines.slice(selectedThread.startIndex, selectedThread.endIndex)
    } : null;
  }

  const analyzers = global.NsdPlatformAnalyzers || (global.NsdPlatformAnalyzers = {});
  analyzers.linux = {
    key: 'linux',
    label: 'Linux / UNIX NSD Analyzer',
    findFatalThread: findLinuxFatalThread,
    parse(text, metadata, conditionType) {
      return {
        ...global.NsdSharedNsdParser(text, metadata),
        analyzerKey: 'linux',
        isPlatformNsd: true,
        conditionType,
        threadDialect: 'gdb'
      };
    }
  };
})(window);
