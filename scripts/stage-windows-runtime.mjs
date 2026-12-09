// node scripts/stage-windows-runtime.mjs <new staging directory>/application
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = path.resolve(process.argv[2] ?? '.');
assert.ok(process.argv.length === 3 && path.basename(target) === 'application', 'Specify a new staging application directory');
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.ok(Number(process.versions.node.split('.')[0]) >= 24);
for (const name of ['runtime', 'node_modules', 'licenses']) {
  assert.ok(!fs.existsSync(path.join(target, name)), 'Refusing to replace existing ' + name);
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const lock = readJson(path.join(root, 'package-lock.json')).packages;
const nodeBinary = process.execPath;
const compiledNode = path.join(process.env.ProgramFiles, 'nodejs', 'node.exe');
assert.equal(fs.realpathSync.native(nodeBinary).toLowerCase(), fs.realpathSync.native(compiledNode).toLowerCase(),
  'Build using the installed Node.js runtime under Program Files');
const verifySignature = `Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$sig=Get-AuthenticodeSignature -LiteralPath $env:ZHIXU_NODE_EXE
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(^|, )O=OpenJS Foundation(,|$)') { throw 'The Node.js OpenJS Authenticode signature could not be verified.' }`;
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', verifySignature], {
  env: { ...process.env, ZHIXU_NODE_EXE: nodeBinary }, windowsHide: true,
});
// Vendored verbatim from https://raw.githubusercontent.com/nodejs/node/v24.15.0/LICENSE.
// A future runtime requires the notice from its matching tag before it can ship.
const nodeNotices = { 'v24.15.0': '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18' };
const nodeLicense = path.join(root, 'scripts', 'licenses', 'node-' + process.version + '-LICENSE.txt');
assert.ok(nodeNotices[process.version], 'Add the matching full Node.js license for ' + process.version);
const licenseText = fs.readFileSync(nodeLicense, 'utf8').replaceAll('\r\n', '\n');
assert.equal(createHash('sha256').update(licenseText).digest('hex'), nodeNotices[process.version], 'Unexpected Node.js license');

// Walk the locked installed dependency tree with Node's directory lookup. Nested
// versions keep their original paths. Absent OS-specific optional packages are OK.
const runtimeRoots = ['fastify', '@fastify/cookie', '@fastify/static', '@fastify/multipart',
  '@node-rs/argon2', 'date-fns', 'date-fns-tz', 'archiver', 'web-push', 'zod'];
function dependencyTree(roots) {
  const selected = new Map();
  function visit(key) {
    if (selected.has(key)) return;
    const location = path.join(root, key);
    const pkg = readJson(path.join(location, 'package.json'));
    const expected = lock[key];
    assert.ok(expected && !expected.link && !fs.lstatSync(location).isSymbolicLink(), 'Unpinned package ' + key);
    assert.equal(pkg.version, expected.version, 'Dependency differs from lockfile: ' + key);
    assert.ok(fs.realpathSync.native(location).toLowerCase().startsWith(fs.realpathSync.native(path.join(root, 'node_modules')).toLowerCase() + path.sep));
    selected.set(key, pkg);
    const search = createRequire(path.join(location, 'package.json')).resolve.paths('dependency-probe');
    const dependencies = { ...expected.dependencies, ...expected.peerDependencies, ...expected.optionalDependencies };
    for (const name of Object.keys(dependencies)) {
      const match = search.map(dir => path.relative(root, path.join(dir, name)).replaceAll('\\', '/'))
        .find(candidate => candidate.startsWith('node_modules/') && lock[candidate] && fs.existsSync(path.join(root, candidate, 'package.json')));
      if (match) visit(match);
      else if (!expected.optionalDependencies?.[name] && !expected.peerDependenciesMeta?.[name]?.optional) {
        throw new Error('Missing production dependency: ' + name + ' required by ' + key);
      }
    }
  }
  for (const name of roots) visit('node_modules/' + name);
  return selected;
}

// tslib is shared by the optional WebAssembly stack below.
const server = dependencyTree([...runtimeRoots, 'tslib']);
assert.ok(server.has('node_modules/@node-rs/argon2-win32-x64-msvc'), 'Missing Windows x64 Argon2 native binding');
const omittedDirs = new Set(['node_modules', 'test', 'tests', '__tests__', 'fixtures', 'test-fixtures',
  'example', 'examples', 'benchmark', 'benchmarks', 'bench', 'coverage', 'docs']);
for (const key of server.keys()) {
  const source = path.join(root, key);
  fs.cpSync(source, path.join(target, key), {
    recursive: true,
    filter(file) {
      if (file === source) return true;
      const name = path.basename(file);
      if (name.startsWith('.') || omittedDirs.has(name.toLowerCase())) return false;
      const info = fs.lstatSync(file);
      if (!info.isFile() && !info.isDirectory()) throw new Error('Unexpected symlink or special file: ' + file);
      return !/\.(?:map|tsbuildinfo|pem|key|pfx|p12|sqlite|log)$|\.d\.[mc]?ts$/i.test(name);
    },
  });
}
const runtimeDir = path.join(target, 'runtime');
fs.mkdirSync(runtimeDir, {recursive: true});
fs.copyFileSync(nodeBinary, path.join(runtimeDir, 'node.exe'));
assert.equal(sha256(nodeBinary), sha256(path.join(runtimeDir, 'node.exe')));
fs.writeFileSync(path.join(runtimeDir, 'LICENSE.txt'), licenseText);

