// CDP E2E: кнопки строк, модал удаления (с галочкой «удалить файлы»),
// диалог выбора папки при добавлении (дефолт/свой путь/отмена),
// recheck, панель пиров, плеер/стрим, выбор файлов.
import fs from 'node:fs';

const CDP_PORT = process.env.CDP_PORT || 9222;
const STATE = process.env.USERPROFILE + '\\AppData\\Roaming\\kde-torrent\\state.json';
const CUSTOM_DIR = 'C:\\Temp\\kde-addtest-dl';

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
const rowExists = () => evaljs(`!!document.querySelector('.row-actions')`);
const waitRow = async (want, sec) => {
  for (let i = 0; i < sec; i++) { if ((await rowExists()) === want) return true; await sleep(1000); }
  return false;
};
const waitMeta = async (sec) => {
  for (let i = 0; i < sec; i++) {
    if (await evaljs(`window.api.stats().then(d => !!(d.torrents[0] && d.torrents[0].files && d.torrents[0].files.length))`)) return true;
    await sleep(1000);
  }
  return false;
};
async function addViaDialog(magnet, customPath) {
  await evaljs(`(() => { const i = document.querySelector('#magnet'); i.value = ${JSON.stringify(magnet)}; })()`);
  await evaljs(`document.querySelector('#addMagnetBtn').click()`);
  let modalOpen = false;
  for (let i = 0; i < 15 && !modalOpen; i++) {
    modalOpen = await evaljs(`!document.querySelector('#addModal').classList.contains('hidden')`);
    if (!modalOpen) await sleep(300);
  }
  const pathVal = await evaljs(`document.querySelector('#addPath').value`);
  if (customPath) await evaljs(`(() => { document.querySelector('#addPath').value = ${JSON.stringify(customPath)}; })()`);
  await evaljs(`document.querySelector('#addConfirm').click()`);
  let pickerOpen = false;
  for (let i = 0; i < 50 && !pickerOpen; i++) {
    pickerOpen = await evaljs(`!document.querySelector('#filesModal').classList.contains('hidden')`);
    if (!pickerOpen) await sleep(300);
  }
  check('выбор файлов до загрузки', pickerOpen);
  if (pickerOpen) await evaljs(`document.querySelector('#filesApply').click()`);
  return { modalOpen, pathVal };
}

await send('Runtime.enable');

// magnet читаем ДО удалений; если state.json пуст — известный запасной
const FALLBACK = 'magnet:?xt=urn:btih:dfb406d7d5991d10096e21bbd64f52f885c90f3a&dn=%D0%90%D0%B2%D0%B0%D1%82%D0%B0%D1%80.+%D0%9F%D0%BB%D0%B0%D0%BC%D1%8F+%D0%B8+%D0%BF%D0%B5%D0%BF%D0%B5%D0%BB_2025_WEB-DLRip-AVC.mkv&tr=http%3A%2F%2Fbt3.t-ru.org%2Fann&tr=http%3A%2F%2Fretracker.local%2Fannounce';
const saved = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const magnet = (saved.entries && saved.entries[0] && saved.entries[0].magnet) || (saved.magnets || [])[0] || FALLBACK;
const defaultDir = await evaljs(`window.api.settingsGet().then(s => s.downloadDir)`);
console.log('  папка по умолчанию:', defaultDir);

// 0. строка торрента (восстановление из state.json); если пусто — добавим
if (!(await waitRow(true, 15))) {
  await addViaDialog(magnet, null);
  await waitRow(true, 25);
}
check('строка торрента отрисована', await rowExists());

// 1. ✕ открывает модал удаления, «Отмена» оставляет торрент
await evaljs(`document.querySelector('button[data-action="remove"]').click()`);
await sleep(300);
check('модал удаления открылся', await evaljs(`!document.querySelector('#removeModal').classList.contains('hidden')`));
check('галочка «удалить файлы» есть', await evaljs(`!!document.querySelector('#removeFiles')`));
await evaljs(`document.querySelector('#removeCancel').click()`);
await sleep(300);
check('«Отмена» закрыла модал, торрент остался', (await evaljs(`document.querySelector('#removeModal').classList.contains('hidden')`)) && (await rowExists()));

// 2. удаление БЕЗ галочки
await evaljs(`document.querySelector('button[data-action="remove"]').click()`);
await sleep(200);
await evaljs(`document.querySelector('#removeConfirm').click()`);
check('торрент удалён (без файлов)', await waitRow(false, 5));
console.log('  лог:', await evaljs(`document.querySelector('#log').textContent`));

// 3. добавление через диалог с путём ПО УМОЛЧАНИЮ
let r = await addViaDialog(magnet, null);
check('диалог добавления открылся', r.modalOpen);
check('предложен путь по умолчанию: ' + r.pathVal, r.pathVal === defaultDir);
check('торрент добавлен с дефолтным путём', await waitRow(true, 30));
check('метаданные загружены', await waitMeta(90));
let prog = await evaljs(`window.api.stats().then(d => d.torrents[0] ? d.torrents[0].progress : -1)`);
console.log('  прогресс после верификации существующих данных:', (prog * 100).toFixed(1) + '%');
check('верификация прошла, данные учтены (прогресс > 0)', prog > 0);

