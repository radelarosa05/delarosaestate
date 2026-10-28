'use strict';

const LIMITS = {
  inputCharacters: 50_000_000,
  sections: 2_000,
  framesPerThread: 2_000,
  threads: 5_000,
  processes: 5_000,
  warnings: 5_000,
  segments: 2_000
};

const TOP_SECTION_PATTERN =
  /^<@{10,}>\r?\nSection:\s*([^\r\n]+?)\r?\n<@{10,}>[ \t]*$/gm;
const SUBSECTION_PATTERN = /^<@@\s*(.*?)\s*@@>[ \t]*$/gm;
const THREAD_PATTERN =
  /^##\s*Thread:\s*([0-9a-fA-F]+)\s*\((.*?)\)\s*PID:\s*(\d+)\s*Job:\s*([^\s]+)/;
const FATAL_PATTERN =
  /Fatal Error signal=(0x[0-9a-fA-F]+)\s+JOB=([^\s]+)\s+PID\/TID=(\d+)\/(0x[0-9a-fA-F]+)/i;
const DBLOCK_PATTERN =
  /WARNING\s+\(\d+\):\s*handle for DBLOCK\s*\[\s*(\d+):\s*(\d+)\]\s*type=\((0x[0-9a-fA-F]+)\)\s*\(([^)]+)\)\s*was not found/i;

function execAll(pattern, text, context) {
  try {
    pattern.lastIndex = 0;
    return [...text.matchAll(pattern)];
  } catch (error) {
    throw new Error(`Unable to parse ${context}: ${error.message}`, { cause: error });
  }
}

function extractSections(text) {
  const matches = execAll(TOP_SECTION_PATTERN, text, 'top-level section delimiters');
  if (matches.length > LIMITS.sections) {
    throw new RangeError(`NSD contains more than ${LIMITS.sections} top-level sections`);
  }

  return matches.map((match, index) => {
    const bodyStart = match.index + match[0].length;
    const nextStart = matches[index + 1]?.index ?? text.length;
    return {
      name: match[1].replace(/\s*\(Time\s*[^)]*\)\s*$/i, '').trim(),
      headerStart: match.index,
      start: bodyStart,
      end: nextStart,
      text: text.slice(bodyStart, nextStart)
    };
  });
}

function findSection(sections, name) {
  return sections.find(section => section.name.toLowerCase() === name.toLowerCase())?.text ?? '';
}

function subsectionEntries(text) {
  const matches = execAll(SUBSECTION_PATTERN, text, 'subsection delimiters');
  return matches.map((match, index) => ({
    title: match[1].replace(/^\s*-+\s*|\s*-+\s*$/g, '').trim(),
    content: text.slice(
      match.index + match[0].length,
      matches[index + 1]?.index ?? text.length
    )
  }));
}

function findSubsection(text, title) {
  const expected = title.toLowerCase();
  return subsectionEntries(text).find(entry =>
    entry.title.split(/\s*->\s*/).pop().trim().toLowerCase() === expected)?.content.trim() || '';
}

function parseHeader(text) {
  const header = {};
  const aliases = new Map([
    ['server', 'server'],
    ['date', 'date'],
    ['system', 'system'],
    ['os', 'os'],
    ['release', 'release'],
    ['domino build', 'dominoBuild'],
    ['build', 'dominoBuild'],
    ['notes version', 'notesVersion'],
    ['hotfixes', 'hotfixes'],
    ['keyview version', 'keyviewVersion'],
    ['jvm path', 'jvmPath'],
    ['jvm version', 'jvmVersion']
  ]);
  for (const line of text.split(/\r?\n/)) {
    const pair = line.match(/^\s*([^:=]+?)\s*[:=]\s*(.*?)\s*$/);
    if (!pair) continue;
    const key = aliases.get(pair[1].trim().toLowerCase());
    if (key) header[key] = pair[2].trim();
  }
  return header;
}

