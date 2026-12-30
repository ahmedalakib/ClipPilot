const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');

const ROOT = __dirname;
const STORAGE = path.join(ROOT, 'storage');
const UPLOADS = path.join(STORAGE, 'uploads');
const EXPORTS = path.join(STORAGE, 'exports');
const PORT = Number(process.env.PORT || 4173);
const HOST = '127.0.0.1';
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv', '.mp3', '.wav', '.m4a', '.aac']);
const FORMATS = {
  portrait: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
  square: { width: 1080, height: 1080 },
};

fs.mkdirSync(UPLOADS, { recursive: true });
fs.mkdirSync(EXPORTS, { recursive: true });

function sendJson(response, status, data) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(data));
}

function readJson(request, maxBytes = 32_000) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      body += chunk;
      if (body.length > maxBytes) {
        reject(new Error('Request is too large.'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('Invalid JSON request.')); }
    });
    request.on('error', reject);
  });
}

function safeId(value) {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let errorText = '';
    child.stderr.on('data', chunk => { errorText = (errorText + chunk.toString()).slice(-5000); });
    child.on('error', error => reject(new Error(`Could not start FFmpeg: ${error.message}`)));
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`FFmpeg exited with code ${code}. ${errorText}`)));
  });
}

async function handleUpload(request, response, url) {
  const name = url.searchParams.get('name') || 'media';
  const extension = path.extname(name).toLowerCase();
  if (!EXTENSIONS.has(extension)) return sendJson(response, 400, { error: 'Choose a supported video or audio file.' });
  const id = randomUUID();
  const destination = path.join(UPLOADS, `${id}${extension}`);
  try {
    await pipeline(request, fs.createWriteStream(destination, { flags: 'wx' }));
    sendJson(response, 201, { id, name: path.basename(name), extension });
  } catch (error) {
    fs.rmSync(destination, { force: true });
    if (!response.headersSent) sendJson(response, 500, { error: `Upload did not finish: ${error.message}` });
  }
}

async function handleRender(request, response) {
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  if (!safeId(input.fileId)) return sendJson(response, 400, { error: 'Select a valid video clip to render.' });
  const format = FORMATS[input.format];
  if (!format) return sendJson(response, 400, { error: 'Choose a supported output format.' });
  const source = fs.readdirSync(UPLOADS).find(file => file.startsWith(`${input.fileId}.`));
  if (!source || !['.mp4', '.mov', '.webm', '.m4v', '.mkv'].includes(path.extname(source).toLowerCase())) {
    return sendJson(response, 404, { error: 'The selected video upload was not found.' });
  }

  const outputId = randomUUID();
  const outputName = `ClipPilot-${outputId.slice(0, 8)}.mp4`;
  const outputPath = path.join(EXPORTS, outputName);
  const { width, height } = format;
  const filters = [`scale=${width}:${height}:force_original_aspect_ratio=increase`, `crop=${width}:${height}`, 'setsar=1', 'format=yuv420p'];
  if (input.colorPolish) filters.push('eq=contrast=1.04:saturation=1.08:brightness=0.01');
  const args = ['-y', '-i', path.join(UPLOADS, source), '-vf', filters.join(','), '-map', '0:v:0', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outputPath];
  try {
    await runFfmpeg(args);
    sendJson(response, 200, { name: outputName, url: `/api/exports/${outputName}` });
  } catch (error) {
    fs.rmSync(outputPath, { force: true });
    sendJson(response, 500, { error: error.message });
  }
}

function serveFile(request, response, filePath, downloadName) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.writeHead(404); response.end('Not found'); return;
  }
  const headers = { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'content-length': fs.statSync(filePath).size };
  if (downloadName) headers['content-disposition'] = `attachment; filename="${downloadName}"`;
  response.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(response);
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${HOST}:${PORT}`);
  if (request.method === 'GET' && url.pathname === '/api/health') return sendJson(response, 200, { ok: true, ffmpeg: 'available when installed' });
  if (request.method === 'POST' && url.pathname === '/api/upload') return handleUpload(request, response, url);
  if (request.method === 'POST' && url.pathname === '/api/render') return handleRender(request, response);
  if (request.method === 'GET' && url.pathname.startsWith('/api/exports/')) {
    const name = path.basename(url.pathname.slice('/api/exports/'.length));
    if (!/^ClipPilot-[0-9a-f-]{8}\.mp4$/i.test(name)) { response.writeHead(400); response.end('Invalid export name'); return; }
    return serveFile(request, response, path.join(EXPORTS, name), name);
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end('Method not allowed'); return; }
  const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const target = path.resolve(ROOT, `.${relative}`);
  if (!target.startsWith(`${ROOT}${path.sep}`) && target !== ROOT) { response.writeHead(403); response.end('Forbidden'); return; }
  if (target.startsWith(`${STORAGE}${path.sep}`)) { response.writeHead(404); response.end('Not found'); return; }
  serveFile(request, response, target);
});

server.listen(PORT, HOST, () => console.log(`ClipPilot is running at http://${HOST}:${PORT}`));
