/**
 * honamweb API: run a public, read-only OpenCLI command and return its rows.
 *
 *   GET /api/run?site=hackernews&cmd=top&a.limit=5
 *   GET /api/run?site=hackernews&cmd=top&brief=1   run it, but answer without the rows
 *   GET /api/run?health=1
 *
 * Arguments are passed as `a.<name>=<value>` so they can never collide with the
 * routing parameters. The response is JSON:
 *
 *   { ok: true,  site, command, columns, data, count, truncated, elapsedMs, ranAt }
 *   { ok: false, error: { code, message, hint? } }
 *
 * The handler reuses OpenCLI's own engine (`executeCommand`) and adapters from
 * this repository; honamweb only adds the policy, the network guard and the
 * HTTP envelope around them.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installNetGuard } from './net-guard.mjs';
import { PolicyError, runCost, screenArgs, webRunState } from './policy.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const RUN_TIMEOUT_MS = 25_000;
const MAX_ROWS = 500;
const MAX_BODY_BYTES = 3_000_000;
const MAX_URL_LENGTH = 4096;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_WINDOW = 40;
const MAX_CONCURRENT_RUNS = 8;
/** Seconds a successful answer may be served from Vercel's CDN before it is refreshed. */
const CDN_TTL_SECONDS = 60;

const BLOCK_MESSAGES = {
  browser: [
    'Lệnh này điều khiển trình duyệt đã đăng nhập của bạn nên không chạy được trên web.',
    'Cài OpenCLI trên máy rồi chạy lệnh ở đó. Xem mục "Chạy trên máy".',
  ],
  write: [
    'Lệnh này thay đổi dữ liệu nên honamweb không chạy nó trên máy chủ.',
    'Chạy lệnh bằng OpenCLI trên máy của bạn.',
  ],
  local: [
    'Lệnh này dùng tệp hoặc ứng dụng trên máy của bạn nên không chạy được trên web.',
    'Chạy lệnh bằng OpenCLI trên máy của bạn.',
  ],
  credentials: [
    'Lệnh này cần khóa API hoặc token riêng của bạn nên không chạy được trên web.',
    'Chạy lệnh bằng OpenCLI trên máy của bạn, nơi bạn giữ khóa.',
  ],
  blocked: [
    'Website này từ chối yêu cầu gửi từ máy chủ của honamweb nên lệnh không chạy được trên web.',
    'Chạy lệnh bằng OpenCLI trên máy của bạn.',
  ],
};

class RunTimeoutError extends Error {
  constructor(seconds) {
    super(`Lệnh chạy quá ${seconds} giây nên đã bị dừng.`);
    this.name = 'RunTimeoutError';
  }
}

/**
 * @param {{ root?: string, installNetwork?: () => Promise<unknown>, now?: () => number }} [options]
 *   `installNetwork` exists so tests and the local dev server can swap the
 *   network layer; production always uses the guard.
 */
