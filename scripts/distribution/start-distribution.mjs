// Entry point for the Windows distribution. Program files may be read-only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import webPush from 'web-push';

if (!path.isAbsolute(process.env.LOCALAPPDATA ?? '')) throw new Error('未找到 Windows 用户资料目录。');
const state = path.join(process.env.LOCALAPPDATA, 'Zhixu');
const logDir = path.join(state, 'logs');
const keysFile = path.join(state, 'keys.json');
const portFile = path.join(state, 'port.txt');
const instanceFile = path.join(state, 'running.json');
const thisFile = fileURLToPath(import.meta.url);
const appRoot = path.dirname(path.dirname(thisFile));

function instanceKeys() {
  if (!fs.existsSync(keysFile)) {
    const keys = webPush.generateVAPIDKeys();
    const draft = keysFile + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(draft, JSON.stringify({
      sessionSecret: crypto.randomBytes(48).toString('base64url'), ...keys
    }), { flag: 'wx', mode: 0o600 });
    try {
      // Atomic and exclusive even if two copies are started simultaneously.
      fs.linkSync(draft, keysFile);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      fs.unlinkSync(draft);
    }
  }
  const keys = JSON.parse(fs.readFileSync(keysFile, 'utf8'));
  if (!keys.sessionSecret || keys.sessionSecret.length < 32 || !keys.publicKey || !keys.privateKey) {
    throw new Error('用户目录中的 keys.json 不完整，请从自己的备份恢复该文件。');
  }
  return keys;
}

function portNumber() {
  const value = fs.existsSync(portFile) ? fs.readFileSync(portFile, 'utf8').replace(/^\uFEFF/, '').trim() : '8787';
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('port.txt 需要填写 1 至 65535 之间的端口号。');
  }
  return Number(value);
}

function publicOrigin(port) {
  const file = path.join(state, 'origin.txt');
  if (!fs.existsSync(file)) return 'http://127.0.0.1:' + port;
  try {
    const url = new URL(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim());
    if (url.protocol === 'https:' && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) {
      return url.origin;
    }
  } catch { /* Display a readable configuration error below. */ }
  throw new Error('origin.txt 请只填写 HTTPS 站点地址，例如 https://电脑名称.私网名称.ts.net。');
}

async function identify(origin, publicKey) {
  try {
    const response = await fetch(origin + '/api/v1/session/me', {
      redirect: 'error', signal: AbortSignal.timeout(900)
    });
    if (response.ok && (await response.json()).vapidPublicKey === publicKey) return 'ours';
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return 'free';
  }
  return 'other';
}

function readRunning() {
  try {
    return JSON.parse(fs.readFileSync(instanceFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function stopRequest(id) {
  if (!/^[a-f0-9-]{36}$/.test(id ?? '')) throw new Error('运行记录无效。');
  return path.join(state, 'stop-' + id);
}

async function serve(port, keys) {
  const origin = publicOrigin(port);
  Object.assign(process.env, {
    HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'production',
    DATA_DIR: path.join(state, 'data'), LOG_DIR: logDir,
    SESSION_SECRET: keys.sessionSecret, VAPID_PUBLIC_KEY: keys.publicKey,
    VAPID_PRIVATE_KEY: keys.privateKey,
    VAPID_SUBJECT: origin.startsWith('https://') ? origin : 'mailto:local@my-checklist.invalid',
    APP_ORIGIN: origin
  });
  const { app } = await import('../dist/server/index.js');
  const id = crypto.randomUUID();
  const requestFile = stopRequest(id);
  const draft = instanceFile + '.' + id + '.tmp';
  fs.writeFileSync(draft, JSON.stringify({ id, port }), { flag: 'wx' });
  fs.renameSync(draft, instanceFile);
  const watcher = setInterval(async () => {
    if (!fs.existsSync(requestFile)) return;
    clearInterval(watcher);
    // Event-stream clients can otherwise keep a stopped instance alive.
    const closing = app.close();
    app.server.closeAllConnections();
    await closing;
    const { db } = await import('../dist/server/db.js');
    db.close();
    fs.rmSync(requestFile, { force: true });
    if (readRunning()?.id === id) fs.rmSync(instanceFile, { force: true });
  }, 400);
  watcher.unref();
}

async function start(port, keys) {
  publicOrigin(port);
  const origin = 'http://127.0.0.1:' + port;
  const status = await identify(origin, keys.publicKey);
  if (status === 'ours') return origin;
  if (status !== 'free') throw new Error('本机端口 ' + port + ' 已被其他程序使用。请按使用说明更换端口。');
  const fd = fs.openSync(path.join(logDir, 'start.log'), 'a');
  let child;
  try {
    child = spawn(process.execPath, [thisFile, 'serve'], {
      cwd: appRoot, detached: true, windowsHide: true, stdio: ['ignore', fd, fd]
    });
  } finally {
    fs.closeSync(fd);
  }
  let failure;
  child.once('error', error => { failure = error; });
  child.unref();
  for (let i = 0; i < 80; i++) {
    if (failure) throw failure;
    if (await identify(origin, keys.publicKey) === 'ours' && readRunning()?.port === port) return origin;
    if (child.exitCode !== null) break;
    await sleep(150);
  }
  if (child.exitCode === null && child.pid) child.kill();
  throw new Error('知序服务启动失败。请查看 ' + path.join(logDir, 'start.log'));
}

async function stop() {
  const run = readRunning();
  if (!run || !fs.existsSync(keysFile)) return;
  if (await identify('http://127.0.0.1:' + run.port, instanceKeys().publicKey) !== 'ours') return;
  fs.writeFileSync(stopRequest(run.id), '');
  for (let i = 0; i < 70; i++) {
    if (readRunning()?.id !== run.id) return;
    await sleep(150);
  }
  throw new Error('后台服务仍在停止，请稍后再试。');
}

try {
  const action = process.argv[2];
  if (action === 'stop') await stop();
  else if (action === 'start' || action === 'serve') {
    fs.mkdirSync(logDir, { recursive: true });
    const port = portNumber();
    const keys = instanceKeys();
    if (action === 'serve') await serve(port, keys);
    else {
      // An operator may have edited port.txt while the previous port is active.
      const previous = readRunning();
      if (previous && previous.port !== port && await identify('http://127.0.0.1:' + previous.port, keys.publicKey) === 'ours') {
        throw new Error('原端口的知序仍在运行。请先打开“管理知序”停止后台服务，再使用新端口。');
      }
      console.log(await start(port, keys));
    }
  } else throw new Error('未知启动操作。');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
