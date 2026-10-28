(function (global) {
  const analyzers = global.NsdPlatformAnalyzers || (global.NsdPlatformAnalyzers = {});
  analyzers.windows = {
    key: 'windows',
    label: 'Windows NSD Analyzer',
    parse(text, metadata, conditionType) {
      return { analyzerKey: 'windows', conditionType, isPlatformNsd: false };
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
