import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { computeBuildFingerprint, detectBuildChanges } from '../lifecycle-scope';

test('computeBuildFingerprint and detectBuildChanges ignore mtime noise after full rebuild', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-fp-test-'));
  try {
    const dist = path.join(root, 'core', 'dist');
    const web = path.join(root, 'web');
    fs.mkdirSync(path.join(dist, 'kernel'), { recursive: true });
    fs.mkdirSync(path.join(dist, 'gemini-tasks'), { recursive: true });
    fs.mkdirSync(path.join(web, '.next'), { recursive: true });

    const kernelFile = path.join(dist, 'kernel', 'kernel-server.js');
    const workerFile = path.join(dist, 'gemini-tasks', 'model.js');
    const buildIdFile = path.join(web, '.next', 'BUILD_ID');

    fs.writeFileSync(kernelFile, 'export const k = 1;\n');
    fs.writeFileSync(workerFile, 'export const w = 1;\n');
    fs.writeFileSync(buildIdFile, 'build-abc\n');

    const fp1 = computeBuildFingerprint({ coreDistDir: dist, webDir: web });
    const baseline = {
      version: 1 as const,
      envKind: 'dev' as const,
      corePid: 4242,
      coreStartedAtMs: 1_700_000_000_000,
      coreDistDir: dist,
      webDir: web,
      kernelHash: fp1.kernelHash,
      nonKernelHash: fp1.nonKernelHash,
      coreHash: fp1.coreHash,
      webBuildId: fp1.webBuildId,
      recordedAt: new Date().toISOString(),
    };

    // Simulate a full `tsc` rebuild: touch kernel file with identical bytes, edit non-kernel file.
    fs.writeFileSync(kernelFile, 'export const k = 1;\n');
    fs.writeFileSync(workerFile, 'export const w = 2;\n');
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(kernelFile, future, future);
    fs.utimesSync(workerFile, future, future);

    const fp2 = computeBuildFingerprint({ coreDistDir: dist, webDir: web });
    const changes = detectBuildChanges(fp2, baseline, {
      corePid: 4242,
      coreStartedAtMs: 1_700_000_000_000,
    });

    assert.equal(changes.source, 'fingerprint');
    assert.equal(changes.kernelChanged, false);
    assert.equal(changes.nonKernelChanged, true);
    assert.equal(changes.webChanged, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