function parseNotesIni(environmentText) {
  const entry = subsectionEntries(environmentText).find(item => /notes\.ini(?:\s|$)/i.test(item.title));
  const source = entry?.content || '';
  const values = {};
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^[;#]/.test(trimmed)) continue;
    const separator = trimmed.search(/[:=]/);
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (key) values[key] = value;
  }
  return values;
}

function parsePidNbf(environmentText) {
  const entry = subsectionEntries(environmentText).find(item => /pid\.nbf/i.test(item.title));
  if (!entry) return [];
  return entry.content.split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^(?:[-=]{3,}|pid\.nbf\b)/i.test(line))
    .slice(0, LIMITS.processes);
}

function parseCallStacks(processInfo) {
  const lines = processInfo.split(/\r?\n/);
  const threads = [];
  let current = null;
  let columnIndexes = null;
  const fieldAliases = [
    ['libName', /\blib(?:rary)?\s*name\b/i],
    ['pgmName', /\bpgm(?:ram)?\s*name\b/i],
    ['modName', /\bmod(?:ule)?\s*name\b/i],
    ['statement', /\bstatement\b/i],
    ['procedureName', /\bprocedure(?:\s+name)?\b/i]
  ];

  function addFrame(frame) {
    if (!current || current.frames.length >= LIMITS.framesPerThread) return;
    if (Object.values(frame).some(value => value !== '')) current.frames.push(frame);
  }

  for (const line of lines) {
    const threadMatch = line.match(THREAD_PATTERN);
    if (threadMatch) {
      if (threads.length >= LIMITS.threads) break;
      current = {
        threadId: threadMatch[1],
        name: threadMatch[2].trim(),
        pid: threadMatch[3],
        job: threadMatch[4],
        virtual: /virtual/i.test(threadMatch[2]),
        frames: []
      };
      threads.push(current);
      columnIndexes = null;
      continue;
    }
    if (/^## Finished dumping job call stacks\./.test(line)) break;
    if (!current) continue;
    if (/^[\s|=-]+$/.test(line)) continue;

    const fields = {};
    for (const [key, alias] of fieldAliases) {
      try {
        const label = new RegExp(`(?:^|\\s)${alias.source}\\s*[:=]\\s*([^\\t|]+?)(?=\\s{2,}|\\s*\\|\\s*|$)`, 'i');
        const match = line.match(label);
        if (match) fields[key] = match[1].trim();
      } catch (error) {
        throw new Error(`Unable to parse a call-stack frame: ${error.message}`, { cause: error });
      }
    }

    if (Object.keys(fields).length) {
      addFrame({
        libName: fields.libName || '',
        pgmName: fields.pgmName || '',
        modName: fields.modName || '',
        statement: fields.statement || '',
        procedureName: fields.procedureName || ''
      });
      continue;
    }

    const cells = line.trim().split(/\t+|\s{2,}/).map(cell => cell.trim()).filter(Boolean);
    if (cells.length < 2) continue;
    const normalized = cells.map(cell => cell.toLowerCase().replace(/[^a-z]/g, ''));
    if (fieldAliases.some(([, alias]) => alias.test(line))) {
      columnIndexes = {};
      for (const [key, alias] of fieldAliases) {
        const index = normalized.findIndex(cell => {
          const compactAlias = alias.source.replace(/\\b/g, '').replace(/\\s\*/g, '').replace(/[()?:]/g, '');
          return new RegExp(`^${compactAlias}$`, 'i').test(cell) ||
            (key === 'libName' && /^lib(?:rary)?name$/.test(cell)) ||
            (key === 'pgmName' && /^pgm(?:ram)?name$/.test(cell)) ||
            (key === 'modName' && /^mod(?:ule)?name$/.test(cell)) ||
            (key === 'procedureName' && /^procedurename$/.test(cell));
        });
        if (index >= 0) columnIndexes[key] = index;
      }
      continue;
    }
    if (columnIndexes) {
      const frame = {};
      for (const [key] of fieldAliases) frame[key] = cells[columnIndexes[key]] || '';
      addFrame(frame);
    }
  }
  return threads;
}

function parseProcesses(processTable) {
  const processes = [];
  let columns = null;
  for (const line of processTable.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields = trimmed.split(/\s+/);
    const normalized = fields.map(field => field.toLowerCase().replace(/[^a-z]/g, ''));
    const jobColumn = normalized.findIndex(field => /^(job|jobnumber|jobname)$/.test(field));
    const userColumn = normalized.findIndex(field => /^(user|username|jobuser)$/.test(field));
    if (jobColumn >= 0 && userColumn >= 0) {
      columns = {
        job: jobColumn,
        user: userColumn,
        jobNumber: normalized.findIndex((field, index) =>
          index !== jobColumn && /^(number|jobnumber|jobno)$/.test(field)),
        fields: normalized
      };
      continue;
    }
    if (!columns) {
      const ibmiJob = trimmed.match(/^(\S+)\s+(\S+)\s+(\d{4,6})\s+(\S+)(?:\s+(.*))?$/);
      if (ibmiJob) {
        processes.push({
          job: `${ibmiJob[1]}/${ibmiJob[2]}/${ibmiJob[3]}`,
          user: ibmiJob[2],
          name: ibmiJob[1],
          status: ibmiJob[4],
          cpu: '',
          rawLine: trimmed
        });
        if (processes.length >= LIMITS.processes) break;
      }
      continue;
    }

    const jobName = fields[columns.job] || '';
    const user = fields[columns.user] || '';
    const jobNumber = columns.jobNumber >= 0 ? fields[columns.jobNumber] || '' : '';
    const job = jobNumber && /^\d+$/.test(jobNumber)
      ? `${jobName}/${user}/${jobNumber}`
      : jobName;
    if (!job || !user || !/\d/.test(job)) continue;
    const valueFor = names => {
      const index = columns.fields.findIndex(field => names.includes(field));
      return index >= 0 ? fields[index] || '' : '';
    };
    const nameIndex = columns.fields.findIndex(field => ['jobname', 'name'].includes(field));
    const name = nameIndex === columns.job + 1 && columns.fields[columns.job] === 'job'
      ? jobName
      : fields[nameIndex] || jobName;
    const status = valueFor(['status', 'state']);
    const cpu = valueFor(['cpu', 'cpupercent', 'cpuusage']);
    processes.push({
      job,
      user,
      name,
      status,
      cpu,
      rawLine: trimmed
    });
    if (processes.length >= LIMITS.processes) break;
  }
  return processes;
}

function parseMemory(sections) {
  const memoryText = sections.map(section => section.text).join('\n');
  const warnings = [];
  const countsByType = {};
  for (const line of memoryText.split(/\r?\n/)) {
    if (!/WARNING\s+\(\d+\):\s*handle for DBLOCK/i.test(line)) continue;
    const match = line.match(DBLOCK_PATTERN);
    if (!match) continue;
    if (warnings.length < LIMITS.warnings) {
      const warning = {
        first: Number(match[1]),
        second: Number(match[2]),
        type: match[3],
        description: match[4].trim(),
        line: line.trim()
      };
      warnings.push(warning);
      countsByType[warning.type] = (countsByType[warning.type] || 0) + 1;
    } else {
      throw new RangeError(`NSD contains more than ${LIMITS.warnings} missing DBLOCK warnings`);
    }
  }

  const sharedMemorySegments = [];
  for (const section of sections) {
    if (!/shared memory segment/i.test(section.name)) continue;
    for (const line of section.text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || /^[-=]+$/.test(trimmed) || /^<@@/.test(trimmed)) continue;
      sharedMemorySegments.push(trimmed);
      if (sharedMemorySegments.length >= LIMITS.segments) break;
    }
  }
  return {
    sharedMemorySegments,
    sharedMemorySegmentCount: sharedMemorySegments.length,
    missingDBLOCKWarningCount: warnings.length,
    missingDBLOCKWarnings: warnings,
    missingDBLOCKCountsByType: countsByType
  };
}

