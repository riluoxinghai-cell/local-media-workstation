import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function stripPort(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end === -1 ? '' : raw.slice(0, end + 1);
  }
  const colonIdx = raw.indexOf(':');
  return colonIdx === -1 ? raw : raw.slice(0, colonIdx);
}

/**
 * Verify that an HTTP Host header strictly targets loopback.
 */
export function isAllowedLoopbackHost(hostHeader) {
  const host = stripPort(hostHeader);
  return LOOPBACK_HOSTS.has(host);
}

/**
 * Verify that an Origin header (when present) originates from loopback.
 */
export function isAllowedOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function resolveSafeStaticPath(rootDir, urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname || '/');
  } catch {
    return null;
  }
  const normalizedSub = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, normalizedSub);
  if (
    candidate !== resolvedRoot &&
    !candidate.startsWith(resolvedRoot + path.sep)
  ) {
    return null;
  }
  return candidate;
}

/**
 * Create a loopback-only static and read-only snapshot server for the workstation UI.
 */
export function createWorkstationServer(options = {}) {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = options.rootDir || currentDir;
  const snapshotPath = options.snapshotPath ?? process.env.SNAPSHOT_PATH ?? '';

  return http.createServer(async (req, res) => {
    if (!isAllowedLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden host: loopback only' });
      return;
    }

    if (!isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Forbidden origin: loopback only' });
      return;
    }

    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    let reqUrl;
    try {
      reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, { error: 'Invalid request URL' });
      return;
    }

    if (reqUrl.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, mode: 'static-local', offline: true });
      return;
    }

    if (reqUrl.pathname === '/api/snapshot') {
      if (!snapshotPath) {
        sendJson(res, 404, {
          error: {
            error_code: 'SNAPSHOT_NOT_CONFIGURED',
            message: '未配置 SNAPSHOT_PATH，请使用前端导入本地 JSON 快照或切换合成模式。',
            retryable: false
          }
        });
        return;
      }
      try {
        const raw = await readFile(path.resolve(snapshotPath), 'utf8');
        const parsed = JSON.parse(raw);
        sendJson(res, 200, parsed);
      } catch (err) {
        sendJson(res, 500, {
          error: {
            error_code: 'SNAPSHOT_READ_FAILED',
            message: err instanceof Error ? err.message : '读取快照文件失败',
            retryable: true
          }
        });
      }
      return;
    }

    const filePath = resolveSafeStaticPath(rootDir, reqUrl.pathname);
    if (!filePath) {
      sendJson(res, 403, { error: 'Forbidden path' });
      return;
    }

    try {
      const info = await stat(filePath);
      const targetPath = info.isDirectory() ? path.join(filePath, 'index.html') : filePath;
      const content = await readFile(targetPath);
      const ext = path.extname(targetPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(content);
      }
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  });
}

const isDirectEntry =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectEntry) {
  const port = Number(process.env.PORT || 4173);
  const server = createWorkstationServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Local workstation UI listening at http://127.0.0.1:${port}`);
  });
}
