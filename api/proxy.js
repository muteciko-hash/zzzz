module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { action, q, torrent_id, file_id } = req.query;
  const authHeader = req.headers.authorization || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();

  try {
    // 1. Bağlantı Testi
    if (action === 'ping') {
      return res.status(200).json({ ok: true, message: 'Vercel Proxy aktif' });
    }

    // 2. TorBox Kütüphanesini Getir
    if (action === 'torbox_list') {
      if (!token) return res.status(401).json({ ok: false, error: 'API anahtarı eksik' });

      const response = await fetch('https://api.torbox.app/v1/api/torrents/mylist?bypass_cache=true', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await response.json();
      return res.status(response.status).json(data);
    }

    // 3. TorBox'a Magnet Ekle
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

    // 4. Ses Dosyası İçin Doğrudan Akış Linki Al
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

    // 5. Müzik, Albüm ve Çalma Listesi Arama Motoru
    if (action === 'search') {
      if (!q) return res.status(400).json({ ok: false, error: 'Arama kelimesi boş' });

      const trackers = [
        'udp://tracker.opentrackr.org:1337/announce',
        'udp://open.stealth.si:80/announce',
        'udp://tracker.torrent.eu.org:451/announce',
        'udp://tracker.bittor.pw:1337/announce'
      ].map(t => `&tr=${encodeURIComponent(t)}`).join('');

      const [apibayRes, tcsvRes, itunesRes] = await Promise.allSettled([
        fetch(`https://apibay.org/q.php?q=${encodeURIComponent(q)}&cat=100`).then(r => r.json()),
        fetch(`https://torrents-csv.com/service/search?q=${encodeURIComponent(q)}&size=25`).then(r => r.json()),
        fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=10`).then(r => r.json())
      ]);

      const torrents = [];
      const seenHashes = new Set();

      // APIBay Müzik Kategorisi Sonuçları
      if (apibayRes.status === 'fulfilled' && Array.isArray(apibayRes.value)) {
        for (const item of apibayRes.value) {
          if (!item.info_hash || item.id === '0') continue;
          const hash = item.info_hash.toLowerCase();
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);

          torrents.push({
            title: item.name,
            hash,
            magnet: `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(item.name)}${trackers}`,
            size: Number(item.size) || 0,
            seeds: Number(item.seeders) || 0,
            source: 'AudioDB'
          });
        }
      }

      // Torrents-CSV Sonuçları
      if (tcsvRes.status === 'fulfilled' && Array.isArray(tcsvRes.value?.torrents)) {
        for (const item of tcsvRes.value.torrents) {
          if (!item.infohash) continue;
          const hash = item.infohash.toLowerCase();
          if (seenHashes.has(hash)) continue;
          seenHashes.add(hash);

          torrents.push({
            title: item.name,
            hash,
            magnet: `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(item.name)}${trackers}`,
            size: Number(item.size_bytes) || 0,
            seeds: Number(item.seeders) || 0,
            source: 'CSV'
          });
        }
      }

      // Seed sayısına göre sırala
      torrents.sort((a, b) => b.seeds - a.seeds);

      // Albüm Kapakları ve Sanatçı Bilgileri
      const albums = [];
      if (itunesRes.status === 'fulfilled' && Array.isArray(itunesRes.value?.results)) {
        for (const alb of itunesRes.value.results) {
          albums.push({
            artist: alb.artistName,
            title: alb.collectionName,
            cover: (alb.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
            trackCount: alb.trackCount,
            year: alb.releaseDate ? alb.releaseDate.slice(0, 4) : ''
          });
        }
      }

      return res.status(200).json({ ok: true, torrents, albums });
    }

    return res.status(400).json({ ok: false, error: 'Geçersiz işlem (action)' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Sunucu hatası' });
  }
};
