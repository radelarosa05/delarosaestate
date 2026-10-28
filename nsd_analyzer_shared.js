(function (global) {
  function parseStructuredPlatformNsd(text, metadata) {
      const sectionHeader = /^<@{70,82}>\r?\nSection:\s*([^\r\n]+?)(?:\s*\((.*?)\))?\r?\n<@{70,82}>/gm;
      const sections = [];
      let sectionMatch;
      while ((sectionMatch = sectionHeader.exec(text)) !== null) {
        sections.push({
          name: sectionMatch[1].trim(),
          detail: sectionMatch[2] || '',
          start: sectionHeader.lastIndex,
          end: text.length,
          headerStart: sectionMatch.index
        });
      }
      sections.forEach((section, index) => {
        if (sections[index + 1]) section.end = sections[index + 1].headerStart;
      });
      const retainedSections = sections.filter(section =>
        /^(?:Notes Process Summary|Notes Process Info|OS Process Table|Notes Memory Analyzer|Disk Information|User Information|System Information)$/i.test(section.name));

      const sectionText = name => {
        const found = sections.find(section => section.name.toLowerCase() === name.toLowerCase());
        return found ? text.slice(found.start, found.end) : '';
      };
      const processSummary = sectionText('Notes Process Summary');
      const processInfo = sectionText('Notes Process Info');
      const memoryAnalyzer = sectionText('Notes Memory Analyzer');
      const sectionEvidence = retainedSections.length > 0;
      const isUnixLinux = /\b(?:Linux|UNIX|Solaris|SunOS|AIX)\b/i.test(metadata.platform) ||
        sectionEvidence;

      const firstSectionStart = sections.length ? sections[0].headerStart : text.length;
      const headerText = text.slice(0, firstSectionStart);
      const headerValue = (...labels) => {
        for (const label of labels) {
          const match = headerText.match(new RegExp(`(?:^|\\r?\\n)\\s*${label}\\s*[:=]\\s*([^\\r\\n]*)`, 'i'));
          if (match && match[1].trim()) return match[1].trim();
        }
        return '';
      };
      const header = {
        serverName: headerValue('Server\\s+Name'),
        notesVersion: headerValue('Notes\\s+Version', 'Version'),
        hostInfo: headerValue('Host\\s+Info'),
        date: headerValue('Date', 'Time'),
        debugger: headerValue('Debugger'),
        inputArguments: headerValue('Input\\s+arguments?') || metadata.inputArguments || '',
        dataDir: headerValue('Data\\s+Dir', 'Data\\s+Directory'),
        notesExecDir: headerValue('Notes\\s+Exec\\s+Dir', 'Notes\\s+Executable\\s+Dir'),
        crashPid: headerValue('crashpid') || metadata.crashPid ||
          headerValue('Input\\s+arguments?').match(/-crashpid(?:\s*=\s*|\s+)([0-9a-fx]+)/i)?.[1] || '',
        crashTid: headerValue('crashtid') || metadata.crashTid ||
          headerValue('Input\\s+arguments?').match(/-crasht(?:id|ip)(?:\s*=\s*|\s+)([0-9a-fx]+)/i)?.[1] || ''
      };

      const processTree = [];
      if (processSummary) {
        const treeStart = processSummary.search(/PROCESS\s+TREE/i);
        const treeText = treeStart >= 0 ? processSummary.slice(treeStart) : processSummary;
        const lines = treeText.match(/[^\r\n]+/g) || [];
        let columns = null;
        for (const line of lines) {
          const heading = line.trim();
          if (/\b(?:USER|USERNAME|UID)\b/i.test(heading) && /\bPID\b/i.test(heading) && /\bPPID\b/i.test(heading)) {
            columns = heading.toLowerCase().split(/\s+/);
            continue;
          }
          const trimmed = line.trim();
          if (!trimmed || /^(?:PROCESS\s+TREE|[-=]{3,})/i.test(trimmed)) continue;
          const fields = trimmed.split(/\s+/);
          if (columns) {
            const pidIndex = columns.indexOf('pid');
            const ppidIndex = columns.indexOf('ppid');
            const userIndex = ['user', 'username', 'uid'].map(name => columns.indexOf(name)).find(index => index >= 0);
            const statusIndex = ['stat', 'status', 's'].map(name => columns.indexOf(name)).find(index => index >= 0);
            const commandIndex = columns.findIndex(value => /^(?:command|cmd|args)$/i.test(value));
            if (pidIndex >= 0 && ppidIndex >= 0 && fields.length > Math.max(pidIndex, ppidIndex)) {
              const commandAt = commandIndex >= 0 ? commandIndex : Math.max(pidIndex, ppidIndex) + 1;
              if (processTree.length < 5000) processTree.push({
                username: fields[userIndex >= 0 ? userIndex : 0] || '',
                status: statusIndex === undefined ? '' : fields[statusIndex] || '',
                pid: fields[pidIndex],
                ppid: fields[ppidIndex],
                command: fields.slice(commandAt).join(' ')
              });
              continue;
            }
          }
          const generic = trimmed.match(/^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(.+)$/);
          if (generic && processTree.length < 5000) {
            processTree.push({
              username: generic[1],
              status: generic[2],
              pid: generic[3],
              ppid: generic[4],
              command: generic[5]
            });
          }
        }
      }

      const subsectionPattern = /^<@@\s*Notes Process Info\s*->\s*(.+?)\s*@@>$/gm;
      const processSubsections = [];
      let subsectionMatch;
      while ((subsectionMatch = subsectionPattern.exec(processInfo)) !== null) {
        processSubsections.push({
          title: subsectionMatch[1].trim(),
          start: subsectionPattern.lastIndex,
          end: processInfo.length,
          headerStart: subsectionMatch.index
        });
      }
      processSubsections.forEach((subsection, index) => {
        if (processSubsections[index + 1]) subsection.end = processSubsections[index + 1].headerStart;
      });
      const processInfoItems = processSubsections.map(subsection => ({
        title: subsection.title,
        process: subsection.title.match(/Process:\s*(.+?)\s*->/i)?.[1]?.trim() ||
          subsection.title.match(/Call\s+Stacks\s+for\s+process\s+(.+)/i)?.[1]?.trim() || '',
        pid: subsection.title.match(/for\s+pid\s+(\d+)/i)?.[1] || '',
        content: processInfo.slice(subsection.start, subsection.end).trim()
      }));
      for (const item of processInfoItems) {
        item.memoryMappings = [];
        item.ipcSegments = [];
        item.statusFields = [];
        for (const line of item.content.split(/\r?\n/)) {
          const mapping = line.match(/^\s*([0-9a-f]+-[0-9a-f]+)\s+([rwxps-]{4})\s+([0-9a-f]+)\s+(\S+)\s+(\d+)\s*(.*)$/i);
          if (mapping && item.memoryMappings.length < 500) {
            item.memoryMappings.push({
              range: mapping[1],
              permissions: mapping[2],
              offset: mapping[3],
              device: mapping[4],
              inode: mapping[5],
              path: mapping[6]
            });
            if (/SYSV|shared\s+memory|shm/i.test(mapping[6]) && item.ipcSegments.length < 500) {
              item.ipcSegments.push({ range: mapping[1], identifier: mapping[6] });
            }
          }
          if (/\b(?:IPC\s+segment|shmid|shared\s+memory|SYSV|shmget)\b/i.test(line) &&
              item.ipcSegments.length < 500 &&
              !item.ipcSegments.some(segment => segment.identifier === line.trim())) {
            item.ipcSegments.push({ range: '', identifier: line.trim() });
          }
          const status = line.match(/^\s*(VmSize|VmRSS|Threads|Sig[A-Za-z]+|ShdPnd|SigPnd|SigBlk|SigIgn|SigCgt)\s*:\s*(.+)$/i);
          if (status && item.statusFields.length < 100) item.statusFields.push({ name: status[1], value: status[2].trim() });
        }
      }

      const threadPatterns = [
        /^Thread\s+(\d+)\s+\(Thread\s+(0x[0-9a-fA-F]+)\s+\(LWP\s+(\d+)\)\):/gm,
        /^#{6}\s*thread\s+(\d+\/\d+)\s*::\s*([^,]+),\s*pid=(\d+),\s*lwp=(\d+),\s*tid=(\d+)\s*#{6}/gm,
        /^##\s*thread\s+([^:]+)::\s*(\w+)\s+pid=(\d+),\s*k-id=([^,]+),\s*pthr-id=(\d+)/gm,
        /^######\s*thread\s+(\d+\/\d+)\s*::\s*([^,]+),\s*pid=(\d+),\s*tid=(\d+)/gm
      ];
      const threads = [];
      for (const item of processInfoItems) {
        const markers = [];
        for (let patternIndex = 0; patternIndex < threadPatterns.length; patternIndex++) {
          threadPatterns[patternIndex].lastIndex = 0;
          let threadMatch;
          while ((threadMatch = threadPatterns[patternIndex].exec(item.content)) !== null) {
            markers.push({ index: threadMatch.index, match: threadMatch, patternIndex });
          }
        }
        markers.sort((a, b) => a.index - b.index);
        for (let index = 0; index < markers.length; index++) {
          const marker = markers[index];
          const end = markers[index + 1] ? markers[index + 1].index : item.content.length;
          const lines = item.content.slice(marker.index, end).split(/\r?\n/);
          const frames = [];
          const registers = {};
          for (const line of lines) {
            const frameMatch = line.match(/^\s*(?:#(\d+)|\[(\d+)\])\s*(.*)$/);
            if (frameMatch) {
              frames.push({
                index: Number(frameMatch[1] || frameMatch[2]),
                function: frameMatch[3].trim(),
                line: line.trim()
              });
            }
            if (/@REGS\b/i.test(line) || /\b(?:eax|ebx|ecx|edx|esi|edi|esp|ebp|eip|rax|rbx|rcx|rdx|rsi|rdi|rsp|rbp|rip|r0|r1|r2|r3|r4|r5|r6|r7|pc|sp|lr)\s*[:=]\s*(?:0x[\da-f]+|\S+)/i.test(line)) {
              for (const regMatch of line.matchAll(/\b([a-z][a-z0-9]{0,5})\s*[:=]\s*(0x[\da-f]+|[-+]?\d+)\b/gi)) {
                registers[regMatch[1].toLowerCase()] = regMatch[2];
              }
            }
          }
          const match = marker.match;
          const patternIndex = marker.patternIndex;
          const thread = {
            subsection: item.title,
            header: match[0].trim(),
            threadId: patternIndex === 0 ? match[1] : match[1],
            process: patternIndex === 1 || patternIndex === 3 ? match[2].trim() : item.process,
            pid: patternIndex === 0 ? item.pid : match[3] || item.pid,
            lwp: patternIndex === 0 ? match[3] : patternIndex === 1 ? match[4] : '',
            tid: patternIndex === 0 ? match[3] : patternIndex === 1 ? match[5] : patternIndex === 2 ? match[5] : match[4],
            nativeThreadId: patternIndex === 0 ? match[2] : '',
            frames,
            registers
          };
          if (patternIndex === 2) {
            thread.process = match[2];
            thread.pid = match[3];
          }
          if (threads.length < 5000) threads.push(thread);
        }
      }

      const fdPaths = [];
      const fileDescriptorCounts = { nsf: 0, box: 0, dtf: 0 };
      let totalFileDescriptorPaths = 0;
      const descriptorLines = processInfoItems.filter(item => /File\s+Descriptors/i.test(item.title));
      for (const item of descriptorLines) {
        for (const pathMatch of item.content.matchAll(/(?:^|[\s=:>])((?:\/|\.{1,2}\/|~\/)[A-Za-z0-9._~+@%=-]+(?:\/[A-Za-z0-9._~+@%=-]+)*)/gm)) {
          const path = pathMatch[1];
          totalFileDescriptorPaths++;
          if (/\.nsf(?:$|[?#])/i.test(path)) fileDescriptorCounts.nsf++;
          if (/\.box(?:$|[?#])/i.test(path)) fileDescriptorCounts.box++;
          if (/\.dtf(?:$|[?#])/i.test(path)) fileDescriptorCounts.dtf++;
          if (fdPaths.length < 5000) fdPaths.push(path);
        }
      }
      const fileDescriptors = {
        paths: fdPaths,
        totalPaths: totalFileDescriptorPaths,
        pathsTruncated: totalFileDescriptorPaths > fdPaths.length,
        counts: fileDescriptorCounts
      };

      const diskInformation = sectionText('Disk Information');
      const diskUsage = [];
      if (diskInformation) {
        const diskLines = diskInformation.split(/\r?\n/);
        for (const line of diskLines) {
          const trimmed = line.trim();
          if (!trimmed || /^(?:Filesystem|Type)\s+/i.test(trimmed) || /^[-=]+$/.test(trimmed)) continue;
          const fields = trimmed.split(/\s+/);
          if (fields.length < 5 || !/^\d+(?:\.\d+)?[KMGTP]?$/i.test(fields[1]) ||
              !/^\d+(?:\.\d+)?[KMGTP]?$/i.test(fields[2]) ||
              !/^\d+(?:\.\d+)?[KMGTP]?$/i.test(fields[3])) continue;
          const usedPercentIndex = fields.findIndex((field, index) => index >= 4 && /^\d+%$/.test(field));
          if (usedPercentIndex < 0 || usedPercentIndex === fields.length - 1) continue;
          diskUsage.push({
            filesystem: fields[0],
            total: fields[1],
            used: fields[2],
            free: fields[3],
            usedPercent: fields[usedPercentIndex],
            mountPoint: fields.slice(usedPercentIndex + 1).join(' ')
          });
        }
      }

      const userInformation = sectionText('User Information');
      const userLines = userInformation.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const activeUsers = [];
      let readingActiveUsers = false;
      for (const line of userLines) {
        if (/^(?:who|w)\b/i.test(line)) {
          readingActiveUsers = true;
          continue;
        }
        if (/^(?:ulimit\b|id\b|uid=\d+|[-=]{3,})/i.test(line)) {
          readingActiveUsers = false;
          continue;
        }
        if (readingActiveUsers && !/^(?:NAME|USER)\s+/i.test(line)) activeUsers.push(line);
        else if (/^\S+\s+(?:pts\/|tty|console|:)\S*/i.test(line)) activeUsers.push(line);
      }
      const userEnvironment = {
        accounts: userLines.filter(line => /^(?:uid=\d+|[a-z_][\w.-]*:x?:\d+:|user(?:name)?\s*[:=])/i.test(line)).slice(0, 500),
        activeUsers: activeUsers.slice(0, 500),
        limits: userLines.filter(line => /\bulimit\b|\b(?:open files|max user processes|stack size|core file size|data seg size|virtual memory)\b/i.test(line)).slice(0, 500),
        raw: userInformation.slice(0, 100000)
      };

      const systemInformation = sectionText('System Information');
      const systemLines = systemInformation.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const systemInfo = {
        kernelDetails: systemLines.filter(line => /(?:^|[\s:])(?:Linux|AIX|SunOS|Solaris|UNIX)\b|^\s*uname\b|^\s*oslevel\b/i.test(line)).slice(0, 500),
        architecture: systemLines.find(line => /\b(?:x86_64|amd64|i[3-6]86|aarch64|ppc64(?:le)?|powerpc|sparc(?:64)?|sun4[umd])\b/i.test(line)) || '',
        networkInterfaces: systemLines.filter(line => /\b(?:netstat|ifconfig|ip\s+addr|inet\s|ether\s|flags=)\b/i.test(line)).slice(0, 1000),
        raw: systemInformation.slice(0, 100000)
      };

      const processTableText = sectionText('OS Process Table');
      const osProcesses = [];
      let processColumns = null;
      for (const line of processTableText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const fields = trimmed.split(/\s+/);
        const pidIndex = fields.findIndex(field => /^pid$/i.test(field));
        const ppidIndex = fields.findIndex(field => /^ppid$/i.test(field));
        if (pidIndex >= 0 && ppidIndex >= 0) {
          processColumns = fields.map(field => field.toLowerCase());
          continue;
        }
        if (!processColumns) continue;
        const pidColumn = processColumns.indexOf('pid');
        const ppidColumn = processColumns.indexOf('ppid');
        if (fields.length <= Math.max(pidColumn, ppidColumn)) continue;
        const userColumn = ['user', 'uid'].map(name => processColumns.indexOf(name)).find(index => index >= 0);
        const statusColumn = ['stat', 's'].map(name => processColumns.indexOf(name)).find(index => index >= 0);
        const commandColumn = ['cmd', 'command', 'args'].map(name => processColumns.indexOf(name)).find(index => index >= 0);
        if (osProcesses.length < 5000) osProcesses.push({
          username: userColumn === undefined ? '' : fields[userColumn] || '',
          status: statusColumn === undefined ? '' : fields[statusColumn] || '',
          pid: fields[pidColumn],
          ppid: fields[ppidColumn],
          command: commandColumn === undefined ? '' : fields.slice(commandColumn).join(' ')
        });
      }

      const extractMarkerContent = pattern => {
        const result = [];
        let match;
        while (result.length < 20 && (match = pattern.exec(text)) !== null) {
          result.push(match[1].slice(0, 30000).trim());
        }
        return result;
      };
      const pidNbf = extractMarkerContent(/^<@@\s*Environment\s*->\s*pid\.nbf\s*@@>([\s\S]*?)(?=<@@|<@{70,82}>|(?![\s\S]))/gm);
      const consoleLog = extractMarkerContent(/^<@@\s*(?:Last Console Log Messages|Console Log\s*->\s*Tail of console\.log)\s*@@>([\s\S]*?)(?=<@@|<@{70,82}>|(?![\s\S]))/gm);

      const memoryPattern = /^<@@\s*------\s*Notes Memory\s*->\s*(.+?)\s*------\s*@@>$/gm;
      const memorySubsections = [];
      let memoryMatch;
      while ((memoryMatch = memoryPattern.exec(memoryAnalyzer)) !== null) {
        memorySubsections.push({
          title: memoryMatch[1].trim(),
          start: memoryPattern.lastIndex,
          headerStart: memoryMatch.index
        });
      }
      const memorySections = memorySubsections.map((subsection, index) => ({
        title: subsection.title,
        content: memoryAnalyzer.slice(subsection.start, memorySubsections[index + 1] ?
          memorySubsections[index + 1].headerStart :
          memoryAnalyzer.length).trim()
      }));
      const poolSection = memorySections.find(section => /Pool\s+Memory\s+Analysis/i.test(section.title));
      const memoryWarnings = [];
      const poolRows = [];
      if (poolSection) {
        const warningPattern = /^\s*WARNING\b[^\r\n]*/gim;
        let warningMatch;
        while (memoryWarnings.length < 500 && (warningMatch = warningPattern.exec(poolSection.content)) !== null) {
          memoryWarnings.push(warningMatch[0].trim());
        }
        for (const line of poolSection.content.split(/\r?\n/)) {
          if (!line.includes('%') || /^\s*(?:WARNING|.*Cap\s*%)/i.test(line)) continue;
          const fields = line.trim().split(/\s+/);
          const members = fields.find(field => /^\d[\d,]*$/.test(field));
          const capacity = line.match(/\b(\d+(?:\.\d+)?)%/);
          if (!capacity) continue;
          poolRows.push({
            name: fields[0] || '',
            members: members ? Number(members.replace(/,/g, '')) : null,
            capacityPercent: Number(capacity[1]),
            line: line.trim()
          });
          if (poolRows.length >= 500) break;
        }
      }

      const handleTable = memorySections.find(section => /Handle\s+Table\s+Info/i.test(section.title));
      const handleMetrics = {};
      if (handleTable) {
        for (const line of handleTable.content.split(/\r?\n/)) {
          for (const metric of line.matchAll(/\b(Handles|MaxHandle|Chunks|Num\s+Handles|Num\s+MemHandles|FreeQueue)\b\s*[:=]\s*([\d,]+)/gi)) {
            handleMetrics[metric[1].replace(/\s+/g, '')] = Number(metric[2].replace(/,/g, ''));
          }
        }
      }
      const handleCapacity = handleMetrics.MaxHandle || 0;
      const handleUsage = handleMetrics.Handles || handleMetrics.NumHandles || 0;
      const handleUtilization = handleCapacity > 0 ? Math.min(100, handleUsage / handleCapacity * 100) : null;
      const memoryBlocks = [];
      for (const section of memorySections.filter(item => /(?:Top\s+10\s+)?Memory\s+Block\s+Usage/i.test(item.title))) {
        for (const line of section.content.split(/\r?\n/)) {
          const typeMatch = line.match(/\b(BLK_[A-Z0-9_]+)\b/i);
          if (!typeMatch) continue;
          const labeledBytes = line.match(/\b(?:total\s+)?(?:bytes|size)\s*[:=]\s*([\d,]+)/i);
          const labeledCount = line.match(/\b(?:allocations?|count)\s*[:=]\s*([\d,]+)/i);
          const numbers = [...line.matchAll(/\b\d[\d,]*\b/g)].map(match => Number(match[0].replace(/,/g, '')));
          memoryBlocks.push({
            type: typeMatch[1],
            totalBytes: labeledBytes ? Number(labeledBytes[1].replace(/,/g, '')) : numbers[0] || 0,
            allocations: labeledCount ? Number(labeledCount[1].replace(/,/g, '')) : numbers[1] || 0,
            line: line.trim()
          });
          if (memoryBlocks.length >= 500) break;
        }
        if (memoryBlocks.length >= 500) break;
      }
      const dpoolSection = memorySections.find(section => /DPOOL\s+Memory\s+Analysis/i.test(section.title));
      const dpoolMetrics = [];
      if (dpoolSection) {
        for (const line of dpoolSection.content.split(/\r?\n/)) {
          const metric = line.match(/^\s*([^:=]{2,80})\s*[:=]\s*(\S.*)$/);
          if (metric && /\b(?:segment|pool|mapped|allocation|memory|count|size)\b/i.test(metric[1])) {
            dpoolMetrics.push({ name: metric[1].trim(), value: metric[2].trim() });
          }
          if (dpoolMetrics.length >= 500) break;
        }
      }
      const staticObjects = [];
      for (const section of memorySections) {
        if (!/Static\s+Objects/i.test(section.title)) continue;
        for (const match of section.content.matchAll(/[^\r\n]+/g)) {
          const line = match[0].trim();
          if (!line) continue;
          staticObjects.push({
            section: section.title,
            kind: /\block\b/i.test(line) ? 'Lock' : /\btask\b/i.test(line) ? 'Task context' : 'Object',
            line
          });
          if (staticObjects.length >= 500) break;
        }
        if (staticObjects.length >= 500) break;
      }

      const crashLine = text.match(/INFO:\s*Detected\s+a\s+crash\s+in\s+(.+?)\s*\(LWP\s+([^)]+)\)/i);
      const collectLines = pattern => {
        const globalPattern = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
        const matches = [];
        let match;
        while (matches.length < 100 && (match = globalPattern.exec(text)) !== null) {
          matches.push(match[0].trim());
        }
        return matches;
      };
      const signalLines = collectLines(/[^\r\n]*\bSIG(?:SEGV|BUS|ABRT)\b[^\r\n]*/i);
      const panicLines = collectLines(/[^\r\n]*\b(?:fatal_error|OSFaultCleanupExt|Panic)\b[^\r\n]*/i);
      const faultingAssembly = [];
      const disassemblyIndex = text.search(/Disassembly\s+of\s+the\s+faulting\s+address/i);
      if (disassemblyIndex >= 0) {
        let lineStart = disassemblyIndex;
        while (lineStart < text.length && faultingAssembly.length < 40) {
          let lineEnd = text.indexOf('\n', lineStart);
          if (lineEnd < 0) lineEnd = text.length;
          const line = text.slice(lineStart, lineEnd).replace(/\r$/, '');
          if (!line.trim() && faultingAssembly.length) break;
          if (/^<@@|^<@{70,82}>/.test(line)) break;
          if (line.trim()) faultingAssembly.push(line);
          lineStart = lineEnd + 1;
        }
      }
      const crashProcess = crashLine ? crashLine[1].trim() : metadata.crashProcess || '';
      const crashPid = header.crashPid || metadata.crashPid ||
        header.inputArguments.match(/-crashpid(?:\s*=\s*|\s+)([0-9a-fx]+)/i)?.[1] || '';
      const crashTid = crashLine ? crashLine[2].trim() : header.crashTid || metadata.crashTid ||
        header.inputArguments.match(/-crasht(?:id|ip)(?:\s*=\s*|\s+)([0-9a-fx]+)/i)?.[1] || '';
      const crash = {
        detected: Boolean(crashLine || crashPid || crashTid || signalLines.length || panicLines.length || faultingAssembly.length),
        process: crashProcess,
        pid: crashPid,
        tid: crashTid,
        signals: signalLines,
        panicSymbols: panicLines,
        faultingAssembly
      };
      const deadlockPattern = /\b(?:WaitOnNativeSemaphore|OSWaitEvent|SemTimeout|pthread_cond_wait)\b/i;
      const deadlocks = [];
      for (const thread of threads) {
        const blockedFrames = thread.frames.filter(frame => deadlockPattern.test(frame.line));
        if (blockedFrames.length) {
          deadlocks.push({
            threadId: thread.tid || thread.lwp || thread.threadId,
            process: thread.process || thread.subsection,
            frames: blockedFrames
          });
        }
      }
      const knownBlockedLines = new Set(deadlocks.flatMap(deadlock => deadlock.frames.map(frame => frame.line)));
      for (const item of processInfoItems) {
        const blockedLines = item.content.split(/\r?\n/).filter(line =>
          deadlockPattern.test(line) && !knownBlockedLines.has(line.trim()));
        if (blockedLines.length) {
          deadlocks.push({
            threadId: '',
            process: item.title,
            frames: blockedLines.map(line => ({ line: line.trim() }))
          });
        }
      }

      return {
        isUnixLinux,
        header,
        sectionNames: retainedSections.map(section => section.name),
        processTree,
        osProcessTable: processTableText.slice(0, 100000),
        osProcesses,
        diskUsage,
        diskInformation: diskInformation.slice(0, 100000),
        userEnvironment,
        systemInfo,
        pidNbf,
        consoleLog,
        processInfo: processInfoItems.map(item => ({
          title: item.title,
          process: item.process,
          pid: item.pid,
          content: item.content.slice(0, 30000),
          memoryMappings: item.memoryMappings.slice(0, 500),
          ipcSegments: item.ipcSegments.slice(0, 500),
          statusFields: item.statusFields.slice(0, 100),
          truncated: item.content.length > 30000
        })),
        threads,
        fileDescriptors,
        memorySections: memorySections.map(section => ({
          title: section.title,
          content: section.content.slice(0, 30000),
          truncated: section.content.length > 30000
        })),
        memoryWarnings,
        poolRows,
        handleMetrics,
        handleUtilization,
        handleExhaustion: handleUtilization !== null && handleUtilization >= 90,
        memoryBlocks,
        dpoolMetrics,
        staticObjects,
        crash,
        deadlocks
      };
    }
  global.NsdSharedNsdParser = parseStructuredPlatformNsd;
})(window);
