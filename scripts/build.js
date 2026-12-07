// Builds the .exe installer via electron-builder's programmatic API.
// This environment's "node" is actually an Electron binary (Kimi.exe) in
// run-as-node mode, which breaks electron-builder (asar fs override).
// So we re-exec this script under the portable real Node.js in tools/node.
// Build output goes to the OS temp dir (workspace folders are watched by
// background processes that lock freshly created .asar files); the final
// installer is then copied back into the workspace dist/ folder.
const path = require('path');
const fs = require('fs');

const realNode = path.join(__dirname, '..', 'tools', 'node', 'node.exe');
const isElectronNode = !!process.versions.electron;

if (isElectronNode) {
  const { spawnSync } = require('child_process');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(realNode, [__filename], { stdio: 'inherit', env });
  process.exit(r.status ?? 1);
}

const os = require('os');
const outDir = path.join(os.tmpdir(), 'kdetorrent-dist');
const distDir = path.join(__dirname, '..', 'dist');

const { build, Platform, Arch } = require('electron-builder');
const { prepareStaging } = require('./obfuscate');

// Собираем не из репозитория, а из staging-копии с обфусцированным JS —
// исходники в main.js/renderer не попадают в app.asar.
prepareStaging()
  .then((appDir) => build({
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    publish: 'never',
    config: { directories: { app: appDir, output: outDir } },
  }))
  .then((artifacts) => {
    fs.mkdirSync(distDir, { recursive: true });
    const exes = artifacts.filter((a) => a.endsWith('.exe'));
    for (const a of exes) {
      const dst = path.join(distDir, path.basename(a));
      fs.copyFileSync(a, dst);
      console.log('Установщик скопирован: ' + dst);
    }
    console.log('Собрано:\n' + artifacts.join('\n'));
  })
  .catch((e) => { console.error(e); process.exit(1); });
