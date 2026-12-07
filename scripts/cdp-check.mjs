// CDP-диагностика renderer: CSP inline-handlers, наличие api-методов, вызов remove/recheck/peers
const CDP_PORT = process.env.CDP_PORT || 9222;

async function getTarget() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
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
const events = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  else if (msg.method) events.push(msg);
};
function send(method, params = {}) {
  return new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function evaljs(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) return { ERROR: r.result.exceptionDetails.text + ' ' + (r.result.exceptionDetails.exception?.description || '') };
  return r.result.result.value;
}

await send('Runtime.enable');
await send('Log.enable');

// 1. CSP: срабатывают ли inline onclick-обработчики
console.log('CSP inline handler test:', await evaljs(`
  (() => {
    const b = document.createElement('button');
    b.setAttribute('onclick', 'window.__csp_test = 42');
    document.body.appendChild(b);
    b.click();
    b.remove();
    return window.__csp_test === 42 ? 'WORKS' : 'BLOCKED';
  })()
`));

// 2. api-методы на месте
console.log('api methods:', await evaljs(`['recheck','peers','remove'].map(k => k + '=' + typeof window.api[k]).join(', ')`));

// 3. кнопки строк в DOM
console.log('row buttons:', await evaljs(`
  [...document.querySelectorAll('.row-actions button')].map(b => b.title).join(' | ')
`));
console.log('peersToggle exists:', await evaljs(`!!document.querySelector('#peersToggle')`));

// 4. клик по реальной кнопке ⟳ (inline onclick) — доходит ли до main
const hash = await evaljs(`(document.querySelector('.row-actions button[title^="Проверить"]')||{}).outerHTML || 'NO BUTTON'`);
console.log('recheck button html:', hash);

// 5. прямой вызов IPC peers (минуя кнопки)
console.log('api.peers(null):', JSON.stringify(await evaljs(`window.api.peers(null).then(p => p.slice(0,2))`)));

// 6. CSP-ошибки в консоли
const cspErrors = events.filter((e) =>
  (e.method === 'Log.entryAdded' && /Content Security Policy|Refused/.test(e.params.entry.text)) ||
  (e.method === 'Runtime.consoleAPICalled' && JSON.stringify(e.params.args).match(/Content Security Policy|Refused/))
);
console.log('CSP console entries:', cspErrors.length);
cspErrors.slice(0, 3).forEach((e) => console.log('  -', (e.params.entry ? e.params.entry.text : JSON.stringify(e.params.args)).slice(0, 160)));

ws.close();
process.exit(0);