function firstNumber(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1].replace(/,/g, ''));
  }
  return null;
}

function parseSystemInfo(sections) {
  const systemSection = findSection(sections, 'System Information');
  const diskInformation = findSubsection(systemSection, 'System Status Information') || systemSection;
  const valuesInformation = findSubsection(systemSection, 'System Values') || systemSection;
  const ptfGroupsText = findSubsection(systemSection, 'List of PTF groups on the system');
  const userInformation = findSubsection(systemSection, 'LOTUS_SERVERS Information') || systemSection;
  const valuesText = [valuesInformation, systemSection].join('\n');
  const systemValues = {};
  for (const line of valuesText.split(/\r?\n/)) {
    const pair = line.match(/^\s*(QABNORMSW|QSECURITY|QMAXJOB)\s*(?:[. ]{2,})?\s*[:=]?\s*(.*?)\s*$/i);
    if (pair) systemValues[pair[1].toUpperCase()] = pair[2];
  }
  const ptfGroups = ptfGroupsText.split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !/^[-=]{3,}$/.test(line));
  return {
    ptfGroups: [...new Set(ptfGroups)],
    systemAspUsagePercent: firstNumber(diskInformation, [
      /\b(?:system\s+)?ASP(?:\s+used)?\s*(?:usage)?\s*[:=]\s*(\d+(?:\.\d+)?)\s*%?/i,
      /\bASP\s+used\s+(\d+(?:\.\d+)?)\s*%/i
    ]),
    cpuPercent: firstNumber(diskInformation, [
      /\b(?:CPU|processor)\s*(?:utilization|usage|used)?\s*[:=]\s*(\d+(?:\.\d+)?)\s*%?/i,
      /\bCPU\s+(\d+(?:\.\d+)?)\s*%/i
    ]),
    criticalValues: systemValues,
    diskInformation,
    systemValues: valuesInformation,
    userInformation
  };
}

