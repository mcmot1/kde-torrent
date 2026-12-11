const q = new URLSearchParams(location.search);
const hash = q.get('hash');
const index = Number(q.get('index'));
const name = q.get('name') || '';
const AUDIO = ['mp3', 'flac', 'ogg', 'wav', 'm4a', 'm4b'];
const ext = (name.split('.').pop() || '').toLowerCase();
const media = document.getElementById(AUDIO.includes(ext) ? 'audioPlayer' : 'player');

document.getElementById('name').textContent = name;

window.api.streamUrl(hash, index).then((url) => {
  if (!url) { msg('Потоковый сервер недоступен'); return; }
  media.style.display = 'block';
  media.onerror = () => msg('Формат не поддерживается встроенным плеером. Дождитесь конца загрузки и откройте файл в системном плеере.');
  media.onloadeddata = () => msg('');
  media.src = url;
});

function msg(t) { document.getElementById('msg').textContent = t; }

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || !media.hasAttribute('src') || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === ' ') {
    e.preventDefault();
    if (e.repeat) return;
    if (media.paused) media.play().catch(() => msg('Не удалось запустить воспроизведение.'));
    else media.pause();
  } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    if (!Number.isFinite(media.duration)) return;
    e.preventDefault();
    const offset = e.key === 'ArrowRight' ? 10 : -10;
    media.currentTime = Math.max(0, Math.min(media.currentTime + offset, media.duration));
  }
});
