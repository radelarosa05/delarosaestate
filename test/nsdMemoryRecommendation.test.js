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

const extractEvidence = window.extractMemoryIssueEvidence;
const formatRecommendation = window.formatMemoryIssueRecommendation;

test('classifies memory exhaustion and reports qualifying stats, blocks, and process footprint', () => {
  const raw = [
    'Insufficient memory - shared pool is full',
    'Static-DPOOL : 12 2147483648 1900000000 247483648 0 0 88% 12%',
    'Type TotalSize Count Typename',
    '0x0120 125829120 12 BLK_FT_SEARCHTABLE',
    'nserver.exe Peak Working Set Size: 1.5 GB'
  ].join('\n');
  const report = extractEvidence({ top10Raw: raw, platformData: {} }, raw);

  assert.equal(report.category, 'A');
  assert.equal(report.poolNearLimit, true);
  assert.equal(report.memoryBlocks.some(block => block.type === 'BLK_FT_SEARCHTABLE'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(report.largeWorkingSets)), ['nserver.exe Peak Working Set Size: 1.5 GB']);
  const recommendation = formatRecommendation(report);
  assert.match(recommendation, /SIZE=2147483648/);
  assert.match(recommendation, /BLK_FT_SEARCHTABLE/);
  assert.match(recommendation, /1\.5 GB/);
  assert.doesNotMatch(recommendation, /HTTPUseNotesMemory=0/);
  assert.match(recommendation, /KB0024398/);
});

test('shows immediate mitigation only for HTTP hangs and crashes', () => {
  const report = extractEvidence({}, 'Out Of Private Memory');

  for (const conditionType of ['HANG', 'CRASH']) {
    const recommendation = formatRecommendation({
      ...report,
      conditionType,
      faultProcess: 'nHTTP.EXE'
    });
    assert.match(recommendation, /3\. IMMEDIATE WORKAROUNDS & MITIGATION/);
    assert.match(recommendation, /HTTPUseNotesMemory=0/);
  }

  for (const [conditionType, faultProcess] of [
    ['HANG', 'nserver'],
    ['CRASH', 'nserver'],
    ['ABTERM', 'nHTTP.EXE'],
    ['SHUTDOWNHANG', 'nHTTP.EXE']
  ]) {
    const recommendation = formatRecommendation({
      ...report,
      conditionType,
      faultProcess
    });
    assert.doesNotMatch(recommendation, /IMMEDIATE WORKAROUNDS & MITIGATION/);
    assert.doesNotMatch(recommendation, /HTTPUseNotesMemory=0/);
  }
});

test('excludes standard buffers and local blocks from high-allocation culprits', () => {
  const report = extractEvidence({
    top10Sections: [{
      rows: [
        { typename: 'BLK_UBMBUFFER', totalSize: '300000000', count: '2000' },
        { typename: '0x82cd (BLK_UBMBUFFER)', totalSize: '300000000', count: '2000' },
        { typename: 'BLK_LOCAL', totalSize: '300000000', count: '2000' },
        { typename: 'BLK_OPENED_NOTE', totalSize: '5000000', count: '1001' }
      ]
    }]
  }, 'Out Of Private Memory');

  assert.equal(report.category, 'A');
  assert.deepEqual(JSON.parse(JSON.stringify(report.memoryBlocks.map(block => block.type))), ['BLK_OPENED_NOTE']);
});

test('classifies corruption separately from exhaustion and includes exact evidence', () => {
  const raw = 'ERROR (19): Invalid DFREE size; HandleBadFreeChain';
  const report = extractEvidence({}, raw);
  assert.equal(report.category, 'C');
  assert.deepEqual(JSON.parse(JSON.stringify(report.corruptionSignals)), [raw]);
  assert.match(formatRecommendation(report), /Memory Overwrite \/ Corruption/);
  assert.match(formatRecommendation(report), /Debug_checkmarkers=1/);
});

test('only labels a leak when longitudinal growth evidence is present', () => {
  const raw = 'Top block BLK_EXECPOOL marked Incremental Only across memory dumps';
  const report = extractEvidence({}, raw);
  assert.equal(report.category, 'B');
  assert.match(formatRecommendation(report), /Memory Leak \(Progressive Degradation\)/);
  assert.match(formatRecommendation(report), /show memory dump/);
  assert.match(formatRecommendation(report), /DEBUG_DUMP_FULL_HANDLE_TABLE=1/);
});

test('does not create a memory recommendation without memory-failure evidence', () => {
  const report = extractEvidence({}, 'Normal server shutdown completed');
  assert.equal(report.relevant, false);
  assert.equal(formatRecommendation(report), '');
});
