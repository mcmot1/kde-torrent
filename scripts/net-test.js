// Network test: downloads a real torrent (Sintel, CC-licensed, from webtorrent.io
// with a webseed) and confirms actual data transfer. Run with real Node.js.
const os = require('os');
const fs = require('fs');
const path = require('path');

const TORRENT_URL = 'https://webtorrent.io/torrents/sintel.torrent';
const tmpTorrent = path.join(os.tmpdir(), 'kdetorrent-test.torrent');
const tmpData = path.join(os.tmpdir(), 'kdetorrent-test-data');

async function main() {
  // download the .torrent file
  const res = await fetch(TORRENT_URL);
  if (!res.ok) throw new Error('Не удалось скачать .torrent: HTTP ' + res.status);
  fs.writeFileSync(tmpTorrent, Buffer.from(await res.arrayBuffer()));
  console.log('Торрент-файл скачан:', fs.statSync(tmpTorrent).size, 'байт');

  const mod = await import('webtorrent');
  const WebTorrent = mod.default || mod;
  const client = new WebTorrent();
  const t = client.add(fs.readFileSync(tmpTorrent), { path: tmpData });

  let ok = false;
  const timeout = setTimeout(() => finish(ok ? 0 : 1), 120000);

  t.on('ready', () => console.log('Метаданные получены:', t.name, '| файлов:', t.files.length));
  t.on('error', (e) => console.error('Ошибка торрента:', e.message));

  const iv = setInterval(() => {
    console.log(
      'прогресс:', (t.progress * 100).toFixed(2) + '%',
      '| скачано:', (t.downloaded / 1048576).toFixed(2), 'MB',
      '| скорость:', (t.downloadSpeed / 1024).toFixed(0), 'KB/s',
      '| пиры:', t.numPeers
    );
    if (t.downloaded > 5 * 1024 * 1024 && !ok) {
      ok = true;
      console.log('NETTEST_OK — реальная загрузка по сети работает');
      clearInterval(iv);
      clearTimeout(timeout);
      finish(0);
    }
  }, 2000);

  function finish(code) {
    client.destroy(() => {
      fs.rmSync(tmpTorrent, { force: true });
      fs.rmSync(tmpData, { recursive: true, force: true });
      process.exit(code);
    });
  }
}

main().catch((e) => { console.error('NETTEST_FAIL:', e.message); process.exit(1); });
