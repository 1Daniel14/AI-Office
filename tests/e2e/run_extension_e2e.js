'use strict';
/* Оркестратор e2e-тесту розширення: сертифікат, HTTPS-заглушка, ізольований трекер на 8765,
 * браузер Edge/Chrome. Нічого не змінює в профілі користувача; усе — у тимчасовій папці.
 *   node tests/e2e/run_extension_e2e.js
 * Потрібно: uv, openssl, Edge або Chrome, вільний порт 8765 (справжній AI Office має бути закритий).
 */
const { spawn, spawnSync, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aio-e2e-'));
const MOCK_PORT = 8443;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const kill = p => { try { execSync(`taskkill /F /T /PID ${p.pid}`, { stdio: 'ignore' }); } catch { try { p.kill(); } catch { /* ignore */ } } };

function health() {
  return new Promise(res => http.get('http://127.0.0.1:8765/api/health', r => { r.resume(); res(r.statusCode === 200); }).on('error', () => res(false)));
}
function browserExe() {
  for (const env of ['PROGRAMFILES(X86)', 'PROGRAMFILES', 'LOCALAPPDATA']) {
    const b = process.env[env]; if (!b) continue;
    for (const p of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
      if (fs.existsSync(path.join(b, p))) return path.join(b, p);
    }
  }
  return null;
}
function startTracker() {
  return spawn('uv', ['run', '--no-project', '--python', '3.12', '--with-requirements', 'requirements.txt', 'python', 'tracker.py',
    '--headless', '--strict-port', '--port', '8765', '--quiet', '--no-fallback', '--data-dir', path.join(tmp, 'data')],
  { cwd: ROOT, stdio: 'ignore' });
}

(async () => {
  if (await health()) { console.log('Порт 8765 зайнятий запущеним AI Office — закрийте його для e2e-тесту.'); process.exit(2); }
  const exe = browserExe();
  if (!exe) { console.log('Edge/Chrome не знайдено — e2e пропущено.'); process.exit(2); }
  const cert = path.join(tmp, 'cert.pem'), key = path.join(tmp, 'key.pem');
  const ssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=chatgpt.com',
    '-keyout', key, '-out', cert], { stdio: 'ignore' });
  if (ssl.status !== 0) { console.log('openssl недоступний — e2e пропущено.'); process.exit(2); }

  const mock = spawn('uv', ['run', '--no-project', '--python', '3.12', 'python', path.join(__dirname, 'mock_sites.py'),
    String(MOCK_PORT), cert, key], { stdio: 'ignore' });
  let tracker = startTracker();
  for (let i = 0; i < 60 && !(await health()); i++) await sleep(500);

  const e2e = spawn(process.execPath, [path.join(__dirname, 'extension_e2e.js'), String(MOCK_PORT), exe, tmp], { stdio: 'inherit' });
  const flag = path.join(tmp, 'restart-tracker.flag');
  const watcher = setInterval(async () => {
    if (!fs.existsSync(flag)) return;
    clearInterval(watcher);
    console.log('[оркестратор] аварійно зупиняю трекер…');
    kill(tracker);
    await sleep(4000);
    console.log('[оркестратор] запускаю трекер знову');
    tracker = startTracker();
    for (let i = 0; i < 60 && !(await health()); i++) await sleep(500);
    fs.unlinkSync(flag);
  }, 300);
  e2e.on('exit', code => {
    clearInterval(watcher);
    kill(tracker); kill(mock);
    setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } process.exit(code); }, 1500);
  });
})();
