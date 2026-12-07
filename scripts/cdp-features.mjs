// CDP E2E новых функций:
// №7 пауза/выбор файлов переживают перезапуск (state.json)
// №1 magnet: из argv (second-instance)
// №3 кнопка «папка торрента»
// №2 колонка ETA
// №4 пауза всех / запустить все
// + переключатель ассоциации теперь управляет и magnet-протоколом
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const CDP_PORT = process.env.CDP_PORT || 9222;
const STATE = process.env.USERPROFILE + '\\AppData\\Roaming\\kde-torrent\\state.json';
const MAGNET = 'magnet:?xt=urn:btih:dfb406d7d5991d10096e21bbd64f52f885c90f3a&dn=Test';

let failures = 0;
const check = (name, cond) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTarget(sec = 60) {
  for (let i = 0; i < sec * 2; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const page = (await res.json()).find((t) => t.type === 'page' && t.url.includes('index.html'));
      if (page) return page;
    } catch { /* retry */ }
    await sleep(500);
  }
  throw new Error('CDP target not found');
}
let ws, id = 0;
const pending = new Map();
async function connect() {
  const target = await getTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  await send('Runtime.enable');
}
function send(method, params = {}) {
  return new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function evaljs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || ''));
  return r.result.result.value;
}
async function regOut(args) {
  try { const { stdout } = await run('reg', args); return String(stdout); } catch { return ''; }
}
const stats = () => evaljs(`window.api.stats()`);

// ---------- фаза 1: №4 + №7 (пауза → state.json → перезапуск) ----------
await connect();
let hasRow = false;
for (let i = 0; i < 40 && !hasRow; i++) {
  hasRow = await evaljs(`!!document.querySelector('.row-actions')`);
  if (!hasRow) await sleep(1000);
}
check('строка торрента есть', hasRow);

// №4: пауза всех
await evaljs(`document.querySelector('#pauseAllBtn').click()`);
await sleep(1500);
const pausedStats = await stats();
check('№4 pause-all: все на паузе', pausedStats.torrents.every((t) => t.paused));
// statusOf даёт done приоритет над paused: у скачанного торрента статус «Скачан» — честно.
// Проверяем, что UI отобразил статус, согласованный с данными.
const statusTxt = await evaljs(`(() => { const tr = document.querySelector('#torrentList tr'); return tr ? [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())[7] : ''; })()`);
const allDone = pausedStats.torrents.every((t) => t.done);
check('№4 статус в UI согласован (пауза/скачан)', allDone ? statusTxt === 'Скачан' : statusTxt === 'Пауза');

