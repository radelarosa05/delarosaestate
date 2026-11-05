'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const window = { addEventListener() {} };
const context = { window, document: {}, console };
[
  'nsd_analyzer_shared.js',
  'nsd_analyzer_windows.js',
  'nsd_analyzer_linux.js',
  'nsd_analyzer_solaris.js',
  'nsd_analyzer_aix.js',
  'nsd_analyzer_ibmi.js',
  'nsd_analyzer.js'
].forEach(file => {
  vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
});

const extractEvidence = window.extractThirdPartySoftwareEvidence;
const formatRecommendation = window.formatThirdPartySoftwareRecommendation;

test('reports direct abnormal-termination evidence and EXTMGR registration', () => {
  const report = extractEvidence({
    metadata: { platform: 'Windows', dominoVersion: '14.0.0', serverName: 'DOMINO01' },
    conditionType: 'CRASH',
    faultProcess: 'nserver.exe',
    processPid: '1234',
    threadId: '0x42',
    clientServerData: {
      notesIni: { rawText: '[Notes]\nEXTMGR_ADDINS=SMDext' },
      lastLog: ''
    },
    fatalThreadHeader: '### thread 1/5: [ SMDext: 1234: 0x42 ] FATAL THREAD (Panic)',
    stackFramesDump: 'SMDext.dll+0x100',
    mmOsData: {
      rawSection: 'PANIC: Process C:\\Program Files\\Vendor\\SMDext.exe has terminated abnormally'
    }
  });

  assert.equal(report.directEvidence, true);
  assert.deepEqual(JSON.parse(JSON.stringify(report.candidates)), ['SMDext']);
  assert.deepEqual(JSON.parse(JSON.stringify(report.extensionAddins)), ['SMDext']);
  assert.equal(report.evidence.some(item => item.source === 'notes.ini — EXTMGR_ADDINS'), true);
  assert.equal(report.evidence.some(item => item.source === 'NSD MM/OS' && item.direct), true);

  const recommendation = formatRecommendation(report);
  assert.match(recommendation, /directly associates/);
  assert.match(recommendation, /;EXTMGR_ADDINS=SMDext/);
  assert.match(recommendation, /KB0028295/);
  assert.match(recommendation, /KB0026338/);
  assert.match(recommendation, /nsd -monitor/);
});

test('does not attribute a crash to a registered add-in without fatal evidence', () => {
  const report = extractEvidence({
    metadata: { platform: 'Windows', dominoVersion: '14.0.0', serverName: 'DOMINO01' },
    conditionType: 'CRASH',
    faultProcess: 'nserver.exe',
    clientServerData: {
      notesIni: { rawText: 'EXTMGR_ADDINS=SMDext' },
      lastLog: ''
    },
    fatalThreadHeader: '### thread 1/5: [ nserver: 1234: 0x42 ] FATAL THREAD (Panic)',
    stackFramesDump: 'nserver.exe+0x100',
    mmOsData: { rawSection: 'PANIC: Process nserver.exe has terminated abnormally' }
  });

  assert.equal(report.directEvidence, false);
  assert.deepEqual(JSON.parse(JSON.stringify(report.extensionAddins)), ['SMDext']);
  assert.match(formatRecommendation(report), /does not establish that they triggered/);
});

test('reports when no third-party indicator is present without treating Domino core binaries as external', () => {
  const report = extractEvidence({
    metadata: { platform: 'Linux', dominoVersion: '14.0.0', serverName: 'DOMINO01' },
    conditionType: 'CRASH',
    faultProcess: 'nserver',
    clientServerData: { notesIni: { rawText: '' }, lastLog: '' },
    fatalThreadHeader: 'FATAL THREAD nserver',
    stackFramesDump: '/opt/domino/nserver+0x100',
    mmOsData: { rawSection: 'PANIC: Process nserver has terminated abnormally' }
  });

  assert.deepEqual(JSON.parse(JSON.stringify(report.candidates)), []);
  assert.equal(report.directEvidence, false);
  assert.match(formatRecommendation(report), /No third-party process or module was directly identified/);
});

test('preserves third-party semaphore evidence without overstating causation', () => {
  const report = extractEvidence({
    metadata: { platform: 'Windows', dominoVersion: '14.0.0' },
    conditionType: 'CRASH',
    faultProcess: 'nserver.exe',
    clientServerData: { notesIni: { rawText: '' }, lastLog: '' },
    fatalThreadHeader: 'FATAL THREAD nserver.exe',
    stackFramesDump: 'nserver.exe+0x100',
    mmOsData: { rawSection: '' }
  }, 'SEMDEBUG: avhdrv.dll held semaphore for 30 seconds; timeout detected');

  assert.equal(report.evidence.some(item =>
    item.source === 'NSD semaphore/SEMDEBUG evidence' && item.line.includes('avhdrv.dll')
  ), true);
  assert.equal(report.directEvidence, false);
  assert.match(formatRecommendation(report), /does not establish that they triggered/);
});

test('captures the last console message as a lead rather than direct causation', () => {
  const report = extractEvidence({
    metadata: { platform: 'Windows', dominoVersion: '14.0.0' },
    conditionType: 'CRASH',
    clientServerData: {
      notesIni: { rawText: '' },
      lastLog: '10:00:00 Starting Domino service\n10:00:01 SMDext hook initialized'
    },
    fatalThreadHeader: '',
    stackFramesDump: '',
    mmOsData: { rawSection: '' }
  });

  assert.equal(report.evidence.some(item =>
    item.kind === 'Last captured console message before the NSD' && item.line.includes('SMDext')
  ), true);
  assert.equal(report.directEvidence, false);
});
