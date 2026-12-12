// DramaCafe scraper for VyseTV (scraper-list / CommonJS format).
// Supports movie search, movie catalogs/details, all watch mirrors, and direct media extraction.
// Site: https://ddramacafe-tv.icu/

const cheerio = require('cheerio-without-node-native');

const BASE = 'https://ddramacafe-tv.icu';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
  'Referer': BASE + '/',
};
const PAGE_SIZE = 24;

function absolute(url, base) {
  if (!url) return '';
  try { return new URL(url, base || BASE).href; } catch (_) { return ''; }
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function getAttr($, selectors, attr) {
  for (const selector of selectors) {
    const value = $(selector).first().attr(attr);
    if (value) return cleanText(value);
  }
  return '';
}

async function getPage(url) {
  const response = await fetch(url, {
    headers: HEADERS,
    redirect: 'follow',
  });
  if (!response.ok) throw new Error('DramaCafe HTTP ' + response.status);
  return {
    url: response.url || url,
    html: await response.text(),
  };
}

function getPageNumber(args) {
  const token = args && args.pageToken;
  const page = Number(token || (args && args.page) || 1);
  return Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
}

function pageUrl(url, page) {
  if (page <= 1) return url;
  const parsed = new URL(url);
  parsed.searchParams.set('page', String(page));
  return parsed.href;
}

function titleKind(title) {
  const t = String(title || '');
  if (/^(فيلم|movie)\b/i.test(t)) return 'movie';
  if (/^(مسلسل|انمي|برنامج|مسرحية|episode|series)\b/i.test(t)) return 'tv';
  return 'movie';
}

function cardToMeta($, card, pageUrlValue) {
  const link = $(card).find('a[href*="watch.php?vid="]').first();
  const href = absolute(link.attr('href'), pageUrlValue);
  if (!href) return null;

  const title = cleanText(
    link.attr('title') ||
    link.find('img').attr('alt') ||
    $(card).find('.caption h3 a').first().text() ||
    link.text()
  );
  if (!title) return null;

  const poster = absolute(
    $(card).find('img[data-echo]').first().attr('data-echo') ||
    $(card).find('img').first().attr('src'),
    pageUrlValue
  );
  const duration = cleanText($(card).find('.pm-label-duration').first().text());
  const idMatch = href.match(/[?&]vid=([^&]+)/i);

  return {
    id: idMatch ? 'dramacafe:' + idMatch[1] : href,
    type: titleKind(title),
    name: title,
    poster: poster || undefined,
    releaseInfo: (title.match(/\b(19|20)\d{2}\b/) || [])[0],
    _duration: duration,
  };
}

function extractCards(html, pageUrlValue) {
  const $ = cheerio.load(html);
  const found = [];
  const seen = new Set();

  $('li, .thumbnail, .pm-video-thumb').each((_, node) => {
    const meta = cardToMeta($, node, pageUrlValue);
    if (!meta || seen.has(meta.id)) return;
    seen.add(meta.id);
    found.push(meta);
  });

  return found;
}

function stripInternal(meta) {
  const out = Object.assign({}, meta);
  delete out._duration;
  return out;
}

function idToWatchUrl(id) {
  const value = String(id || '');
  if (/^https?:\/\//i.test(value)) return value;
  const match = value.match(/(?:dramacafe:)?([a-z0-9_-]+)$/i);
  return match ? BASE + '/watch.php?vid=' + encodeURIComponent(match[1]) : '';
}

function extractVideoId(id) {
  const match = String(id || '').match(/[?&]vid=([^&]+)/i) ||
    String(id || '').match(/^dramacafe:(.+)$/i);
  return match ? decodeURIComponent(match[1]) : '';
}

function metaFromWatch($, url) {
  const name = getAttr($, ['h1[itemprop="name"]', '.pm-video-watch-heading h1', 'h1'], 'content') ||
    cleanText($('h1[itemprop="name"]').first().text() || $('.pm-video-watch-heading h1').first().text() || $('h1').first().text());

  const poster = absolute(
    getAttr($, ['link[itemprop="thumbnailUrl"]', 'meta[property="og:image"]'], 'href') ||
    getAttr($, ['meta[property="og:image"]'], 'content') ||
    $('img[src*="/uploads/thumbs/"]').first().attr('src'),
    url
  );

  const description = cleanText(
    getAttr($, ['meta[itemprop="description"]', 'meta[name="description"]'], 'content') ||
    $('.pm-video-info-contents').text()
  );
  const date = getAttr($, ['meta[itemprop="datePublished"]', 'meta[itemprop="uploadDate"]'], 'content');
  const year = (name.match(/\b(19|20)\d{2}\b/) || [])[0] || (date.match(/\b(19|20)\d{2}\b/) || [])[0];

  const genres = [];
  $('.pm-video-info-contents a[href*="category.php?cat="]').each((_, a) => {
    const genre = cleanText($(a).text());
    if (genre && genres.indexOf(genre) < 0) genres.push(genre);
  });

  const runtime = getAttr($, ['meta[itemprop="duration"]'], 'content');
  return {
    id: url,
    type: titleKind(name),
    name: name || 'DramaCafe title',
    poster: poster || undefined,
    background: poster || undefined,
    description: description || undefined,
    releaseInfo: year,
    runtime: runtime || undefined,
    genres: genres.length ? genres : undefined,
  };
}

// Conservative Dean Edwards P.A.C.K.E.R. unpacker.
function unpackPacker(source) {
  const re = /eval\s*\(\s*function\s*\(p,a,c,k,e,[rd]\)\s*\{[\s\S]*?\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(\s*(['"]) \|\7\s*\)/;
  const m = source.match(re);
  if (!m) return source;

  const payload = m[2];
  const radix = Number(m[3]);
  const count = Number(m[4]);
  const dictionary = m[6].split('|');
  if (!radix || radix < 2 || radix > 62 || count > 5000) return source;

  return payload.replace(/\b[0-9a-zA-Z]+\b/g, (word) => {
    const n = parseInt(word, radix);
    if (!Number.isFinite(n) || n >= count) return word;
    return dictionary[n] || word;
  });
}

function decodeJsEscapes(text) {
  return String(text || '')
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&');
}

function extractDirectSources(html, baseUrl) {
  const $ = cheerio.load(html);
  const candidates = [];

  $('video source[src], source[src], video[src]').each((_, node) => {
    const src = $(node).attr('src');
    if (src) candidates.push(src);
  });

  $('script').each((_, node) => {
    const raw = $(node).html() || '';
    const unpacked = decodeJsEscapes(unpackPacker(raw));
    const patterns = [
      /(?:file|src|source)\s*:\s*['"]([^'"]+\.(?:m3u8|mp4|mpd)(?:\?[^'"]*)?)['"]/gi,
      /['"](?:file|src|source)['"]\s*[,=:]\s*['"]([^'"]+\.(?:m3u8|mp4|mpd)(?:\?[^'"]*)?)['"]/gi,
      /https?:\\?\/\\?\/[^'"\\\s<>]+?\.(?:m3u8|mp4|mpd)(?:\?[^'"\\\s<>]*)?/gi,
    ];

    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(unpacked)) !== null) {
        candidates.push(match[1] || match[0]);
      }
    }
  });

  const unique = [];
  const seen = new Set();

  for (let candidate of candidates) {
    candidate = decodeJsEscapes(String(candidate).replace(/&amp;/g, '&'));
    candidate = absolute(candidate, baseUrl);

    if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
    if (!/\.(?:m3u8|mp4|mpd)(?:$|[?#])/i.test(candidate)) continue;
    if (seen.has(candidate)) continue;

    seen.add(candidate);
    unique.push(candidate);
  }

  return unique;
}

function streamType(url) {
  if (/\.m3u8(?:$|[?#])/i.test(url)) return 'hls';
  if (/\.mpd(?:$|[?#])/i.test(url)) return 'dash';
  return 'mp4';
}

function extractServers($, pageUrlValue) {
  const servers = [];

  $('.WatchList li[data-embed-url]').each((_, node) => {
    const url = absolute($(node).attr('data-embed-url'), pageUrlValue);
    const name = cleanText($(node).find('strong').first().text()) ||
      cleanText($(node).text()) || 'Server';

    if (url && /^https?:\/\//i.test(url)) {
      servers.push({ name, url });
    }
  });

  return servers;
}

async function resolveServer(server, watchUrl) {
  try {
    const page = await getPage(server.url);
    const sources = extractDirectSources(page.html, page.url);

    return sources.map((url) => ({
      name: server.name,
      title: server.name,
      url,
      type: streamType(url),
      headers: {
        'User-Agent': UA,
        'Referer': page.url,
      },
    }));
  } catch (error) {
    console.log('DramaCafe ' + server.name + ': ' + error.message);
    return [];
  }
}

function normalizeTitle(value) {
  return cleanText(value).toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(the|a|an|movie|film|مترجم|كامل|hd)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreTitle(candidate, query) {
  const a = normalizeTitle(candidate);
  const names = [query && query.title, query && query.originalTitle]
    .concat((query && query.titles) || [])
    .filter(Boolean)
    .map(normalizeTitle);

  let best = 0;

  for (const b of names) {
    if (!a || !b) continue;

    if (a === b) best = Math.max(best, 100);
    else if (a.indexOf(b) >= 0 || b.indexOf(a) >= 0) {
      best = Math.max(best, 85);
    } else {
      const aw = a.split(' ');
      const bw = b.split(' ');
      const common = aw.filter((w) => w.length > 1 && bw.indexOf(w) >= 0).length;
      const ratio = common / Math.max(aw.length, bw.length, 1);
      best = Math.max(best, Math.round(ratio * 75));
    }
  }

  const year = Number(query && query.year);
  const itemYear = Number((String(candidate).match(/\b(19|20)\d{2}\b/) || [])[0]);

  if (year && itemYear) {
    best += Math.max(0, 15 - Math.abs(year - itemYear) * 10);
  }

  return best;
}

async function findMovie(query) {
  const names = [query && query.title, query && query.originalTitle]
    .concat((query && query.titles) || [])
    .filter(Boolean);

  const uniqueNames = Array.from(new Set(names.map(cleanText))).slice(0, 4);
  const found = new Map();

  for (const name of uniqueNames) {
    const url = BASE + '/search.php?keywords=' + encodeURIComponent(name);

    try {
      const page = await getPage(url);

      for (const item of extractCards(page.html, page.url)) {
        if (item.type !== 'movie') continue;

        const score = scoreTitle(item.name, query || {});
        const old = found.get(item.id);

        if (!old || score > old.score) {
          found.set(item.id, { item, score });
        }
      }
    } catch (error) {
      console.log('DramaCafe search: ' + error.message);
    }
  }

  return Array.from(found.values())
    .filter((entry) => entry.score >= 55)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((entry) => entry.item);
}

async function getStreams(id, mediaType, season, episode, query) {
  if (mediaType !== 'movie') return [];

  const ownId = query && query.ownId;
  let watchUrl = ownId ? idToWatchUrl(ownId) : idToWatchUrl(id);

  if (!ownId && query && (
    query.title ||
    query.originalTitle ||
    (query.titles || []).length
  )) {
    const matches = await findMovie(query);
    if (!matches.length) return [];
    watchUrl = idToWatchUrl(matches[0].id);
  }

  if (!watchUrl) return [];

  try {
    const page = await getPage(watchUrl);
    const $ = cheerio.load(page.html);
    const servers = extractServers($, page.url);

    if (!servers.length) return [];

    const groups = await Promise.all(
      servers.map((server) => resolveServer(server, page.url))
    );

    const streams = [].concat(...groups);
    const seen = new Set();

    return streams.filter((stream) => {
      if (seen.has(stream.url)) return false;
      seen.add(stream.url);
      return true;
    });
  } catch (error) {
    console.log('DramaCafe getStreams: ' + error.message);
    return [];
  }
}

async function getCatalog(args) {
  const catalogId = String(
    (args && args.catalogId) ||
    (args && args.id) ||
    'latest'
  );

  const pageNumber = getPageNumber(args || {});
  const search = cleanText((args && (args.search || args.query)) || '');

  let url;

  if (catalogId === 'search') {
    if (!search) return { metas: [] };
    url = BASE + '/search.php?keywords=' + encodeURIComponent(search);
  } else if (catalogId === 'movies') {
    url = BASE + '/newvideos.php';
  } else if (catalogId === 'popular') {
    url = BASE + '/topvideos.php';
  } else if (catalogId.indexOf('category:') === 0) {
    url = BASE + '/category.php?cat=' + encodeURIComponent(catalogId.slice(9));
  } else {
    url = BASE + '/';
  }

  try {
    const page = await getPage(pageUrl(url, pageNumber));

    const items = extractCards(page.html, page.url)
      .filter((item) => item.type === 'movie')
      .map(stripInternal);

    const nextPageToken = items.length >= 10
      ? String(pageNumber + 1)
      : null;

    return {
      metas: items.slice(0, PAGE_SIZE),
      nextPageToken,
    };
  } catch (error) {
    console.log('DramaCafe getCatalog: ' + error.message);
    return { metas: [] };
  }
}

async function getMeta(args) {
  const watchUrl = idToWatchUrl(args && args.id);
  if (!watchUrl) return { meta: null };

  try {
    const page = await getPage(watchUrl);
    const $ = cheerio.load(page.html);
    const meta = metaFromWatch($, page.url);

    const id = extractVideoId(page.url) || extractVideoId(args.id);
    meta.id = id ? 'dramacafe:' + id : args.id;
    meta.type = 'movie';

    return { meta };
  } catch (error) {
    console.log('DramaCafe getMeta: ' + error.message);
    return { meta: null };
  }
}

module.exports = {
  getStreams,
  getCatalog,
  getMeta,
};