// 4. удаляем (без файлов) и добавляем в СВОЮ папку
await evaljs(`document.querySelector('button[data-action="remove"]').click()`);
await sleep(200);
await evaljs(`document.querySelector('#removeConfirm').click()`);
await waitRow(false, 5);
fs.rmSync(CUSTOM_DIR, { recursive: true, force: true });
r = await addViaDialog(magnet, CUSTOM_DIR);
check('торрент добавлен в свою папку', await waitRow(true, 30));
check('метаданные загружены (своя папка)', await waitMeta(90));
let fileAppeared = false;
for (let i = 0; i < 60 && !fileAppeared; i++) {
  try { fileAppeared = fs.readdirSync(CUSTOM_DIR).some((n) => n.endsWith('.mkv')); } catch { /* нет папки */ }
  if (!fileAppeared) await sleep(1000);
}
check('файл скачивается в свою папку ' + CUSTOM_DIR, fileAppeared);

// 5. удаление С ГАЛОЧКОЙ «удалить файлы» — файл в своей папке стирается
await evaljs(`document.querySelector('button[data-action="remove"]').click()`);
await sleep(300);
await evaljs(`(() => { document.querySelector('#removeFiles').checked = true; })()`);
await evaljs(`document.querySelector('#removeConfirm').click()`);
check('торрент удалён (с файлами)', await waitRow(false, 5));
await sleep(2000);
let fileGone = true;
try { fileGone = !fs.readdirSync(CUSTOM_DIR).some((n) => n.endsWith('.mkv')); } catch { /* папки нет — тоже ок */ }
check('загруженный файл удалён с диска', fileGone);
fs.rmSync(CUSTOM_DIR, { recursive: true, force: true });

// 6. отмена в диалоге добавления — ничего не добавляется
await evaljs(`(() => { const i = document.querySelector('#magnet'); i.value = ${JSON.stringify(magnet)}; })()`);
await evaljs(`document.querySelector('#addMagnetBtn').click()`);
let addOpened = false;
for (let i = 0; i < 15 && !addOpened; i++) {
  addOpened = await evaljs(`!document.querySelector('#addModal').classList.contains('hidden')`);
  if (!addOpened) await sleep(300);
}
check('диалог добавления открылся (отмена)', addOpened);
await evaljs(`document.querySelector('#addCancel').click()`);
await sleep(700);
check('«Пропустить» закрыл диалог, торрент не добавлен',
  (await evaljs(`document.querySelector('#addModal').classList.contains('hidden')`)) && !(await rowExists()));

// 7. восстановление: добавляем обратно в папку по умолчанию
r = await addViaDialog(magnet, null);
check('торрент восстановлен', await waitRow(true, 30));
check('метаданные загружены (финал)', await waitMeta(90));

// 8. recheck кнопкой ⟳
await evaljs(`document.querySelector('button[data-action="recheck"]').click()`);
let recheckDone = false;
for (let i = 0; i < 60 && !recheckDone; i++) {
  if (/Проверка торрента завершена/.test(await evaljs(`document.querySelector('#log').textContent`))) recheckDone = true;
  else await sleep(1000);
}
check('recheck завершён (сообщение в логе)', recheckDone);

// 9. панель пиров
await evaljs(`document.querySelector('#peersToggle').click()`);
let peerRows = 0;
for (let i = 0; i < 25 && !peerRows; i++) { await sleep(1000); peerRows = await evaljs(`document.querySelectorAll('#peersList tr').length`); }
check('панель пиров открылась', await evaljs(`!document.querySelector('#peersPanel').classList.contains('hidden')`));
const emptyShown = await evaljs(`document.querySelector('#peersEmpty').style.display !== 'none'`);
console.log('  пиров в панели:', peerRows);
check('пиры отображаются (или честное пустое состояние)', peerRows > 0 || emptyShown);

// 10. плеер и стрим-сервер
const playRes = await evaljs(`(() => { const h = document.querySelector('button[data-action="recheck"]').dataset.hash; return window.api.play(h, 0); })()`);
check('play открыл плеер: ' + JSON.stringify(playRes), playRes && playRes.ok);
const streamUrl = await evaljs(`(() => { const h = document.querySelector('button[data-action="recheck"]').dataset.hash; return window.api.streamUrl(h, 0); })()`);
if (streamUrl) {
  const sr = await fetch(streamUrl, { headers: { Range: 'bytes=0-1023' } });
  const buf = await sr.arrayBuffer();
  check(`стрим-сервер 206 + 1024 байта (получено ${sr.status} + ${buf.byteLength})`, sr.status === 206 && buf.byteLength === 1024);
} else check('stream-url вернулся', false);

// 11. список файлов + чекбокс
await evaljs(`document.querySelector('td.name[data-action="toggleFiles"]').click()`);
await sleep(500);
check('список файлов раскрылся', await evaljs(`!!document.querySelector('.files-row')`));
const before = await evaljs(`document.querySelector('input[data-action="setFile"]').checked`);
await evaljs(`(() => { const cb = document.querySelector('input[data-action="setFile"]'); cb.checked = ${!before}; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await sleep(700);
const after = await evaljs(`document.querySelector('input[data-action="setFile"]').checked`);
check(`setFile переключил выбор файла (${before} -> ${after})`, after === !before);
await evaljs(`(() => { const cb = document.querySelector('input[data-action="setFile"]'); cb.checked = ${before}; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);

console.log(failures ? `FAILED: ${failures}` : 'ALL OK');
ws.close();
process.exit(failures ? 1 : 0);
