// Reproduction test: add the user's rutracker torrents to a bare WebTorrent
// client (same version as the app) and watch for crashes / errors.
const fs = require('fs');
const path = require('path');

const TORR_DIR = 'F:\\Фильмы\\torrent';
const DEST = 'F:\\Фильмы';

process.on('uncaughtException', (e) => {
  console.log('UNCAUGHT EXCEPTION:', e.stack || e.message);
  process.exit(2);
});
process.on('unhandledRejection', (e) => {
  console.log('UNHANDLED REJECTION:', (e && e.stack) || e);
  process.exit(3);
});

(async () => {
  const mod = await import('webtorrent');
  const WebTorrent = mod.default || mod;
  const client = new WebTorrent({ maxConns: 55 });
  client.on('error', (e) => console.log('CLIENT ERROR:', e.message));

  const files = fs.readdirSync(TORR_DIR).filter((f) => f.toLowerCase().endsWith('.torrent'));
  console.log('Found torrent files:', files.length);
  for (const f of files) {
    const buf = fs.readFileSync(path.join(TORR_DIR, f));
    console.log('Adding:', f, '(' + buf.length + ' bytes)');
    let t;
    try {
      t = client.add(buf, { path: DEST });
    } catch (e) {
      console.log('ADD THREW:', e.message);
      continue;
    }
    t.on('error', (e) => console.log('TORRENT ERROR [' + f + ']:', e.message));
    t.on('metadata', () => console.log('METADATA OK:', t.name, 'hash=' + t.infoHash, 'files=' + (t.files || []).length));
    t.on('ready', () => console.log('READY:', f));
    t.on('done', () => console.log('DONE:', f));
  }

  setInterval(() => {
    console.log(
      'ALIVE t=' + Math.round(process.uptime()) + 's torrents=' + client.torrents.length +
      ' down=' + (client.downloadSpeed / 1024).toFixed(0) + 'KB/s' +
      ' up=' + (client.uploadSpeed / 1024).toFixed(0) + 'KB/s'
    );
  }, 5000);

  setTimeout(() => {
    console.log('TEST FINISHED WITHOUT CRASH');
    client.destroy(() => process.exit(0));
  }, 45000);
})();
