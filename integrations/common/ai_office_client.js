'use strict';
/* AI OFFICE v2.1 — спільний мінімальний клієнт для hook-скриптів.
 * Без залежностей (лише вбудовані модулі Node.js 18+).
 * Ніколи не пише у stdout (stdout hook-скрипта читає Claude Code / Gemini CLI),
 * ніколи не кидає винятків назовні і завжди вкладається в короткий тайм-аут:
 * якщо трекер не запущено — подія тихо губиться.
 * Надсилає лише технічні метадані: тип події, id сесії, назву інструмента.
 * Тексти промптів, відповідей і вміст інструментів НЕ надсилаються.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const DATA_DIR = process.env.AI_OFFICE_DATA_DIR ||
  (process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'AI-Office')
    : path.join(os.homedir(), '.local', 'share', 'AI-Office'));
const DEFAULT_URL = 'http://127.0.0.1:8765';

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
/** Адреса трекера: AI_OFFICE_URL > server.json (якщо процес живий) > типова 127.0.0.1:8765. */
function resolveBaseUrl() {
  if (process.env.AI_OFFICE_URL) return process.env.AI_OFFICE_URL;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'server.json'), 'utf8'));
    if (j && Number.isInteger(j.port) && j.port > 0 && j.port < 65536 && (!j.pid || pidAlive(j.pid))) {
      return `http://127.0.0.1:${j.port}`;
    }
  } catch { /* немає файлу — типовий порт */ }
  return DEFAULT_URL;
}
const BASE_URL = resolveBaseUrl();
const TIMEOUT_MS = Number(process.env.AI_OFFICE_TIMEOUT_MS) || 1500;
const DEBUG = process.env.AI_OFFICE_HOOK_DEBUG === '1';

function debug(msg) {
  if (!DEBUG) return;
  try { fs.appendFileSync(path.join(DATA_DIR, 'hooks-debug.log'), `[${new Date().toISOString()}] ${msg}\n`); } catch { /* ignore */ }
}

function readToken() {
  if (process.env.AI_OFFICE_TOKEN) return process.env.AI_OFFICE_TOKEN.trim();
  try { return fs.readFileSync(path.join(DATA_DIR, 'api_token'), 'utf8').trim(); } catch { return ''; }
}

/** Читає JSON зі stdin (з обмеженням розміру й часу). */
function readStdinJson(limitBytes = 8 * 1024 * 1024, timeoutMs = 3000) {
  return new Promise(resolve => {
    if (process.stdin.isTTY) return resolve({});
    const chunks = []; let size = 0, done = false;
    const finish = () => {
      if (done) return; done = true;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { resolve({}); }
    };
    process.stdin.on('data', c => { size += c.length; if (size <= limitBytes) chunks.push(c); });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    setTimeout(finish, timeoutMs).unref();
  });
}

/** POST /api/event. Повертає true/false, ніколи не кидає. */
function sendEvent(event, opts = {}) {
  return new Promise(resolve => {
    const token = readToken();
    if (!token) { debug('немає api_token — трекер ще жодного разу не запускався?'); return resolve(false); }
    let url;
    try { url = new URL('/api/event', BASE_URL); } catch { return resolve(false); }
    const body = Buffer.from(JSON.stringify(Object.assign({
      ts: Date.now(),
      event_id: crypto.randomUUID(),
      hook_pid: process.pid,
    }, event)));
    const req = http.request({
      hostname: url.hostname, port: url.port || 80, path: url.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'X-AI-Office-Token': token },
      timeout: opts.timeoutMs || TIMEOUT_MS,
    }, res => {
      res.resume();
      res.on('end', () => { debug(`${event.event} ${event.session_id} -> HTTP ${res.statusCode}`); resolve(res.statusCode === 200); });
    });
    req.on('timeout', () => { req.destroy(); });
    req.on('error', e => { debug(`${event.event}: ${e.code || e.message}`); resolve(false); });
    req.end(body);
  });
}

/** Безпечна коротка мітка (назва інструмента), без шляхів і аргументів. */
function label(v, max = 40) {
  return typeof v === 'string' ? v.replace(/[^\w\-.:]/g, '').slice(0, max) : '';
}
function safeId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_\-.:]{1,128}$/.test(v) ? v : '';
}

module.exports = { readStdinJson, sendEvent, label, safeId, debug, resolveBaseUrl, DATA_DIR, BASE_URL };
