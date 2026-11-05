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

const extractEvidence = window.extractAgentCrashEvidence;
const formatRecommendation = window.formatAgentCrashRecommendation;

const agentNsd = [
  '### thread 1/48: [ nAMgr: 0d08: 17ac ] FATAL THREAD (Panic)',
  '@[1] namgrdll.RunTask+0x100',
  '@[2] nnotes.CAssistant::Run+0x80',
  '@[3] nnotes.CRawActionLotusScript::Run+0x40',
  '@[4] nlsxbe.ANNote::Save+0x20',
  '@[5] nnotes.NSFNoteUpdate+0x10',
  '** VThread [ nAMgr: 0d08: 0021 ]',
  '.Mapped To: PThread [ nAMgr: 0d08: 17ac ]',
  '.. Database: D:\\Domino\\Data\\apps\\orders.nsf',
  '.... doc: NoteID=0x0000A100, class=0200 [Agent Name="Nightly Order Cleanup"]',
  '.... doc: NoteID=0x0000A200, class=0001',
  '<@@ ------ Notes Log -> Last Console Log Messages ------ @@>',
  "AMgr: Start executing agent 'Nightly Order Cleanup' in 'D:\\Domino\\Data\\apps\\orders.nsf'",
  'PANIC: Agent task terminated during note update',
  '<@@ ------ Notes.ini Configuration ------ @@>',
  'ServerTasks=Router,AMgr',
  '<@@ ------ Domino Version ------ @@>',
  'Domino Version = 14.0.0 FP1'
].join('\n');

test('correlates nAMgr fatal stack with matched database, agent, and document NoteIDs', () => {
  const report = extractEvidence({
    metadata: { platform: 'Windows Server 2022', dominoVersion: '14.0.0 FP1' },
    conditionType: 'CRASH',
    faultProcess: 'nAMgr',
    processPid: '0d08',
    threadId: '17ac',
    fatalThreadHeader: '### thread 1/48: [ nAMgr: 0d08: 17ac ] FATAL THREAD (Panic)',
    stackFramesDump: agentNsd.split('\n').slice(1, 6).join('\n'),
    clientServerData: {
      lastLog: agentNsd.split('Last Console Log Messages ------ @@>')[1].split('<@@')[0],
      notesIni: { rawText: 'ServerTasks=Router,AMgr' }
    }
  }, agentNsd);

  assert.equal(report.relevant, true);
  assert.equal(report.agentName, 'Nightly Order Cleanup');
  assert.equal(report.databaseName, 'D:\\Domino\\Data\\apps\\orders.nsf');
  assert.equal(report.agentNotes[0].noteId, '0x0000A100');
  assert.equal(report.documentNotes[0].noteId, '0x0000A200');
  assert.match(report.fatalAction, /document update/);
  const recommendation = formatRecommendation(report);
  assert.match(recommendation, /Target Database: D:\\Domino\\Data\\apps\\orders\.nsf/);
  assert.match(recommendation, /Target Agent Name: Nightly Order Cleanup \(NoteID: 0x0000A100, Class: 0200\)/);
  assert.match(recommendation, /Document Note \(if applicable\): NoteID: 0x0000A200, Class: 0001/);
  assert.match(recommendation, /NSFNoteUpdate/);
  assert.match(recommendation, /Debug_AMgr=\*/);
  assert.match(recommendation, /Log_AgentManager=1/);
  assert.match(recommendation, /h_debug_agents_am_debugger\.html/);
});

test('classifies lock and LSX stack paths and can resolve agent from Agent Manager console', () => {
  const report = extractEvidence({
    metadata: { platform: 'Linux', dominoVersion: '12.0.2' },
    conditionType: 'HANG',
    faultProcess: 'nAMgr',
    processPid: '44',
    threadId: '99',
    fatalThreadHeader: 'FATAL THREAD [ nAMgr: 44: 99 ]',
    stackFramesDump: 'nnotes.OSLockObject+0x100\nnnotes.LockHandleExt+0x20\nnlsxbe.ANNote::SetItemValue+0x8',
    clientServerData: {
      lastLog: "AMgr: Start executing agent 'Update Contacts' in '/data/names.nsf'",
      notesIni: { rawText: '' }
    },
    matchedVirtualThreadHeader: '** VThread [ nAMgr: 44: 0001 ]',
    matchedPThreadLine: '.Mapped To: PThread [ nAMgr: 44: 99 ]',
    virtualThreadsRaw: 'Database: /data/names.nsf\nNoteID=00000001, class=0200 [Agent Name="Update Contacts"]'
  }, '');

  assert.equal(report.relevant, true);
  assert.match(report.fatalAction, /locking/);
  assert.equal(report.databaseName, '/data/names.nsf');
  assert.equal(report.agentName, 'Update Contacts');
  assert.match(formatRecommendation(report), /LSX classes/);
});

test('does not infer an agent-caused incident without nAMgr and agent evidence', () => {
  const report = extractEvidence({
    metadata: { platform: 'Windows' },
    conditionType: 'CRASH',
    faultProcess: 'nserver',
    fatalThreadHeader: '### thread 1/5: [ nserver: 10: 1 ] FATAL THREAD (Panic)',
    stackFramesDump: 'nnotes.NSFNoteUpdate+0x10',
    clientServerData: { lastLog: 'AMgr: Start executing agent', notesIni: { rawText: '' } }
  }, 'Normal server panic');

  assert.equal(report.relevant, false);
  assert.equal(formatRecommendation(report), '');
});
