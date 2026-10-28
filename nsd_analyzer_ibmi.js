(function (global) {
  const analyzers = global.NsdPlatformAnalyzers || (global.NsdPlatformAnalyzers = {});

  function findTopLevelSection(text, name) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(
      `^<@{10,}>\\r?\\nSection:\\s*${escapedName}(?:\\s*\\([^\\r\\n]*\\))?\\r?\\n<@{10,}>`,
      'gim'
    );
    const match = pattern.exec(text);
    if (!match) return '';
    const contentStart = pattern.lastIndex;
    const nextSection = /^<@{10,}>\r?\nSection:[^\r\n]*\r?\n<@{10,}>/gim;
    nextSection.lastIndex = contentStart;
    const nextMatch = nextSection.exec(text);
    return text.slice(contentStart, nextMatch ? nextMatch.index : text.length);
  }

  function findSubsection(text, titlePattern) {
    const pattern = /^<@@\s*(.*?)\s*@@>\s*$/gm;
    const matches = [];
    let match;
    while ((match = pattern.exec(text)) !== null) {
      matches.push({ title: match[1], headerStart: match.index, start: pattern.lastIndex });
    }
    const subsection = matches.find(item => titlePattern.test(item.title));
    if (!subsection) return '';
    const nextSubsection = matches.find(item => item.start > subsection.start);
    const nextSection = text.slice(subsection.start).search(/^<@{10,}>/m);
    const nextSubsectionStart = nextSubsection?.headerStart ?? text.length;
    const nextSectionStart = nextSection < 0 ? text.length : subsection.start + nextSection;
    const end = Math.min(nextSubsectionStart, nextSectionStart);
    return text.slice(subsection.start, end).trim();
  }

  function parseTableSection(raw, isProcessTable = false) {
    const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(line =>
      line && !/^<@@|^[-=]{3,}$|^##\s*(?:Finished dumping job call stacks|Thread:)/i.test(line));
    const splitColumns = line => {
      const spaced = line.split(/\t+|\s{2,}/).map(value => value.trim()).filter(Boolean);
      return spaced.length > 1 ? spaced : line.split(/\s+/).filter(Boolean);
    };
    const headerIndex = lines.findIndex(line => {
      const fields = splitColumns(line);
      return fields.length > 1 && (isProcessTable
        ? /\bjob\b/i.test(line) && /\buser\b/i.test(line)
        : /\b(?:job|user|lock|object|type|status|owner|handle|resource|mode|wait)\b/i.test(line));
    });

    if (headerIndex < 0) {
      return {
        columns: ['Details'],
        rows: lines.slice(0, 5000).map(line => [line]),
        rawText: raw
      };
    }

    const columns = splitColumns(lines[headerIndex]);
    const rows = [];
    for (const line of lines.slice(headerIndex + 1)) {
      if (/^[-=|\s]+$/.test(line)) continue;
      const fields = splitColumns(line);
      if (fields.length < 2) continue;
      if (fields.length > columns.length) {
        fields.splice(columns.length - 1, fields.length - columns.length + 1,
          fields.slice(columns.length - 1).join(' '));
      }
      while (fields.length < columns.length) fields.push('');
      rows.push(fields.slice(0, columns.length));
      if (rows.length >= 5000) break;
    }
    return { columns, rows, rawText: raw };
  }

  function findFatalThread(text) {
    const lines = text.split(/\r?\n/);
    const fatalIndexes = [];
    for (let index = 0; index < lines.length; index++) {
      if (/\bfatal_error\b/i.test(lines[index])) fatalIndexes.push(index);
    }
    if (!fatalIndexes.length) return null;

    const closestLine = (indexes, target) =>
      indexes.reduce((closest, index) =>
        closest === null || Math.abs(index - target) < Math.abs(closest - target) ? index : closest, null);
    const jobIndexes = [];
    const threadIndexes = [];
    for (let index = 0; index < lines.length; index++) {
      if (/\bJOB\s*[:=]/i.test(lines[index]) || /\bJob:\s*\S+/i.test(lines[index])) jobIndexes.push(index);
      if (/^\s*##\s*Thread:/i.test(lines[index]) || /^\s*#{2,}\s*thread\b/i.test(lines[index])) {
        threadIndexes.push(index);
      }
    }

    const fatalIndex = fatalIndexes[0];
    const jobIndex = closestLine(jobIndexes, fatalIndex);
    const jobLine = jobIndex === null ? '' : lines[jobIndex];
    const jobValue = jobLine.match(/\bJOB\s*[:=]\s*([^\r\n,;]+)/i)?.[1]?.trim() ||
      jobLine.match(/\bJob:\s*(\S+)/i)?.[1] || '';
    const jobIdMatch = jobValue.match(/\b(\d{1,6})\/([^/\s]+)\/([^\s,;]+)/);
    const threadIndex = closestLine(threadIndexes, fatalIndex);
    const threadLine = threadIndex === null ? '' : lines[threadIndex];
    const threadMatch = threadLine.match(
      /^\s*##\s*Thread:\s*([0-9a-fA-F]+)\s*\((.*?)\)\s*PID:\s*(\d+)\s*Job:\s*([^\s]+)/
    );
    const threadId = threadMatch?.[1] ||
      lines.slice(Math.max(0, fatalIndex - 100), Math.min(lines.length, fatalIndex + 101))
        .join('\n').match(/\b(?:TID|thread(?:\s+number)?)\s*[:=]?\s*(0x[0-9a-f]+|\d+)\b/i)?.[1] || '';
    const pidMatch = threadMatch?.[3] ||
      lines.slice(Math.max(0, fatalIndex - 100), Math.min(lines.length, fatalIndex + 101))
        .join('\n').match(/\bPID\s*[:=]?\s*(\d+)\b/i)?.[1] || '';

    let stackText = '';
    let headerLine = threadLine.trim();
    if (threadIndex !== null) {
      const endIndex = lines.findIndex((line, index) =>
        index > threadIndex &&
        (/^\s*##\s*Thread:/i.test(line) ||
          /^## Finished dumping job call stacks\./i.test(line) ||
          /^<@@/.test(line) ||
          /^<@{10,}>/.test(line))
      );
      stackText = lines.slice(threadIndex, endIndex < 0 ? lines.length : endIndex).join('\n').trim();
    } else {
      headerLine = lines[fatalIndex].trim();
      stackText = lines.slice(Math.max(0, fatalIndex - 20), Math.min(lines.length, fatalIndex + 101))
        .join('\n').trim();
    }

    const fatalErrorLine = lines[fatalIndex].trim();
    return {
      threadInfo: {
        proc: jobIdMatch?.[3] || threadMatch?.[4] || jobValue,
        pid: pidMatch || jobIdMatch?.[1] || '',
        tid: threadId
      },
      headerLine,
      stackText,
      fatalErrorLine,
      job: jobValue,
      jobId: jobIdMatch ? jobIdMatch[0] : jobValue
    };
  }

  analyzers.ibmi = {
    key: 'ibmi',
    label: 'IBM i NSD Analyzer',
    parse(text, metadata, conditionType) {
      const data = global.NsdSharedNsdParser(text, metadata);
      const fatalThread = findFatalThread(text);
      const processTable = findSubsection(
        findTopLevelSection(text, 'OS Process Table'),
        /^OS Process Table\s*->\s*Processes$/i
      );
      const jobLocksSection = findSubsection(
        text,
        /(?:^|->)\s*Job\s*Locks?\b/i
      ) || findTopLevelSection(text, 'Job Locks');
      return {
        ...data,
        ibmiProcesses: parseTableSection(processTable, true),
        jobLocks: parseTableSection(jobLocksSection),
        crash: {
          ...(data.crash || {}),
          detected: Boolean(fatalThread || data.crash?.detected),
          process: fatalThread?.threadInfo.proc || data.crash?.process || '',
          pid: fatalThread?.threadInfo.pid || data.crash?.pid || '',
          tid: fatalThread?.threadInfo.tid || data.crash?.tid || '',
          fatalErrorLine: fatalThread?.fatalErrorLine || '',
          job: fatalThread?.job || '',
          jobId: fatalThread?.jobId || ''
        },
        fatalThread,
        analyzerKey: 'ibmi',
        isPlatformNsd: true,
        conditionType,
        threadDialect: 'IBM i'
      };
    },
    findFatalThread
  };
})(window);
