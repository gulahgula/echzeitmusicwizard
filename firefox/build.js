// Builds the Firefox package from the Chrome source, so there is one codebase.
//   node firefox/build.js      → firefox/dist/ and echtzeitmusik-berlin-firefox-v<version>.zip
// Needs Node and the `zip` command. Only two things differ from Chrome:
//   1. manifest.json: Firefox runs the background as listed scripts, not as a
//      service worker, and wants an add-on id and a data statement.
//   2. background.js: its importScripts() line becomes that script list.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const src = path.join(__dirname, '..', 'echtzeitmusik-v3');
const dist = path.join(__dirname, 'dist');

function firefoxManifest(chrome, scripts) {
  const manifest = structuredClone(chrome);
  manifest.background = { scripts };
  manifest.action.default_area = 'navbar'; // otherwise hidden behind the puzzle icon
  manifest.browser_specific_settings = {
    gecko: {
      // Never change the id after the first upload: it is how Firefox and the
      // store recognise the add-on and its saved data.
      id: 'echtzeitmusik-berlin@gulahgula',
      strict_min_version: '140.0', // first version that knows the data statement
      // Nothing is collected. The artist name sent by "Find music" is a search
      // the user starts, which Mozilla's policy 6.2.2.2 treats as implicit consent.
      data_collection_permissions: { required: ['none'] },
    },
  };
  return manifest;
}

// Returns the scripts to load, in order, and background.js without the import line.
function splitBackground(code) {
  const line = code.match(/^importScripts\(([^)]*)\);\n/);
  if (!line) throw new Error('background.js must start with one importScripts(...) line');
  const imported = [...line[1].matchAll(/'([^']+)'/g)].map(m => m[1].replace(/^(\.\.\/)+/, ''));
  if (!imported.length) throw new Error('no scripts found in importScripts(...)');
  return { scripts: [...imported, 'background.js'], code: code.slice(line[0].length) };
}

function build() {
  const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
  const background = splitBackground(fs.readFileSync(path.join(src, 'background.js'), 'utf8'));
  for (const file of background.scripts) {
    if (!fs.existsSync(path.join(src, file))) throw new Error(`missing background script: ${file}`);
  }

  fs.rmSync(dist, { recursive: true, force: true });
  fs.cpSync(src, dist, { recursive: true, filter: f => !/\.md$|\.DS_Store$/.test(f) });
  fs.writeFileSync(path.join(dist, 'background.js'), background.code);
  fs.writeFileSync(path.join(dist, 'manifest.json'),
    `${JSON.stringify(firefoxManifest(manifest, background.scripts), null, 2)}\n`);

  const zip = path.join(__dirname, `echtzeitmusik-berlin-firefox-v${manifest.version}.zip`);
  fs.rmSync(zip, { force: true });
  execFileSync('zip', ['-qrX', zip, '.'], { cwd: dist });
  return zip;
}

if (require.main === module) console.log(build());
module.exports = { firefoxManifest, splitBackground };
