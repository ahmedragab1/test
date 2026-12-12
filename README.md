# Drama Cafe — VyseTV scraper list plugin

Files:
- `manifest.json`
- `providers/dramacafe.js`

## Install
Host this folder as a scraper-list repository, or add its `manifest.json` URL in VyseTV's repository/addon settings according to your build.

## What it does
- Latest-movie catalog from the Drama Cafe homepage.
- Search catalog (tries the site's common PHP/query search routes).
- Movie metadata from Open Graph and page headings.
- Playback discovery by following the movie page's iframe/embed chain and decoding common Dean Edwards P.A.C.K.E.R. scripts.

## Notes
This is a first implementation based on the live site structure and the supplied Bad Day movie page. The site's search route and 1vid player obfuscation can change. The scraper intentionally returns only direct media URLs (`m3u8`, `mpd`, `mp4`), not player-page URLs. If the player changes its packing format or uses a runtime-generated token, the extraction section will need an update.
