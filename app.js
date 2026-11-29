const AUDIO_REGEX = /\.(mp3|flac|m4a|aac|ogg|wav|opus|alac)$/i;

const State = {
  apiKey: localStorage.getItem('torbox_api_key') || '',
  library: [],
  queue: [],
  currentIndex: -1,
  currentTrack: null,
  isPlaying: false,
  activeCover: '',
  lastSearchData: null,
  searchFilter: 'all'
};

const audio = new Audio();
audio.preload = 'metadata';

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

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove('show'), 2800);
}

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

// --- KÜTÜPHANE ---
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
      listEl.innerHTML = `<div class="empty-box">Hata: ${escapeHtml(res.detail || res.error || 'Kütüphane alınamadı')}</div>`;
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
    listEl.innerHTML = `<div class="empty-box">Bağlantı hatası: ${escapeHtml(err.message)}</div>`;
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
      const title = escapeHtml(cleanFileName(file.short_name || file.name));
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
            <div class="album-name">${escapeHtml(item.name)}</div>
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
  State.searchFilter = 'all';
  const resultsEl = document.getElementById('search-results');
  resultsEl.scrollTop = 0;
  resultsEl.innerHTML = `<div class="empty-box">"${escapeHtml(query)}" tüm kaynaklarda aranıyor...</div>`;

  try {
    const data = await apiCall({ action: 'search', q: query });
    if (!data.ok) {
      resultsEl.innerHTML = `<div class="empty-box">Arama hatası: ${escapeHtml(data.error)}</div>`;
      return;
    }

    State.lastSearchData = data;
    renderSearchResults();
  } catch (err) {
    resultsEl.innerHTML = `<div class="empty-box">Arama başarısız: ${escapeHtml(err.message)}</div>`;
  }
}

function setSearchFilter(filter) {
  State.searchFilter = filter;
  renderSearchResults();
}

