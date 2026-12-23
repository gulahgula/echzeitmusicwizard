# echtzeitmusik Berlin

A browser extension for exploring Berlin's experimental music scene through [echtzeitmusik.de](https://echtzeitmusik.de).

Browse concerts, discover artists and their instruments, follow musicians, and receive notifications when they perform.

## Features

- **Concert browser** — compact popup with Today / Tomorrow / Next 7 / Month / All views
- **Artist discovery** — automatic extraction of performers and instruments from event descriptions
- **Following** — save artists to track their upcoming shows
- **Notifications** — badge counter and toast alerts when followed artists are playing
- **For you** — shows ranked by the artists you follow, the people they play with and the sounds you pick, each with its reason
- **Listen before you go** — an artist's own music pages, looked up in MusicBrainz when you ask
- **Scene map** — who plays with whom, as a map or a list
- **Archive** — every artist and show seen so far, kept on your computer, with each artist's full concert history
- **Calendar view** — monthly calendar of followed artists' events or of all shows
- **ICS export** — one show, or all shows by the artists you follow
- **Calendar feed** — a small web function in [feed/](feed/README.md), not in use

## Installation

Install from the [Chrome Web Store](https://chromewebstore.google.com) (search "echtzeitmusik Berlin").

### Manual

```bash
git clone https://github.com/gulahgula/echzeitmusicwizard.git
```

Open `chrome://extensions`, enable Developer mode, click **Load unpacked**, and select the `echtzeitmusik-v3/` folder (`echtzeitmusik-extension/` is the old 2.2 version).

### Firefox

Run `node firefox/build.js`. It turns the same source into a Firefox package (140 or newer). To try it, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and select `firefox/dist/manifest.json`. Store text is in `store-assets/firefox-listing.txt`.

## Privacy

This extension stores your followed artists and notification state locally in `chrome.storage.local`. It fetches concert data from echtzeitmusik.de. When you press "Find music", the artist's name is sent to MusicBrainz. Nothing else leaves your device.

See [PRIVACY.md](echtzeitmusik-v3/PRIVACY.md) for the full privacy policy.

## Tests

```bash
node --test tests/*.test.js
node tests/popup-layout.js   # popup in Chromium, needs Playwright
node tests/artist-history.js # past shows in the artist panel, needs Playwright
```
