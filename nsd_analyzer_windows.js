(function (global) {
  const analyzers = global.NsdPlatformAnalyzers || (global.NsdPlatformAnalyzers = {});
  analyzers.windows = {
    key: 'windows',
    label: 'Windows NSD Analyzer',
    parse(text, metadata, conditionType) {
      return { analyzerKey: 'windows', conditionType, isPlatformNsd: false };
    },
    extractVirtualThreadDatabaseFindings(virtualThreadData, dataDirectory = '') {
      if (!virtualThreadData || !Array.isArray(virtualThreadData.items)) return [];

      const databaseExtension = /\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/i;
      const findingsByDatabase = new Map();
      const possibleAgents = new Map();
      let currentFindings = [];

      const normalizeDatabase = rawPath => {
        let database = rawPath.trim().replace(/^[("' ]+|[)"',; ]+$/g, '');
        if (!databaseExtension.test(database)) return '';
        if (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(database) && dataDirectory) {
          const separator = dataDirectory.includes('/') ? '/' : '\\';
          database = `${dataDirectory.replace(/[\\/]+$/, '')}${separator}${database.replace(/^[\\/]+/, '')}`;
        }
        return database.replace(/\//g, '\\');
      };

      const pathsInLine = line => {
        const pathPattern = /(?:[a-z]:[\\/]|\\\\[^\\/\s]+\\)?[a-z0-9_. -]+(?:[\\/][a-z0-9_. -]+)*\.(?:nsf|box|ntf|nsg|nsh|nnd|ncf)\b/gi;
        const paths = [];
        for (const match of line.matchAll(pathPattern)) {
          const database = normalizeDatabase(match[0]);
          const key = database.toLowerCase().replace(/\\+/g, '\\');
          if (database && !paths.some(path => path.key === key)) paths.push({ database, key });
        }
        return paths;
      };

      const addUnique = (map, value) => {
        const cleanValue = String(value || '').trim().replace(/^[("' ]+|[)"',; ]+$/g, '');
        if (cleanValue && !map.has(cleanValue.toLowerCase())) map.set(cleanValue.toLowerCase(), cleanValue);
      };

      const header = String(virtualThreadData.matchedHeader || '');
      const headerProcess = header.match(/(?:Virtual\s+Thread|VThread|Vthread)\s*\[\s*([^\]:]+)/i)?.[1]?.trim();
      const virtualProcess = String(virtualThreadData.vProc || headerProcess || '').trim();
      if (/\b(?:n?amgr|agent\s*manager)\b/i.test(virtualProcess)) {
        addUnique(possibleAgents, /agent\s*manager/i.test(virtualProcess) ? virtualProcess : `Agent Manager (${virtualProcess})`);
      }

      for (const item of virtualThreadData.items) {
        const line = String(item?.raw || '');
        const paths = pathsInLine(line);
        if (paths.length) {
          currentFindings = paths.map(({ database, key }) => {
            if (!findingsByDatabase.has(key)) {
              findingsByDatabase.set(key, { database, noteIds: new Map() });
            }
            return findingsByDatabase.get(key);
          });
        }

        const agentPattern = /\b(?:Agent(?:\s+(?:Name|Task|Process))?|AgentName)\s*[:=]\s*["']?([^,"';\r\n]+?)["']?(?=\s*(?:[,;]|$))/gi;
        for (const match of line.matchAll(agentPattern)) {
          addUnique(possibleAgents, match[1]);
        }

        const noteIds = line.matchAll(/\bNote\s*ID\s*[:=]\s*(0x[0-9a-f]+|[0-9a-f]+)\b/gi);
        for (const match of noteIds) {
          currentFindings.forEach(finding => addUnique(finding.noteIds, match[1]));
        }
      }

      const agents = Array.from(possibleAgents.values());
      return Array.from(findingsByDatabase.values(), finding => ({
        database: finding.database,
        noteIds: Array.from(finding.noteIds.values()),
        possibleAgents: agents
      }));
    },
    normalizeShutdownHangArguments(argumentsText) {
      let pid = null;
      let tid = null;
      const normalizedArguments = String(argumentsText || '').replace(
        /(-crashpid|-crashtid|-crashtip)(\s+)(0x[0-9a-f]+|[0-9a-f]+)\b/gi,
        (argument, flag, spacing, value) => {
          const digits = value.replace(/^0x/i, '');
          const isHex = /^0x/i.test(value) || /[a-f]/i.test(digits);
          const numericValue = BigInt(isHex ? `0x${digits}` : digits);
          const normalizedValue = `0x${numericValue.toString(16)}`;
          if (/^-crashpid$/i.test(flag)) pid = normalizedValue;
          else tid = normalizedValue;
          return `${flag}${spacing}${normalizedValue}`;
        }
      );
      return { arguments: normalizedArguments, pid, tid };
    }
  };
  analyzers.generic = {
    key: 'generic',
    label: 'Generic NSD Analyzer',
    parse(text, metadata, conditionType) {
      return { analyzerKey: 'generic', conditionType, isPlatformNsd: false };
    }
  };
})(window);
