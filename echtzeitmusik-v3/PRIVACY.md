# Privacy Policy

## Data Collection

The echtzeitmusik Berlin browser extension has no accounts, analytics or tracking. What you follow stays on your device. The one exception is a search you start yourself: "Find music" sends the names of the artists you look up to MusicBrainz.

## Data Storage

All data is stored locally on your device using the `chrome.storage.local` API and a local IndexedDB database (`echzeit-catalogue`):

| Data | Purpose |
|------|---------|
| `watchedArtists` | Artists you choose to follow |
| `likedSounds` | Instruments and genres you picked under "Sounds you like" |
| `artistMusic` | Music pages found for artists you looked up |
| `unreadNotifications` | Notification queue for followed artist events |
| `dismissedNotifIds` | IDs of notifications you have dismissed |
| `notifiedThresholds` | Which lead-time reminders (1d/5h/3h/1h) have already fired |
| `knownEvents` / `firedCancellations` | State used to detect and de-duplicate cancelled shows |
| `echzeit-catalogue` (IndexedDB) | The artist catalogue you build locally from the calendar |

## Network Access

1. The public concert calendar from `https://echtzeitmusik.de`, fetched automatically.
2. `https://musicbrainz.org`, an open music database, only when you press "Find music" or "Find their pages". The request contains the artist's name and nothing about you or what you follow. As with any website, MusicBrainz sees your IP address.

Links to Bandcamp, SoundCloud, YouTube and maps open those sites only when you click them.

All artist, instrument, and genre data is derived locally from that calendar. The extension does not read the content of, or interact with, any other web pages you visit.

## On-page banners

Immediately after you interact with the extension popup (for example following an artist), the extension may briefly display a small confirmation banner on the tab you are currently viewing. This uses Chrome's temporary `activeTab` permission and only writes the banner — it never reads the page's content.

## Notifications

With your notification setting enabled, the extension informs you about upcoming concerts of artists you follow via the browser's native notification system. All notification content is generated locally from the public calendar data.

## Third Parties

No analytics, tracking or advertising. The only third-party service is the MusicBrainz lookup described above, and only when you ask for it.

## Updates

This privacy policy may be updated occasionally. Continued use of the extension constitutes acceptance of any changes.
