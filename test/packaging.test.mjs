import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

test('build-releases creates all ecosystem packages with valid SHA256SUMS', () => {
  execFileSync('node', ['scripts/build-releases.mjs'], { cwd: ROOT, stdio: 'pipe' });

  const expected = [
    'loradrop_1.0.0_all.deb',
    'loradrop-1.0.0-linux-portable.tar.gz',
    'loradrop-1.0.0-macos-portable.tar.gz',
    'loradrop-1.0.0-windows-portable.zip',
    'loradrop-1.0.0-pwa-bundle.zip',
    'loradrop-1.0.0.tgz',
    'SHA256SUMS.txt',
  ];

  for (const name of expected) {
    const full = path.join(DIST, name);
    assert.ok(fs.existsSync(full), `Missing artifact: ${name}`);
    assert.ok(fs.statSync(full).size > 0, `Empty artifact: ${name}`);
  }

  const checkOut = execFileSync('sha256sum', ['-c', 'SHA256SUMS.txt'], {
    cwd: DIST,
    encoding: 'utf8',
  });
  assert.match(checkOut, /loradrop_1\.0\.0_all\.deb: OK/);

  const debInfo = execFileSync('dpkg-deb', ['-I', path.join(DIST, 'loradrop_1.0.0_all.deb')], {
    encoding: 'utf8',
  });
  assert.match(debInfo, /Package: loradrop/);
  assert.match(debInfo, /Homepage: https:\/\/loradrop\.lorapok\.tech/);
});
