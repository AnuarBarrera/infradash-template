import { readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const outputDirectory = resolve('dist/ui');
const htmlFiles = [];
function findHtml(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) findHtml(path);
    else if (entry.isFile() && entry.name === 'heatmap-app.html') htmlFiles.push(path);
  }
}

findHtml(outputDirectory);
if (htmlFiles.length !== 1) throw new Error('Expected exactly one generated heatmap-app.html');

const htmlPath = htmlFiles[0];
const html = readFileSync(htmlPath, 'utf8');
const allowedRoot = realpathSync(outputDirectory);
const assets = new Map();
const assetPattern = /<(script|link)\b([^>]*?)>/gi;
for (const match of html.matchAll(assetPattern)) {
  const tag = match[1].toLowerCase();
  const attributes = match[2];
  const source = tag === 'script'
    ? attributes.match(/\bsrc="([^"]+)"/i)?.[1]
    : /\brel="stylesheet"/i.test(attributes) ? attributes.match(/\bhref="([^"]+)"/i)?.[1] : undefined;
  if (!source) continue;
  if (/^(?:[a-z]+:|\/|\\|#)/i.test(source)) throw new Error(`External or absolute UI asset rejected: ${source}`);
  const target = realpathSync(resolve(dirname(htmlPath), source));
  const rel = relative(allowedRoot, target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(allowedRoot, rel) !== target) {
    throw new Error(`UI asset escapes dist/ui: ${source}`);
  }
  assets.set(source, { tag, attributes, contents: readFileSync(target, 'utf8') });
}

let bundled = html;
for (const [source, asset] of assets) {
  const original = `<${asset.tag}${asset.attributes}>`;
  if (asset.tag === 'script') {
    bundled = bundled.replace(original, `<script type="module">${asset.contents.replaceAll('</script', '<\\/script')}</script>`);
  } else {
    bundled = bundled.replace(original, `<style>${asset.contents.replaceAll('</style', '<\\/style')}</style>`);
  }
  if (bundled === html) throw new Error(`Failed to inline UI asset: ${source}`);
}

if (/<(?:script|link)\b[^>]*(?:src|href)="(?:\.\/)?assets\//i.test(bundled)) {
  throw new Error('Generated UI still references a local asset');
}
const canonicalPath = resolve(outputDirectory, 'heatmap-app.html');
const temporaryPath = `${canonicalPath}.tmp`;
writeFileSync(temporaryPath, bundled, { mode: 0o644 });
renameSync(temporaryPath, canonicalPath);
if (htmlPath !== canonicalPath) unlinkSync(htmlPath);