export function createHandler(options = {}) {
  const root = options.root ?? DEFAULT_ROOT;
  const installNetwork = options.installNetwork ?? installNetGuard;
  const now = options.now ?? Date.now;

  /** @type {Promise<Awaited<ReturnType<typeof loadEngine>>> | undefined} */
  let enginePromise;
  /** @type {Map<string, { count: number, resetAt: number }>} */
  const rateBuckets = new Map();
  let activeRuns = 0;

  async function loadEngine() {
    // OpenCLI keeps user state under ~/.opencli; a serverless filesystem is read-only outside /tmp.
    process.env.OPENCLI_CONFIG_DIR ||= path.join(os.tmpdir(), 'honamweb-opencli');
    // Must run before OpenCLI modules load: they capture globalThis.fetch at import time.
    await installNetwork();

    const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
    const registry = await load('dist/src/registry.js');
    const execution = await load('dist/src/execution.js');
    const errors = await load('dist/src/errors.js');

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'cli-manifest.json'), 'utf8'));
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    /** @type {Map<string, any>} */
    const entries = new Map();
    let runnable = 0;
    const runnableSites = new Set();
    for (const entry of manifest) {
      entries.set(`${entry.site}/${entry.name}`, entry);
      if (webRunState(entry).runnable) { runnable++; runnableSites.add(entry.site); }
    }
    // Aliases resolve to their canonical entry, but never shadow a real command name.
    for (const entry of manifest) {
      for (const alias of entry.aliases ?? []) {
        const key = `${entry.site}/${alias}`;
        if (!entries.has(key)) entries.set(key, entry);
      }
    }
    return {
      registry, execution, errors, entries,
      clisDir: path.join(root, 'clis'),
      version: String(pkg.version ?? ''),
      counts: { commands: manifest.length, runnable, runnableSites: runnableSites.size },
    };
  }

  function engine() {
    enginePromise ??= loadEngine().catch((err) => { enginePromise = undefined; throw err; });
    return enginePromise;
  }

  /** @returns {{ ok: true } | { ok: false, retryAfter: number }} */
  function takeRateToken(ip, cost = 1) {
    const t = now();
    if (rateBuckets.size > 5000) {
      for (const [key, bucket] of rateBuckets) if (bucket.resetAt <= t) rateBuckets.delete(key);
    }
    let bucket = rateBuckets.get(ip);
    if (!bucket || bucket.resetAt <= t) {
      bucket = { count: 0, resetAt: t + RATE_WINDOW_MS };
      rateBuckets.set(ip, bucket);
    }
    if (bucket.count + cost > RATE_MAX_PER_WINDOW) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - t) / 1000)) };
    }
    bucket.count += cost;
    return { ok: true };
  }

  async function run(eng, entry, rawArgs) {
    const key = `${entry.site}/${entry.name}`;
    const modulePath = path.resolve(eng.clisDir, entry.modulePath);
    if (!modulePath.startsWith(eng.clisDir + path.sep)) {
      throw new PolicyError('WEB_NOT_ALLOWED', 'Đường dẫn adapter không hợp lệ.', undefined, 403);
    }
    // Importing the adapter runs its cli({...}) call, which registers the full command.
    await import(pathToFileURL(modulePath).href);
    const cmd = eng.registry.getRegistry().get(key);
    if (!cmd) throw new Error(`Adapter ${entry.modulePath} did not register ${key}`);
    // The manifest was screened already; screen what the adapter actually registered too.
    const state = webRunState({ ...cmd, site: entry.site });
    if (!state.runnable) throw blockedError(state.reason);

    const kwargs = eng.execution.prepareCommandArgs(cmd, screenArgs(cmd, rawArgs));
    const pending = eng.execution.executeCommand(cmd, kwargs, false, { prepared: true });
    pending.catch(() => {}); // a late failure after the timeout must not crash the instance
    const data = await withTimeout(pending, RUN_TIMEOUT_MS);
    let footerExtra;
    try { footerExtra = cmd.footerExtra?.(kwargs); } catch { footerExtra = undefined; }
    return { cmd, data, footerExtra };
  }

  return async function handler(req, res) {
    const startedAt = now();
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('allow', 'GET, HEAD');
        return sendJson(res, 405, { ok: false, error: { code: 'METHOD', message: 'Chỉ hỗ trợ GET.' } });
      }
      const rawUrl = String(req.url ?? '');
      if (rawUrl.length > MAX_URL_LENGTH) {
        throw new PolicyError('ARGUMENT', 'Yêu cầu quá dài.', 'Rút gọn tham số rồi chạy lại.', 414);
      }
      const url = new URL(rawUrl, 'http://honamweb.local');
      const eng = await engine();

      if (url.searchParams.has('health')) {
        return sendJson(res, 200, {
          ok: true,
          app: 'honamweb',
          opencli: eng.version,
          node: process.version,
          commands: eng.counts.commands,
          webCommands: eng.counts.runnable,
          webSites: eng.counts.runnableSites,
        }, 'no-store');
      }

      const site = (url.searchParams.get('site') ?? '').trim();
      const name = (url.searchParams.get('cmd') ?? '').trim();
      if (!site || !name) {
        throw new PolicyError('ARGUMENT', 'Thiếu tên website hoặc tên lệnh.', 'Ví dụ: /api/run?site=hackernews&cmd=top&a.limit=5');
      }
      const entry = eng.entries.get(`${site}/${name}`);
      if (!entry) {
        throw new PolicyError('NOT_FOUND', `Không có lệnh "${site} ${name}".`, 'Mở Danh mục để xem các lệnh hiện có.', 404);
      }
      const state = webRunState(entry);
      if (!state.runnable) throw blockedError(state.reason);

      /** @type {Record<string, string>} */
      const rawArgs = {};
      for (const [key, value] of url.searchParams) {
        if (key.startsWith('a.') && key.length > 2) rawArgs[key.slice(2)] = value;
      }

      const ip = clientIp(req);
      const rate = takeRateToken(ip, runCost(entry));
      if (!rate.ok) {
        res.setHeader('retry-after', String(rate.retryAfter));
        throw new PolicyError('RATE_LIMITED', 'Bạn chạy lệnh quá nhanh.', `Thử lại sau ${rate.retryAfter} giây.`, 429);
      }
      if (activeRuns >= MAX_CONCURRENT_RUNS) {
        res.setHeader('retry-after', '3');
        throw new PolicyError('BUSY', 'Máy chủ đang bận chạy các lệnh khác.', 'Thử lại sau vài giây.', 429);
      }

      activeRuns++;
      let outcome;
      try {
        outcome = await run(eng, entry, rawArgs);
      } finally {
        activeRuns--;
      }

      const elapsedMs = now() - startedAt;
      const brief = url.searchParams.has('brief');
      const { json, count } = buildSuccessBody(entry, outcome, elapsedMs, new Date(now()).toISOString(), brief);
      console.log(`[honamweb] ${entry.site}/${entry.name} ok ${elapsedMs}ms rows=${count}`);
      return sendJson(
        res, 200, json,
        `public, max-age=0, s-maxage=${CDN_TTL_SECONDS}, stale-while-revalidate=${CDN_TTL_SECONDS * 2}`,
      );
    } catch (err) {
      let failure;
      try {
        const eng = enginePromise ? await enginePromise.catch(() => null) : null;
        failure = describeFailure(err, eng?.errors);
      } catch {
        failure = { status: 500, error: { code: 'INTERNAL', message: 'Máy chủ gặp lỗi khi xử lý yêu cầu.' } };
      }
      if (failure.status >= 500) {
        console.error(`[honamweb] ${req.url} failed ${failure.status} ${failure.error.code}: ${failure.error.message}`);
      }
      return sendJson(res, failure.status, { ok: false, error: failure.error }, 'no-store');
    }
  };
}