function findFatalErrorContext(text) {
  const lines = text.split(/\r?\n/);
  const fatalIndex = lines.findIndex(line => /\bfatal_error\b/i.test(line));
  if (fatalIndex < 0) return null;

  const nearbyStart = Math.max(0, fatalIndex - 100);
  const nearbyEnd = Math.min(lines.length, fatalIndex + 101);
  const nearbyText = lines.slice(nearbyStart, nearbyEnd).join('\n');
  let jobLineIndex = -1;
  for (let index = 0; index < lines.length; index++) {
    if (!/\bJOB\s*[:=]|\bJob:\s*\S+/i.test(lines[index])) continue;
    if (jobLineIndex < 0 || Math.abs(index - fatalIndex) < Math.abs(jobLineIndex - fatalIndex)) {
      jobLineIndex = index;
    }
  }
  const jobLine = jobLineIndex < 0 ? '' : lines[jobLineIndex];
  const job = jobLine.match(/\bJOB\s*[:=]\s*([^\r\n,;]+)/i)?.[1]?.trim() ||
    jobLine.match(/\bJob:\s*(\S+)/i)?.[1] || '';
  const jobParts = job.match(/\b(\d{1,6})\/([^/\s]+)\/([^\s,;]+)/);
  const threadLines = [];
  for (let index = 0; index < lines.length; index++) {
    if (/^\s*##\s*Thread:/i.test(lines[index])) threadLines.push(index);
  }
  const threadIndex = threadLines.reduce((closest, index) =>
    closest < 0 || Math.abs(index - fatalIndex) < Math.abs(closest - fatalIndex) ? index : closest, -1);
  const threadLine = threadIndex < 0 ? '' : lines[threadIndex];
  const threadMatch = threadLine.match(
    /^\s*##\s*Thread:\s*([0-9a-fA-F]+)\s*\((.*?)\)\s*PID:\s*(\d+)\s*Job:\s*([^\s]+)/
  );
  const threadId = threadMatch?.[1] ||
    nearbyText.match(/\b(?:TID|thread(?:\s+number)?)\s*[:=]?\s*(0x[0-9a-f]+|\d+)\b/i)?.[1] || '';
  const pid = threadMatch?.[3] || nearbyText.match(/\bPID\s*[:=]?\s*(\d+)\b/i)?.[1] || jobParts?.[1] || '';
  const endIndex = threadIndex < 0 ? -1 : lines.findIndex((line, index) =>
    index > threadIndex &&
    (/^\s*##\s*Thread:/i.test(line) ||
      /^## Finished dumping job call stacks\./i.test(line) ||
      /^<@@/.test(line) ||
      /^<@{10,}>/.test(line)));
  return {
    fatalErrorLine: lines[fatalIndex].trim(),
    job,
    jobId: jobParts?.[0] || job,
    pid,
    threadId,
    stackText: threadIndex < 0 ? nearbyText :
      lines.slice(threadIndex, endIndex < 0 ? lines.length : endIndex).join('\n').trim()
  };
}

function parseIbmiUsers(processText) {
  const users = new Map();
  let userColumn = -1;
  let headerColumnCount = 0;
  for (const line of processText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields = trimmed.split(/\s+/);
    const normalized = fields.map(field => field.toLowerCase().replace(/[^a-z]/g, ''));
    const foundUser = normalized.findIndex(field => /^(?:user|username|jobuser|userid)$/.test(field));
    const foundJob = normalized.findIndex(field => /^(?:job|jobname|jobnumber|jobid)$/.test(field));
    if (foundUser >= 0 && foundJob >= 0) {
      userColumn = foundUser;
      headerColumnCount = fields.length;
      continue;
    }

    const qualifiedJob = trimmed.match(/\b\d{1,6}\/([^/\s]+)\/[^\s,;]+/);
    const explicitUser = trimmed.match(/\b(?:JOB\s+)?USER(?:NAME)?\s*[:=]\s*([^\s,;]+)/i);
    const tableUser = userColumn >= 0 && fields.length >= headerColumnCount &&
      !/^[-=]+$/.test(trimmed) ? fields[userColumn] : '';
    const user = qualifiedJob?.[1] || explicitUser?.[1] || tableUser;
    if (user && !/^(?:user|username|jobuser|userid)$/i.test(user)) {
      const key = user.toLowerCase();
      if (!users.has(key)) users.set(key, user);
    }
  }
  return [...users.values()];
}

function makeRecommendations(crashInfo, memoryAnalysis) {
  const evidence = `${crashInfo.panic || ''}\n${crashInfo.fatalSignal || ''}\n${crashInfo.fatalErrorLine || ''}`.toLowerCase();
  const recommendations = [];
  if (/transaction.?log|log.?file|logging|translog/.test(evidence)) {
    recommendations.push({
      probableCause: 'Transaction logging or transaction-log I/O failure',
      confidence: 'medium',
      evidence: crashInfo.panic || crashInfo.fatalSignal,
      steps: [
        'Review Domino console and IBM i job logs for transaction-log device, space, and I/O errors at the crash time.',
        'Verify transaction logging configuration and available disk capacity before restarting affected workloads.'
      ]
    });
  }
  if (/heap|corrupt(?:ion|ed)?|damaged|overwrite|overrun/.test(evidence)) {
    recommendations.push({
      probableCause: 'Possible heap or memory corruption',
      confidence: 'medium',
      evidence: crashInfo.panic || crashInfo.fatalSignal,
      steps: [
        'Preserve the complete NSD and matching job log; compare the failing stack and Domino build with current vendor fixes.',
        'Look for earlier memory corruption symptoms rather than treating the final crash frame as the confirmed source.'
      ]
    });
  }
  if (/out of memory|no memory|memory exhausted|allocation fail|cannot allocate/.test(evidence) ||
      (typeof crashInfo.panic === 'string' && /memory/i.test(crashInfo.panic) && memoryAnalysis.missingDBLOCKWarningCount > 0)) {
    recommendations.push({
      probableCause: 'Possible memory exhaustion or allocation failure',
      confidence: 'medium',
      evidence: crashInfo.panic || 'Memory-related panic and DBLOCK warnings',
      steps: [
        'Correlate ASP usage, active job memory, and memory warnings with the incident time.',
        'Check for sustained resource growth and verify current IBM i and Domino maintenance before changing memory limits.'
      ]
    });
  }
  if (!recommendations.length && memoryAnalysis.missingDBLOCKWarningCount > 0) {
    recommendations.push({
      probableCause: 'Unresolved DBLOCK handle warnings; possible resource lifecycle or memory-management issue',
      confidence: 'low',
      evidence: `${memoryAnalysis.missingDBLOCKWarningCount} missing DBLOCK warning(s)`,
      steps: [
        'Correlate warning timestamps and DBLOCK types with the affected job and call stack.',
        'Preserve the NSD and job log, then compare the Domino build and IBM i PTF level with supported maintenance.'
      ]
    });
  }
  if (!recommendations.length && crashInfo.panic) {
    recommendations.push({
      probableCause: 'Panic detected; root cause is not identifiable from the panic text alone',
      confidence: 'low',
      evidence: crashInfo.panic,
      steps: [
        'Review the complete crashing thread stack and surrounding Domino and IBM i job-log messages.',
        'Compare the crash signature against the exact Domino release, hotfix level, and applicable IBM i PTF groups.'
      ]
    });
  }
  if (!recommendations.length) {
    recommendations.push({
      probableCause: 'Insufficient crash evidence in the parsed NSD',
      confidence: 'low',
      evidence: '',
      steps: ['Confirm the NSD contains the crash header, panic text, and Notes Process Info call-stack section.']
    });
  }
  return recommendations;
}

function parseNsd(rawText) {
  if (typeof rawText !== 'string') throw new TypeError('NSD input must be a string');
  if (rawText.length > LIMITS.inputCharacters) {
    throw new RangeError(`NSD input exceeds the ${LIMITS.inputCharacters}-character limit`);
  }

  const sections = extractSections(rawText);
  const headerEnd = sections[0]?.headerStart ?? rawText.length;
  const header = parseHeader(rawText.slice(0, headerEnd));
  const processInfo = findSection(sections, 'Notes Process Info');
  const environment = findSection(sections, 'Environment');
  const processTable = findSection(sections, 'OS Process Table');
  const currentProcess = findSubsection(processTable, 'Current process') ||
    findSubsection(processTable, 'Processes');
  const joblog = findSubsection(environment, 'Job log of current job');
  const fatalErrorContext = findFatalErrorContext(rawText);
  const fatalMatch = rawText.match(FATAL_PATTERN);
  const panicMatch = rawText.match(/PANIC:\s*([^\r\n]*)/i);
  const crashInfo = {
    job: fatalMatch?.[2] || fatalErrorContext?.job || '',
    jobId: fatalErrorContext?.jobId || '',
    threadId: fatalMatch?.[4] || fatalErrorContext?.threadId || '',
    pid: fatalMatch?.[3] || fatalErrorContext?.pid || '',
    fatalSignal: fatalMatch?.[1] || '',
    panic: panicMatch?.[1]?.trim() || '',
    fatalErrorLine: fatalErrorContext?.fatalErrorLine || ''
  };
  const memoryAnalysis = parseMemory(sections);
  const systemInfo = parseSystemInfo(sections);
  const result = {
    header,
    crashInfo,
    callStacks: parseCallStacks(processInfo),
    fatalThreadStack: fatalErrorContext?.stackText || '',
    notesIni: parseNotesIni(environment),
    pidNbf: parsePidNbf(environment),
    currentProcess,
    joblog,
    lastLogEntries: findSection(sections, 'Domino Console Entries').trim(),
    activeUsers: parseIbmiUsers(currentProcess),
    processes: parseProcesses(currentProcess),
    memoryAnalysis,
    systemInfo
  };
  result.recommendations = makeRecommendations(crashInfo, memoryAnalysis);
  return result;
}

module.exports = parseNsd;
module.exports.parseNsd = parseNsd;