// №7: снять галочку у первого файла (deselect!), проверить state.json
await evaljs(`document.querySelector('td.name[data-action="toggleFiles"]').click()`);
await sleep(600);
await evaljs(`(() => { const cb = document.querySelector('input[data-action="setFile"]'); cb.checked = false; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await sleep(1200);
const st1 = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const e1 = st1.entries && st1.entries[0];
console.log('  state.json:', JSON.stringify(e1 && { paused: e1.paused, files: e1.files, path: e1.path }));
check('№7 state.json: paused=true', e1 && e1.paused === true);
check('№7 state.json: files=[0]', e1 && Array.isArray(e1.files) && e1.files.includes(0));

// перезапуск приложения (тест сам перезапускает инстанс)
ws.close();
await run('taskkill', ['/IM', 'electron.exe', '/F']).catch(() => {});
await sleep(2000);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const { spawn } = await import('node:child_process');
spawn('node_modules\\electron\\dist\\electron.exe', ['.', '--remote-debugging-port=9222'], {
  env, cwd: process.cwd(), stdio: 'ignore',
}).unref();
console.log('  --- перезапуск ---');
await connect();
hasRow = false;
for (let i = 0; i < 60 && !hasRow; i++) {
  hasRow = await evaljs(`!!document.querySelector('.row-actions')`);
  if (!hasRow) await sleep(1000);
}
check('№7 после перезапуска: строка есть', hasRow);
const st2 = await stats();
check('№7 пауза сохранилась', st2.torrents[0] && st2.torrents[0].paused === true);
// снимаем паузу и ждём метаданные, чтобы проверить выбор файлов
await evaljs(`document.querySelector('#resumeAllBtn').click()`);
await sleep(1000);
let metaOk = false;
for (let i = 0; i < 60 && !metaOk; i++) {
  metaOk = await evaljs(`window.api.stats().then(d => !!(d.torrents[0] && d.torrents[0].files && d.torrents[0].files.length))`);
  if (!metaOk) await sleep(1000);
}
check('№7 метаданные загружены', metaOk);
const selAfter = await evaljs(`window.api.stats().then(d => d.torrents[0].files[0].selected)`);
check('№7 выбор файла сохранился (selected=false)', selAfter === false);
// вернуть выбор файла
await evaljs(`document.querySelector('td.name[data-action="toggleFiles"]').click()`);
await sleep(500);
await evaljs(`(() => { const cb = document.querySelector('input[data-action="setFile"]'); if (cb && !cb.checked) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); } })()`);

// №4: resume-all (торрент качает для ETA)
await evaljs(`document.querySelector('#resumeAllBtn').click()`);
await sleep(1500);
check('№4 resume-all: пауза снята', (await stats()).torrents.every((t) => !t.paused));

// №2: колонка ETA
check('№2 заголовок «Осталось» есть', await evaljs(`[...document.querySelectorAll('#thead th')].some((th) => th.textContent.startsWith('Осталось'))`));
// fmtEta: 1 ч 1 мин 1 с → '1:01:01', бесконечность → '—'
check('№2 fmtEta форматирует', await evaljs(`fmtEta(3661000) === '1:01:01' && fmtEta(Infinity) === '—' && fmtEta(0) === '—'`));
// Полный путь рендера колонки без сети: подсовываем фейковый торрент с eta
const etaRendered = await evaljs(`(() => {
  const fake = { infoHash: 'x', name: 'fake', length: 1000, progress: 0.5,
    downloadSpeed: 100, uploadSpeed: 0, numPeers: 1, eta: 3661000, paused: false,
    done: false, magnetURI: '', files: [] };
  const keep = lastData;
  try { render({ torrents: [fake], global: keep.global }); } catch (e) { return 'THROW ' + e.message; }
  const cell = document.querySelector('#torrentList tr td:nth-child(7)').textContent.trim();
  render(keep);
  return cell;
})()`);
check('№2 ETA рендерится в ячейке', etaRendered === '1:01:01');
// Сетевой энд-ту-энд: только если есть реально качающий незавершённый торрент
const rt = (await stats()).torrents[0];
if (rt && !rt.done) {
  let speed = 0;
  for (let i = 0; i < 30 && !speed; i++) { speed = (await stats()).global.downSpeed; if (!speed) await sleep(1000); }
  if (speed > 0) {
    let etaCell = '—';
    for (let i = 0; i < 20; i++) {
      etaCell = await evaljs(`(() => { const tr = document.querySelector('#torrentList tr'); return tr ? [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())[6] : '—'; })()`);
      if (/^\\d+:\\d{2}/.test(etaCell)) break;
      await sleep(1000);
    }
    console.log('  ячейка ETA (live):', etaCell);
    check('№2 ETA показана при закачке (live)', /^\\d+:\\d{2}/.test(etaCell));
  } else console.log('  SKIP №2 live ETA — нет скорости в момент теста');
} else console.log('  SKIP №2 live ETA — торрент скачан, ETA=∞ корректно');

// №1: второй инстанс с magnet: → диалог в первом
spawn('node_modules\\electron\\dist\\electron.exe', ['.', MAGNET], { env, stdio: 'ignore' }).unref();
let magOpen = false;
for (let i = 0; i < 30 && !magOpen; i++) {
  magOpen = await evaljs(`!document.querySelector('#addModal').classList.contains('hidden')`);
  if (!magOpen) await sleep(500);
}
check('№1 диалог по magnet: открылся', magOpen);
const magLabel = await evaljs(`document.querySelector('#addWhat').textContent`);
check('№1 в диалоге magnet-ссылка', magLabel.startsWith('magnet:'));
await evaljs(`document.querySelector('#addCancel').click()`);
await sleep(500);

// №3: кнопка папки торрента
const folderRes = await evaljs(`(() => { const h = document.querySelector('button[data-action="openFolder"]').dataset.hash; return window.api.openTorrentFolder(h); })()`);
console.log('  open-torrent-folder:', JSON.stringify(folderRes));
check('№3 папка торрента открывается', folderRes && folderRes.ok === true);

// ассоциация: теперь управляет и magnet
await evaljs(`window.api.fileAssocSet(true)`);
const mg1 = await regOut(['query', 'HKCU\\Software\\Classes\\magnet\\shell\\open\\command', '/ve']);
check('magnet-протокол зарегистрирован (HKCU)', /electron\.exe/i.test(mg1));
const t1 = await regOut(['query', 'HKCU\\Software\\Classes\\.torrent', '/ve']);
check('.torrent зарегистрирован (HKCU)', /Torrent File/.test(t1));
await evaljs(`window.api.fileAssocSet(false)`);
const mg2 = await regOut(['query', 'HKCU\\Software\\Classes\\magnet\\shell\\open\\command', '/ve']);
check('magnet-регистрация удалена', !/electron\.exe/i.test(mg2));
const t2 = await regOut(['query', 'HKCU\\Software\\Classes\\.torrent', '/ve']);
check('.torrent-регистрация удалена', !/Torrent File/.test(t2));
const hklmOk = await regOut(['query', 'HKLM\\SOFTWARE\\Classes\\.torrent', '/ve']);
check('HKLM-регистрация установщика не тронута', /Torrent File/.test(hklmOk));

console.log(failures ? `FAILED: ${failures}` : 'ALL OK');
ws.close();
process.exit(failures ? 1 : 0);