// The Windows native addon imports VCRUNTIME140.dll. On a fresh Windows PC
// the upstream loader transparently falls back to its published WASI build.
// npm normally skips that target on x64, so carry its lockfile-verified
// tarballs for offline builds without installing packages on the end user's PC.
const wasiPackages = ['@node-rs/argon2-wasm32-wasi', '@napi-rs/wasm-runtime', '@emnapi/core',
  '@emnapi/runtime', '@emnapi/wasi-threads', '@tybys/wasm-util'];
for (const name of wasiPackages) {
  const key = 'node_modules/' + name;
  if (server.has(key)) continue;
  const expected = lock[key];
  const filename = name.slice(1).replace('/', '-') + '-' + expected.version + '.tgz';
  const archive = path.join(root, 'scripts', 'vendor', 'argon2-wasi', filename);
  const digest = 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
  assert.equal(digest, expected.integrity, 'Unexpected registry tarball: ' + filename);
  const destination = path.join(target, key);
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  const entries = execFileSync(tar, ['-tf', archive], {encoding: 'utf8', windowsHide: true}).trim().split(/\r?\n/);
  assert.ok(entries.every(entry => /^package\/[\w@.+/-]+$/.test(entry) && !entry.split('/').includes('..')), 'Unexpected archive member');
  fs.mkdirSync(destination, {recursive: true});
  execFileSync(tar, ['-xf', archive, '--strip-components', '1', '-C', destination], {windowsHide: true});
  const pkg = readJson(path.join(destination, 'package.json'));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, expected.version);
  server.set(key, pkg);
}
// This older WASI binary uses a thread layout incompatible with the installed
// emnapi worker pool. Its documented single-thread mode (pool size 0) keeps
// the same async hash/verify API and PHC format for this single-user fallback.
const wasiLoader = path.join(target, 'node_modules/@node-rs/argon2-wasm32-wasi/argon2.wasi.cjs');
const upstream = fs.readFileSync(wasiLoader, 'utf8');
const poolOption = /  asyncWorkPoolSize: \(function\(\) \{[\s\S]*?\}\)\(\),/g;
assert.equal([...upstream.matchAll(poolOption)].length, 1, 'Review the WASI worker setup for this version');
fs.writeFileSync(wasiLoader, upstream.replace(poolOption, '  asyncWorkPoolSize: 0, // Zhixu: emnapi single-thread fallback.'));

// The browser bundle also embeds packages which the Node server never loads.
const browserRoots = Object.keys(lock[''].dependencies).filter(name => !runtimeRoots.includes(name));
const workboxRoots = Object.keys(lock).filter(key => /^node_modules\/workbox-[^/]+$/.test(key)
  && !['node_modules/workbox-build', 'node_modules/workbox-cli'].includes(key)).map(key => key.slice('node_modules/'.length));
const notices = new Map([...server, ...dependencyTree([...browserRoots, ...workboxRoots])]);
const licenseDir = path.join(target, 'licenses');
fs.mkdirSync(licenseDir, {recursive: true});
const output = ['Third-party software notices', 'Node.js and its bundled components: see ../runtime/LICENSE.txt.'];
const recorded = new Set();
for (const [key, pkg] of [...notices].sort(([a], [b]) => a.localeCompare(b))) {
  const identity = pkg.name + '@' + pkg.version;
  if (recorded.has(identity)) continue;
  recorded.add(identity);
  const location = path.join(server.has(key) ? target : root, key);
  output.push('\n========== ' + identity + ' ==========', 'Registry: https://www.npmjs.com/package/' + pkg.name,
    'License: ' + (typeof pkg.license === 'string' ? pkg.license : lock[key].license ?? 'see package notices'));
  const files = fs.readdirSync(location, {withFileTypes: true})
    .filter(entry => entry.isFile() && /^(licen[sc]e|copying|notice|copyright)(?:$|[.-])/i.test(entry.name));
  for (const entry of files) output.push(fs.readFileSync(path.join(location, entry.name), 'utf8'));
  if (!files.length && pkg.author) output.push('Author: ' + (typeof pkg.author === 'string' ? pkg.author : pkg.author.name));
}
fs.writeFileSync(path.join(licenseDir, 'THIRD-PARTY-NOTICES.txt'), output.join('\n'));
console.log(JSON.stringify({node: process.version, arch: process.arch, serverPackagePaths: server.size,
  thirdPartyNotices: recorded.size, nodeSha256: sha256(nodeBinary)}));
