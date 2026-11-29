const VIDEO_REGEX = /\b(1080p|720p|2160p|4k|x264|x265|h264|h265|hevc|webrip|web-dl|bluray|brrip|dvdrip|hdcam|mkv|avi|mp4|s0\d|e0\d|season|episode|xvid)\b/i;

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { action, q, torrent_id, file_id, playlist_id } = req.query;
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();

  try {
    if (action === 'ping') {
      return res.status(200).json({ ok: true, message: 'Vercel Proxy aktif' });
    }

    if (action === 'torbox_list') {
      if (!token) return res.status(401).json({ ok: false, error: 'API anahtarı eksik' });

      const response = await fetch('https://api.torbox.app/v1/api/torrents/mylist?bypass_cache=true', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await response.json();
      return res.status(response.status).json(data);
    }

    if (action === 'torbox_add') {
      if (!token) return res.status(401).json({ ok: false, error: 'API anahtarı eksik' });

      let bodyData = req.body;
      if (typeof bodyData === 'string') {
        try { bodyData = JSON.parse(bodyData); } catch (_) {}
      }
      const magnet = bodyData?.magnet;
      if (!magnet) return res.status(400).json({ ok: false, error: 'Magnet linki bulunamadı' });

      const params = new URLSearchParams();
      params.append('magnet', magnet);
      params.append('seed', '1');
      params.append('allow_zip', 'false');

      const response = await fetch('https://api.torbox.app/v1/api/torrents/createtorrent', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.toString()
      });
      const data = await response.json();
      return res.status(response.status).json(data);
    }

    if (action === 'torbox_stream') {
      if (!token) return res.status(401).json({ ok: false, error: 'API anahtarı eksik' });
      if (!torrent_id || file_id === undefined) {
        return res.status(400).json({ ok: false, error: 'Dosya bilgisi eksik' });
      }

      const url = `https://api.torbox.app/v1/api/torrents/requestdl?token=${encodeURIComponent(token)}&torrent_id=${encodeURIComponent(torrent_id)}&file_id=${encodeURIComponent(file_id)}&zip_link=false`;
      const response = await fetch(url);
      const data = await response.json();
      return res.status(response.status).json(data);
    }

    // Çalma Listesi İçeriğini Getir
    if (action === 'playlist_tracks') {
      if (!playlist_id) return res.status(400).json({ ok: false, error: 'Liste ID eksik' });

      const response = await fetch(`https://api.deezer.com/playlist/${encodeURIComponent(playlist_id)}/tracks?limit=50`);
      const data = await response.json();
      const tracks = Array.isArray(data?.data) ? data.data.map(t => ({
        title: t.title,
        artist: t.artist?.name || '',
        album: t.album?.title || '',
        cover: t.album?.cover_medium || ''
      })) : [];

      return res.status(200).json({ ok: true, tracks });
    }

    // Çok Kaynaklı Müzik, Şarkı ve Liste Arama Motoru
    if (action === 'search') {
      if (!q) return res.status(400).json({ ok: false, error: 'Arama kelimesi boş' });

      const trackers = [
        'udp://tracker.opentrackr.org:1337/announce',
        'udp://open.stealth.si:80/announce',
        'udp://tracker.torrent.eu.org:451/announce',
        'udp://tracker.bittor.pw:1337/announce',
        'udp://open.demonii.com:1337/announce'
      ].map(t => `&tr=${encodeURIComponent(t)}`).join('');

      const [apibayAll, apibayAudio, tcsvRes, dzTracksRes, dzPlaylistsRes, itunesRes] = await Promise.allSettled([
        fetch(`https://apibay.org/q.php?q=${encodeURIComponent(q)}`).then(r => r.json()),
        fetch(`https://apibay.org/q.php?q=${encodeURIComponent(q)}&cat=100`).then(r => r.json()),
        fetch(`https://torrents-csv.com/service/search?q=${encodeURIComponent(q)}&size=50`).then(r => r.json()),
        fetch(`https://api.deezer.com/search/track?q=${encodeURIComponent(q)}&limit=10`).then(r => r.json()),
        fetch(`https://api.deezer.com/search/playlist?q=${encodeURIComponent(q)}&limit=10`).then(r => r.json()),
        fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=10`).then(r => r.json())
      ]);

      const torrents = [];
      const seenHashes = new Set();

      const addApiBayItems = (resObj, skipVideoFilter) => {
        if (resObj.status !== 'fulfilled' || !Array.isArray(resObj.value)) return;
        for (const item of resObj.value) {
          if (!item.info_hash || item.id === '0') continue;
          if (!skipVideoFilter && VIDEO_REGEX.test(item.name || '')) continue;
          const hash = item.info_hash.toLowerCase();
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);

          torrents.push({
            title: item.name,
            hash,
            magnet: `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(item.name)}${trackers}`,
            size: Number(item.size) || 0,
            seeds: Number(item.seeders) || 0,
            source: 'SourceA'
          });
        }
      };

      // Önce müzik kategorisi, ardından tüm kategorilerdeki müzik sonuçları
      addApiBayItems(apibayAudio, true);
      addApiBayItems(apibayAll, false);

      // Torrents-CSV (50 sonuca çıkarıldı)
      if (tcsvRes.status === 'fulfilled' && Array.isArray(tcsvRes.value?.torrents)) {
        for (const item of tcsvRes.value.torrents) {
          if (!item.infohash) continue;
          if (VIDEO_REGEX.test(item.name || '')) continue;
          const hash = item.infohash.toLowerCase();
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);

          torrents.push({
            title: item.name,
            hash,
            magnet: `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(item.name)}${trackers}`,
            size: Number(item.size_bytes) || 0,
            seeds: Number(item.seeders) || 0,
            source: 'SourceB'
          });
        }
      }

      torrents.sort((a, b) => b.seeds - a.seeds);

      // Eşleşen Tekil Şarkılar (Şarkıdan Albüm Bulma İçin)
      const tracks = [];
      if (dzTracksRes.status === 'fulfilled' && Array.isArray(dzTracksRes.value?.data)) {
        for (const tr of dzTracksRes.value.data) {
          tracks.push({
            title: tr.title,
            artist: tr.artist?.name || '',
            album: tr.album?.title || '',
            cover: tr.album?.cover_medium || ''
          });
        }
      }

      // Eşleşen Hazır Çalma Listeleri
      const playlists = [];
      if (dzPlaylistsRes.status === 'fulfilled' && Array.isArray(dzPlaylistsRes.value?.data)) {
        for (const pl of dzPlaylistsRes.value.data) {
          playlists.push({
            id: pl.id,
            title: pl.title,
            trackCount: pl.nb_tracks || 0,
            cover: pl.picture_medium || ''
          });
        }
      }

      // Albümler
      const albums = [];
      if (itunesRes.status === 'fulfilled' && Array.isArray(itunesRes.value?.results)) {
        for (const alb of itunesRes.value.results) {
          albums.push({
            artist: alb.artistName,
            title: alb.collectionName,
            cover: (alb.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
            trackCount: alb.trackCount
          });
        }
      }

      return res.status(200).json({ ok: true, torrents, tracks, playlists, albums });
    }

    return res.status(400).json({ ok: false, error: 'Geçersiz işlem (action)' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Sunucu hatası' });
  }
};
