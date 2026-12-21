// Подготовка staging-копии приложения для релизной сборки: JS-файлы
// пропускаются через terser (минификация + манглинг имён) — базовая защита
// от копирования кода из app.asar. Исходники в репозитории не трогаются,
// обфусцированная копия живёт только во временной папке сборки.
// Строковые литералы (тексты UI, имена IPC, data-action) сохраняются —
// меняются только локальные идентификаторы.
const path = require('path');
const fs = require('fs');
const os = require('os');

const root = path.join(__dirname, '..');
const { minify } = require(path.join(root, 'tools', 'terser', 'bundle.min.js'));

async function obfuscateFile(src, dst) {
  const code = fs.readFileSync(src, 'utf8');
  const res = await minify(code, {
    mangle: true,
    compress: { passes: 2 },
    format: { comments: false },
  });
  if (res.error) throw res.error;
  fs.writeFileSync(dst, res.code);
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.name.endsWith('.js')) obfuscateSyncList.push([s, d]);
    else fs.copyFileSync(s, d);
  }
}

// js-собираются в список, чтобы обфусцировать параллельно после копирования
const obfuscateSyncList = [];

async function prepareStaging() {
  const staging = path.join(os.tmpdir(), 'kdetorrent-build', 'app');
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  obfuscateSyncList.length = 0;

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  delete pkg.scripts; // в пакете не нужны
  delete pkg.build;   // конфиг сборки должен остаться только в dev package.json
  fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.copyFileSync(path.join(root, 'CHANGELOG.md'), path.join(staging, 'CHANGELOG.md'));

  for (const f of ['main.js', 'shared-file-store.js', 'preload.js', 'launch.js']) {
    obfuscateSyncList.push([path.join(root, f), path.join(staging, f)]);
  }
  copyTree(path.join(root, 'renderer'), path.join(staging, 'renderer'));
  copyTree(path.join(root, 'assets'), path.join(staging, 'assets'));

  // node_modules не копируем — junction на реальные (electron-builder сам
  // отберёт production-зависимости через неё)
  try {
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(staging, 'node_modules'), 'junction');
  } catch (e) { if (e.code !== 'EEXIST') throw e; }

  await Promise.all(obfuscateSyncList.map(([s, d]) => obfuscateFile(s, d)));
  return staging;
}

module.exports = { prepareStaging };

if (require.main === module) {
  prepareStaging()
    .then((dir) => console.log('Staging готов: ' + dir))
    .catch((e) => { console.error(e); process.exit(1); });
}
