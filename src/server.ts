import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as zlib from 'zlib';
import { DictionariesPayload, FilterState } from './types';
import { runPreprocess } from './preprocess';
import { RawLogReader } from './rawLogReader';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export async function startServer(port: number = Number(process.env.PORT) || 3000): Promise<http.Server> {
  const projectRoot = process.cwd();
  const dataDir = path.join(projectRoot, 'data');
  const publicDir = path.join(projectRoot, 'public');
  const distClientDir = path.join(projectRoot, 'dist', 'client');
  const dictPath = path.join(dataDir, 'dictionaries.json');
  const cubePath = path.join(dataDir, 'cube.bin');

  if (!fs.existsSync(dictPath) || !fs.existsSync(cubePath)) {
    console.log('[Server] Preprocessed data files missing. Running preprocessing pipeline...');
    await runPreprocess(projectRoot);
  }

  console.log('[Server] Loading dictionaries.json into memory for raw log filtering...');
  const dictionaries = JSON.parse(fs.readFileSync(dictPath, 'utf8')) as DictionariesPayload;
  const rawLogReader = new RawLogReader(projectRoot, dictionaries);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      // 1. API: GET /api/raw-logs
      if (pathname === '/api/raw-logs' && req.method === 'GET') {
        const filterParam = reqUrl.searchParams.get('filter');
        const limit = Math.min(500, Math.max(1, parseInt(reqUrl.searchParams.get('limit') || '100', 10)));
        const offset = Math.max(0, parseInt(reqUrl.searchParams.get('offset') || '0', 10));
        const search = reqUrl.searchParams.get('search') || undefined;

        const defaultFilter: FilterState = {
          startHourIdx: 0,
          endHourIdx: dictionaries.hours.length - 1,
          excludeHealthChecks: false,
          uriMode: 'service',
          uaMode: 'category',
          refererDepth: 3,
          selectedServiceIds: [],
          selectedUriIds: [],
          selectedUaCategories: [],
          selectedUaIds: [],
          selectedRefererKeys: [],
          selectedStatuses: [],
        };

        let filter: FilterState = defaultFilter;
        if (filterParam) {
          try {
            filter = { ...defaultFilter, ...JSON.parse(filterParam) };
          } catch {
            // fallback to defaultFilter
          }
        }

        const result = await rawLogReader.queryRawLogs({
          filter,
          limit,
          offset,
          search,
        });

        const body = JSON.stringify(result);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(body);
        return;
      }

      // 2. API: GET /api/health
      if (pathname === '/api/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            status: 'ok',
            stats: dictionaries.stats,
          })
        );
        return;
      }

      // 3. Data assets: /data/dictionaries.json or /data/cube.bin
      if (pathname === '/data/dictionaries.json' || pathname === '/data/cube.bin') {
        const targetFile = pathname === '/data/dictionaries.json' ? dictPath : cubePath;
        serveStaticFile(req, res, targetFile, pathname.endsWith('.json'));
        return;
      }

      // 4. Compiled client JS assets: /js/*.js -> dist/client/*.js
      if (pathname.startsWith('/js/')) {
        const relName = path.basename(pathname);
        if (relName === 'bundle.js') {
          const bundleCode = buildClientBundle(distClientDir);
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-cache',
          });
          res.end(bundleCode);
          return;
        }
        const targetFile = path.join(distClientDir, relName);
        if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
          if (relName === 'worker.js') {
            const rawWorker = fs.readFileSync(targetFile, 'utf8');
            const wrappedWorker = `var exports = {};\n${rawWorker}`;
            res.writeHead(200, {
              'Content-Type': 'application/javascript; charset=utf-8',
              'Cache-Control': 'no-cache',
            });
            res.end(wrappedWorker);
            return;
          }
          serveStaticFile(req, res, targetFile, true);
          return;
        }
      }

      // 5. Static files in public/
      const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolvedPublic = path.resolve(publicDir, cleanRel);
      if (resolvedPublic.startsWith(path.resolve(publicDir)) && fs.existsSync(resolvedPublic) && fs.statSync(resolvedPublic).isFile()) {
        serveStaticFile(req, res, resolvedPublic, false);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      console.error('[Server] Error handling request:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: String(err) }));
      }
    }
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      console.log(`[Server] IIS ArcGIS Log Viewer running at http://localhost:${port}`);
      resolve(server);
    });
  });
}

function serveStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  allowGzip: boolean
): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (allowGzip && acceptEncoding.includes('gzip') && ext === '.json') {
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Encoding': 'gzip',
      ETag: etag,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(zlib.createGzip({ level: 1 })).pipe(res);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    ETag: etag,
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(filePath).pipe(res);
}

export function buildClientBundle(distClientDir: string): string {
  const modules = ['urlState', 'tags', 'ruleBuilder', 'charts', 'tables', 'app'];
  const workerPath = path.join(distClientDir, 'worker.js');
  const rawWorker = fs.existsSync(workerPath) ? fs.readFileSync(workerPath, 'utf8') : '';
  const wrappedWorker = `var exports = {};\n${rawWorker}`;

  const parts: string[] = [
    '(function() {',
    `  window.__INLINE_WORKER_SOURCE__ = ${JSON.stringify(wrappedWorker)};`,
    '  const __modules = {};',
    '  const __cache = {};',
    '  function __require(name) {',
    '    const key = name.replace(/^\\.\\//, "").replace(/\\.js$/, "");',
    '    if (__cache[key]) return __cache[key].exports;',
    '    const mod = { exports: {} };',
    '    __cache[key] = mod;',
    '    if (__modules[key]) __modules[key](mod.exports, __require, mod);',
    '    return mod.exports;',
    '  }',
  ];

  for (const m of modules) {
    const p = path.join(distClientDir, `${m}.js`);
    const code = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    parts.push(`  __modules[${JSON.stringify(m)}] = function(exports, require, module) {\n${code}\n  };`);
  }

  parts.push('  __require("app");');
  parts.push('})();');
  return parts.join('\n');
}

export function writeStaticClientBundle(projectRoot: string = process.cwd()): void {
  const distClientDir = path.join(projectRoot, 'dist', 'client');
  const publicJsDir = path.join(projectRoot, 'public', 'js');
  if (!fs.existsSync(distClientDir)) return;
  fs.mkdirSync(publicJsDir, { recursive: true });

  const bundleCode = buildClientBundle(distClientDir);
  fs.writeFileSync(path.join(publicJsDir, 'bundle.js'), bundleCode, 'utf8');

  const workerPath = path.join(distClientDir, 'worker.js');
  if (fs.existsSync(workerPath)) {
    const rawWorker = fs.readFileSync(workerPath, 'utf8');
    fs.writeFileSync(path.join(publicJsDir, 'worker.js'), `var exports = {};\n${rawWorker}`, 'utf8');
  }
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[Server] Fatal startup error:', err);
    process.exit(1);
  });
}
