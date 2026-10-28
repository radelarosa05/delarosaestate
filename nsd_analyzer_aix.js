(function (global) {
  function tidsMatch(a, b) {
    if (!a || !b) return false;
    const left = String(a).trim().toLowerCase().replace(/^0x/, '');
    const right = String(b).trim().toLowerCase().replace(/^0x/, '');
    if (left === right || left.replace(/^0+/, '') === right.replace(/^0+/, '')) return true;
    const leftDecimal = parseInt(left, 10);
    const rightDecimal = parseInt(right, 10);
    const leftHex = parseInt(left, 16);
    const rightHex = parseInt(right, 16);
    return (!Number.isNaN(leftDecimal) && !Number.isNaN(rightHex) && leftDecimal === rightHex) ||
      (!Number.isNaN(leftHex) && !Number.isNaN(rightDecimal) && leftHex === rightDecimal);
  }

  function pidsMatch(a, b) {
    return tidsMatch(a, b);
  }

  function procsMatch(a, b) {
    if (!a || !b) return true;
    const left = String(a).trim().toLowerCase().replace(/\.exe$/i, '');
    const right = String(b).trim().toLowerCase().replace(/\.exe$/i, '');
    return left === right || left.includes(right) || right.includes(left);
  }
  function findAixFatalThread(text, targetThread) {
    if (!text) return null;
    const targetProcess = targetThread?.process || null;
    const targetPid = targetThread?.pid || null;
    const targetTid = targetThread?.tid || null;

    const isThreadHeader = line =>
      /^\s*(?:#{1,3}\s*)?(?:\*\*\s*)?(?:FATAL\s+)?THREAD\b/i.test(line) &&
      (/^\s*(?:#{1,3}\s*)?(?:\*\*\s*)?FATAL\s+THREAD\b/i.test(line) ||
       /\b(?:\d+(?:\/\d+)?|0x[0-9a-f]+)\b/i.test(line) ||
       /\[[^\]]+:[^\]]+\]/.test(line));
    const sections = [];
    let currentThread = null;

    const finishThread = endIndex => {
      if (!currentThread) return;
      if (currentThread.hasStackFrames) {
        sections.push({ ...currentThread, endIndex });
      }
      currentThread = null;
    };

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isThreadHeader(line)) {
        finishThread(i);
        const bracketMatch = line.match(/\[\s*([^\]]+)\s*\]/);
        const segments = bracketMatch ? bracketMatch[1].split(':').map(part => part.trim()) : [];
        const processMatch = line.match(/::\s*([^\s,]+)\s+pid\s*=\s*([0-9a-fx]+)/i);
        const nativeTidMatch = line.match(/\bpthr-id\s*=\s*(0x[0-9a-f]+|\d+)/i);
        const threadIdMatch = nativeTidMatch ||
                              line.match(/\b(?:native\s+)?(?:tid|lwp)\s*[:=]\s*(0x[0-9a-f]+|\d+)/i) ||
                              line.match(/\bThread\s+(0x[0-9a-f]+)\b/i);
        currentThread = {
          headerLine: line.trim(),
          threadInfo: {
            proc: segments[0] || processMatch?.[1] || null,
            pid: segments.length >= 3 ? segments[1] : processMatch?.[2] || null,
            tid: segments.length >= 3 ? segments[2] : segments.length === 2 ? segments[1] : threadIdMatch?.[1] || null
          },
          startIndex: i,
          hasStackFrames: false,
          frameCount: 0,
          hasFatalError: false
        };
        continue;
      }

      if (currentThread && /^\s*#{6,}\s*$/.test(line) && currentThread.hasStackFrames) {
        finishThread(i);
        continue;
      }

      if (currentThread && (/^\s*<@@/.test(line) ||
                            /^\s*(?:###\s*)?PASS\s*[2-9]\b/i.test(line))) {
        finishThread(i);
        continue;
      }
      if (currentThread) {
        if (/\b(?:Panic|fatal_error|OSFaultCleanupExt)\b/i.test(line)) {
          currentThread.hasFatalError = true;
          currentThread.hasStackFrames = true;
        }
        if (/\bat\s+0x[0-9a-f]+\b/i.test(line)) {
          currentThread.frameCount++;
          currentThread.hasStackFrames = true;
        }
      }
    }
    finishThread(lines.length);

    if (!sections.length) return null;
    const selectBestStack = candidates => {
      if (candidates.length < 2) return candidates[0] || null;
      return candidates.reduce((best, thread) => {
        return thread.hasFatalError > best.hasFatalError ||
               (thread.hasFatalError === best.hasFatalError && thread.frameCount > best.frameCount) ? thread : best;
      });
    };
    let selectedThread = null;
    if (targetProcess || targetPid || targetTid) {
      const matchesTarget = thread =>
        (!targetProcess || procsMatch(thread.threadInfo.proc, targetProcess)) &&
        (!targetPid || (thread.threadInfo.pid && pidsMatch(thread.threadInfo.pid, targetPid))) &&
        (!targetTid || (thread.threadInfo.tid && tidsMatch(thread.threadInfo.tid, targetTid)));
      const exactMatch = selectBestStack(sections.filter(matchesTarget));
      if (exactMatch) selectedThread = exactMatch;

      if (!selectedThread && targetPid && targetTid) {
        selectedThread = selectBestStack(sections.filter(thread =>
          thread.threadInfo.pid &&
          thread.threadInfo.tid &&
          pidsMatch(thread.threadInfo.pid, targetPid) &&
          tidsMatch(thread.threadInfo.tid, targetTid)
        ));
      }
      if (!selectedThread && targetPid) {
        selectedThread = selectBestStack(sections.filter(thread =>
          thread.threadInfo.pid &&
          pidsMatch(thread.threadInfo.pid, targetPid) &&
          (!targetProcess || !thread.threadInfo.proc || procsMatch(thread.threadInfo.proc, targetProcess))
        ));
      }
      if (!selectedThread && targetTid) {
        selectedThread = selectBestStack(sections.filter(thread =>
          thread.threadInfo.tid &&
          tidsMatch(thread.threadInfo.tid, targetTid) &&
          (!targetProcess || !thread.threadInfo.proc || procsMatch(thread.threadInfo.proc, targetProcess))
        ));
      }
      if (!selectedThread) selectedThread = selectBestStack(sections.filter(matchesTarget));
    } else {
      selectedThread = selectBestStack(sections);
    }
    if (!selectedThread) return null;
    return {
      headerLine: selectedThread.headerLine,
      threadInfo: selectedThread.threadInfo,
      lines: lines.slice(selectedThread.startIndex, selectedThread.endIndex)
    };
  }

  const analyzers = global.NsdPlatformAnalyzers || (global.NsdPlatformAnalyzers = {});
  analyzers.aix = {
    key: 'aix',
    label: 'AIX NSD Analyzer',
    findFatalThread: findAixFatalThread,
    parse(text, metadata, conditionType) {
      return {
        ...global.NsdSharedNsdParser(text, metadata),
        analyzerKey: 'aix',
        isPlatformNsd: true,
        conditionType,
        threadDialect: 'dbx/pstack'
      };
    }
  };
})(window);
