self.window = self;

importScripts(
  'nsd_analyzer_shared.js',
  'nsd_analyzer_windows.js',
  'nsd_analyzer_linux.js',
  'nsd_analyzer_solaris.js',
  'nsd_analyzer_aix.js',
  'nsd_analyzer_ibmi.js',
  'nsd_analyzer.js'
);

self.onmessage = event => {
  const { id, action, text, sourceName, analyzerKey } = event.data;
  try {
    let result;
    if (action === 'preview') {
      result = self.prepareNsdPreviewForWorker(text, sourceName);
    } else if (action === 'parse') {
      result = self.parseNsdForWorker(text, sourceName, analyzerKey);
    } else {
      throw new Error(`Unknown NSD worker action: ${action}`);
    }
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: { message: error.message } });
  }
};