function blockedError(reason) {
  const [message, hint] = BLOCK_MESSAGES[reason] ?? BLOCK_MESSAGES.browser;
  return new PolicyError('WEB_NOT_ALLOWED', message, hint, 403);
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new RunTimeoutError(Math.round(ms / 1000))), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function clientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded ?? '').split(',')[0].trim();
  return first || req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

/**
 * @param {boolean} [brief] leave the rows out: enough to check that a command still works
 * @returns {{ json: string, count: number }} the serialized response body and its row count
 */
function buildSuccessBody(entry, outcome, elapsedMs, ranAt, brief = false) {
  const { cmd, footerExtra } = outcome;
  let data = outcome.data ?? null;
  const total = Array.isArray(data) ? data.length : data === null ? 0 : 1;
  const meta = {
    ok: true,
    site: entry.site,
    command: entry.name,
    columns: Array.isArray(cmd.columns) && cmd.columns.length > 0 ? cmd.columns : null,
    defaultFormat: cmd.defaultFormat ?? null,
    count: total,
    total,
    truncated: false,
    elapsedMs,
    ranAt,
    ...(typeof footerExtra === 'string' && footerExtra ? { footerExtra } : {}),
  };
  if (Array.isArray(data) && data.length > MAX_ROWS) {
    data = data.slice(0, MAX_ROWS);
    meta.count = data.length;
    meta.truncated = true;
  }
  if (brief) return { json: safeStringify(meta), count: meta.count };
  let json = safeStringify({ ...meta, data });
  // Keep the response well under Vercel's function payload limit.
  while (Buffer.byteLength(json) > MAX_BODY_BYTES && Array.isArray(data) && data.length > 1) {
    data = data.slice(0, Math.ceil(data.length / 2));
    meta.count = data.length;
    meta.truncated = true;
    json = safeStringify({ ...meta, data });
  }
  if (Buffer.byteLength(json) > MAX_BODY_BYTES) {
    throw new PolicyError('TOO_LARGE', 'Kết quả quá lớn để trả về trên web.', 'Giảm --limit hoặc chạy lệnh trên máy của bạn.', 502);
  }
  return { json, count: meta.count };
}

function safeStringify(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'function' || typeof v === 'symbol') return undefined;
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[circular]';
      seen.add(v);
    }
    return v;
  });
}

const EXIT_STATUS = new Map([
  [2, 400],   // usage / argument error
  [66, 404],  // empty result
  [69, 502],  // service unavailable
  [75, 504],  // temporary failure / timeout
  [77, 502],  // the site asked for a login or blocked the request
  [78, 500],  // configuration error
]);

/** @returns {{ status: number, error: { code: string, message: string, hint?: string, cause?: string } }} */
function describeFailure(err, errorsModule) {
  if (err instanceof PolicyError) {
    return { status: err.status, error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } };
  }
  if (err instanceof RunTimeoutError) {
    return {
      status: 504,
      error: { code: 'TIMEOUT', message: err.message, hint: 'Website nguồn phản hồi chậm. Thử lại, hoặc giảm --limit.' },
    };
  }
  if (err && typeof err === 'object' && err.code === 'NET_BLOCKED') {
    return { status: 400, error: { code: 'NET_BLOCKED', message: 'Địa chỉ đích không được phép.', hint: String(err.message ?? '') } };
  }
  if (errorsModule?.toEnvelope) {
    const { error } = errorsModule.toEnvelope(err);
    const status = error.code === 'NOT_FOUND' ? 404 : EXIT_STATUS.get(error.exitCode) ?? 502;
    return {
      status,
      error: {
        code: error.code,
        message: error.message,
        ...(error.help ? { hint: error.help } : {}),
        ...(error.cause ? { cause: String(error.cause).slice(0, 500) } : {}),
      },
    };
  }
  console.error('[honamweb] internal error', err);
  return { status: 500, error: { code: 'INTERNAL', message: 'Máy chủ gặp lỗi khi xử lý yêu cầu.', hint: 'Thử lại sau ít phút.' } };
}

function sendJson(res, status, body, cacheControl = 'no-store') {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', cacheControl);
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(payload);
}

export default createHandler();
