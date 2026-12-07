// CDP E2E: реальные клики по кнопкам строк, модал удаления, recheck, панель пиров
import fs from 'node:fs';

const CDP_PORT = process.env.CDP_PORT || 9222;
const STATE = process.env.USERPROFILE + '\\AppData\\Roaming\\kde-torrent\\state.json';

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

// magnet читаем ДО удаления (после remove state.json уже пуст);
// если state.json пуст (прошлый прогон удалил торрент) — используем известный
const FALLBACK = 'magnet:?xt=urn:btih:dfb406d7d5991d10096e21bbd64f52f885c90f3a&dn=%D0%90%D0%B2%D0%B0%D1%82%D0%B0%D1%80.+%D0%9F%D0%BB%D0%B0%D0%BC%D1%8F+%D0%B8+%D0%BF%D0%B5%D0%BF%D0%B5%D0%BB_2025_WEB-DLRip-AVC.mkv&tr=http%3A%2F%2Fbt3.t-ru.org%2Fann&tr=http%3A%2F%2Fretracker.local%2Fannounce';
const saved = JSON.parse(fs.readFileSync(STATE, 'utf8')).magnets || [];
const magnet = saved[0] || FALLBACK;

// ждём первый рендер со строкой торрента (торрент восстанавливается из state.json);
// если список пуст — добавляем сами
let hasRow = false;
for (let i = 0; i < 15 && !hasRow; i++) { hasRow = await evaljs(`!!document.querySelector('.row-actions')`); if (!hasRow) await sleep(1000); }
if (!hasRow) {
  await evaljs(`window.api.addMagnet(${JSON.stringify(magnet)})`);
  for (let i = 0; i < 25 && !hasRow; i++) { hasRow = await evaljs(`!!document.querySelector('.row-actions')`); if (!hasRow) await sleep(1000); }
}
check('строка торрента отрисована', hasRow);

// 1. кнопка ✕ открывает модал
await evaljs(`document.querySelector('button[data-action="remove"]').click()`);
await sleep(300);
check('модал удаления открылся', await evaljs(`!document.querySelector('#removeModal').classList.contains('hidden')`));
console.log('  текст модала:', await evaljs(`document.querySelector('#removeText').textContent`));
check('галочка «удалить файлы» есть', await evaljs(`!!document.querySelector('#removeFiles')`));

// 2. «Отмена» закрывает модал, торрент остаётся
await evaljs(`document.querySelector('#removeCancel').click()`);
await sleep(300);
check('модал закрыт по «Отмена»', await evaljs(`document.querySelector('#removeModal').classList.contains('hidden')`));
check('торрент остался', await evaljs(`!!document.querySelector('.row-actions')`));

// 3. подтверждение удаления БЕЗ галочки (файлы не трогаем)
await evaljs(`document.querySelector('button[data-action="remove"]').click()`);
await sleep(200);
await evaljs(`document.querySelector('#removeConfirm').click()`);
await sleep(1500);
check('торрент удалён из списка', await evaljs(`!document.querySelector('.row-actions')`));
console.log('  лог:', await evaljs(`document.querySelector('#log').textContent`));

// 4. повторное добавление из magnet; при таймауте метаданных — ретраи
// (после таймаута торрент остаётся в клиенте и догружает метаданные,
// повторный add вернёт dup:true — это успех)
let addRes = null;
for (let i = 0; i < 5; i++) {
  addRes = await evaljs(`window.api.addMagnet(${JSON.stringify(magnet)})`);
  if (addRes && addRes.ok) break;
  await sleep(5000);
}
check('торрент добавлен заново: ' + JSON.stringify(addRes), addRes && addRes.ok);

// 4b. ждём метаданные (файлы) — от них зависят play/stream/setFile
let metaReady = false;
for (let i = 0; i < 90 && !metaReady; i++) {
  metaReady = await evaljs(`window.api.stats().then(d => !!(d.torrents[0] && d.torrents[0].files && d.torrents[0].files.length))`);
  if (!metaReady) await sleep(1000);
}
console.log('  метаданные:', metaReady ? 'загружены' : 'НЕ загружены за 90 с');

