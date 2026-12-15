#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;

const CORE_FILES = [
  'server.mjs',
  'package.json',
  'LICENSE',
  'README.md',
  'loradrop',
  'loradrop.bat',
];
const CORE_DIRS = ['lib', 'public'];

async function copyAppPayload(destDir) {
  await fsp.mkdir(destDir, { recursive: true });
  for (const file of CORE_FILES) {
    const src = path.join(ROOT, file);
    const dst = path.join(destDir, file);
    await fsp.copyFile(src, dst);
    if (file === 'loradrop' || file === 'server.mjs') {
      await fsp.chmod(dst, 0o755);
    }
  }
  for (const dir of CORE_DIRS) {
    await fsp.cp(path.join(ROOT, dir), path.join(destDir, dir), { recursive: true });
  }
}

function hasCommand(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function buildLinuxPortable(stageRoot) {
  const folderName = `loradrop-${VERSION}-linux-portable`;
  const dir = path.join(stageRoot, folderName);
  await copyAppPayload(dir);
  const outFile = path.join(DIST, `${folderName}.tar.gz`);
  execFileSync('tar', ['-czf', outFile, '-C', stageRoot, folderName]);
  return outFile;
}

async function buildMacosPortable(stageRoot) {
  const folderName = `loradrop-${VERSION}-macos-portable`;
  const dir = path.join(stageRoot, folderName);
  await copyAppPayload(dir);
  const commandFile = path.join(dir, 'LoraDrop.command');
  await fsp.writeFile(
    commandFile,
    '#!/usr/bin/env bash\ncd "$(dirname "$0")"\n./loradrop --open\n',
    { mode: 0o755 }
  );
  const outFile = path.join(DIST, `${folderName}.tar.gz`);
  execFileSync('tar', ['-czf', outFile, '-C', stageRoot, folderName]);
  return outFile;
}

async function buildWindowsPortable(stageRoot) {
  const folderName = `loradrop-${VERSION}-windows-portable`;
  const dir = path.join(stageRoot, folderName);
  await copyAppPayload(dir);
  await fsp.writeFile(
    path.join(dir, 'LoraDrop-Open.cmd'),
    '@echo off\r\nstart "" http://localhost:7474\r\ncall "%~dp0loradrop.bat" %*\r\n'
  );
  const outFile = path.join(DIST, `${folderName}.zip`);
  execFileSync('zip', ['-qr', outFile, folderName], { cwd: stageRoot });
  return outFile;
}

async function buildPwaBundle(stageRoot) {
  const folderName = `loradrop-${VERSION}-pwa-bundle`;
  const dir = path.join(stageRoot, folderName);
  await fsp.cp(path.join(ROOT, 'public'), dir, { recursive: true });
  await fsp.copyFile(path.join(ROOT, 'LICENSE'), path.join(dir, 'LICENSE'));
  const outFile = path.join(DIST, `${folderName}.zip`);
  execFileSync('zip', ['-qr', outFile, folderName], { cwd: stageRoot });
  return outFile;
}

async function buildDebPackage(stageRoot) {
  if (!hasCommand('dpkg-deb')) return null;
  const debRoot = path.join(stageRoot, 'deb-pkg');
  const debianDir = path.join(debRoot, 'DEBIAN');
  const libDir = path.join(debRoot, 'usr', 'lib', 'loradrop');
  const binDir = path.join(debRoot, 'usr', 'bin');
  const appsDir = path.join(debRoot, 'usr', 'share', 'applications');
  const iconPngDir = path.join(debRoot, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps');
  const iconSvgDir = path.join(debRoot, 'usr', 'share', 'icons', 'hicolor', 'scalable', 'apps');

  await fsp.mkdir(debianDir, { recursive: true });
  await copyAppPayload(libDir);
  await fsp.mkdir(binDir, { recursive: true });
  await fsp.mkdir(appsDir, { recursive: true });
  await fsp.mkdir(iconPngDir, { recursive: true });
  await fsp.mkdir(iconSvgDir, { recursive: true });

  await fsp.writeFile(
    path.join(binDir, 'loradrop'),
    '#!/usr/bin/env bash\nexec /usr/lib/loradrop/loradrop "$@"\n',
    { mode: 0o755 }
  );

  await fsp.writeFile(
    path.join(appsDir, 'loradrop.desktop'),
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=LoraDrop',
      'GenericName=Cross-Platform File Drop',
      'Comment=Cute portable drag-and-drop file sharing by Lorapok Labs',
      'Exec=/usr/bin/loradrop --app',
      'Icon=loradrop',
      'Terminal=false',
      'Categories=Network;Utility;FileTransfer;',
      'Keywords=lorapok;share;android;files;drop;',
      '',
    ].join('\n')
  );

  await fsp.copyFile(
    path.join(ROOT, 'public', 'icons', 'icon-512.png'),
    path.join(iconPngDir, 'loradrop.png')
  );
  await fsp.copyFile(
    path.join(ROOT, 'public', 'icons', 'icon.svg'),
    path.join(iconSvgDir, 'loradrop.svg')
  );

  const control = [
    'Package: loradrop',
    `Version: ${VERSION}`,
    'Section: net',
    'Priority: optional',
    'Architecture: all',
    'Depends: nodejs (>= 18)',
    'Maintainer: Lorapok Labs <founder@lorapok.tech>',
    'Homepage: https://loradrop.lorapok.tech',
    'Description: Cute portable cross-platform drag-and-drop file sharing by Lorapok Labs',
    ' Move any kind of file between Linux, Android, and desktop browsers over Wi-Fi.',
    '',
  ].join('\n');
  await fsp.writeFile(path.join(debianDir, 'control'), control);

  const outFile = path.join(DIST, `loradrop_${VERSION}_all.deb`);
  execFileSync('dpkg-deb', ['--root-owner-group', '--build', debRoot, outFile]);
  return outFile;
}

async function buildNpmTarball() {
  const stdout = execFileSync('npm', ['pack', '--pack-destination', DIST], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  const lines = stdout.split(/\r?\n/);
  const tgzName = lines[lines.length - 1];
  return path.join(DIST, tgzName);
}

async function writeChecksums(files) {
  const lines = [];
  for (const file of files.filter(Boolean).sort()) {
    const buf = await fsp.readFile(file);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    lines.push(`${hash}  ${path.basename(file)}`);
  }
  const sumPath = path.join(DIST, 'SHA256SUMS.txt');
  await fsp.writeFile(sumPath, lines.join('\n') + '\n');
  return sumPath;
}

async function main() {
  await fsp.rm(DIST, { recursive: true, force: true });
  await fsp.mkdir(DIST, { recursive: true });

  const stageRoot = await fsp.mkdtemp(path.join(osTmp(), 'loradrop-stage-'));
  try {
    const artifacts = [
      await buildLinuxPortable(stageRoot),
      await buildMacosPortable(stageRoot),
      await buildWindowsPortable(stageRoot),
      await buildPwaBundle(stageRoot),
      await buildDebPackage(stageRoot),
      await buildNpmTarball(),
    ].filter(Boolean);

    const sums = await writeChecksums(artifacts);
    const allFiles = [...artifacts, sums];

    if (process.argv.includes('--sync-website')) {
      const webDownloads = path.join(ROOT, 'website', 'public', 'downloads');
      await fsp.mkdir(webDownloads, { recursive: true });
      for (const f of allFiles) {
        await fsp.copyFile(f, path.join(webDownloads, path.basename(f)));
      }
    }

    console.log('Built LoraDrop release artifacts:');
    for (const f of allFiles) {
      const stat = await fsp.stat(f);
      console.log(`  - ${path.basename(f)} (${stat.size} bytes)`);
    }
  } finally {
    await fsp.rm(stageRoot, { recursive: true, force: true });
  }
}

function osTmp() {
  return process.env.TMPDIR || '/tmp';
}

main().catch((err) => {
  console.error('Release build failed:', err);
  process.exit(1);
});