function renderSearchResults() {
  const data = State.lastSearchData;
  const resultsEl = document.getElementById('search-results');
  if (!data) return;

  let html = '';

  // 1. Eşleşen Şarkılar (Şarkı adından albüm kaynağı bulmak için)
  if (data.tracks && data.tracks.length > 0) {
    html += `<div class="section-label">Şarkılar (Dokun ve Albüm Kaynağını Getir)</div>`;
    for (const tr of data.tracks.slice(0, 5)) {
      const targetQuery = encodeURIComponent(`${tr.artist} ${tr.album || tr.title}`);
      const coverEnc = encodeURIComponent(tr.cover || '');
      html += `
        <button class="song-hit" onclick="window.TorMusic.selectAlbumEnc('${targetQuery}', '${coverEnc}')">
          <img src="${escapeHtml(tr.cover)}" alt="" loading="lazy" />
          <div class="song-hit-info">
            <div class="song-hit-title">${escapeHtml(tr.title)}</div>
            <div class="song-hit-sub">${escapeHtml(tr.artist)} • ${escapeHtml(tr.album)}</div>
          </div>
          <div class="song-hit-action">Albümü Bul ›</div>
        </button>
      `;
    }
  }

  // 2. Hazır Çalma Listeleri
  if (data.playlists && data.playlists.length > 0) {
    html += `<div class="section-label">Çalma Listeleri (İçeriği Gör)</div>`;
    html += `<div class="album-strip">`;
    for (const pl of data.playlists) {
      const titleEnc = encodeURIComponent(pl.title);
      html += `
        <button class="strip-card" onclick="window.TorMusic.openPlaylist('${pl.id}', '${titleEnc}')">
          <img src="${escapeHtml(pl.cover)}" alt="" loading="lazy" />
          <div class="strip-title">${escapeHtml(pl.title)}</div>
          <div class="strip-artist">${pl.trackCount} şarkı</div>
        </button>
      `;
    }
    html += `</div>`;
    html += `<div id="playlist-drawer"></div>`;
  }

  // 3. Albümler
  if (data.albums && data.albums.length > 0) {
    html += `<div class="section-label">Albümler</div>`;
    html += `<div class="album-strip">`;
    for (const alb of data.albums) {
      const searchEnc = encodeURIComponent(`${alb.artist} ${alb.title}`);
      const coverEnc = encodeURIComponent(alb.cover || '');
      html += `
        <button class="strip-card" onclick="window.TorMusic.selectAlbumEnc('${searchEnc}', '${coverEnc}')">
          <img src="${escapeHtml(alb.cover)}" alt="" loading="lazy" />
          <div class="strip-title">${escapeHtml(alb.title)}</div>
          <div class="strip-artist">${escapeHtml(alb.artist)}</div>
        </button>
      `;
    }
    html += `</div>`;
  }

  // 4. TorBox'a Eklenebilir Kaynaklar + Hızlı Filtreler
  let filteredTorrents = data.torrents || [];
  if (State.searchFilter === 'flac') {
    filteredTorrents = filteredTorrents.filter(t => /flac|alac|wav|lossless/i.test(t.title));
  } else if (State.searchFilter === 'pack') {
    filteredTorrents = filteredTorrents.filter(t => /discography|collection|greatest|hits|anthology|complete|va\s*-/i.test(t.title) || t.size > 300 * 1024 * 1024);
  }

  const currentQ = encodeURIComponent(document.getElementById('search-input').value.trim());

  html += `<div class="section-label">TorBox Ses Kaynakları (${filteredTorrents.length})</div>`;
  html += `
    <div class="filter-row">
      <button class="chip-btn ${State.searchFilter === 'all' ? 'active' : ''}" onclick="window.TorMusic.setSearchFilter('all')">Tümü (${data.torrents.length})</button>
      <button class="chip-btn ${State.searchFilter === 'flac' ? 'active' : ''}" onclick="window.TorMusic.setSearchFilter('flac')">Sadece FLAC</button>
      <button class="chip-btn ${State.searchFilter === 'pack' ? 'active' : ''}" onclick="window.TorMusic.setSearchFilter('pack')">Diskografi / Paket</button>
      <button class="chip-btn" onclick="window.TorMusic.searchDiscography('${currentQ}')">+ Diskografi Ara</button>
    </div>
  `;

  if (!filteredTorrents.length) {
    html += `<div class="empty-box">Bu filtrede kaynak bulunamadı. Yukarıdaki şarkı veya albüm kartlarına dokunarak daha geniş arama yapabilirsin.</div>`;
  } else {
    html += filteredTorrents.map(t => {
      const isFlac = /flac|alac|wav|lossless/i.test(t.title);
      return `
        <div class="result-card">
          <div class="result-title">${escapeHtml(t.title)}</div>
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
}

async function openPlaylist(playlistId, encodedTitle) {
  const drawer = document.getElementById('playlist-drawer');
  if (!drawer) return;

  const title = decodeURIComponent(encodedTitle);
  drawer.innerHTML = `<div class="empty-box">"${escapeHtml(title)}" listesi yükleniyor...</div>`;

  try {
    const res = await apiCall({ action: 'playlist_tracks', playlist_id: playlistId });
    if (!res.ok || !res.tracks.length) {
      drawer.innerHTML = `<div class="empty-box">Liste içeriği alınamadı.</div>`;
      return;
    }

    const rows = res.tracks.map((tr, i) => {
      const qEnc = encodeURIComponent(`${tr.artist} ${tr.album || tr.title}`);
      const cEnc = encodeURIComponent(tr.cover || '');
      return `
        <button class="song-hit" onclick="window.TorMusic.selectAlbumEnc('${qEnc}', '${cEnc}')">
          <div class="track-num">${i + 1}</div>
          <div class="song-hit-info">
            <div class="song-hit-title">${escapeHtml(tr.title)}</div>
            <div class="song-hit-sub">${escapeHtml(tr.artist)}</div>
          </div>
          <div class="song-hit-action">Bul ›</div>
        </button>
      `;
    }).join('');

    drawer.innerHTML = `
      <div class="playlist-panel">
        <div class="playlist-panel-head">
          <span>♫ ${escapeHtml(title)}</span>
          <button class="chip-btn" onclick="document.getElementById('playlist-drawer').innerHTML=''">Kapat ✕</button>
        </div>
        ${rows}
      </div>
    `;
  } catch (err) {
    drawer.innerHTML = `<div class="empty-box">Hata: ${escapeHtml(err.message)}</div>`;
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

// --- OYNATICI ---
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

window.TorMusic = {
  switchTab,
  loadLibrary,
  searchMusic,
  setSearchFilter,
  openPlaylist,
  selectAlbumEnc: (encTerm, encCover) => {
    State.activeCover = decodeURIComponent(encCover || '');
    searchMusic(decodeURIComponent(encTerm));
  },
  searchDiscography: (encQ) => {
    const base = decodeURIComponent(encQ || '');
    if (base) searchMusic(`${base} discography`);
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