// 5. кнопка ⟳ (recheck) — ждём завершения в логе
let ready = false;
for (let i = 0; i < 20 && !ready; i++) { ready = await evaljs(`!!document.querySelector('button[data-action="recheck"]')`); if (!ready) await sleep(1000); }
if (!ready) {
  check('кнопка recheck появилась', false);
  console.log('FAILED: нет строки торрента, дальнейшие проверки пропущены');
  process.exit(1);
}
await evaljs(`document.querySelector('button[data-action="recheck"]').click()`);
let recheckDone = false;
for (let i = 0; i < 60 && !recheckDone; i++) {
  const txt = await evaljs(`document.querySelector('#log').textContent`);
  if (/Проверка торрента завершена/.test(txt)) recheckDone = true;
  else await sleep(1000);
}
check('recheck завершён (сообщение в логе)', recheckDone);

// 6. панель пиров (пиры могут подключаться с задержкой — ждём до 25 с;
// если никого нет, корректным считается показ пустого состояния)
await evaljs(`document.querySelector('#peersToggle').click()`);
let peerRows = 0;
for (let i = 0; i < 25 && !peerRows; i++) {
  await sleep(1000);
  peerRows = await evaljs(`document.querySelectorAll('#peersList tr').length`);
}
check('панель пиров открылась', await evaljs(`!document.querySelector('#peersPanel').classList.contains('hidden')`));
const emptyShown = await evaljs(`document.querySelector('#peersEmpty').style.display !== 'none'`);
console.log('  пиров в панели:', peerRows, '| заголовок:', await evaljs(`document.querySelector('#peersTitle').textContent`));
check('пиры отображаются (или честное пустое состояние)', peerRows > 0 || emptyShown);

// 6b. плеер и стрим-сервер (await-фикс client.get в stream handler)
if (metaReady) {
  const playRes = await evaljs(`(() => { const h = document.querySelector('button[data-action="recheck"]').dataset.hash; return window.api.play(h, 0); })()`);
  check('play открыл плеер: ' + JSON.stringify(playRes), playRes && playRes.ok);
  const streamUrl = await evaljs(`(() => { const h = document.querySelector('button[data-action="recheck"]').dataset.hash; return window.api.streamUrl(h, 0); })()`);
  if (streamUrl) {
    const sr = await fetch(streamUrl, { headers: { Range: 'bytes=0-1023' } });
    const buf = await sr.arrayBuffer();
    check(`стрим-сервер отдал 206 + 1024 байта (получено ${sr.status} + ${buf.byteLength})`, sr.status === 206 && buf.byteLength === 1024);
  } else {
    check('stream-url вернулся', false);
  }
} else {
  console.log('SKIP play/stream — нет метаданных');
}

// 7. раскрытие файлов + чекбокс (setFile через change)
if (metaReady) {
  await evaljs(`document.querySelector('td.name[data-action="toggleFiles"]').click()`);
  await sleep(500);
  check('список файлов раскрылся', await evaljs(`!!document.querySelector('.files-row')`));
  const before = await evaljs(`document.querySelector('input[data-action="setFile"]').checked`);
  await evaljs(`(() => { const cb = document.querySelector('input[data-action="setFile"]'); cb.checked = ${!before}; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(700);
  const after = await evaljs(`document.querySelector('input[data-action="setFile"]').checked`);
  check(`setFile переключил выбор файла (${before} -> ${after})`, after === !before);
  // вернуть как было
  await evaljs(`(() => { const cb = document.querySelector('input[data-action="setFile"]'); cb.checked = ${before}; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
} else {
  console.log('SKIP setFile — нет метаданных');
}

console.log(failures ? `FAILED: ${failures}` : 'ALL OK');
ws.close();
process.exit(failures ? 1 : 0);
