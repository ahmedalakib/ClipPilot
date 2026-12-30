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
const PROJECTS = path.join(STORAGE, 'projects');
let blenderRenderActive = false;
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
fs.mkdirSync(PROJECTS, { recursive: true });

try {
  const envText = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}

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

function secondsFromOffset(value) {
  if (typeof value === 'number') return value;
  const match = String(value || '').match(/[\d.]+/);
  return match ? Number(match[0]) : NaN;
}

function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

function subtitlesFromWords(words) {
  const captions = [];
  let group = [];
  const flush = () => {
    if (!group.length) return;
    captions.push({ start: group[0].start, end: group[group.length - 1].end, text: group.map(word => word.text).join(' ') });
    group = [];
  };
  for (const word of words) {
    const start = secondsFromOffset(word.start_offset);
    const end = secondsFromOffset(word.end_offset);
    if (!word.text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    group.push({ text: word.text, start, end });
    if (group.length >= 7 || /[.!?。！？]$/.test(word.text)) flush();
  }
  flush();
  return captions.map((caption, index) => `${index + 1}\n${srtTime(caption.start)} --> ${srtTime(caption.end)}\n${caption.text}`).join('\n\n');
}

function escapeSubtitlePath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

async function handleUpload(request, response, url) {
  const name = url.searchParams.get('name') || 'media';
  const extension = path.extname(name).toLowerCase();
  if (!EXTENSIONS.has(extension)) return sendJson(response, 400, { error: 'Choose a supported video or audio file.' });
  const id = randomUUID();
  const destination = path.join(UPLOADS, `${id}${extension}`);
  try {
    await pipeline(request, fs.createWriteStream(destination, { flags: 'wx' }));
    const duration = ['.mp4', '.mov', '.webm', '.m4v', '.mkv'].includes(extension) ? await probeDuration(destination) : null;
    sendJson(response, 201, { id, name: path.basename(name), extension, duration });
  } catch (error) {
    fs.rmSync(destination, { force: true });
    if (!response.headersSent) sendJson(response, 500, { error: `Upload did not finish: ${error.message}` });
  }
}

function probeDuration(filePath) {
  return new Promise(resolve => {
    const child = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.on('error', () => resolve(null));
    child.on('close', code => {
      const duration = Number(output.trim());
      resolve(code === 0 && Number.isFinite(duration) && duration > 0 ? duration : null);
    });
  });
}

async function handleRender(request, response) {
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  const format = FORMATS[input.format];
  if (!format) return sendJson(response, 400, { error: 'Choose a supported output format.' });
  const editPrompt = typeof input.prompt === 'string' ? input.prompt.toLowerCase() : '';
  const speed = /\b(slow motion|slow-mo|half speed|0\.5x)\b/.test(editPrompt) ? 0.5 : /\b(2x|double speed|fast forward)\b/.test(editPrompt) ? 2 : 1;
  const colorHint = /\b(black and white|monochrome|grayscale)\b/.test(editPrompt) ? 'mono' : /\b(warm|golden|sunset)\b/.test(editPrompt) ? 'warm' : /\b(cool|blue tone)\b/.test(editPrompt) ? 'cool' : /\b(vivid|vibrant|punchy)\b/.test(editPrompt) ? 'vivid' : '';
  const videoExtensions = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv']);
  const rawClips = Array.isArray(input.clips) && input.clips.length ? input.clips : [{ id: input.fileId, start: 0, end: null }];
  if (rawClips.length > 30) return sendJson(response, 400, { error: 'A local edit can include up to 30 video clips.' });
  const uploads = fs.readdirSync(UPLOADS);
  const clips = [];
  for (const raw of rawClips) {
    if (!safeId(raw?.id)) return sendJson(response, 400, { error: 'One of the selected clip IDs is invalid.' });
    const file = uploads.find(item => item.startsWith(`${raw.id}.`));
    if (!file || !videoExtensions.has(path.extname(file).toLowerCase())) return sendJson(response, 404, { error: 'One of the selected video uploads was not found.' });
    const filePath = path.join(UPLOADS, file);
    const duration = await probeDuration(filePath);
    if (!duration) return sendJson(response, 400, { error: `Could not read the duration of ${file}.` });
    const start = Math.max(0, Number(raw.start) || 0);
    const requestedEnd = Number(raw.end);
    const end = Number.isFinite(requestedEnd) && requestedEnd > 0 ? Math.min(duration, requestedEnd) : duration;
    if (start >= end) return sendJson(response, 400, { error: 'Each clip needs a trim end later than its trim start.' });
    clips.push({ id: raw.id, file, filePath, start, end, duration: end - start, hasAudio: await probeHasAudio(filePath) });
  }

  const outputId = randomUUID();
  const outputName = `ClipPilot-${outputId.slice(0, 8)}.mp4`;
  const outputPath = path.join(EXPORTS, outputName);
  const { width, height } = format;
  const args = ['-y'];
  for (const clip of clips) args.push('-i', clip.filePath);
  const music = input.musicEnabled && safeId(input.musicId) ? uploads.find(file => file.startsWith(`${input.musicId}.`)) : null;
  const musicExt = music ? path.extname(music).toLowerCase() : '';
  const hasMusic = Boolean(music && ['.mp3', '.wav', '.m4a', '.aac', '.webm'].includes(musicExt));
  const voice = input.voiceEnabled && safeId(input.voiceId) ? uploads.find(file => file.startsWith(`${input.voiceId}.`)) : null;
  const voiceExt = voice ? path.extname(voice).toLowerCase() : '';
  const hasVoice = Boolean(voice && ['.mp3', '.wav', '.m4a', '.aac', '.webm'].includes(voiceExt));
  const subtitle = input.subtitlesEnabled && safeId(input.subtitleId) ? uploads.find(file => file.startsWith(`${input.subtitleId}.`)) : null;
  const hasSubtitle = Boolean(subtitle && path.extname(subtitle).toLowerCase() === '.srt');
  const graph = [];
  const videoLabels = [];
  const audioLabels = [];
  let extraInput = clips.length;
  const musicIndex = hasMusic ? extraInput++ : -1;
  const voiceIndex = hasVoice ? extraInput++ : -1;
  if (hasMusic) args.push('-stream_loop', '-1', '-i', path.join(UPLOADS, music));
  if (hasVoice) args.push('-i', path.join(UPLOADS, voice));
  for (let index = 0; index < clips.length; index++) {
    const clip = clips[index];
    const filters = [`trim=start=${clip.start}:end=${clip.end}`, `setpts=${1 / speed}*(PTS-STARTPTS)`, `scale=${width}:${height}:force_original_aspect_ratio=increase`, `crop=${width}:${height}`, 'setsar=1', 'fps=30', 'format=yuv420p'];
    if (input.colorPolish) filters.push('eq=contrast=1.04:saturation=1.08:brightness=0.01');
    if (colorHint === 'mono') filters.push('hue=s=0');
    else if (colorHint === 'warm') filters.push('colorbalance=rs=0.06:gs=0.02:bs=-0.05');
    else if (colorHint === 'cool') filters.push('colorbalance=rs=-0.04:gs=0.01:bs=0.06');
    else if (colorHint === 'vivid') filters.push('eq=contrast=1.08:saturation=1.22');
    if (index === 0 && hasSubtitle) filters.push(`subtitles='${escapeSubtitlePath(path.join(UPLOADS, subtitle))}'`);
    graph.push(`[${index}:v:0]${filters.join(',')}[v${index}]`);
    videoLabels.push(`[v${index}]`);
    if (clip.hasAudio) {
      graph.push(`[${index}:a:0]atrim=start=${clip.start}:end=${clip.end},asetpts=PTS-STARTPTS,atempo=${speed},aresample=48000[a${index}]`);
    } else {
      const silenceIndex = extraInput++;
      args.push('-f', 'lavfi', '-t', String(clip.duration / speed), '-i', 'anullsrc=r=48000:cl=stereo');
      graph.push(`[${silenceIndex}:a:0]atrim=duration=${clip.duration / speed},asetpts=PTS-STARTPTS[a${index}]`);
    }
    audioLabels.push(`[a${index}]`);
  }
  graph.push(`${videoLabels.map((label, index) => `${label}${audioLabels[index]}`).join('')}concat=n=${clips.length}:v=1:a=1[basev][basea]`);
  const mixLabels = ['[basea]'];
  if (hasMusic) {
    const raw = Number(input.musicVolume);
    const volume = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw / 100)) : 0.22;
    graph.push(`[${musicIndex}:a:0]aresample=48000,volume=${volume}[bg]`);
    mixLabels.push('[bg]');
  }
  if (hasVoice) {
    const raw = Number(input.voiceVolume);
    const volume = Number.isFinite(raw) ? Math.max(0, Math.min(2, raw / 100)) : 1;
    graph.push(`[${voiceIndex}:a:0]aresample=48000,volume=${volume}[voice]`);
    mixLabels.push('[voice]');
  }
  if (mixLabels.length > 1) {
    graph.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=2[aout]`);
  }
  args.push('-filter_complex', graph.join(';'), '-map', '[basev]', '-map', mixLabels.length > 1 ? '[aout]' : '[basea]', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outputPath);
  try {
    await runFfmpeg(args);
    sendJson(response, 200, { name: outputName, url: `/api/exports/${outputName}`, duration: clips.reduce((sum, clip) => sum + clip.duration / speed, 0), speed, colorHint });
  } catch (error) {
    fs.rmSync(outputPath, { force: true });
    sendJson(response, 500, { error: error.message });
  }
}

async function uploadGoogleFile(filePath, mimeType, displayName) {
  const bytes = fs.readFileSync(filePath);
  const started = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
    method: 'POST',
    headers: {
      'x-goog-api-key': process.env.GEMINI_API_KEY,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytes.length),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!started.ok) {
    const payload = await started.json().catch(() => ({}));
    throw new Error(payload.error?.message || `Google file upload could not start (${started.status}).`);
  }
  const uploadUrl = started.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('Google did not return a file upload URL.');
  const uploaded = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize', 'content-length': String(bytes.length) },
    body: bytes,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  const payload = await uploaded.json().catch(() => ({}));
  if (!uploaded.ok || !payload.file?.uri) throw new Error(payload.error?.message || `Google file upload failed (${uploaded.status}).`);
  return payload.file.uri;
}

async function handleGenerateSubtitles(request, response) {
  if (!process.env.GEMINI_API_KEY) return sendJson(response, 503, { error: 'Google AI Studio is not configured. Add GEMINI_API_KEY to .env and restart ClipPilot.' });
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  if (!safeId(input.fileId)) return sendJson(response, 400, { error: 'Select a valid video clip first.' });
  const source = fs.readdirSync(UPLOADS).find(file => file.startsWith(`${input.fileId}.`));
  if (!source || !['.mp4', '.mov', '.webm', '.m4v', '.mkv'].includes(path.extname(source).toLowerCase())) return sendJson(response, 404, { error: 'The selected video clip was not found.' });
  const tempPath = path.join(UPLOADS, `${randomUUID()}.mp3`);
  try {
    await runFfmpeg(['-y', '-i', path.join(UPLOADS, source), '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', tempPath]);
    const uri = await uploadGoogleFile(tempPath, 'audio/mp3', `ClipPilot transcription ${input.fileId}`);
    const result = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ model: 'gemini-transcribe-1', input: [{ type: 'audio', uri, mime_type: 'audio/mp3' }], generation_config: { transcription_config: { mode: { type: 'verbatim', timestamp_granularities: ['word'] } } } }),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    const payload = await result.json().catch(() => ({}));
    if (!result.ok) throw new Error(payload.error?.message || `Google transcription failed (${result.status}).`);
    const words = (payload.steps || []).flatMap(step => step.content || []).flatMap(content => content.annotations || []).filter(annotation => annotation.type === 'word_info');
    const srt = subtitlesFromWords(words);
    if (!srt) throw new Error('Google did not return timed words for this clip. Check that it contains speech and try again.');
    const id = randomUUID();
    const name = `ClipPilot-Subtitles-${id.slice(0, 8)}.srt`;
    fs.writeFileSync(path.join(UPLOADS, `${id}.srt`), `\uFEFF${srt}`, 'utf8');
    sendJson(response, 200, { id, name, type: 'text/srt', size: Buffer.byteLength(srt), subtitle: true });
  } catch (error) { sendJson(response, 502, { error: error.message }); }
  finally { fs.rmSync(tempPath, { force: true }); }
}

function probeHasAudio(filePath) {
  return new Promise(resolve => {
    const child = spawn('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0 && output.trim().length > 0));
  });
}

async function handleGenerateVideo(request, response) {
  if (!process.env.GEMINI_API_KEY) return sendJson(response, 503, { error: 'Google AI Studio is not configured. Add GEMINI_API_KEY to .env and restart ClipPilot.' });
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim().slice(0, 2000) : '';
  if (!prompt) return sendJson(response, 400, { error: 'Write a prompt for the video first.' });
  const aspectRatio = input.format === 'portrait' ? '9:16' : '16:9';
  const duration = Math.max(3, Math.min(15, Number(input.duration) || 8));
  try {
    const result = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ model: 'gemini-omni-1.2-flash', input: prompt, response_format: { type: 'video', aspect_ratio: aspectRatio, duration: `${duration}s`, resolution: '720p' } }),
      signal: AbortSignal.timeout(15 * 60 * 1000),
    });
    const payload = await result.json().catch(() => ({}));
    if (!result.ok) throw new Error(payload.error?.message || `Google video request failed (${result.status}).`);
    const video = payload.output_video?.data || payload.steps?.flatMap(step => step.content || []).find(item => item.type === 'video')?.data;
    if (!video) throw new Error('Google returned without a video file. Check AI Services for API access and quota.');
    const id = randomUUID();
    const name = `ClipPilot-AI-${id.slice(0, 8)}.mp4`;
    const bytes = Buffer.from(video, 'base64');
    fs.writeFileSync(path.join(UPLOADS, `${id}.mp4`), bytes);
    sendJson(response, 200, { id, name, type: 'video/mp4', size: bytes.length });
  } catch (error) { sendJson(response, 502, { error: error.message }); }
}

function findAudioUrl(value) {
  if (typeof value === 'string' && /^https:\/\//i.test(value)) return value;
  if (Array.isArray(value)) { for (const item of value) { const found = findAudioUrl(item); if (found) return found; } }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) if (/audio_url|stream_audio_url|resultUrls/i.test(key)) { const found = findAudioUrl(item); if (found) return found; }
    for (const item of Object.values(value)) { const found = findAudioUrl(item); if (found) return found; }
  }
  return null;
}

async function handleGenerateMusic(request, response) {
  if (!process.env.KIE_API_KEY) return sendJson(response, 503, { error: 'Kie.ai is not configured. Add KIE_API_KEY to .env and restart ClipPilot.' });
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim().slice(0, 1000) : '';
  if (!prompt) return sendJson(response, 400, { error: 'Describe the background music first.' });
  try {
    const created = await fetch('https://api.kie.ai/api/v1/jobs/createTask', { method: 'POST', headers: { authorization: `Bearer ${process.env.KIE_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'ai-music-api/sounds', input: { prompt, model: 'V6_MINI', sound_loop: true, grab_lyrics: false } }), signal: AbortSignal.timeout(30_000) });
    const createResult = await created.json();
    if (!created.ok || createResult.code !== 200 || !createResult.data?.taskId) throw new Error(createResult.msg || `Kie.ai rejected the music request (${created.status}).`);
    const taskId = createResult.data.taskId;
    const stopAt = Date.now() + 4 * 60 * 1000;
    let task;
    while (Date.now() < stopAt) {
      await new Promise(resolve => setTimeout(resolve, 4000));
      const checked = await fetch(`https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, { headers: { authorization: `Bearer ${process.env.KIE_API_KEY}` }, signal: AbortSignal.timeout(20_000) });
      const record = await checked.json();
      if (!checked.ok || record.code !== 200) throw new Error(record.msg || `Kie.ai status check failed (${checked.status}).`);
      task = record.data;
      if (task?.state === 'fail') throw new Error(task.failMsg || 'Kie.ai could not create this track.');
      if (task?.state === 'success') break;
    }
    if (task?.state !== 'success') throw new Error(`Music is still processing at Kie.ai. Task ID: ${taskId}. Try again from AI Services later.`);
    let parsed = task.resultJson;
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch {} }
    const audioUrl = findAudioUrl(parsed);
    if (!audioUrl) throw new Error('Kie.ai finished but did not include a downloadable audio URL.');
    const audioResponse = await fetch(audioUrl, { signal: AbortSignal.timeout(120_000) });
    if (!audioResponse.ok) throw new Error(`Could not download the generated music (${audioResponse.status}).`);
    const bytes = Buffer.from(await audioResponse.arrayBuffer());
    const id = randomUUID();
    const name = `ClipPilot-Music-${id.slice(0, 8)}.mp3`;
    fs.writeFileSync(path.join(UPLOADS, `${id}.mp3`), bytes);
    sendJson(response, 200, { id, name, type: 'audio/mpeg', size: bytes.length, taskId });
  } catch (error) { sendJson(response, 502, { error: error.message }); }
}

async function handleGenerateVoice(request, response) {
  if (!process.env.GEMINI_API_KEY) return sendJson(response, 503, { error: 'Google AI Studio is not configured. Add GEMINI_API_KEY to .env and restart ClipPilot.' });
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  const text = typeof input.text === 'string' ? input.text.trim().slice(0, 4000) : '';
  if (!text) return sendJson(response, 400, { error: 'Write a narration script first.' });
  const voice = ['Kore', 'Charon', 'Puck', 'Aoede'].includes(input.voice) ? input.voice : 'Kore';
  try {
    const result = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ model: 'gemini-3.8-flash-tts', input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: 'Clear, natural YouTube narration. Speak the supplied text verbatim.' }] }] }], response_format: { type: 'audio' }, generation_config: { speech_config: [{ voice }] } }),
      signal: AbortSignal.timeout(5 * 60 * 1000),
    });
    const payload = await result.json().catch(() => ({}));
    if (!result.ok) throw new Error(payload.error?.message || `Google voice request failed (${result.status}).`);
    const audio = payload.output_audio?.data || payload.steps?.flatMap(step => step.content || []).find(item => item.type === 'audio')?.data;
    if (!audio) throw new Error('Google returned without an audio file. Check AI Services for API access and quota.');
    const id = randomUUID();
    const name = `ClipPilot-Voice-${id.slice(0, 8)}.wav`;
    const bytes = Buffer.from(audio, 'base64');
    fs.writeFileSync(path.join(UPLOADS, `${id}.wav`), bytes);
    sendJson(response, 200, { id, name, type: 'audio/wav', size: bytes.length, aiGenerated: true });
  } catch (error) { sendJson(response, 502, { error: error.message }); }
}

function runBlender(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let errorText = '';
    child.stderr.on('data', chunk => { errorText = (errorText + chunk.toString()).slice(-5000); });
    child.on('error', error => reject(new Error(`Could not start Blender: ${error.message}`)));
    child.on('close', code => code === 0 ? resolve() : reject(new Error(`Blender exited with code ${code}. ${errorText}`)));
  });
}

async function handleGenerateBlender(request, response) {
  if (blenderRenderActive) return sendJson(response, 409, { error: 'A local Blender render is already running. Wait for it to finish first.' });
  let input;
  try { input = await readJson(request); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim().slice(0, 500) : '';
  const script = path.join(ROOT, 'scripts', 'generate_blender_demo.py');
  if (!fs.existsSync(script)) return sendJson(response, 500, { error: 'The local Blender scene script is missing.' });
  const candidates = [
    process.env.BLENDER_PATH,
    'C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe',
    'blender',
  ].filter(Boolean);
  const executable = candidates.find(candidate => candidate === 'blender' || fs.existsSync(candidate));
  if (!executable) return sendJson(response, 503, { error: 'Blender was not found. Install Blender, then restart ClipPilot.' });
  const id = randomUUID();
  const name = `ClipPilot-Cartoon-${id.slice(0, 8)}.mp4`;
  const outputPath = path.join(UPLOADS, `${id}.mp4`);
  blenderRenderActive = true;
  try {
    await runBlender(executable, ['-b', '-t', '6', '--python', script, '--', '--prompt', prompt, '--output', outputPath]);
    if (!fs.existsSync(outputPath)) throw new Error('Blender finished without an MP4 output.');
    sendJson(response, 200, { id, name, type: 'video/mp4', size: fs.statSync(outputPath).size, duration: 15, trimStart: 0, trimEnd: null, localGenerated: true });
  } catch (error) {
    fs.rmSync(outputPath, { force: true });
    sendJson(response, 500, { error: error.message });
  } finally { blenderRenderActive = false; }
}

function listProjects() {
  return fs.readdirSync(PROJECTS).filter(file => file.endsWith('.json')).map(file => {
    try { return JSON.parse(fs.readFileSync(path.join(PROJECTS, file), 'utf8')); } catch { return null; }
  }).filter(Boolean).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

async function handleProjectSave(request, response) {
  let project;
  try { project = await readJson(request, 200_000); } catch (error) { return sendJson(response, 400, { error: error.message }); }
  const name = typeof project.name === 'string' ? project.name.trim().slice(0, 80) : '';
  if (!name) return sendJson(response, 400, { error: 'Give this project a name.' });
  const id = safeId(project.id) ? project.id : randomUUID();
  const media = Array.isArray(project.media) ? project.media.filter(item => safeId(item.id) && typeof item.name === 'string').map(item => ({ id: item.id, name: item.name.slice(0, 250), type: String(item.type || '').slice(0, 120), size: Number(item.size) || 0, duration: Number(item.duration) || null, trimStart: Math.max(0, Number(item.trimStart) || 0), trimEnd: Number(item.trimEnd) || null, subtitle: Boolean(item.subtitle), localGenerated: Boolean(item.localGenerated) })) : [];
  const record = { id, name, mode: project.mode === 'prompt' ? 'prompt' : 'footage', prompt: String(project.prompt || '').slice(0, 500), format: FORMATS[project.format] ? project.format : 'portrait', colorPolish: Boolean(project.colorPolish), media, updatedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(PROJECTS, `${id}.json`), JSON.stringify(record, null, 2));
  sendJson(response, 201, record);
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
  if (request.method === 'GET' && url.pathname === '/api/health') return sendJson(response, 200, { ok: true, ffmpeg: 'available when installed', cloud: { google: Boolean(process.env.GEMINI_API_KEY), kie: Boolean(process.env.KIE_API_KEY) } });
  if (request.method === 'GET' && url.pathname === '/api/projects') return sendJson(response, 200, { projects: listProjects() });
  if (request.method === 'POST' && url.pathname === '/api/projects') return handleProjectSave(request, response);
  if (request.method === 'POST' && url.pathname === '/api/generate-video') return handleGenerateVideo(request, response);
  if (request.method === 'POST' && url.pathname === '/api/generate-blender') return handleGenerateBlender(request, response);
  if (request.method === 'POST' && url.pathname === '/api/generate-music') return handleGenerateMusic(request, response);
  if (request.method === 'POST' && url.pathname === '/api/generate-voice') return handleGenerateVoice(request, response);
  if (request.method === 'POST' && url.pathname === '/api/generate-subtitles') return handleGenerateSubtitles(request, response);
  if (request.method === 'GET' && url.pathname.startsWith('/api/media/')) {
    const id = url.pathname.slice('/api/media/'.length);
    if (!safeId(id)) { response.writeHead(400); response.end('Invalid media id'); return; }
    const file = fs.readdirSync(UPLOADS).find(item => item.startsWith(`${id}.`));
    if (!file) { response.writeHead(404); response.end('Media not found'); return; }
    const filePath = path.join(UPLOADS, file);
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : ext === '.m4v' ? 'video/mp4' : ext === '.mp3' ? 'audio/mpeg' : ext === '.wav' ? 'audio/wav' : ext === '.m4a' ? 'audio/mp4' : ext === '.srt' ? 'text/plain; charset=utf-8' : 'video/mp4';
    response.writeHead(200, { 'content-type': type, 'content-length': fs.statSync(filePath).size, 'cache-control': 'private, max-age=3600' });
    fs.createReadStream(filePath).pipe(response); return;
  }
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

if (require.main === module) server.listen(PORT, HOST, () => console.log(`ClipPilot is running at http://${HOST}:${PORT}`));
module.exports = { server };
