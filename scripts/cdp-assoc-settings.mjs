// CDP-тест настройки «Открывать .torrent файлы в KDE Torrent»:
// чекбокс → реестр (HKCU-переопределение), blocked-сценарий с чужим UserChoice
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const CDP_PORT = process.env.CDP_PORT || 9222;
const UC = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.torrent\\UserChoice';

async function regOut(args) {
  try { const { stdout } = await run('reg', args); return String(stdout); } catch { return ''; }
}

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
await sleep(1500);

// 0. исходное: UserChoice = qBittorrent → состояние «выкл»
const ucBefore = await regOut(['query', UC, '/v', 'ProgId']);
console.log('  UserChoice до:', /ProgId\s+REG_SZ\s+(\S+)/.exec(ucBefore)?.[1] || '(нет)');
check('чекбокс снят при чужом UserChoice', (await evaljs(`document.querySelector('#setFileAssoc').checked`)) === false);

// 1. settings-set больше не падает (фикс throttleDownload)
const ss = await evaljs(`window.api.settingsSet({ downLimit: 0, upLimit: 0 }).then(() => 'ok').catch((e) => 'err:' + e.message)`);
check('settings-set работает: ' + ss, ss === 'ok');

// 2. включаем через UI → на этой машине UserChoice защищён → blocked-сценарий
await evaljs(`document.querySelector('#settingsBtn').click()`);
await evaljs(`(() => { document.querySelector('#setFileAssoc').checked = true; })()`);
await evaljs(`document.querySelector('#saveSettingsBtn').click()`);
await sleep(3000);
const log1 = await evaljs(`document.querySelector('#log').textContent`);
console.log('  лог:', log1);
check('честное сообщение про другую программу', /другой программой|Настройки сохранены$/.test(log1));
const hkcu = await regOut(['query', 'HKCU\\Software\\Classes\\.torrent', '/ve']);
check('HKCU-регистрация создана', /Torrent File/.test(hkcu));
const cmd1 = await regOut(['query', 'HKCU\\Software\\Classes\\Torrent File\\shell\\open\\command', '/ve']);
console.log('  команда:', cmd1.trim().split('\n').pop());
check('команда содержит exe', /electron\.exe|KDE Torrent\.exe/i.test(cmd1));
const ucMid = await regOut(['query', UC, '/v', 'ProgId']);
const ucGone = !/ProgId\s+REG_SZ/.test(ucMid);
console.log('  UserChoice после включения:', ucGone ? '(сброшен)' : 'держится (ACL) — ожидаемо на новых Windows');
check('состояние честное: ' + (ucGone ? 'вкл' : 'blocked→выкл'),
  (await evaljs(`document.querySelector('#setFileAssoc').checked`)) === ucGone);

// 3. выключаем через UI → HKCU-регистрация удаляется
await evaljs(`(() => { document.querySelector('#setFileAssoc').checked = false; })()`);
await evaljs(`document.querySelector('#saveSettingsBtn').click()`);
await sleep(2500);
check('лог без ошибок: ' + (await evaljs(`document.querySelector('#log').textContent`)),
  /Настройки сохранены$/.test(await evaljs(`document.querySelector('#log').textContent`)));
const hkcuOff = await regOut(['query', 'HKCU\\Software\\Classes\\.torrent', '/ve']);
check('HKCU-регистрация удалена', !/Torrent File/.test(hkcuOff));
const hklm = await regOut(['query', 'HKLM\\SOFTWARE\\Classes\\.torrent', '/ve']);
check('HKLM-регистрация установщика не тронута', /Torrent File/.test(hklm));
check('чекбокс снят', (await evaljs(`document.querySelector('#setFileAssoc').checked`)) === false);

console.log(failures ? `FAILED: ${failures}` : 'ALL OK');
ws.close();
process.exit(failures ? 1 : 0);
