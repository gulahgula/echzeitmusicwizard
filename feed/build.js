// node feed/build.js → feed/dist/feed.js, one ES module with no dependencies.
// It holds the extension's own parser, so the feed finds the same shows as the dashboard.
const fs = require('node:fs');
const path = require('node:path');
const shared = ['dictionaries', 'extractor', 'parser', 'insights'].map(f => path.join(__dirname, '..', 'echtzeitmusik-v3', 'shared', `${f}.js`));
const source = [...shared, path.join(__dirname, 'handler.js')].map(f => fs.readFileSync(f, 'utf8')).join('\n');
const START = {
  deno: 'Deno.serve(handle);',                     // Supabase Edge Functions, Deno Deploy
  worker: 'export default { fetch: handle };',     // Cloudflare Workers, Bun
  none: 'export { createFeed };',
};
function bundle(target) {
  if (!START[target]) throw new Error(`target must be one of ${Object.keys(START).join(', ')}`);
  return `// Built by feed/build.js. Do not edit.\nconst createFeed = (function () {\n${source}\nreturn createFeed;\n}).call(globalThis);\n${target === 'none' ? '' : 'const handle = createFeed();\n'}${START[target]}\n`;
}
module.exports = { bundle };
if (require.main === module) {
  const out = path.join(__dirname, 'dist');
  fs.mkdirSync(out, { recursive: true });
  for (const t of ['deno', 'worker']) fs.writeFileSync(path.join(out, `feed.${t}.js`), bundle(t));
  console.log('Wrote feed/dist/feed.deno.js and feed/dist/feed.worker.js');
}
