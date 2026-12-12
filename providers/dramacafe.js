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

// ---------------------------------------------------------------------------
// Multi-server playback
// The watch page lists every server as <li data-embed-url="..."><strong>Name</strong></li>.
// Each host gets its own extractor; unknown hosts fall back to the generic one.
// ---------------------------------------------------------------------------
const TOTAL_MS = 20000;
// DEBUG adds fake "DEBUG" entries to the sources list that report what each step did.
// Set it to false once everything works.
const DEBUG = true;
const DEADLINE_MS = 12000;
const SERVER_MS = 10000;
const MEDIA_RE = /\.(m3u8|mpd|mp4|webm|mkv)(?:[?#]|$)/i;

function unescapeUrl(u) {
  return String(u || '').replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\u002F/gi, '/')
    .replace(/&amp;/g, '&').trim();
}
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; }
}
function originOf(url) {
  try { return new URL(url).origin; } catch (_) { return BASE; }
}
function playHeaders(embedUrl) {
  return { 'User-Agent': UA, Referer: embedUrl, Origin: originOf(embedUrl) };
}
function addStream(out, url, server, headers, force) {
  url = unescapeUrl(url);
  if (!url) return;
  if (url.indexOf('//') === 0) url = 'https:' + url;
  if (!/^https?:\/\//i.test(url)) return;
  if (!force && !MEDIA_RE.test(url)) return;
  if (out.some(x => x.url === url)) return;
  const isHls = /\.m3u8(?:[?#]|$)/i.test(url) || force === 'hls';
  const isDash = /\.mpd(?:[?#]|$)/i.test(url);
  out.push({
    name: server, title: server, quality: 'Auto', server,
    type: isHls ? 'hls' : (isDash ? 'dash' : 'mp4'), url, headers
  });
}
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}
// P.A.C.K.E.R. unpacker that also handles "\'" escapes inside the payload.
function unpackPacker(source) {
  const re = /eval\(function\(p,a,c,k,e,[rd]\)\{[\s\S]*?\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(['"]\|['"]\)/;
  const m = source.match(re);
  if (!m) return source;
  let payload = m[2].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const radix = Number(m[3]), count = Number(m[4]), words = m[6].split('|');
  function encode(n) {
    const chars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    return (n < radix ? '' : encode(Math.floor(n / radix))) + chars[n % radix];
  }
  for (let i = count - 1; i >= 0; i--) {
    if (words[i]) {
      payload = payload.replace(new RegExp('\\b' + encode(i) + '\\b', 'g'), words[i]);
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
async function fetchEmbed(url, referer) {
  return await getText(url, referer || BASE + '/');
}

// Generic: <source>, packed scripts, file:"...", sources:[...], any media URL in the page.
function scanPage(html, embedUrl, server, out) {
  const headers = playHeaders(embedUrl);
  const $ = cheerio.load(html);
  $('video source, source, video').each((_, el) => {
    addStream(out, absolute($(el).attr('src') || $(el).attr('data-src'), embedUrl), server, headers);
  });
  const decoded = decodeJs(html);
  const fileRe = /(?:file|src|source|hls\d?|mp4)["']?\s*[:=]\s*["'](https?:[^"']+|\/\/[^"']+)["']/gi;
  let m;
  while ((m = fileRe.exec(decoded))) addStream(out, m[1], server, headers);
  const arrRe = /sources\s*:\s*\[([^\]]+)\]/i.exec(decoded);
  if (arrRe) (arrRe[1].match(/https?:[^"'\s,\]]+/g) || []).forEach(u => addStream(out, u, server, headers));
  (decoded.match(/https?:\\?\/\\?\/[^"'\\\s<>]+/g) || []).forEach(u => addStream(out, u, server, headers));
  return decoded;
}
async function extractGeneric(embedUrl, server, out, depth) {
  const html = await fetchEmbed(embedUrl, depth ? undefined : BASE + '/');
  scanPage(html, embedUrl, server, out);
  if (out.length || (depth || 0) >= 4) return;
  const $ = cheerio.load(html);
  const frames = [];
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const u = absolute($(el).attr('src') || $(el).attr('data-src'), embedUrl);
    if (u && !frames.includes(u)) frames.push(u);
  });
  for (const f of frames) await extractGeneric(f, server, out, (depth || 0) + 1);
}

// Mixdrop: packed script sets MDCore.wurl = "//host/v/xxxx.mp4?s=..&e=.."
async function extractMixdrop(embedUrl, server, out) {
  const html = await fetchEmbed(embedUrl);
  const decoded = decodeJs(html);
  const m = decoded.match(/wurl\s*=\s*["']([^"']+)["']/);
  if (m) addStream(out, m[1], server, playHeaders(embedUrl), true);
  else scanPage(html, embedUrl, server, out);
}
// Mp4upload: packed script calls player.src("https://....mp4"); needs its own Referer.
async function extractMp4upload(embedUrl, server, out) {
  const html = await fetchEmbed(embedUrl);
  const decoded = decodeJs(html);
  const m = decoded.match(/player\.src\(\s*\{?[^)]*?["'](https?:[^"']+\.mp4[^"']*)["']/i);
  const headers = { 'User-Agent': UA, Referer: 'https://www.mp4upload.com/' };
  if (m) addStream(out, m[1], server, headers);
  else scanPage(html, embedUrl, server, out);
}
// Uqload: sources: ["https://....mp4"]; the file host checks the Referer.
async function extractUqload(embedUrl, server, out) {
  const html = await fetchEmbed(embedUrl);
  const m = html.match(/sources\s*:\s*\[\s*["']([^"']+)["']/);
  const headers = { 'User-Agent': UA, Referer: originOf(embedUrl) + '/' };
  if (m) addStream(out, m[1], server, headers);
  else scanPage(html, embedUrl, server, out);
}
// Voe: follows a JS redirect to its current domain, then either an old base64 "hls"
// field or the newer obfuscated JSON blob (ROT13 -> strip junk -> base64 -> shift -> reverse -> base64).
function b64(s) {
  if (typeof atob === 'function') return decodeURIComponent(escape(atob(s)));
  return Buffer.from(s, 'base64').toString('utf8');
}
function voeDecode(blob) {
  const rot13 = blob.replace(/[a-zA-Z]/g, c =>
    String.fromCharCode((c <= 'Z' ? 90 : 122) >= (c = c.charCodeAt(0) + 13) ? c : c - 26));
  const clean = rot13.replace(/@\$|\^\^|~@|%\?|\*~|!!|#&/g, '');
  const step = b64(clean).split('').map(ch => String.fromCharCode(ch.charCodeAt(0) - 3)).join('');
  return JSON.parse(b64(step.split('').reverse().join('')));
}
async function extractVoe(embedUrl, server, out) {
  let html = await fetchEmbed(embedUrl);
  const redirect = html.match(/(?:location\.href|window\.location)\s*=\s*["'](https?:[^"']+)["']/);
  if (redirect && html.length < 2000) { embedUrl = redirect[1]; html = await fetchEmbed(embedUrl); }
  const headers = playHeaders(embedUrl);
  const old = html.match(/["']hls["']\s*:\s*["']([A-Za-z0-9+/=]{20,})["']/);
  if (old) { try { addStream(out, b64(old[1]), server, headers, 'hls'); } catch (_) {} }
  const blob = html.match(/<script[^>]*type=["']application\/json["'][^>]*>\s*\[?\s*"([^"]+)"/);
  if (blob) {
    try {
      const data = voeDecode(blob[1]);
      addStream(out, data.source || data.direct_access_url || data.file, server, headers, data.source ? 'hls' : undefined);
    } catch (_) {}
  }
  if (!out.length) scanPage(html, embedUrl, server, out);
}

// host (substring) -> extractor. Anything not listed uses the generic extractor, which
// already covers StreamWish/Vidhide-style hosts (vidmoly, vidspeeds, anafast, mp4plus, vidoba, hgcloud, 1vid).
const EXTRACTORS = [
  [/mixdrop|mixdrp|mdy48|mxdrop/i, extractMixdrop],
  [/mp4upload/i, extractMp4upload],
  [/uqload/i, extractUqload],
  [/voe\./i, extractVoe]
];
async function extractServer(embed, out, note) {
  const host = hostOf(embed.url);
  const hit = EXTRACTORS.find(e => e[0].test(host));
  const t0 = Date.now();
  let err = '';
  try {
    await withTimeout(hit ? hit[1](embed.url, embed.label, out)
      : extractGeneric(embed.url, embed.label, out, 0), SERVER_MS);
  } catch (e) { err = ' ERR ' + (e && e.message ? e.message : e); }
  note(embed.label + ' (' + host + '): ' + out.length + ' found, ' + (Date.now() - t0) + 'ms' + err);
}

function collectEmbeds(html, pageUrl) {
  const $ = cheerio.load(html);
  const embeds = [];
  const push = (url, label) => {
    url = absolute(url, pageUrl);
    if (!url || embeds.some(e => e.url === url)) return;
    embeds.push({ url, label: clean(label) || hostOf(url) });
  };
  // 1) The full server list.
  $('li[data-embed-url]').each((_, el) => {
    push($(el).attr('data-embed-url'), $(el).find('strong').first().text());
  });
  // 2) Fallbacks: the player iframe and escaped embed links printed in the page.
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const u = $(el).attr('src') || $(el).attr('data-src');
    if (u && !/ddramacafe-tv\.icu\/embed\.php/.test(u)) push(u, hostOf(absolute(u, pageUrl)));
  });
  // 3) Some pages print the embed link as escaped text in the body.
  const raw = html.match(/https?:\/\/[^"'<>\\\s]+(?:embed\.php|embed-[^"'<>\\\s]+\.html)[^"'<>\\\s]*/gi) || [];
  raw.forEach(u => { if (!/ddramacafe-tv\.icu\/embed\.php/.test(u)) push(u, hostOf(u)); });
  return embeds;
}

function normTitle(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
// Small local matcher (does not rely on helpers the runtime may not provide).
function pickMatch(metas, wanted) {
  const names = [wanted.title, wanted.originalTitle].concat(wanted.titles || []).map(normTitle).filter(Boolean);
  const scored = metas.map(m => {
    const n = normTitle(m.name);
    let score = 0;
    if (names.some(t => n.includes(t))) score += 2;
    if (names.some(t => t && n.replace(/\b(19|20)\d{2}\b/, '').trim() === t)) score += 1;
    if (wanted.year && String(m.name).includes(String(wanted.year))) score += 2;
    return { m, score };
  }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].m : null;
}


// The site can be slow to answer. Send the same request again after 3.5s and 7s and take
// whichever answers first (the app cuts any single request off at 12s).
function getTextHedged(url, referer) {
  return new Promise((resolve, reject) => {
    let done = false, fails = 0, lastErr;
    const attempt = () => getText(url, referer).then(
      t => { if (!done) { done = true; resolve(t); } },
      e => { lastErr = e; fails++; if (fails === 3 && !done) reject(lastErr); });
    attempt();
    setTimeout(() => { if (!done) attempt(); }, 3500);
    setTimeout(() => { if (!done) attempt(); }, 7000);
  });
}

async function findStreams(id, mediaType, q, note) {
  if (mediaType !== 'movie') { note('skipped: mediaType=' + mediaType); return []; }
  // A watch-page link as the id also works (handy for testing in any scraper tester).
  const idUrl = /^https?:\/\//i.test(String(id || '')) ? String(id) : '';
  let movieUrl = q.ownId ? absolute(q.ownId, BASE) : idUrl;
  if (!movieUrl || !/watch\.php\?vid=/i.test(movieUrl)) {
    movieUrl = '';
    const terms = [q.title, q.originalTitle].concat(q.titles || []).filter(Boolean)
      .filter((t, i, a) => a.indexOf(t) === i).slice(0, 3);
    for (const term of terms) {
      const results = await getCatalog({ catalogId: 'search', search: term });
      const hit = pickMatch(results.metas || [], q);
      if (hit) { movieUrl = hit.id; break; }
    }
  }
  if (!movieUrl) { note('no movie page found (ownId=' + q.ownId + ', title=' + q.title + ')'); return []; }
  note('movie page: ' + movieUrl);
  const t0 = Date.now();
  const vid = (movieUrl.match(/[?&]vid=([^&#]+)/) || [])[1];
  // Start the lightweight player page right away as a fallback in case the watch page is slow.
  const fallbackOut = [];
  const fallback = vid
    ? extractServer({ url: BASE + '/embed.php?vid=' + vid, label: 'Drama Cafe' }, fallbackOut, note)
    : Promise.resolve();
  let embeds = [];
  try {
    const html = await getTextHedged(movieUrl);
    embeds = collectEmbeds(html, movieUrl);
    note('page ' + html.length + ' chars in ' + (Date.now() - t0) + 'ms, servers: ' + embeds.map(e => e.label).join(', '));
  } catch (e) { note('page fetch failed: ' + e.message + ' (using fallback)'); }
  // Ask every server at once; keep the site's own order so the list (and watch parties) stay steady.
  const perServer = embeds.map(() => []);
  const work = Promise.all([fallback].concat(embeds.map((e, i) => extractServer(e, perServer[i], note))));
  // Don't let one slow server hold back the rest: return what is ready at the deadline.
  await Promise.race([work, new Promise(res => setTimeout(res, Math.max(3000, TOTAL_MS - (Date.now() - t0))))]);
  const streams = [];
  perServer.forEach(list => list.slice(0, 3).forEach(st => streams.push(st)));
  fallbackOut.forEach(st => { if (!streams.some(x => x.url === st.url)) streams.push(st); });
  return streams;
}
async function getStreams(id, mediaType, season, episode, query) {
  const dbg = [];
  const note = (msg) => {
    if (DEBUG) dbg.push({ name: 'DEBUG', title: msg, quality: 'debug', url: 'https://debug.invalid/' + dbg.length });
  };
  let streams = [];
  try { streams = await findStreams(id, mediaType, query || {}, note); }
  catch (e) { note('ERROR ' + (e && e.message ? e.message : e)); }
  return streams.concat(dbg);
}
module.exports = { getStreams, getCatalog, getMeta };
