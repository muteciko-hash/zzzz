const AUDIO_REGEX = /\.(mp3|flac|m4a|aac|ogg|wav|opus|alac)$/i;

const State = {
  apiKey: localStorage.getItem('torbox_api_key') || '',
  library: [],
  queue: [],
  currentIndex: -1,
  currentTrack: null,
  isPlaying: false,
  activeCover: ''
};

const audio = new Audio();
audio.preload = 'metadata';

// --- YARDIMCI FONKSİYONLAR ---
function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

function formatTime(sec) {
  if (!sec || isNaN(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function getFileFormat(filename) {
  const match = filename.match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toUpperCase() : 'AUDIO';
}

function cleanFileName(path) {
  const name = path.split('/').pop() || path;
  return name.replace(AUDIO_REGEX, '');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('show'), 2800);
}

// --- API İSTEKLERİ ---
async function apiCall(params, options = {}) {
  const url = `/api/proxy?${new URLSearchParams(params).toString()}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(State.apiKey ? { Authorization: `Bearer ${State.apiKey}` } : {}),
    ...(options.headers || {})
  };
  const res = await fetch(url, { ...options, headers });
  return res.json();
}

// --- KÜTÜPHANE İŞLEMLERİ ---
async function loadLibrary(silent = false) {
  const listEl = document.getElementById('library-list');
  if (!State.apiKey) {
    listEl.innerHTML = `<div class="empty-box">Başlamak için Ayarlar sekmesinden TorBox API anahtarını gir.</div>`;
    return;
  }

  if (!silent) {
    listEl.innerHTML = `<div class="empty-box">TorBox kütüphanesi yükleniyor...</div>`;
  }

  try {
    const res = await apiCall({ action: 'torbox_list' });
    if (!res.success && !Array.isArray(res.data)) {
      listEl.innerHTML = `<div class="empty-box">Hata: ${res.detail || res.error || 'Kütüphane alınamadı'}</div>`;
      return;
    }

    const items = Array.isArray(res.data) ? res.data : [];
    const musicItems = items.map(torrent => {
      const files = (torrent.files || [])
        .filter(f => AUDIO_REGEX.test(f.name || f.short_name || ''))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));
      return { ...torrent, audioFiles: files };
    }).filter(t => t.audioFiles.length > 0 || !t.download_finished);

    State.library = musicItems;
    renderLibrary();
  } catch (err) {
    listEl.innerHTML = `<div class="empty-box">Bağlantı hatası: ${err.message}</div>`;
  }
}

function renderLibrary() {
  const listEl = document.getElementById('library-list');
  if (!State.library.length) {
    listEl.innerHTML = `<div class="empty-box">Henüz ses dosyası içeren bir TorBox kaydın yok. Arama sekmesinden albüm veya şarkı ekleyebilirsin.</div>`;
    return;
  }

  listEl.innerHTML = State.library.map((item, idx) => {
    const ready = item.download_finished || item.cached;
    const progress = Math.round((item.progress || 0) * 100);
    const badge = ready
      ? `<span class="badge ready">HAZIR (${item.audioFiles.length} parça)</span>`
      : `<span class="badge pending">İNDİRİLİYOR %${progress}</span>`;

    const tracksHtml = item.audioFiles.map((file, fIdx) => {
      const title = cleanFileName(file.short_name || file.name);
      const fmt = getFileFormat(file.name || '');
      const isCurrent = State.currentTrack && State.currentTrack.torrentId === item.id && State.currentTrack.fileId === file.id;

      return `
        <button class="track-row ${isCurrent ? 'active' : ''}" onclick="window.TorMusic.playFromLibrary(${idx}, ${fIdx})">
          <div class="track-num">${fIdx + 1}</div>
          <div class="track-meta">
            <div class="track-title">${title}</div>
            <div class="track-sub">${fmt} • ${formatBytes(file.size)}</div>
          </div>
          <div class="track-play-icon">${isCurrent && State.isPlaying ? '❚❚' : '▶'}</div>
        </button>
      `;
    }).join('');

    return `
      <div class="album-card">
        <div class="album-header" onclick="this.parentElement.classList.toggle('open')">
          <div class="album-info">
            <div class="album-name">${item.name}</div>
            <div class="album-stats">${badge} • ${formatBytes(item.size)}</div>
          </div>
          <div class="chevron">▾</div>
        </div>
        <div class="track-list">${tracksHtml || '<div class="empty-sub">Dosya listesi bekleniyor...</div>'}</div>
      </div>
    `;
  }).join('');
}

// --- ARAMA MOTORU ---
async function searchMusic(queryText) {
  const query = (queryText || document.getElementById('search-input').value || '').trim();
  if (!query) return;

  document.getElementById('search-input').value = query;
  const resultsEl = document.getElementById('search-results');
  resultsEl.innerHTML = `<div class="empty-box">"${query}" aranıyor...</div>`;

  try {
    const data = await apiCall({ action: 'search', q: query });
    if (!data.ok) {
      resultsEl.innerHTML = `<div class="empty-box">Arama hatası: ${data.error}</div>`;
      return;
    }

    let html = '';

    // 1. Önerilen Albüm / Sanatçı Kartları (Tıklayınca FLAC/MP3 araması yapar)
    if (data.albums && data.albums.length > 0) {
      html += `<div class="section-label">Albümler & Listeler (Dokun ve Kaynak Bul)</div>`;
      html += `<div class="album-strip">`;
      for (const alb of data.albums) {
        const searchTerm = `${alb.artist} ${alb.title}`.replace(/"/g, '&quot;');
        html += `
          <button class="strip-card" onclick="window.TorMusic.selectAlbum('${searchTerm}', '${alb.cover}')">
            <img src="${alb.cover}" alt="" loading="lazy" />
            <div class="strip-title">${alb.title}</div>
            <div class="strip-artist">${alb.artist}</div>
          </button>
        `;
      }
      html += `</div>`;
    }

    // 2. Doğrudan TorBox'a Eklenebilir Müzik Kaynakları
    html += `<div class="section-label">Bulunan Ses Kaynakları (${data.torrents.length})</div>`;
    if (!data.torrents.length) {
      html += `<div class="empty-box">Eşleşen kaynak bulunamadı. Sanatçı veya albüm adını İngilizce/orijinal haliyle dene.</div>`;
    } else {
      html += data.torrents.map(t => {
        const isFlac = /flac/i.test(t.title);
        return `
          <div class="result-card">
            <div class="result-title">${t.title}</div>
            <div class="result-meta">
              <span class="tag ${isFlac ? 'flac' : ''}">${isFlac ? 'FLAC' : 'MP3/SES'}</span>
              <span>${formatBytes(t.size)}</span>
              <span>Seed: ${t.seeds}</span>
            </div>
            <button class="btn-add" onclick="window.TorMusic.addMagnet('${encodeURIComponent(t.magnet)}', this)">
              + TorBox'a Ekle
            </button>
          </div>
        `;
      }).join('');
    }

    resultsEl.innerHTML = html;
  } catch (err) {
    resultsEl.innerHTML = `<div class="empty-box">Arama başarısız: ${err.message}</div>`;
  }
}

async function addMagnet(encodedMagnet, btnEl) {
  if (!State.apiKey) {
    showToast('Önce Ayarlar sekmesinden API anahtarını gir!');
    switchTab('settings');
    return;
  }

  const magnet = decodeURIComponent(encodedMagnet);
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Ekleniyor...';
  }

  try {
    const res = await apiCall({ action: 'torbox_add' }, {
      method: 'POST',
      body: JSON.stringify({ magnet })
    });

    if (res.success) {
      showToast('TorBox kütüphanesine eklendi!');
      if (btnEl) btnEl.textContent = '✓ Eklendi';
      switchTab('library');
      await loadLibrary();
      // Önbellek işlenmesi için 4 saniye sonra sessiz yenileme
      setTimeout(() => loadLibrary(true), 4000);
    } else {
      showToast(res.detail || res.error || 'Eklenemedi');
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = '+ Tekrar Dene';
      }
    }
  } catch (err) {
    showToast('Bağlantı hatası');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = '+ Tekrar Dene';
    }
  }
}

// --- OYNATICI MOTORU ---
async function playFromLibrary(albumIndex, fileIndex) {
  const album = State.library[albumIndex];
  if (!album || !album.audioFiles[fileIndex]) return;

  State.queue = album.audioFiles.map(f => ({
    torrentId: album.id,
    fileId: f.id,
    title: cleanFileName(f.short_name || f.name),
    album: album.name,
    format: getFileFormat(f.name || ''),
    cover: State.activeCover || ''
  }));

  await playIndex(fileIndex);
}

async function playIndex(index) {
  if (index < 0 || index >= State.queue.length) return;
  const track = State.queue[index];
  State.currentIndex = index;
  State.currentTrack = track;
  updatePlayerUI();
  renderLibrary();

  try {
    showToast('Ses akışı hazırlanıyor...');
    const res = await apiCall({
      action: 'torbox_stream',
      torrent_id: track.torrentId,
      file_id: track.fileId
    });

    if (!res.success || !res.data) {
      showToast(res.detail || 'Dosya henüz hazır değil');
      return;
    }

    audio.src = res.data;
    await audio.play();
    State.isPlaying = true;
    updatePlayerUI();
    renderLibrary();
    updateMediaSession(track);
  } catch (err) {
    showToast('Oynatma hatası: ' + err.message);
  }
}

function togglePlay() {
  if (!audio.src) return;
  if (audio.paused) {
    audio.play();
  } else {
    audio.pause();
  }
}

function nextTrack() {
  if (State.currentIndex + 1 < State.queue.length) {
    playIndex(State.currentIndex + 1);
  }
}

function prevTrack() {
  if (audio.currentTime > 4) {
    audio.currentTime = 0;
  } else if (State.currentIndex > 0) {
    playIndex(State.currentIndex - 1);
  }
}

function seekTo(percent) {
  if (!audio.duration || isNaN(audio.duration)) return;
  audio.currentTime = (percent / 100) * audio.duration;
}

// Ses Olayları
audio.addEventListener('play', () => { State.isPlaying = true; updatePlayerUI(); renderLibrary(); });
audio.addEventListener('pause', () => { State.isPlaying = false; updatePlayerUI(); renderLibrary(); });
audio.addEventListener('ended', () => nextTrack());
audio.addEventListener('timeupdate', () => {
  const pct = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  const miniBar = document.getElementById('mini-progress');
  const fullSlider = document.getElementById('full-seek');
  const curTime = document.getElementById('time-current');
  const totTime = document.getElementById('time-total');

  if (miniBar) miniBar.style.width = `${pct}%`;
  if (fullSlider) fullSlider.value = pct;
  if (curTime) curTime.textContent = formatTime(audio.currentTime);
  if (totTime) totTime.textContent = formatTime(audio.duration);
});

function updatePlayerUI() {
  const t = State.currentTrack;
  const mini = document.getElementById('mini-player');
  if (!t || !mini) return;

  mini.classList.remove('hidden');
  document.getElementById('mini-title').textContent = t.title;
  document.getElementById('mini-sub').textContent = `${t.format} • ${t.album}`;
  document.getElementById('mini-play-btn').textContent = State.isPlaying ? '❚❚' : '▶';

  document.getElementById('full-title').textContent = t.title;
  document.getElementById('full-album').textContent = t.album;
  document.getElementById('full-badge').textContent = t.format;
  document.getElementById('full-play-btn').textContent = State.isPlaying ? '❚❚' : '▶';
}

function updateMediaSession(track) {
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.album,
      album: 'TorMusic'
    });
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('previoustrack', prevTrack);
    navigator.mediaSession.setActionHandler('nexttrack', nextTrack);
  }
}

// --- SEKME VE AYAR YÖNETİMİ ---
function switchTab(tabName) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

  document.getElementById(`view-${tabName}`).classList.add('active');
  document.querySelector(`.nav-btn[data-tab="${tabName}"]`).classList.add('active');
}

async function saveAndTestApi() {
  const input = document.getElementById('api-key-input');
  const statusEl = document.getElementById('api-status');
  const key = input.value.trim();

  if (!key) {
    statusEl.textContent = 'Lütfen geçerli bir TorBox API anahtarı gir.';
    statusEl.className = 'status-msg err';
    return;
  }

  State.apiKey = key;
  localStorage.setItem('torbox_api_key', key);
  statusEl.textContent = 'Bağlantı test ediliyor...';
  statusEl.className = 'status-msg';

  try {
    const res = await apiCall({ action: 'torbox_list' });
    if (res.success || Array.isArray(res.data)) {
      statusEl.textContent = '✓ TorBox bağlantısı başarılı! Kütüphane hazır.';
      statusEl.className = 'status-msg ok';
      loadLibrary();
    } else {
      statusEl.textContent = `✕ Hata: ${res.detail || res.error || 'Anahtar geçersiz'}`;
      statusEl.className = 'status-msg err';
    }
  } catch (err) {
    statusEl.textContent = `✕ Proxy hatası: ${err.message}`;
    statusEl.className = 'status-msg err';
  }
}

// Dışarıya açık arayüz köprüsü (Yeni tasarım giydirilirken burası kullanılır)
window.TorMusic = {
  switchTab,
  loadLibrary,
  searchMusic,
  selectAlbum: (term, cover) => {
    State.activeCover = cover || '';
    searchMusic(term);
  },
  addMagnet,
  playFromLibrary,
  togglePlay,
  nextTrack,
  prevTrack,
  seekTo,
  saveAndTestApi,
  toggleFullPlayer: (open) => {
    document.getElementById('full-player').classList.toggle('open', open);
  }
};

// Başlangıç
document.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('api-key-input');
  if (input && State.apiKey) input.value = State.apiKey;

  document.getElementById('search-form').addEventListener('submit', e => {
    e.preventDefault();
    searchMusic();
  });

  if (State.apiKey) {
    loadLibrary();
  } else {
    switchTab('settings');
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
});
