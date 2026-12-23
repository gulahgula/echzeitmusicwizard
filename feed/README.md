# Calendar feed

A small web function. A calendar app asks for `…?a=Axel%20Dorner%7CTony%20Elieh`
and gets the shows of those artists, taken from echtzeitmusik.de.

- `handler.js`: the feed itself. No database, no accounts.
- `node feed/build.js` writes one file per kind of host to `feed/dist/`:
  `feed.deno.js` (Supabase, Deno Deploy) and `feed.worker.js` (Cloudflare Workers).
- It must be public without a login, since calendar apps cannot sign in.
- Once it is online, put its address in `FEED_URL` at the top of
  `echtzeitmusik-v3/analysis/analysis.js`. "Subscribe" then appears on the
  Calendar page. Until then only the download is offered.

The names somebody follows are part of the address, so the host sees them. The
function does not store them, but a host may keep request logs.
The calendar is read at most every half hour per running copy.
