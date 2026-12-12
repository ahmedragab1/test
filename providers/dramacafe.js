// Drama Cafe scraper for Nuvio (movies only).
// Nuvio calls getStreams(tmdbId, mediaType, season, episode) and does not pass a title,
// so the title is looked up on TMDB. Put your free TMDB API key below.
const cheerio = require('cheerio-without-node-native');

const TMDB_API_KEY = 'PUT_YOUR_TMDB_API_KEY_HERE';
const DEBUG = true; // logs each step with console.log when a console exists (e.g. Nuvio's tester)

const BASE = 'https://ddramacafe-tv.icu';
const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const SERVER_MS = 10000;
const TOTAL_MS = 22000;
const MEDIA_RE = /\.(m3u8|mpd|mp4|webm|mkv)(?:[?#]|$)/i;

function log() {
  if (DEBUG && typeof console !== 'undefined' && console.log) {
    try { console.log.apply(console, ['[DramaCafe]'].concat([].slice.call(arguments))); } catch (_) {}
  }
}

// ---- small helpers that avoid URL / unicode-property regex support differences ----
function absolute(u, base) {
  u = String(u || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf('//') === 0) return 'https:' + u;
  const m = String(base || BASE + '/').match(/^(https?:\/\/[^\/?#]+)(\/[^?#]*)?/i);
  if (!m) return '';
  const origin = m[1], path = m[2] || '/';
  if (u[0] === '/') return origin + u;
  if (u[0] === '?' || u[0] === '#') return origin + path + u;
  let full = origin + path.replace(/[^\/]*$/, '') + u;
  while (/\/(?!\.\.)[^\/]+\/\.\.\//.test(full)) full = full.replace(/\/(?!\.\.)[^\/]+\/\.\.\//, '/');
  return full.replace(/\/\.\//g, '/');
}
function hostOf(url) {
  const m = String(url || '').match(/^https?:\/\/(?:www\.)?([^\/?#:]+)/i);
  return m ? m[1] : '';
}
function originOf(url) {
  const m = String(url || '').match(/^(https?:\/\/[^\/?#]+)/i);
  return m ? m[1] : BASE;
}
function clean(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&#039;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ').trim();
}
function movieTitle(s) { return clean(s).replace(/^(مشاهدة|تحميل)\s*/, '').trim(); }
function normTitle(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ').trim();
}
function unescapeUrl(u) {
  return String(u || '').replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\u002F/gi, '/')
    .replace(/&amp;/g, '&').trim();
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64decode(str) {
  str = String(str).replace(/[^A-Za-z0-9+\/]/g, '');
  let out = '', bits = 0, acc = 0;
  for (let i = 0; i < str.length; i++) {
    acc = (acc << 6) | B64.indexOf(str[i]); bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 255); }
  }
  return out;
}
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}
async function getText(url, referer) {
  const r = await fetch(url, {
    method: 'GET', redirect: 'follow',
    headers: { 'User-Agent': UA, Referer: referer || BASE + '/' }
  });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
  return await r.text();
}

// ---- search on the site ----
function extractCards(html, pageUrl) {
  const $ = cheerio.load(html);
  const found = [], seen = {};
  $('a[href*="watch.php?vid="], a[href*="/watch/"]').each((_, el) => {
    const a = $(el), href = absolute(a.attr('href'), pageUrl);
    const title = movieTitle(a.attr('title') || a.text());
    if (!href || !title || seen[href] || !/فيلم|movie/i.test(title)) return;
    seen[href] = true;
    found.push({ id: href, name: title });
  });
  return found;
}
async function searchSite(q) {
  const candidates = [
    BASE + '/search.php?search=' + encodeURIComponent(q),
    BASE + '/?s=' + encodeURIComponent(q),
    BASE + '/search.php?q=' + encodeURIComponent(q)
  ];
  for (const url of candidates) {
    try {
      const body = await getText(url);
      if (/watch\.php\?vid=/.test(body)) return extractCards(body, url);
    } catch (_) {}
  }
  return [];
}
function pickMatch(metas, wanted) {
  const names = wanted.titles.map(normTitle).filter(Boolean);
  const scored = metas.map(m => {
    const n = normTitle(m.name);
    let score = 0;
    if (names.some(t => n.indexOf(t) !== -1)) score += 2;
    if (wanted.year && String(m.name).indexOf(String(wanted.year)) !== -1) score += 2;
    return { m, score };
  }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].m : null;
}
async function tmdbInfo(tmdbId) {
  if (!TMDB_API_KEY || TMDB_API_KEY.indexOf('PUT_YOUR') === 0) throw new Error('TMDB_API_KEY not set');
  const r = await fetch('https://api.themoviedb.org/3/movie/' + tmdbId + '?api_key=' + TMDB_API_KEY + '&language=en-US',
    { redirect: 'follow' });
  if (!r.ok) throw new Error('TMDB HTTP ' + r.status);
  const j = await r.json();
  const year = (j.release_date || '').slice(0, 4);
  return { titles: [j.title, j.original_title].filter(Boolean), year: year ? Number(year) : undefined };
}

// ---- unpacking ----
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
    if (words[i]) payload = payload.replace(new RegExp('\\b' + encode(i) + '\\b', 'g'), words[i]);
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

// ---- streams ----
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
  out.push({ name: server, title: server + ' · Auto', quality: 'Auto', url, headers, provider: 'dramacafe' });
}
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
  const arr = /sources\s*:\s*\[([^\]]+)\]/i.exec(decoded);
  if (arr) (arr[1].match(/https?:[^"'\s,\]]+/g) || []).forEach(u => addStream(out, u, server, headers));
  (decoded.match(/https?:\\?\/\\?\/[^"'\\\s<>]+/g) || []).forEach(u => addStream(out, u, server, headers));
  return decoded;
}
async function extractGeneric(embedUrl, server, out, depth) {
  const html = await getText(embedUrl, depth ? undefined : BASE + '/');
  scanPage(html, embedUrl, server, out);
  if (out.length || (depth || 0) >= 4) return;
  const $ = cheerio.load(html);
  const frames = [];
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const u = absolute($(el).attr('src') || $(el).attr('data-src'), embedUrl);
    if (u && frames.indexOf(u) === -1) frames.push(u);
  });
  for (const f of frames) await extractGeneric(f, server, out, (depth || 0) + 1);
}
async function extractMixdrop(embedUrl, server, out) {
  const html = await getText(embedUrl, BASE + '/');
  const m = decodeJs(html).match(/wurl\s*=\s*["']([^"']+)["']/);
  if (m) addStream(out, m[1], server, playHeaders(embedUrl), true);
  else scanPage(html, embedUrl, server, out);
}
async function extractMp4upload(embedUrl, server, out) {
  const html = await getText(embedUrl, BASE + '/');
  const m = decodeJs(html).match(/player\.src\(\s*\{?[^)]*?["'](https?:[^"']+\.mp4[^"']*)["']/i);
  if (m) addStream(out, m[1], server, { 'User-Agent': UA, Referer: 'https://www.mp4upload.com/' });
  else scanPage(html, embedUrl, server, out);
}
async function extractUqload(embedUrl, server, out) {
  const html = await getText(embedUrl, BASE + '/');
  const m = html.match(/sources\s*:\s*\[\s*["']([^"']+)["']/);
  if (m) addStream(out, m[1], server, { 'User-Agent': UA, Referer: originOf(embedUrl) + '/' });
  else scanPage(html, embedUrl, server, out);
}
function voeDecode(blob) {
  const rot13 = blob.replace(/[a-zA-Z]/g, c =>
    String.fromCharCode((c <= 'Z' ? 90 : 122) >= (c = c.charCodeAt(0) + 13) ? c : c - 26));
  const step = b64decode(rot13.replace(/@\$|\^\^|~@|%\?|\*~|!!|#&/g, ''))
    .split('').map(ch => String.fromCharCode(ch.charCodeAt(0) - 3)).join('');
  return JSON.parse(b64decode(step.split('').reverse().join('')));
}
async function extractVoe(embedUrl, server, out) {
  let html = await getText(embedUrl, BASE + '/');
  const redirect = html.match(/(?:location\.href|window\.location)\s*=\s*["'](https?:[^"']+)["']/);
  if (redirect && html.length < 2000) { embedUrl = redirect[1]; html = await getText(embedUrl, BASE + '/'); }
  const headers = playHeaders(embedUrl);
  const old = html.match(/["']hls["']\s*:\s*["']([A-Za-z0-9+\/=]{20,})["']/);
  if (old) addStream(out, b64decode(old[1]), server, headers, true);
  const blob = html.match(/<script[^>]*type=["']application\/json["'][^>]*>\s*\[?\s*"([^"]+)"/);
  if (blob) {
    try {
      const d = voeDecode(blob[1]);
      addStream(out, d.source || d.direct_access_url || d.file, server, headers, !!d.source);
    } catch (_) {}
  }
  if (!out.length) scanPage(html, embedUrl, server, out);
}
const EXTRACTORS = [
  [/mixdrop|mixdrp|mdy48|mxdrop/i, extractMixdrop],
  [/mp4upload/i, extractMp4upload],
  [/uqload/i, extractUqload],
  [/voe\./i, extractVoe]
];
async function extractServer(embed, out) {
  const host = hostOf(embed.url);
  const hit = EXTRACTORS.find(e => e[0].test(host));
  const t0 = Date.now();
  let err = '';
  try {
    await withTimeout(hit ? hit[1](embed.url, embed.label, out)
      : extractGeneric(embed.url, embed.label, out, 0), SERVER_MS);
  } catch (e) { err = ' ERR ' + (e && e.message ? e.message : e); }
  log(embed.label + ' (' + host + '): ' + out.length + ' found, ' + (Date.now() - t0) + 'ms' + err);
}
function collectEmbeds(html, pageUrl) {
  const $ = cheerio.load(html);
  const embeds = [];
  const push = (url, label) => {
    url = absolute(url, pageUrl);
    if (!url || embeds.some(e => e.url === url)) return;
    embeds.push({ url, label: clean(label) || hostOf(url) });
  };
  $('li[data-embed-url]').each((_, el) => push($(el).attr('data-embed-url'), $(el).find('strong').first().text()));
  $('iframe[src], iframe[data-src]').each((_, el) => {
    const u = $(el).attr('src') || $(el).attr('data-src');
    if (u && !/ddramacafe-tv\.icu\/embed\.php/.test(u)) push(u, hostOf(absolute(u, pageUrl)));
  });
  const raw = html.match(/https?:\/\/[^"'<>\\\s]+(?:embed\.php|embed-[^"'<>\\\s]+\.html)[^"'<>\\\s]*/gi) || [];
  raw.forEach(u => { if (!/ddramacafe-tv\.icu\/embed\.php/.test(u)) push(u, hostOf(u)); });
  return embeds;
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

async function findStreams(id, mediaType) {
  if (mediaType !== 'movie') { log('skipped: ' + mediaType); return []; }
  let movieUrl = /^https?:\/\//i.test(String(id)) ? String(id) : '';
  if (!movieUrl) {
    const info = await tmdbInfo(id);
    log('TMDB: ' + info.titles.join(' / ') + ' ' + info.year);
    for (const t of info.titles.slice(0, 2)) {
      const hit = pickMatch(await searchSite(t), info);
      if (hit) { movieUrl = hit.id; break; }
    }
  }
  if (!movieUrl) { log('no match on the site'); return []; }
  log('movie page: ' + movieUrl);
  const t0 = Date.now();
  const vid = (movieUrl.match(/[?&]vid=([^&#]+)/) || [])[1];
  const fallbackOut = [];
  const fallback = vid
    ? extractServer({ url: BASE + '/embed.php?vid=' + vid, label: 'Drama Cafe' }, fallbackOut)
    : Promise.resolve();
  let embeds = [];
  try {
    const html = await getTextHedged(movieUrl);
    embeds = collectEmbeds(html, movieUrl);
    log('page ok in ' + (Date.now() - t0) + 'ms, servers: ' + embeds.map(e => e.label).join(', '));
  } catch (e) { log('page fetch failed: ' + e.message + ' (using fallback)'); }
  const perServer = embeds.map(() => []);
  const work = Promise.all([fallback].concat(embeds.map((e, i) => extractServer(e, perServer[i]))));
  await Promise.race([work, new Promise(res => setTimeout(res, Math.max(3000, TOTAL_MS - (Date.now() - t0))))]);
  const streams = [];
  perServer.forEach(list => list.slice(0, 3).forEach(s => streams.push(s)));
  fallbackOut.forEach(s => { if (!streams.some(x => x.url === s.url)) streams.push(s); });
  return streams;
}
async function getStreams(tmdbId, mediaType, season, episode) {
  try { return await findStreams(tmdbId, mediaType); }
  catch (e) { log('ERROR ' + (e && e.message ? e.message : e)); return []; }
}
module.exports = { getStreams };
