// Drama Cafe scraper for VyseTV scraper-list format.
// Supports movie catalogs, metadata and playback links from Drama Cafe -> 1vid embeds.
const cheerio = require('cheerio-without-node-native');

const BASE = 'https://ddramacafe-tv.icu';
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Referer': BASE + '/' };

function absolute(url, base) {
  try { return new URL(url, base || BASE).href; } catch (_) { return ''; }
}
function clean(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&#039;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ').trim();
}
function movieTitle(s) {
  return clean(s).replace(/^(مشاهدة|تحميل)\s*/,'').trim();
}
function isMovieTitle(s) {
  return /فيلم|movie/i.test(s || '');
}
async function getText(url, referer) {
  const r = await fetch(url, { headers: { ...HEADERS, Referer: referer || BASE + '/' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
  return await r.text();
}
function extractCards(html, pageUrl) {
  const $ = cheerio.load(html);
  const found = [];
  const seen = {};
  $('a[href*="watch.php?vid="], a[href*="/watch/"]').each((_, el) => {
    const a = $(el), href = absolute(a.attr('href'), pageUrl);
    let title = movieTitle(a.attr('title') || a.text());
    if (!href || !title || !isMovieTitle(title) || seen[href]) return;
    seen[href] = true;
    let box = a;
    for (let i = 0; i < 4; i++) {
      if (box.parent().length) box = box.parent();
    }
    const img = a.find('img').first().attr('src') || box.find('img').first().attr('src') ||
      a.attr('data-src') || box.find('[data-src]').first().attr('data-src');
    const poster = absolute(img, pageUrl);
    const year = (title.match(/\b(19|20)\d{2}\b/) || [])[0];
    found.push({ id: href, type: 'movie', name: title, poster: poster || undefined,
      releaseInfo: year || undefined });
  });
  return found;
}
function pageNumber(args) {
  return Math.max(1, Number(args.page || args.pageToken) || 1);
}
async function getCatalog(args) {
  const page = pageNumber(args);
  let url = BASE + '/';
  if (args.catalogId === 'search' || args.search || args.query) {
    const q = String(args.search || args.query || '').trim();
    if (!q) return { metas: [] };
    // The site's search endpoint varies; try its common PHP and query-string forms.
    const candidates = [
      BASE + '/search.php?search=' + encodeURIComponent(q),
      BASE + '/?s=' + encodeURIComponent(q),
      BASE + '/search.php?q=' + encodeURIComponent(q)
    ];
    let html = '';
    for (const candidate of candidates) {
      try {
        const body = await getText(candidate);
        if (/watch\.php\?vid=/.test(body)) { html = body; url = candidate; break; }
      } catch (_) {}
    }
    if (!html) {
      const home = await getText(BASE + '/');
      return { metas: extractCards(home, BASE + '/').filter(x =>
        x.name.toLowerCase().includes(q.toLowerCase())).slice(0, 40) };
    }
    return { metas: extractCards(html, url).slice(0, 40) };
  }
  // Home exposes a dedicated "جديد الأفلام" section; extract movie links from it.
  const html = await getText(BASE + '/');
  let items = extractCards(html, BASE + '/');
  // If the site exposes more than one home section, keep only movie entries.
  items = items.filter(x => isMovieTitle(x.name));
  const start = (page - 1) * 30;
  const batch = items.slice(start, start + 30);
  return { metas: batch, nextPageToken: start + 30 < items.length ? String(page + 1) : null };
}
async function getMeta(args) {
  const url = absolute(String(args.id || ''), BASE);
  if (!url || !/ddramacafe-tv\.icu/.test(url)) return { meta: null };
  const html = await getText(url);
  const $ = cheerio.load(html);
  const title = clean($('meta[property="og:title"]').attr('content') ||
    $('h1').first().text() || $('title').text());
  const description = clean($('meta[property="og:description"]').attr('content') ||
    $('meta[name="description"]').attr('content') ||
    $('h1').filter((_, e) => /قصة فيلم/.test($(e).text())).next().text());
  const poster = absolute($('meta[property="og:image"]').attr('content') ||
    $('meta[name="twitter:image"]').attr('content'), url);
  const year = (title.match(/\b(19|20)\d{2}\b/) || [])[0];
  return { meta: {
    id: url, type: 'movie', name: movieTitle(title), poster: poster || undefined,
    background: poster || undefined, description: description || undefined,
    releaseInfo: year || undefined
  }};
}

// Dean Edwards' P.A.C.K.E.R. decoder (base-62 token replacement).
function unpackPacker(source) {
  const re = /eval\(function\(p,a,c,k,e,[rd]\)\{[\s\S]*?\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(['"]\|['"]\)/;
  const m = source.match(re);
  if (!m) return source;
  let payload;
  try { payload = JSON.parse('"' + m[2].replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"'); }
  catch (_) { payload = m[2]; }
  const radix = Number(m[3]), count = Number(m[4]), words = m[6].split('|');
  function encode(n) {
    const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (n < radix) return chars[n];
    return encode(Math.floor(n / radix)) + chars[n % radix];
  }
  for (let i = count - 1; i >= 0; i--) {
    if (words[i]) {
      const token = encode(i);
      payload = payload.replace(new RegExp('\\b' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g'), words[i]);
    }
  }
  return payload;
}
function decodeJs(html) {
  let out = String(html || '');
  for (let i = 0; i < 4; i++) {
    const next = unpackPacker(out);
    if (next === out) break;
    out = next;
  }
  return out;
}
function addStream(out, url, server, headers) {
  if (!url || !/^https?:\/\//i.test(url) || !/\.(m3u8|mpd|mp4)(?:[?#]|$)/i.test(url)) return;
  if (out.some(x => x.url === url)) return;
  out.push({ name: server, title: server + ' · Auto', quality: 'Auto',
    type: /\.m3u8(?:[?#]|$)/i.test(url) ? 'hls' : undefined, url, headers });
}
async function extractFromEmbed(embedUrl, out, depth) {
  if (depth > 4) return;
  let html;
  try { html = await getText(embedUrl, depth ? undefined : BASE + '/'); } catch (_) { return; }
  const $ = cheerio.load(html);
  const pageHeaders = { 'User-Agent': UA, Referer: embedUrl };
  $('video source, source, video').each((_, el) => {
    const u = $(el).attr('src') || $(el).attr('data-src');
    addStream(out, absolute(u, embedUrl), new URL(embedUrl).hostname, pageHeaders);
  });
  const decoded = decodeJs(html);
  const candidates = decoded.match(/https?:\\?\/\\?\/[^"'\\\s<>]+/g) || [];
  for (const raw of candidates) {
    const u = raw.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/&amp;/g, '&');
    addStream(out, u, new URL(embedUrl).hostname, pageHeaders);
  }
  // Player configs often contain file: "..." or sources: [{file:"..."}].
  const fileRe = /(?:file|src)\s*:\s*["'](https?:[^"']+)["']/gi;
  let match;
  while ((match = fileRe.exec(decoded))) {
    addStream(out, match[1].replace(/\\\//g, '/').replace(/&amp;/g, '&'),
      new URL(embedUrl).hostname, pageHeaders);
  }
  const frames = [];
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const u = absolute($(el).attr('src') || $(el).attr('data-src'), embedUrl);
    if (u && !frames.includes(u)) frames.push(u);
  });
  for (const frame of frames) await extractFromEmbed(frame, out, depth + 1);
}
async function getStreams(id, mediaType, season, episode, query) {
  if (mediaType !== 'movie') return [];
  const q = query || {};
  let movieUrl = q.ownId ? absolute(q.ownId, BASE) : '';
  if (!movieUrl || !/watch\.php\?vid=/i.test(movieUrl)) {
    const terms = (q.titles || [q.title, q.originalTitle]).filter(Boolean);
    if (!terms.length) return [];
    const results = await getCatalog({ catalogId: 'search', search: terms[0] });
    const wanted = { title: q.title || q.originalTitle, year: q.year };
    const matches = rankMatches(results.metas || [], wanted, x => x.name);
    const hit = matches && matches[0];
    movieUrl = hit ? hit.id : '';
  }
  if (!movieUrl) return [];
  let html;
  try { html = await getText(movieUrl); } catch (_) { return []; }
  const $ = cheerio.load(html);
  const embeds = [];
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const u = absolute($(el).attr('src') || $(el).attr('data-src'), movieUrl);
    if (u && !embeds.includes(u)) embeds.push(u);
  });
  // Some pages print the embed iframe as escaped HTML in the body.
  const raw = html.match(/https?:\/\/[^"'<>\\\s]+(?:embed\.php|embed-[^"'<>\\\s]+\.html)[^"'<>\\\s]*/gi) || [];
  for (const u of raw) { const a = absolute(u, movieUrl); if (a && !embeds.includes(a)) embeds.push(a); }
  const streams = [];
  for (const embed of embeds) await extractFromEmbed(embed, streams, 0);
  return streams.slice(0, 10);
}
module.exports = { getStreams, getCatalog, getMeta };
