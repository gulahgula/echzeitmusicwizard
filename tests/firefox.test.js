const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { firefoxManifest, splitBackground } = require('../firefox/build.js');

const src = path.join(__dirname, '..', 'echtzeitmusik-v3');
const chrome = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
const code = fs.readFileSync(path.join(src, 'background.js'), 'utf8');

test('Firefox loads the same background scripts, in the same order', () => {
  const { scripts, code: rest } = splitBackground(code);
  assert.deepEqual(scripts, ['shared/dictionaries.js', 'shared/extractor.js', 'shared/parser.js', 'shared/catalogue-db.js', 'background.js']);
  assert.ok(!rest.includes('importScripts('));
  assert.throws(() => splitBackground('// no imports\n'));
});

test('the Firefox manifest differs from Chrome only where it must', () => {
  const m = firefoxManifest(chrome, ['background.js']);
  assert.deepEqual(m.background, { scripts: ['background.js'] });
  assert.equal(m.browser_specific_settings.gecko.id, 'echtzeitmusik-berlin@gulahgula');
  for (const key of ['version', 'name', 'description', 'permissions', 'host_permissions']) assert.deepEqual(m[key], chrome[key]);
  assert.ok(chrome.background.service_worker, 'the Chrome manifest is left alone');
});
