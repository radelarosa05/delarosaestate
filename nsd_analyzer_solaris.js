(function (global) {
  function idsMatch(left, right) {
    if (!left || !right) return false;
    const normalize = value => String(value).trim().toLowerCase().replace(/^0x/, '').replace(/^0+/, '');
    const normalizedLeft = normalize(left);
    const normalizedRight = normalize(right);
    if (normalizedLeft === normalizedRight) return true;
    const decimalLeft = Number.parseInt(normalizedLeft, 10);
    const decimalRight = Number.parseInt(normalizedRight, 10);
    const hexadecimalLeft = Number.parseInt(normalizedLeft, 16);
    const hexadecimalRight = Number.parseInt(normalizedRight, 16);
    return (Number.isFinite(decimalLeft) && Number.isFinite(hexadecimalRight) && decimalLeft === hexadecimalRight) ||
      (Number.isFinite(hexadecimalLeft) && Number.isFinite(decimalRight) && hexadecimalLeft === decimalRight);
  }

  function findSolarisFatalThread(text, target = {}) {
    if (!text) return null;
    const headerPattern = /^#{6}\s*thread\s+(\d+\/\d+)\s*::\s*([^,]+),\s*pid=(\d+),\s*lwp=(\d+),\s*tid=(\d+)\s*#{6}/i;
    const lines = text.split(/\r?\n/);
    const candidates = [];
    let current = null;
    const finishThread = endIndex => {
      if (!current) return;
      current.endIndex = endIndex;
      candidates.push(current);
      current = null;
    };

    for (let index = 0; index < lines.length; index++) {
      const match = lines[index].match(headerPattern);
      if (match) {
        finishThread(index);
        current = {
          headerLine: lines[index].trim(),
          threadInfo: {
            threadNumber: match[1],
            proc: match[2].trim(),
            pid: match[3],
            lwp: match[4],
            tid: match[5]
          },
          startIndex: index,
          hasFatalError: false
        };
      } else if (current && /\b(?:fatal_error|OSFaultCleanupExt|Panic)\b/i.test(lines[index])) {
        current.hasFatalError = true;
      }
    }
    finishThread(lines.length);
    if (!candidates.length) return null;

    const matchesTarget = candidate =>
      (!target.process || !candidate.threadInfo.proc ||
        candidate.threadInfo.proc.toLowerCase().includes(String(target.process).toLowerCase())) &&
      (!target.pid || idsMatch(candidate.threadInfo.pid, target.pid)) &&
      (!target.tid || idsMatch(candidate.threadInfo.tid, target.tid) || idsMatch(candidate.threadInfo.lwp, target.tid));
    const selected = candidates.find(matchesTarget) || candidates.find(candidate => candidate.hasFatalError);
    if (!selected) return null;
    return {
      headerLine: selected.headerLine,
      threadInfo: selected.threadInfo,
      lines: lines.slice(selected.startIndex, selected.endIndex)
    };
  }

  const analyzers = global.NsdPlatformAnalyzers || (global.NsdPlatformAnalyzers = {});
  analyzers.solaris = {
    key: 'solaris',
    label: 'Solaris NSD Analyzer',
    findFatalThread: findSolarisFatalThread,
    parse(text, metadata, conditionType) {
      return {
        ...global.NsdSharedNsdParser(text, metadata),
        analyzerKey: 'solaris',
        isPlatformNsd: true,
        conditionType,
        threadDialect: 'pstack'
      };
    }
  };
})(window);
