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

const extractEvidence = window.extractAbtermEvidence;
const formatRecommendation = window.formatAbtermRecommendation;

test('reports the exact MM/OS process identity and Process Monitor stack', () => {
  const terminationLine = 'Error Message = PANIC: Process C:\\Lotus\\Domino\\nHTTP.EXE (4321/0x10E1) has terminated abnormally';
  const report = extractEvidence({
    metadata: { platform: 'Windows Server 2022', dominoVersion: '14.0.0' },
    conditionType: 'ABTERM',
    faultProcess: 'nHTTP.EXE',
    processPid: '4321',
    mmOsData: { rawSection: terminationLine },
    stackFramesDump: [
      'nserverl.ProcessMonitorTask+0x100',
      'nserverl.CheckTheProcesses+0x20',
      'nnotes.Panic+0x44',
      'nnotes.OSFaultCleanupExt+0x18'
    ].join('\n'),
    clientServerData: {
      lastLog: 'HTTP task active',
      notesIni: { rawText: 'ServerTasks=HTTP,Router' }
    }
  }, terminationLine);

  assert.equal(report.relevant, true);
  assert.equal(report.affected.process, 'nHTTP.EXE');
  assert.equal(report.affected.pid, '4321');
  assert.equal(report.affected.hexPid, '0x10E1');
  assert.equal(report.affected.coreDominoTask, true);
  assert.equal(report.classification, 'Child process terminated abruptly; cause not determined from captured evidence');
  assert.equal(report.processMonitorLines.length, 4);

  const recommendation = formatRecommendation(report);
  assert.match(recommendation, /main server thread itself crashed/);
  assert.match(recommendation, /Error Message = PANIC: Process C:\\Lotus\\Domino\\nHTTP\.EXE \(4321\/0x10E1\)/);
  assert.match(recommendation, /ProcessMonitorTask/);
  assert.match(recommendation, /HTTPEnableThreadDebug=1/);
  assert.match(recommendation, /DEBUGSIGCHILD=1/);
  assert.match(recommendation, /console\.log/);
  assert.match(recommendation, /semdebug\.txt/);
  assert.match(recommendation, /KB0037865/);
});

test('classifies a non-core child executable as a third-party task without assuming a vendor defect', () => {
  const line = 'PANIC: Process C:\\Vendor\\nSMDreal.EXE (512/0x200) has terminated abnormally';
  const report = extractEvidence({
    metadata: { platform: 'Windows', dominoVersion: '12.0.2 FP3' },
    conditionType: 'ABTERM',
    mmOsData: { rawSection: line },
    clientServerData: {
      lastLog: '',
      notesIni: { rawText: 'EXTMGR_ADDINS=SMDext\nServerTasks=HTTP,nSMDreal' }
    }
  }, line);

  assert.equal(report.classification, 'Third-party add-in or standalone child task termination');
  assert.equal(report.affected.process, 'nSMDreal.EXE');
  const recommendation = formatRecommendation(report);
  assert.match(recommendation, /temporarily disable\/unhook only that component/);
  assert.match(recommendation, /EXTMGR_ADDINS=SMDext/);
  assert.match(recommendation, /ServerTasks=HTTP,nSMDreal/);
});

test('prioritizes runtime exception evidence and reports corruption clues', () => {
  const report = extractEvidence({
    conditionType: 'ABTERM',
    faultProcess: 'nHTTP.EXE',
    mmOsData: { rawSection: 'PANIC: Process nHTTP.EXE (12/0xC) has terminated abnormally' },
    clientServerData: {
      lastLog: 'nHTTP.EXE encountered a C++ runtime exception before termination',
      notesIni: { rawText: '' }
    }
  }, 'Fatal stack showed possible stack overwrite');

  assert.equal(report.classification, 'Unhandled runtime exception or silent abort');
  assert.equal(report.consoleEvidence.length, 1);
  assert.equal(report.corruptionLines.length, 1);
  assert.match(formatRecommendation(report), /runtime-exception or crash-dialog indicator/);
  assert.match(formatRecommendation(report), /Possible corruption indicator/);
});

test('does not produce an Abterm recommendation for unrelated diagnostic data', () => {
  const report = extractEvidence({
    conditionType: 'HANG',
    faultProcess: 'nserver',
    mmOsData: { rawSection: '' },
    stackFramesDump: 'nserverl.RouterTask+0x10',
    clientServerData: { lastLog: 'Router task started', notesIni: { rawText: '' } }
  }, 'Normal server activity');

  assert.equal(report.relevant, false);
  assert.equal(formatRecommendation(report), '');
});
