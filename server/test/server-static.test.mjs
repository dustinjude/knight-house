// The director server's static files: web/ at /, content types, no listings, no way out of web/.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_WEB_DIR, startServer } from '../director-server.mjs';

const ROOT = process.env.KH_CONTENT_ROOT || undefined;
const SECRET = 'top secret: outside web';
const live = [];
const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-server-static-'));
  tmpDirs.push(dir);
  return dir;
};
after(async () => {
  for (const srv of live) await srv.close();
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

// A raw request: fetch would tidy "..", "%2e" and friends out of the path before sending it.
function raw(url, rawPath, { method = 'GET', headers = {} } = {}) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: hostname, port, method, path: rawPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

// A web folder with one file of each kind, and a secret beside it (outside it).
function makeSite() {
  const top = tmp();
  fs.writeFileSync(path.join(top, 'secret.txt'), SECRET);
  fs.writeFileSync(path.join(top, 'package.json'), `{"secret": "${SECRET}"}`);
  const web = path.join(top, 'web');
  fs.mkdirSync(path.join(web, 'systems'), { recursive: true });
  fs.mkdirSync(path.join(web, 'empty'), { recursive: true });
  fs.mkdirSync(path.join(web, 'dev'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>home</title>');
  fs.writeFileSync(path.join(web, 'dev', 'index.html'), '<!doctype html><title>dev</title>');
  fs.writeFileSync(path.join(web, 'systems', 'app.mjs'), 'export const x = 1;');
  fs.writeFileSync(path.join(web, 'systems', 'old.js'), 'var x = 1;');
  fs.writeFileSync(path.join(web, 'style.css'), 'body { color: red }');
  fs.writeFileSync(path.join(web, 'data.json'), '{"ok":true}');
  fs.writeFileSync(path.join(web, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(web, 'pixel.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  fs.writeFileSync(path.join(web, 'name with space.txt'), 'spaced');
  fs.writeFileSync(path.join(web, '.env'), SECRET);
  try {
    fs.symlinkSync(path.join(top, 'secret.txt'), path.join(web, 'link.txt'));
  } catch { /* no symlinks here */ }
  return web;
}

describe('static files', () => {
  let srv;
  before(async () => {
    srv = await startServer({ port: 0, savesDir: tmp(), webDir: makeSite(), root: ROOT });
    live.push(srv);
  });

  test('serves each kind with its content type and Cache-Control: no-store', async () => {
    const expect = {
      '/': 'text/html; charset=utf-8',
      '/index.html': 'text/html; charset=utf-8',
      '/systems/app.mjs': 'text/javascript; charset=utf-8',
      '/systems/old.js': 'text/javascript; charset=utf-8',
      '/style.css': 'text/css; charset=utf-8',
      '/data.json': 'application/json; charset=utf-8',
      '/icon.svg': 'image/svg+xml',
      '/pixel.png': 'image/png',
      '/name%20with%20space.txt': 'text/plain; charset=utf-8',
      '/index.html?cache=bust': 'text/html; charset=utf-8',
    };
    for (const [route, type] of Object.entries(expect)) {
      const res = await fetch(srv.url + route);
      assert.equal(res.status, 200, route);
      assert.equal(res.headers.get('content-type'), type, route);
      assert.equal(res.headers.get('cache-control'), 'no-store', route);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', route);
      assert.ok((await res.arrayBuffer()).byteLength > 0, route);
    }
  });

  test('HEAD has the headers and no body; other methods are refused', async () => {
    const head = await raw(srv.url, '/style.css', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], 'text/css; charset=utf-8');
    assert.equal(head.body.length, 0);
    const post = await fetch(`${srv.url}/style.css`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal((await post.json()).error.code, 'method_not_allowed');
  });

  test('no directory listings', async () => {
    const empty = await raw(srv.url, '/empty/');
    assert.equal(empty.status, 404);
    assert.equal((await raw(srv.url, '/empty')).status, 404);
    assert.equal((await raw(srv.url, '/systems/')).status, 404);
    assert.doesNotMatch(empty.body.toString(), /app\.mjs|old\.js/);
    const folder = await raw(srv.url, '/dev');
    assert.equal(folder.status, 301, 'a folder with an index page is sent to it');
    assert.equal(folder.headers.location, '/dev/');
    assert.equal((await raw(srv.url, '/dev/')).status, 200);
    const sneaky = await raw(srv.url, '//dev');
    assert.equal(sneaky.status, 301);
    assert.equal(sneaky.headers.location, '/dev/', 'a redirect never points off the site');
    assert.equal((await raw(srv.url, '/missing.html')).status, 404);
  });

  test('no way out of the web folder, and nothing hidden in it', async () => {
    const attempts = [
      '/..%2f', '/..%2fsecret.txt', '/..%2Fsecret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/%2E%2E%2Fsecret.txt',
      '/.%2e/secret.txt', '/%2e./secret.txt', '/..%5csecret.txt', '/..\\secret.txt', '/../secret.txt', '/../../secret.txt',
      '/systems/..%2f..%2fsecret.txt', '/systems/%2e%2e/%2e%2e/secret.txt', '/..%2f..%2fpackage.json', '/%252e%252e/secret.txt',
      '/..%c0%afsecret.txt', '/%2e%2e%5c%2e%2e%5csecret.txt', '//secret.txt', '/./secret.txt', '/..', '/%2e%2e',
      '/secret.txt%00.html', '/index.html%00', '/.env', '/%2eenv', '/link.txt', '/systems/../../secret.txt',
      `/${encodeURIComponent(path.resolve('/etc/passwd'))}`, '/C:%5cWindows%5cwin.ini', '/%', '/%zz',
    ];
    for (const attempt of attempts) {
      const res = await raw(srv.url, attempt);
      assert.ok([400, 404].includes(res.status), `${attempt} -> ${res.status}`);
      assert.doesNotMatch(res.body.toString(), /top secret|root:/, attempt);
    }
    const ok = await fetch(`${srv.url}/api/health`);
    assert.equal(ok.status, 200, 'still serving');
  });
});

describe('the real web folder', () => {
  let srv;
  before(async () => {
    srv = await startServer({ port: 0, savesDir: tmp(), root: ROOT });
    live.push(srv);
  });

  test('serves the client, the harness and the mini-games', async () => {
    for (const route of ['/systems/director-client.mjs', '/dev/app-harness.html', '/dev/dj-booth.html', '/systems/beer-pong.mjs']) {
      const res = await fetch(srv.url + route);
      assert.equal(res.status, 200, route);
      assert.equal(await res.text(), fs.readFileSync(path.join(DEFAULT_WEB_DIR, ...route.split('/').filter(Boolean)), 'utf8'), route);
    }
    const root = await fetch(`${srv.url}/`);
    if (fs.existsSync(path.join(DEFAULT_WEB_DIR, 'index.html'))) {
      assert.equal(root.status, 200);
      assert.match(root.headers.get('content-type'), /^text\/html/);
    } else {
      assert.equal(root.status, 404, 'no listing of web/ while there is no index page');
    }
  });

  test('the server, the content and the repo are not reachable', async () => {
    for (const attempt of ['/..%2fserver%2fdirector-server.mjs', '/%2e%2e/server/README.md', '/../data/cast_seed.json', '/..%2f.git', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/../.gitignore']) {
      const res = await raw(srv.url, attempt);
      assert.equal(res.status, 404, attempt);
    }
  });
});
