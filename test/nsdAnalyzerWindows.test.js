'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const analyzerSource = fs.readFileSync(path.join(__dirname, '..', 'nsd_analyzer_windows.js'), 'utf8');
const browserContext = { window: {} };
vm.runInNewContext(analyzerSource, browserContext);
const findDatabaseFindings = browserContext.window.NsdPlatformAnalyzers.windows.extractVirtualThreadDatabaseFindings;

test('extracts unique NoteIDs per Windows virtual-thread database and possible agents', () => {
  const findings = findDatabaseFindings({
    vProc: 'nRouter',
    items: [
      { raw: 'file: fd: 2504, E:\\Lotus\\Domino\\data\\mail16.box' },
      { raw: 'NoteID=0x0000A512' },
      { raw: 'NoteID=0X0000A512' },
      { raw: 'Agent=MailRouterAgent' },
      { raw: 'NoteID=0x0000A513' },
      { raw: 'file: E:\\Lotus\\Domino\\data\\names.nsf' },
      { raw: 'NoteID=0x0000A512' }
    ]
  });

  assert.deepEqual(JSON.parse(JSON.stringify(findings)), [
    {
      database: 'E:\\Lotus\\Domino\\data\\mail16.box',
      noteIds: ['0x0000A512', '0x0000A513'],
      possibleAgents: ['MailRouterAgent']
    },
    {
      database: 'E:\\Lotus\\Domino\\data\\names.nsf',
      noteIds: ['0x0000A512'],
      possibleAgents: ['MailRouterAgent']
    }
  ]);
});

test('resolves relative Windows virtual-thread database names against the data directory', () => {
  const findings = findDatabaseFindings({
    items: [
      { raw: 'file: mail\\user.nsf' },
      { raw: 'NoteID=0x1234' }
    ]
  }, 'D:\\Domino\\Data');

  assert.equal(findings[0].database, 'D:\\Domino\\Data\\mail\\user.nsf');
  assert.deepEqual(JSON.parse(JSON.stringify(findings[0].noteIds)), ['0x1234']);
});
