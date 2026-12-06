const q = new URLSearchParams(location.search);
const hash = q.get('hash');
const index = Number(q.get('index'));
const name = q.get('name') || '';
const AUDIO = ['mp3', 'flac', 'ogg', 'wav', 'm4a', 'm4b'];

document.getElementById('name').textContent = name;

window.api.streamUrl(hash, index).then((url) => {
  if (!url) { msg('Потоковый сервер недоступен'); return; }
  const ext = (name.split('.').pop() || '').toLowerCase();
  const el = document.getElementById(AUDIO.includes(ext) ? 'audioPlayer' : 'player');
  el.style.display = 'block';
  el.src = url;
  el.onerror = () => msg('Формат не поддерживается встроенным плеером. Дождитесь конца загрузки и откройте файл в системном плеере.');
  el.onloadeddata = () => msg('');
});

function msg(t) { document.getElementById('msg').textContent = t; }

document.addEventListener('keydown', (e) => {
  const el = document.querySelector('video, audio');
  if (!el) return;
  if (e.key === ' ') { e.preventDefault(); el.paused ? el.play() : el.pause(); }
  if (e.key === 'ArrowRight') el.currentTime += 10;
  if (e.key === 'ArrowLeft') el.currentTime -= 10;
});
