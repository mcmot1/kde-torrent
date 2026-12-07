// Диагностика: почему UI не показывает статус «Пауза» и ETA
import fs from 'node:fs';
const CDP_PORT = process.env.CDP_PORT || 9222;

async function getWs() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const tabs = await r.json();
      const page = tabs.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('CDP not available');
}

const ws = new WebSocket(await getWs());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let mid = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
function send(method, params = {}) {
  return new Promise((res) => { const id = ++mid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
}
async function evaljs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) чем сейчас отдаёт main
const t0 = (await evaljs(`window.api.stats()`)).torrents[0];
console.log('main serialize:', JSON.stringify({
  eta: t0.eta, down: t0.downloadSpeed, up: t0.uploadSpeed,
  done: t0.done, paused: t0.paused, progress: t0.progress,
}));

// 2) есть ли td.status-paused и что в ячейках
console.log('DOM td[7] (статус):', await evaljs(`(() => { const tr = document.querySelector('#torrentList tr'); return tr ? [...tr.querySelectorAll('td')].map((td) => td.className + '=' + td.textContent.trim()).join(' | ') : 'NO ROW'; })()`));

// 3) бросает ли render при текущих данных
console.log('render probe:', await evaljs(`(() => { try { render(lastData); return 'ok'; } catch (e) { return 'THROW: ' + e.message; } })()`));

// 4) ждём скорость и смотрим eta из main снова
let speed = 0;
for (let i = 0; i < 45 && !speed; i++) {
  speed = (await evaljs(`window.api.stats()`)).global.downSpeed;
  if (!speed) await sleep(1000);
}
console.log('global.downSpeed:', speed);
for (let i = 0; i < 10; i++) {
  const t = (await evaljs(`window.api.stats()`)).torrents[0];
  const cell = await evaljs(`(() => { const tr = document.querySelector('#torrentList tr'); return tr ? [...tr.querySelectorAll('td')].map((td) => td.textContent.trim())[6] : '—'; })()`);
  console.log(`eta(main)=${t.eta} down=${t.downloadSpeed} done=${t.done} paused=${t.paused} cell=`, JSON.stringify(cell));
  if (/^\d+:\d{2}/.test(cell)) break;
  await sleep(1000);
}
ws.close();
process.exit(0);
