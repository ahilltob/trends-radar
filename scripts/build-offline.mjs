// Build a portable copy of the public replay, including all geography and media.
// Run with node scripts/build-offline.mjs [output.html] from any working directory.
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const publicDir = path.join(project, 'public');
const output = process.argv[2] ? path.resolve(process.argv[2]) : path.join(project, 'offline', 'Trends-Radar.html');
const readPublicText = name => readFile(path.join(publicDir, name), 'utf8');
const json = value => JSON.stringify(value).replaceAll('<', '\\u003c');
const mediaTypes = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

async function readAssets(directory, assets = {}) {
  const entries = await readdir(path.join(publicDir, directory), { withFileTypes: true });
  for (const item of entries) {
    const key = path.posix.join(directory, item.name);
    if (item.isDirectory()) {
      await readAssets(key, assets);
    } else {
      const mime = mediaTypes[path.extname(key)];
      if (mime) {
        const bytes = await readFile(path.join(publicDir, key));
        assets['/' + key] = 'data:' + mime + ';base64,' + bytes.toString('base64');
      }
    }
  }
  return assets;
}

const assets = await readAssets('');
function normalizedAsset(owner, request) {
  const relativePath = request.startsWith('/')
    ? request.slice(1)
    : path.posix.join(path.posix.dirname(owner), request);
  return '/' + path.posix.normalize(relativePath);
}
function assetReference(owner, request, original) {
  const key = normalizedAsset(owner, request);
  return assets[key] ? 'globalThis.TRENDS_RADAR_ASSETS[' + JSON.stringify(key) + ']' : original;
}

// Native ES modules retain their original scopes and exports. The import map
// resolves the embedded modules even on file://, where sibling module imports
// are normally blocked by the browser's origin policy.
const modules = new Map();
const moduleName = name => '@trends-radar/' + name;
function rewriteModule(name, source) {
  const dependencies = new Set();
  let code = source.replace(/(\bfrom\s+|\bimport\s*)(['"])(\.{1,2}\/[^'"\r\n]+\.m?js)\2/g,
    (_, prefix, quote, request) => {
      const dependency = path.posix.join(path.posix.dirname(name), request);
      dependencies.add(dependency);
      return prefix + quote + moduleName(dependency) + quote;
    });
  // Handle module-local image constants as well as the static SVG relief layer.
  code = code.replace(/new URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)\.href|(['"])((?:\.{0,2}\/)?(?:geo|images|fonts)\/[^'"]+?\.(?:webp|jpg|jpeg|png|woff2?))\3/g,
    (original, urlQuote, urlRequest, pathQuote, plainRequest) =>
      assetReference(name, urlRequest ?? plainRequest, original));
  return { code, dependencies };
}
async function collect(name) {
  if (modules.has(name)) return;
  const { code, dependencies } = rewriteModule(name, await readPublicText(name));
  modules.set(name, code);
  for (const dependency of dependencies) await collect(dependency);
}
await collect('app.mjs');
const imports = {};
for (const [name, code] of modules) {
  imports[moduleName(name)] = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
}

let html = await readPublicText('index.html');
const styles = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="\.\/([\w/-]+\.css)"\s*\/?>/g)];
if (!styles.length) throw Error('No local stylesheets found in the entry page.');
for (const [link, name] of styles) {
  let css = await readPublicText(name);
  css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (original, quote, request) => {
    const embedded = assets[normalizedAsset(name, request.trim())];
    return embedded ? 'url("' + embedded + '")' : original;
  });
  html = html.replace(link, () => '<style>' + css + '</style>');
}
const entry = /<script\s+type="module"\s+src="\.\/app\.mjs"\s*>\s*<\/script>/;
if (!entry.test(html)) throw Error('The public entry page has changed. Check its stylesheet and module references.');
const policy = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
const bootstrap = '<script>globalThis.TRENDS_RADAR_OFFLINE=true;globalThis.TRENDS_RADAR_ASSETS=' + json(assets) + ';</script>';
const importMap = '<script type="importmap">' + json({ imports }) + '</script>';
html = html.replace('<head>', () => '<head>\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace(entry, () => [bootstrap, importMap, '<script type="module">import "@trends-radar/app.mjs";</script>'].join('\n'));
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html);
console.log('Built ' + output + ' (' + Math.ceil(Buffer.byteLength(html) / 1024) + ' KiB).');
