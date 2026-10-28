'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const parseNsd = require('../nsdParser');

function section(name, body) {
  return `<${'@'.repeat(12)}>\nSection: ${name}\n<${'@'.repeat(12)}>\n${body}\n`;
}

test('parses IBM i NSD header, crash, thread frames, and environment values', () => {
  const raw = [
    'Server: DOMINO01',
    'Date: Tue Oct 28 15:00:00 2026',
    'OS: IBM i',
    'Release: V7R5',
    'Notes Version: 14.0.0',
    'Hotfixes: IF1',
    'JVM Version: 17',
    section('Notes Process Info', [
      'Fatal Error signal=0x0000000B JOB=123456/QNOTES/DOMINO PID/TID=42/0x1a2b',
      'PANIC: heap corruption detected',
      '## Thread: 1a2b (Main thread) PID: 42 Job: 123456/QNOTES/DOMINO',
      'Lib Name: QNOTES  Pgm Name: DOMINO  Mod Name: SERVER  Statement: 55  Procedure Name: MainLoop',
      '## Finished dumping job call stacks.'
    ].join('\n')),
    section('Environment', [
      '<@@ Environment -> notes.ini @@>',
      'ServerName=DOMINO01',
      'ServerTasks=Update,Replica',
      '<@@ Environment -> pid.nbf @@>',
      'PID 42  DOMINO'
    ].join('\n')),
    section('OS Process Table', [
      '<@@ OS Process Table -> Processes @@>',
      'Job User Name Status CPU',
      '123456 QNOTES DOMINO RUN 2.5'
    ].join('\n')),
    section('Dump of Domino only IPC Shared Memory Segment Info', 'Segment 1: ID 55 size 4096'),
    section('System Information', [
      'CPU utilization: 63%',
      'System ASP usage: 72%',
      'QABNORMSW: 1',
      'QSECURITY: 40',
      'QMAXJOB: 16384',
      'SF99999 PTF group'
    ].join('\n'))
  ].join('\n');

  const result = parseNsd(raw);
  assert.equal(result.header.server, 'DOMINO01');
  assert.equal(result.header.os, 'IBM i');
  assert.equal(result.crashInfo.job, '123456/QNOTES/DOMINO');
  assert.equal(result.crashInfo.threadId, '0x1a2b');
  assert.equal(result.crashInfo.fatalSignal, '0x0000000B');
  assert.equal(result.crashInfo.panic, 'heap corruption detected');
  assert.equal(result.callStacks[0].frames[0].procedureName, 'MainLoop');
  assert.equal(result.notesIni.ServerName, 'DOMINO01');
  assert.deepEqual(result.pidNbf, ['PID 42  DOMINO']);
  assert.equal(result.processes[0].job, '123456');
  assert.equal(result.systemInfo.cpuPercent, 63);
  assert.equal(result.systemInfo.systemAspUsagePercent, 72);
  assert.equal(result.systemInfo.criticalValues.QMAXJOB, '16384');
  assert.match(result.recommendations[0].probableCause, /heap/i);
});

test('counts parsed missing DBLOCK warnings and tolerates absent optional sections', () => {
  const result = parseNsd(section('Memcheck output',
    'WARNING (123): handle for DBLOCK [ 12: 34] type=(0xABCD) (DBLOCK_DATA) was not found'));
  assert.equal(result.memoryAnalysis.missingDBLOCKWarningCount, 1);
  assert.equal(result.memoryAnalysis.missingDBLOCKCountsByType['0xABCD'], 1);
  assert.deepEqual(result.callStacks, []);
  assert.deepEqual(result.notesIni, {});
  assert.equal(result.recommendations.length, 1);
});

test('finds IBM i fatal job context and extracts the requested subsection data', () => {
  const raw = [
    'Server: DOMINO02',
    section('Notes Process Info', [
      'fatal_error: unexpected termination',
      '## Thread: 00af (Worker thread) PID: 84 Job: 123456/QNOTES/DOMINO',
      'Call stack frame one',
      '## Finished dumping job call stacks.'
    ].join('\n')),
    section('Environment', [
      '<@@ Environment -> Job log of current job @@>',
      'Job log entry one',
      '<@@ Environment -> pid.nbf @@>',
      'DOMINO=1'
    ].join('\n')),
    section('OS Process Table', [
      '<@@ OS Process Table -> Current process @@>',
      'Job User Status',
      '123456/QNOTES/DOMINO QNOTES RUNNING'
    ].join('\n')),
    section('System Information', [
      '<@@ System Information -> System Status Information @@>',
      'CPU utilization: 39%',
      '<@@ System Information -> System Values @@>',
      'QSECURITY: 40',
      '<@@ System Information -> LOTUS_SERVERS Information @@>',
      'Server=DOMINO02',
      '<@@ System Information -> List of PTF groups on the system @@>',
      'SF99999'
    ].join('\n')),
    section('Domino Console Entries (Time 15:00:00)', 'Last console line'),
    section('Summary (Time 15:00:01)', 'Summary content')
  ].join('\n');

  const result = parseNsd(raw);
  assert.equal(result.crashInfo.job, '123456/QNOTES/DOMINO');
  assert.equal(result.crashInfo.jobId, '123456/QNOTES/DOMINO');
  assert.equal(result.crashInfo.threadId, '00af');
  assert.match(result.fatalThreadStack, /Call stack frame one/);
  assert.match(result.joblog, /Job log entry one/);
  assert.deepEqual(result.pidNbf, ['DOMINO=1']);
  assert.deepEqual(result.activeUsers, ['QNOTES']);
  assert.equal(result.systemInfo.cpuPercent, 39);
  assert.equal(result.systemInfo.criticalValues.QSECURITY, '40');
  assert.deepEqual(result.systemInfo.ptfGroups, ['SF99999']);
  assert.equal(result.systemInfo.userInformation, 'Server=DOMINO02');
  assert.equal(result.lastLogEntries, 'Last console line');
});

test('correlates fatal_error markers across the full NSD instead of only Notes Process Info', () => {
  const raw = [
    section('Notes Process Info', [
      '## Thread: 00af (Worker thread) PID: 84 Job: 123456/QNOTES/DOMINO',
      'IBM i call-stack frame',
      '## Finished dumping job call stacks.'
    ].join('\n')),
    section('Domino Console Entries', [
      ...Array.from({ length: 120 }, (_, index) => `console entry ${index + 1}`),
      'fatal_error: termination requested'
    ].join('\n'))
  ].join('\n');

  const result = parseNsd(raw);
  assert.equal(result.crashInfo.jobId, '123456/QNOTES/DOMINO');
  assert.equal(result.crashInfo.threadId, '00af');
  assert.match(result.fatalThreadStack, /IBM i call-stack frame/);
});

test('rejects invalid and over-limit input with explicit errors', () => {
  assert.throws(() => parseNsd(Buffer.from('not text')), TypeError);
  assert.throws(() => parseNsd('x'.repeat(50_000_001)), RangeError);
});
