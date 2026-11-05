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

function extractListings(raw, analyzerKey = 'generic') {
  return window.parseNsdForWorker(raw, 'directory-listing.log', analyzerKey).clientServerData.directoryListings;
}

test('extracts Windows NSD directory rows and path from captured listing section', () => {
  const raw = [
    'OS: Windows',
    '<@@@@@@@@@@@@>',
    'Section: Directory Listing',
    '<@@@@@@@@@@@@>',
    'Directory: C:\\Domino\\Data',
    'Size         Created          Modified  Path',
    '     ----------  ----------------  ----------------  ----------------',
    '             DIR  08-07-2026 23:29  08-07-2026 23:29  mail',
    '           16384  08-07-2026 23:28  11-03-2022 01:25  names.nsf'
  ].join('\n');

  const listings = extractListings(raw, 'windows');
  assert.equal(listings.length, 1);
  assert.equal(listings[0].directory, 'C:\\Domino\\Data');
  assert.deepEqual(JSON.parse(JSON.stringify(listings[0].entries.map(({ name, type, size }) => ({ name, type, size })))), [
    { name: 'mail', type: 'Directory', size: '' },
    { name: 'names.nsf', type: 'File', size: '16384' }
  ]);
});

test('extracts UNIX directory listings from subsection markers with searchable rows', () => {
  const raw = [
    'OS: Linux',
    '<@@@@@@@@@@@@>',
    'Section: System Information',
    '<@@@@@@@@@@@@>',
    '<@@ System Information -> Directory Listing -> /local/domino/data @@>',
    'drwxr-xr-x 2 notes notes 4096 Jan 2 12:00 mail',
    '-rw-r--r-- 1 notes notes 1024 Jan 2 12:01 names.nsf'
  ].join('\n');

  const listings = extractListings(raw, 'linux');
  assert.equal(listings.length, 1);
  assert.equal(listings[0].directory, '/local/domino/data');
  assert.equal(listings[0].entries[0].type, 'Directory');
  assert.equal(listings[0].entries[1].name, 'names.nsf');
  assert.equal(listings[0].entries[1].size, '1024');
  assert.match(listings[0].rawText, /names\.nsf/);
});

test('preserves unstructured IBM i listing rows for table and raw display', () => {
  const raw = [
    'OS: IBM i',
    '<@@@@@@@@@@@@>',
    'Section: Directory Listing (QSYS.LIB)',
    '<@@@@@@@@@@@@>',
    'Object: DOMINO',
    'Library: QSYS'
  ].join('\n');

  const listings = extractListings(raw, 'ibmi');
  assert.equal(listings.length, 1);
  assert.equal(listings[0].directory, 'Directory Listing (QSYS.LIB)');
  assert.deepEqual(listings[0].entries.map(entry => entry.name), ['Object: DOMINO', 'Library: QSYS']);
});
