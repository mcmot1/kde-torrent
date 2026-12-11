// CDP-тест ассоциации .torrent: приложение получает файл из командной строки
// и показывает диалог добавления. Режимы:
//   ASSOC_MODE=cold   — главный инстанс уже запущен С .torrent-аргументом
//   ASSOC_MODE=second — главный инстанс запущен без аргументов; скрипт сам
//                       запускает второй инстанс с .torrent и ждёт, что файл
//                       уйдёт в первый (single-instance)
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CDP_PORT = process.env.CDP_PORT || 9222;
const MODE = process.env.ASSOC_MODE || 'second';
const TORRENT_DIR = 'F:\\Фильмы\\torrent';

async function getTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const page = (await res.json()).find((t) => t.type === 'page' && t.url.includes('index.html'));
      if (page) return page;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('CDP target not found');
}

const target = await getTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const mid = ++id;
  pending.set(mid, res);
  ws.send(JSON.stringify({ id: mid, method, params }));
});
async function evaljs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || ''));
  return r.result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) failures++; };

await send('Runtime.enable');

const torrentFile = fs.readdirSync(TORRENT_DIR).filter((n) => n.toLowerCase().endsWith('.torrent'))[0];
const torrentPath = TORRENT_DIR + '\\' + torrentFile;
console.log('  файл:', torrentFile, '| режим:', MODE);

if (MODE === 'second') {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn('node_modules\\electron\\dist\\electron.exe', ['.', torrentPath], { env, stdio: 'ignore' });
  const exited = await Promise.race([
    new Promise((res) => child.on('exit', () => res(true))),
    sleep(20000).then(() => false),
  ]);
  check('второй инстанс завершился сам (single-instance)', exited);
}

// ждём диалог добавления с именем файла
let opened = false;
for (let i = 0; i < 40 && !opened; i++) {
  opened = await evaljs(`!document.querySelector('#addModal').classList.contains('hidden')`);
  if (!opened) await sleep(500);
}
check('диалог добавления открылся', opened);
const label = await evaljs(`document.querySelector('#addWhat').textContent`);
console.log('  в диалоге:', label);
check('показано имя .torrent файла', label.includes(torrentFile));
const pathVal = await evaljs(`document.querySelector('#addPath').value`);
const defaultDir = await evaljs(`window.api.settingsGet().then(s => s.downloadDir)`);
check('предложен путь по умолчанию: ' + pathVal, pathVal === defaultDir);

// подтверждаем — торрент уже в клиенте, ждём «Уже добавлен» (или «добавлен»)
await evaljs(`document.querySelector('#addConfirm').click()`);
let logTxt = '';
for (let i = 0; i < 30; i++) {
  await evaljs(`if (!document.querySelector('#filesModal').classList.contains('hidden')) {
    document.querySelector('#filesApply').click();
  }`);
  logTxt = await evaljs(`document.querySelector('#log').textContent`);
  if (/Уже добавлен|Торрент добавлен|Ошибка/.test(logTxt)) break;
  await sleep(1000);
}
console.log('  лог:', logTxt);
check('торрент принят (' + logTxt + ')', /Уже добавлен|Торрент добавлен/.test(logTxt));

console.log(failures ? `FAILED: ${failures}` : 'ALL OK');
ws.close();
process.exit(failures ? 1 : 0);
