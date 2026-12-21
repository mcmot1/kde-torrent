// Creates a code snapshot of the current version into versions/v<version>/.
// Only the 2 most recent version folders are kept.
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');

const root = path.join(__dirname, '..');
const versionsDir = path.join(root, 'versions');
const INCLUDE = ['main.js', 'shared-file-store.js', 'preload.js', 'launch.js', 'package.json', 'CHANGELOG.md', 'README.md', 'LICENSE', '.gitignore', 'renderer', 'assets', 'scripts', 'docs'];

function copy(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src)) copy(path.join(src, e), path.join(dst, e));
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function semverNum(v) {
  return v.replace(/^v/, '').split('.').reduce((n, p, i) => n + Number(p || 0) * Math.pow(100, 2 - i), 0);
}

fs.mkdirSync(versionsDir, { recursive: true });
const target = path.join(versionsDir, 'v' + pkg.version);
fs.rmSync(target, { recursive: true, force: true });
for (const item of INCLUDE) {
  const src = path.join(root, item);
  if (fs.existsSync(src)) copy(src, path.join(target, item));
}

const dirs = fs.readdirSync(versionsDir)
  .filter((d) => /^v\d/.test(d))
  .sort((a, b) => semverNum(b) - semverNum(a));
dirs.slice(2).forEach((d) => fs.rmSync(path.join(versionsDir, d), { recursive: true, force: true }));

console.log('Снимок создан: versions/v' + pkg.version);
console.log('Хранятся версии: ' + dirs.slice(0, 2).join(', '));
