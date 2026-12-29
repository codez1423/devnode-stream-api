/**
 * Devnode Multi-Provider Direct Stream API (Hugging Face Spaces - cpu-basic)
 * - Ghost Mode: returns empty 404 without valid X-TubPro-Key
 * - Only 2 endpoints: GET /health & GET /stream
 * - Multi-provider parallel resolution: AllMovieLand + Toonstream + MoviesDrive + 4KHDHub
 * - Smart Best-Choose ranking: Direct .m3u8 > Direct .mp4/CDN, Hindi/Multi-Audio first, Quality score
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import nodePath from 'node:path';

const PUBLIC_DIR = nodePath.resolve('./public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStaticSpa(reqPath, res) {
  if (!fs.existsSync(PUBLIC_DIR)) return false;
  const clean = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = nodePath.resolve(PUBLIC_DIR, `.${clean}`);
  if (resolved.startsWith(PUBLIC_DIR) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    const ext = nodePath.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    fs.createReadStream(resolved).pipe(res);
    return true;
  }
  if (!nodePath.extname(reqPath)) {
    const indexFile = nodePath.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(indexFile)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      fs.createReadStream(indexFile).pipe(res);
      return true;
    }
  }
  return false;
}

const PORT = parseInt(process.env.PORT || '7860', 10);
const API_SECRET = process.env.API_SECRET || '';
const TMDB_API_KEY = process.env.TMDB_API_KEY || '';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DOMAINS_JSON_URL = 'https://raw.githubusercontent.com/phisher98/Utils/refs/heads/main/domains.json';

let cachedDomains = {
  moviesdrive: 'https://new7.moviesdrive.cyou',
  '4khdhub': 'https://4khdhub.lol',
  toonstream: 'https://toonstream.us',
};
let domainsAt = 0;

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function sendGhost404(res) {
  res.writeHead(404, {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end();
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-TubPro-Key',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data, null, 2));
}

function decodeHtml(str = '') {
  return str
    .replace(/&amp;|&#038;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function stripTags(str = '') {
  return decodeHtml(str.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function normalizeTitle(s = '') {
  return String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:19|20)\d{2}\)/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractYear(text = '') {
  const m = String(text).match(/\b(19\d{2}|20\d{2})\b/);
  return m ? parseInt(m[1], 10) : 0;
}

function rot13(str) {
  return str.replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

function decodeB64(str) {
  try {
    const clean = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
    return Buffer.from(clean + pad, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

async function getDomains() {
  if (Date.now() - domainsAt < 30 * 60 * 1000) return cachedDomains;
  try {
    const r = await fetch(DOMAINS_JSON_URL, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const j = await r.json();
      if (j.moviesdrive) cachedDomains.moviesdrive = j.moviesdrive.replace(/\/+$/, '');
      if (j['4khdhub']) cachedDomains['4khdhub'] = j['4khdhub'].replace(/\/+$/, '');
      if (j.toonstream) cachedDomains.toonstream = j.toonstream.replace(/\/+$/, '');
      domainsAt = Date.now();
    }
  } catch {}
  return cachedDomains;
}

async function resolveMeta({ tmdbId, imdbId, title, isTv, year }) {
  if (tmdbId && TMDB_API_KEY) {
    try {
      const kind = isTv ? 'tv' : 'movie';
      const r = await fetch(`https://api.themoviedb.org/3/${kind}/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(TMDB_API_KEY)}&append_to_response=external_ids&language=en-US`, {
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) {
        const j = await r.json();
        return {
          title: isTv ? (j.name || title) : (j.title || title),
          originalTitle: isTv ? (j.original_name || '') : (j.original_title || ''),
          year: year || parseInt(((isTv ? j.first_air_date : j.release_date) || '').slice(0, 4), 10) || 0,
          imdbId: imdbId || j.imdb_id || j.external_ids?.imdb_id || '',
        };
      }
    } catch {}
  }
  return { title: title || '', originalTitle: '', year: year || 0, imdbId: imdbId || '' };
}

async function resolveHubCloudDirect(rawUrl, referer = '') {
  try {
    let targetUrl = rawUrl;
    if (/greenmotors/i.test(rawUrl)) {
      const gm = await fetch(rawUrl, { headers: { 'User-Agent': BROWSER_UA, Referer: referer }, redirect: 'follow', signal: AbortSignal.timeout(5000) });
      if (!gm.ok) return null;
      const html = await gm.text();
      const m = html.match(/s\('o','([^']+)'/);
      if (!m) return null;
      const parsed = JSON.parse(decodeB64(rot13(decodeB64(decodeB64(m[1])))));
      targetUrl = decodeB64(parsed?.o || '');
    }
    if (!targetUrl.startsWith('http')) return null;

    let phpUrl = targetUrl;
    if (!/hubcloud\.php/i.test(targetUrl)) {
      const hc = await fetch(targetUrl, { headers: { 'User-Agent': BROWSER_UA }, redirect: 'follow', signal: AbortSignal.timeout(8000) });
      if (!hc.ok) return null;
      const hcHtml = await hc.text();
      const pm = hcHtml.match(/https?:\/\/[^\s"'<>]+hubcloud\.php[^\s"'<>]*/i);
      if (!pm) {
        const early = hcHtml.match(/https?:\/\/[^\s"'<>]+(?:workers\.dev|pixeldrain\.dev|r2\.dev|fsl\.[^\s"'<>]+)[^\s"'<>]*/i);
        return early ? decodeHtml(early[0]) : null;
      }
      phpUrl = decodeHtml(pm[0]);
    }
    const dl = await fetch(phpUrl, { headers: { 'User-Agent': BROWSER_UA, Referer: targetUrl }, redirect: 'follow', signal: AbortSignal.timeout(8000) });
    if (!dl.ok) return null;
    const dlHtml = await dl.text();
    const cdns = [...new Set([...dlHtml.matchAll(/https?:\/\/[^\s"'<>]+(?:workers\.dev|pixeldrain\.dev|r2\.dev|fsl\.[^\s"'<>]+|r2\.cloudflarestorage\.com[^\s"'<>]*|\.mp4|\.mkv)[^\s"'<>]*/gi)].map(m => decodeHtml(m[0])))].filter(u => !/\.(zip|rar|7z|srt)(\?|$)/i.test(u));
    const inline = cdns.find(u => !/response-content-disposition=attachment/i.test(u) && /(?:workers\.dev|pixeldrain\.dev|r2\.dev|fsl\.|\.mp4)/i.test(u));
    return inline || cdns[0] || null;
  } catch {
    return null;
  }
}

// Provider 1: AllMovieLand (Direct .m3u8 via IMDb ID)
async function queryAllMovieLand({ imdbId, isTv, season, episode }) {
  if (!imdbId) return [];
  const PLAYER_BASE = 'https://shedv455ess.com';
  const playUrl = `${PLAYER_BASE}/play/f${encodeURIComponent(imdbId)}?d=allmovielandapp.app`;
  try {
    const playRes = await fetch(playUrl, { headers: { 'User-Agent': BROWSER_UA, Referer: 'https://allmovielandapp.app/' }, signal: AbortSignal.timeout(7000) });
    if (!playRes.ok) return [];
    const cookies = (playRes.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
    const html = await playRes.text();
    const p3Match = html.match(/let\s+p3\s*=\s*(\{.*?\});/);
    if (!p3Match) return [];
    const p3 = JSON.parse(p3Match[1]);
    const postHdrs = { 'User-Agent': BROWSER_UA, Accept: '*/*', Origin: PLAYER_BASE, Referer: playUrl, 'X-CSRF-TOKEN': p3.key, ...(cookies ? { Cookie: cookies } : {}) };
    const plRes = await fetch(p3.file, { method: 'POST', headers: postHdrs, body: '', signal: AbortSignal.timeout(7000) });
    if (!plRes.ok) return [];
    const plJson = await plRes.json();
    const tracks = [];
    for (const item of Array.isArray(plJson) ? plJson : []) {
      if (typeof item?.file === 'string' && item.file) tracks.push({ lang: item.title || 'Default', file: item.file });
      else if (isTv && Array.isArray(item?.folder)) {
        const seNum = parseInt(String(item.id || item.title || '').replace(/\D+/g, ''), 10);
        if (seNum && seNum !== season) continue;
        for (const ep of item.folder) {
          const epNum = parseInt(String(ep.episode || ep.id || ep.title || '').replace(/\D+/g, ''), 10);
          if (epNum && epNum !== episode) continue;
          if (typeof ep.file === 'string') tracks.push({ lang: ep.title || 'Default', file: ep.file });
          else if (Array.isArray(ep.folder)) {
            for (const tr of ep.folder) if (typeof tr.file === 'string') tracks.push({ lang: tr.title || 'Default', file: tr.file });
          }
        }
      }
    }
    const out = await Promise.all(tracks.slice(0, 5).map(async (tr) => {
      const fid = tr.file.startsWith('~') ? tr.file.slice(1) : tr.file;
      const r = await fetch(`${PLAYER_BASE}/playlist/${fid}.txt`, { method: 'POST', headers: postHdrs, body: '', signal: AbortSignal.timeout(5000) });
      if (!r.ok) return null;
      const m3u8 = (await r.text()).trim();
      if (!m3u8.startsWith('http')) return null;
      return { provider: 'AllMovieLand', name: `AllMovieLand (${tr.lang})`, url: m3u8, type: 'M3U8', lang: tr.lang, direct: true };
    }));
    return out.filter(Boolean);
  } catch {
    return [];
  }
}

// Provider 2: Toonstream (Direct .m3u8 via ravok/awstream/zephyrflick)
async function queryToonstream({ title, year, isTv, season, episode, domains }) {
  if (!title) return [];
  try {
    const base = domains.toonstream;
    const sRes = await fetch(`${base}/search/all?q=${encodeURIComponent(title)}`, { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(7000) });
    if (!sRes.ok) return [];
    const sJson = await sRes.json();
    const normT = normalizeTitle(title);
    const match = (sJson.data || []).find(it => {
      const isItemTv = it.type !== 'movie';
      if (isTv !== isItemTv) return false;
      const nt = normalizeTitle(it.title || '');
      return nt === normT || nt.startsWith(normT + ' ') || nt.includes(normT);
    });
    if (!match) return [];
    let targetPath = match.url;
    if (isTv) {
      const sp = await fetch(`${base}${match.url}`, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(7000) });
      if (!sp.ok) return [];
      const spHtml = await sp.text();
      const epPat = new RegExp(`href="([^"]*episode/[^"]*-${season}x${episode}/?)"`, 'i');
      const altPat = new RegExp(`href="([^"]*(?:s0?${season}[_-]?e0?${episode}|season-${season}-episode-${episode})[^"]*)"`, 'i');
      const em = spHtml.match(epPat) || spHtml.match(altPat);
      if (!em) return [];
      targetPath = em[1].startsWith('http') ? new URL(em[1]).pathname : em[1];
    }
    const tbUrl = `https://tooniboy.xyz${targetPath.startsWith('/') ? targetPath : '/' + targetPath}`;
    const tbRes = await fetch(tbUrl, { headers: { 'User-Agent': BROWSER_UA, Referer: 'https://tooniboy.xyz/' }, signal: AbortSignal.timeout(7000) });
    if (!tbRes.ok) return [];
    const tbHtml = await tbRes.text();
    const iframes = [...tbHtml.matchAll(/<iframe[^>]+(?:data-src|src)="([^"]+)"/gi)].map(m => decodeHtml(m[1]));
    const out = await Promise.all(iframes.map(async (u) => {
      if (!/(ravok\.buzz|awstream\.net|zephyrflick\.top)\/video\/([a-zA-Z0-9_-]+)/i.test(u)) return null;
      const parsed = new URL(u);
      const hash = parsed.pathname.match(/\/video\/([a-zA-Z0-9_-]+)/)?.[1];
      const r = await fetch(`${parsed.origin}/player/index.php?data=${hash}&do=getVideo`, {
        method: 'POST',
        headers: { 'User-Agent': BROWSER_UA, 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest', Origin: parsed.origin, Referer: u },
        body: new URLSearchParams({ hash, r: tbUrl }).toString(),
        signal: AbortSignal.timeout(6000),
      });
      if (!r.ok) return null;
      const j = await r.json();
      const m3u8 = j?.securedLink || j?.videoSource || '';
      return m3u8.startsWith('http') ? { provider: 'Toonstream', name: `Toonstream (${parsed.hostname})`, url: m3u8, type: 'M3U8', lang: 'Multi-Audio', direct: true } : null;
    }));
    return out.filter(Boolean);
  } catch {
    return [];
  }
}

// Provider 3: MoviesDrive (Direct HubCloud CDN via IMDb/Title + mdrive.lol archive)
async function queryMoviesDrive({ title, imdbId, year, domains }) {
  if (!title) return [];
  try {
    const base = domains.moviesdrive;
    const normT = normalizeTitle(title);
    const firstWord = normT.split(' ').find(w => w.length > 2) || normT;
    const queries = [...new Set([normT, firstWord].filter(Boolean))];

    let best = null;
    for (const q of queries) {
      const sRes = await fetch(`${base}/search.php?q=${encodeURIComponent(q)}&per_page=25`, {
        headers: { 'User-Agent': BROWSER_UA, Referer: `${base}/search.html` },
        signal: AbortSignal.timeout(7000),
      });
      if (!sRes.ok) continue;
      const sJson = await sRes.json();
      const hits = (sJson.hits || []).map(h => h.document).filter(Boolean);
      best = hits.find(d => imdbId && d.imdb_id === imdbId)
        || hits.find(d => (!year || Math.abs(year - extractYear(d.post_title)) <= 1) && normalizeTitle(d.post_title).includes(normT));
      if (best?.permalink) break;
    }
    if (!best?.permalink) return [];

    const pRes = await fetch(`${base}${best.permalink}`, { headers: { 'User-Agent': BROWSER_UA, Referer: base }, signal: AbortSignal.timeout(8000) });
    if (!pRes.ok) return [];
    const html = await pRes.text();

    let hubLinks = [...new Set([...html.matchAll(/href="(https?:\/\/[^"]*hubcloud[^"]*)"/gi)].map(m => decodeHtml(m[1])))];
    if (hubLinks.length === 0) {
      const archives = [...new Set([...html.matchAll(/href="(https?:\/\/[^"]*mdrive\.[^"]*\/archive\/[^"]*)"/gi)].map(m => decodeHtml(m[1])))].slice(0, 3);
      const archRes = await Promise.all(archives.map(async (au) => {
        try {
          const ar = await fetch(au, { headers: { 'User-Agent': BROWSER_UA, Referer: base }, signal: AbortSignal.timeout(6000) });
          if (!ar.ok) return [];
          const ah = await ar.text();
          return [...ah.matchAll(/href="(https?:\/\/[^"]*hubcloud[^"]*)"/gi)].map(m => decodeHtml(m[1]));
        } catch { return []; }
      }));
      hubLinks = [...new Set(archRes.flat())];
    }

    const out = await Promise.all(hubLinks.slice(0, 3).map(async (u, idx) => {
      const direct = await resolveHubCloudDirect(u, base);
      return direct ? { provider: 'MoviesDrive', name: `MoviesDrive CDN #${idx + 1}`, url: direct, type: 'VIDEO', lang: 'Hindi / Multi', direct: true } : null;
    }));
    return out.filter(Boolean);
  } catch {
    return [];
  }
}

// Provider 4: 4KHDHub (Direct HubCloud CDN via GreenMotors — non-CF egress)
async function query4KHDHub({ title, year, isTv, season, episode, domains }) {
  if (!title) return [];
  try {
    const base = domains['4khdhub'];
    const sRes = await fetch(`${base}/?s=${encodeURIComponent(title)}`, {
      headers: { 'User-Agent': BROWSER_UA, Referer: `${base}/` },
      signal: AbortSignal.timeout(9000),
    });
    if (!sRes.ok) return [];
    const sHtml = await sRes.text();
    const normT = normalizeTitle(title);
    const cards = [];
    const cardRe = /<a[^>]+href="([^"]+)"[^>]*class="[^"]*movie-card[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = cardRe.exec(sHtml)) !== null) {
      const href = m[1].startsWith('http') ? m[1] : `${base}${m[1].startsWith('/') ? '' : '/'}${m[1]}`;
      const block = m[2];
      const tMatch = block.match(/<h3[^>]*class="[^"]*movie-card-title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
      const cardTitle = stripTags(tMatch ? tMatch[1] : block);
      const cardIsTv = /series|season/i.test(href);
      if (isTv !== cardIsTv) continue;
      const nt = normalizeTitle(cardTitle);
      if (!(nt === normT || nt.startsWith(`${normT} `) || nt.includes(normT))) continue;
      const cy = extractYear(cardTitle);
      if (year && cy && Math.abs(year - cy) > 1) continue;
      cards.push({ href, cardTitle, score: (nt === normT ? 50 : 20) + (year && cy === year ? 20 : 0) });
    }
    if (cards.length === 0) return [];
    cards.sort((a, b) => b.score - a.score);

    const dRes = await fetch(cards[0].href, { headers: { 'User-Agent': BROWSER_UA, Referer: `${base}/` }, signal: AbortSignal.timeout(9000) });
    if (!dRes.ok) return [];
    const dHtml = await dRes.text();

    const blocks = [...dHtml.matchAll(/<div[^>]*class="[^"]*(?:episode-download-item|download-item)[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*(?:episode-download-item|download-item)|<\/section>|<footer|$)/gi)];
    const candidates = [];
    const seEpRe = new RegExp(`(?:s0?${season}[\\s._-]*e0?${episode}|\\b${season}x0?${episode}\\b|episode\\s*0?${episode}\\b)`, 'i');
    for (const b of blocks) {
      const chunk = b[1];
      const label = stripTags(chunk.match(/font-semibold[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');
      if (isTv && blocks.length > 1 && !seEpRe.test(label) && !seEpRe.test(chunk)) continue;
      const links = [...chunk.matchAll(/href="(https?:\/\/[^"]*(?:greenmotors|hubcloud)[^"]*)"/gi)].map(x => decodeHtml(x[1]));
      if (links.length === 0) continue;
      let priority = 0;
      if (/1080p/i.test(label)) priority += 40;
      else if (/720p/i.test(label)) priority += 30;
      else if (/2160p|4k/i.test(label)) priority += 10;
      if (/x264|h\.264|avc/i.test(label)) priority += 15;
      else if (/hevc|x265|h\.265/i.test(label)) priority -= 10;
      if (/hindi|multi|dual/i.test(label)) priority += 30;
      candidates.push({ label, url: links[0], priority });
    }
    candidates.sort((a, b) => b.priority - a.priority);

    const out = await Promise.all(candidates.slice(0, 2).map(async (c, idx) => {
      const direct = await resolveHubCloudDirect(c.url, base);
      return direct ? {
        provider: '4KHDHub',
        name: c.label ? `4KHDHub (${c.label.slice(0, 48)})` : `4KHDHub CDN #${idx + 1}`,
        url: direct,
        type: 'VIDEO',
        lang: /hindi|multi|dual/i.test(c.label) ? 'Hindi / Multi' : 'Original',
        direct: true,
      } : null;
    }));
    return out.filter(Boolean);
  } catch {
    return [];
  }
}

// Smart Best-Choose Scoring
function scoreStream(s) {
  let score = 0;
  if (s.type === 'M3U8') score += 500; // Browser + App native HLS priority
  else if (s.type === 'VIDEO') score += 300;
  if (/hindi|hin|multi|dual/i.test(`${s.lang} ${s.name}`)) score += 200;
  if (/allmovieland/i.test(s.provider)) score += 60;
  if (/toonstream/i.test(s.provider)) score += 50;
  if (/4khdhub/i.test(s.provider)) score += 40;
  return score;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-TubPro-Key',
    });
    return res.end();
  }

  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && path !== '/health' && path !== '/stream') {
    if (serveStaticSpa(path, res)) return;
  }

  const provided = req.headers['x-tubpro-key'] || '';
  if (!API_SECRET || !timingSafeEqualStr(String(provided), API_SECRET)) {
    return sendGhost404(res);
  }

  if (path === '/health') {
    return sendJson(res, { ok: true, service: 'devnode-hf-stream-api', runtime: 'huggingface-docker' });
  }

  if (path === '/stream') {
    const tmdbId = (url.searchParams.get('tmdb') || url.searchParams.get('tmdbId') || '').trim();
    const imdbParam = (url.searchParams.get('imdb') || url.searchParams.get('id') || '').trim();
    const imdbId = imdbParam.startsWith('tt') ? imdbParam : '';
    const typeParam = (url.searchParams.get('type') || 'movie').toLowerCase();
    const isAnime = typeParam === 'anime';
    const isTv = typeParam === 'tv' || typeParam === 'series' || isAnime;
    const season = parseInt(url.searchParams.get('season') || url.searchParams.get('se') || '1', 10) || 1;
    const episode = parseInt(url.searchParams.get('episode') || url.searchParams.get('ep') || '1', 10) || 1;
    const yearOverride = parseInt(url.searchParams.get('year') || '0', 10) || 0;
    const titleParam = (url.searchParams.get('title') || '').trim();

    if (!tmdbId && !imdbId && !titleParam) {
      return sendJson(res, { ok: false, error: 'Missing tmdb, imdb, or title' }, 400);
    }

    const t0 = Date.now();
    const [domains, meta] = await Promise.all([
      getDomains(),
      resolveMeta({ tmdbId, imdbId, title: titleParam, isTv, year: yearOverride }),
    ]);

    const tasks = isAnime
      ? [
          queryToonstream({ title: meta.title || meta.originalTitle, year: meta.year, isTv: true, season, episode, domains }),
        ]
      : [
          queryAllMovieLand({ imdbId: meta.imdbId, isTv, season, episode }),
          queryMoviesDrive({ title: meta.title, imdbId: meta.imdbId, year: meta.year, domains }),
          query4KHDHub({ title: meta.title, year: meta.year, isTv, season, episode, domains }),
        ];

    const settled = await Promise.allSettled(tasks);

    const all = [];
    const seen = new Set();
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        for (const s of r.value) {
          if (s?.url && !seen.has(s.url)) {
            seen.add(s.url);
            all.push({ ...s, score: scoreStream(s) });
          }
        }
      }
    }
    all.sort((a, b) => b.score - a.score);

    return sendJson(res, {
      ok: all.length > 0,
      title: meta.title,
      year: meta.year || null,
      imdbId: meta.imdbId || null,
      type: isAnime ? 'anime' : (isTv ? 'tv' : 'movie'),
      latencyMs: Date.now() - t0,
      bestStream: all[0] || null,
      count: all.length,
      streams: all,
    });
  }

  return sendGhost404(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Devnode Stream API listening on ${PORT}`);
});
