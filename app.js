const fileInput=document.querySelector('#file-input');
const browse=document.querySelector('#browse');
const dropzone=document.querySelector('#dropzone');
const videoPlayer=document.querySelector('#video-player');
const timeline=document.querySelector('#timeline');
const videoPreview=document.querySelector('#video-preview');
const clipList=document.querySelector('#clip-list');
const statusLine=document.querySelector('#status');
const prompt=document.querySelector('#creative-prompt');
let selectedFiles=[];
let activeUrl='';
let currentProjectId='';

document.querySelectorAll('.mode').forEach(button=>button.addEventListener('click',()=>{
  document.querySelectorAll('.mode').forEach(item=>{item.classList.remove('active');item.setAttribute('aria-selected','false')});
  button.classList.add('active');button.setAttribute('aria-selected','true');
  const isPrompt=button.dataset.mode==='prompt';
  document.querySelector('#upload-title').textContent=isPrompt?'Optional: add reference footage':'Drop your footage here';
  document.querySelector('#upload-hint').textContent=isPrompt?'Cloud generation needs a working paid API connection':'Add video clips and audio to your project';
  document.querySelector('#prompt-label').textContent=isPrompt?'Describe the cloud-generated video':'Tell ClipPilot how to edit';
  prompt.placeholder=isPrompt?'Example: A 15-second portrait video of a paper boat sailing through a glowing storybook river at sunset.':'Example: Join my clips in order, make it warm and cinematic, and use slow motion.';
}));
browse.addEventListener('click',()=>fileInput.click());
fileInput.addEventListener('change',event=>addFiles([...event.target.files]));
['dragenter','dragover'].forEach(type=>dropzone.addEventListener(type,event=>{event.preventDefault();dropzone.classList.add('dragging')}));
['dragleave','drop'].forEach(type=>dropzone.addEventListener(type,event=>{event.preventDefault();dropzone.classList.remove('dragging')}));
dropzone.addEventListener('drop',event=>addFiles([...event.dataTransfer.files]));
async function addFiles(files){
  const media=files.filter(file=>file.type.startsWith('video/')||file.type.startsWith('audio/'));
  if(!media.length){statusLine.textContent='Please choose video or audio files.';return}
  statusLine.textContent=`Adding ${media.length} file${media.length===1?'':'s'} to this local project…`;
  try {
    const uploaded=await Promise.all(media.map(async file=>{
      const response=await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error||'Upload failed.');
      return {file,id:result.id,name:result.name,type:file.type,size:file.size,duration:result.duration||null,trimStart:0,trimEnd:null};
    }));
    selectedFiles=[...selectedFiles,...uploaded];
  } catch(error) { statusLine.textContent=`Could not add files: ${error.message}`; return; }
  const firstVideo=selectedFiles.find(isVideoItem);
  if(firstVideo){if(activeUrl)URL.revokeObjectURL(activeUrl);activeUrl=firstVideo.file?URL.createObjectURL(firstVideo.file):`/api/media/${firstVideo.id}`;videoPlayer.src=activeUrl;timeline.classList.add('hidden');videoPreview.classList.remove('hidden');videoPlayer.load()}
  renderMediaList();
  document.querySelector('#upload-title').textContent=`${selectedFiles.length} file${selectedFiles.length===1?'':'s'} added`;
  statusLine.textContent='Files are stored locally. Set clip order and trim points, then create your edit.';
}
videoPlayer.addEventListener('loadedmetadata',updateDurationDisplay);
function updateDurationDisplay(){const seconds=selectedFiles.filter(isVideoItem).reduce((total,item)=>{const end=Number(item.trimEnd)>0?Math.min(Number(item.trimEnd),Number(item.duration)||Number(item.trimEnd)):Number(item.duration)||0;return total+Math.max(0,end-(Number(item.trimStart)||0))},0);const mins=Math.floor(seconds/60).toString().padStart(2,'0');const secs=Math.floor(seconds%60).toString().padStart(2,'0');document.querySelector('#duration').textContent=`${mins}:${secs}`}
prompt.addEventListener('input',()=>document.querySelector('#char-count').textContent=`${prompt.value.length} / 500`);
document.querySelector('#create').addEventListener('click',async()=>{
  const mode=document.querySelector('.mode.active').dataset.mode;
  if(mode==='footage'&&!selectedFiles.length){statusLine.textContent='Add at least one clip first, then your edit is ready to prepare.';dropzone.scrollIntoView({behavior:'smooth',block:'center'});return}
  if(mode==='prompt'&&!prompt.value.trim()){statusLine.textContent='Write a short video idea first, then your prompt project is ready to prepare.';prompt.focus();return}
  if(mode==='prompt'){
    if(!window.confirm('Your prompt will be sent to Google AI Studio to generate an 8-second video. Google may use your API quota or credits. Continue?'))return;
    const button=document.querySelector('#create');button.disabled=true;button.innerHTML='<span>◌</span> Generating video…';statusLine.textContent='Sending your prompt to Google AI Studio. Video generation can take a few minutes…';
    try{const response=await fetch('/api/generate-video',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:prompt.value,format:document.querySelector('#format').value,duration:8})});const result=await response.json();if(!response.ok)throw new Error(result.error||'Video generation failed.');selectedFiles.push(result);renderMediaList();videoPlayer.src=`/api/media/${result.id}`;timeline.classList.add('hidden');videoPreview.classList.remove('hidden');videoPlayer.load();document.querySelectorAll('.mode').forEach(item=>{const active=item.dataset.mode==='footage';item.classList.toggle('active',active);item.setAttribute('aria-selected',String(active))});document.querySelector('#upload-title').textContent='AI video generated';statusLine.innerHTML=`AI video is ready. <a class="download-link" href="/api/media/${result.id}" download="${escapeHtml(result.name)}">Download source video</a> or add music and export it below.`}
    catch(error){statusLine.textContent=`Video generation failed: ${error.message}`}
    finally{button.disabled=false;button.innerHTML='<span>✧</span> Create my edit <span class="arrow">→</span>'}
    return;
  }
  applyPromptFormat();
  const clip=selectedFiles.find(isVideoItem);
  if(!clip){statusLine.textContent='Add at least one video clip. Audio files can be added as references for now.';return}
  const button=document.querySelector('#create');
  button.disabled=true;button.innerHTML='<span>◌</span> Rendering video…';statusLine.textContent='Rendering the first video clip locally with FFmpeg. This may take a little while…';
  try {
    const music=document.querySelector('#music-track').value;
    const videoClips=selectedFiles.filter(isVideoItem).map(item=>({id:item.id,start:Number(item.trimStart)||0,end:Number(item.trimEnd)||null}));
    const response=await fetch('/api/render',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clips:videoClips,prompt:prompt.value,format:document.querySelector('#format').value,colorPolish:document.querySelector('#color').checked,musicEnabled:document.querySelector('#music').checked,musicId:music,musicVolume:Number(document.querySelector('#music-volume').value),voiceEnabled:document.querySelector('#voice').checked,voiceId:document.querySelector('#voice-track').value,voiceVolume:100,subtitlesEnabled:document.querySelector('#subtitles').checked,subtitleId:document.querySelector('#subtitle-track').value})});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||'Render failed.');
    statusLine.innerHTML=`Render complete. <a class="download-link" href="${result.url}">Download ${escapeHtml(result.name)}</a>`;
  } catch(error) { statusLine.textContent=`Render failed: ${error.message}`; }
  finally { button.disabled=false;button.innerHTML='<span>✧</span> Create my edit <span class="arrow">→</span>'; }
});
function applyPromptFormat(){const text=prompt.value.toLowerCase();if(/\b(shorts?|reels?|vertical|portrait)\b/.test(text))document.querySelector('#format').value='portrait';else if(/\b(landscape|horizontal|long[- ]form|youtube long)\b/.test(text))document.querySelector('#format').value='landscape';else if(/\bsquare\b/.test(text))document.querySelector('#format').value='square'}
function formatBytes(bytes){if(bytes<1024*1024)return `${Math.max(1,Math.round(bytes/1024))} KB`;return `${(bytes/(1024*1024)).toFixed(1)} MB`}
function escapeHtml(value){return value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))}

function isVideoItem(item){return (item.type||item.file?.type||'').startsWith('video/')||/\.(mp4|mov|webm|m4v|mkv)$/i.test(item.name)}
function isSubtitleItem(item){return item.subtitle||/\.srt$/i.test(item.name)}
function renderMediaList(){
  clipList.innerHTML=selectedFiles.map(item=>isVideoItem(item)?`<div class="clip-item video-clip-item"><div class="clip-name"><button type="button" class="clip-preview" data-preview="${item.id}">${escapeHtml(item.name)}</button><small>${formatBytes(item.size||item.file?.size||0)}${item.duration?` · ${item.duration.toFixed(1)}s`:''}</small></div><div class="trim-fields"><label>In <input type="number" min="0" step="0.1" data-trim="start" data-id="${item.id}" value="${Number(item.trimStart)||0}"></label><label>Out <input type="number" min="0.1" step="0.1" data-trim="end" data-id="${item.id}" value="${item.trimEnd||item.duration||''}" placeholder="End"></label></div><div class="clip-actions"><button type="button" data-move="up" data-id="${item.id}" aria-label="Move clip up">↑</button><button type="button" data-move="down" data-id="${item.id}" aria-label="Move clip down">↓</button><button class="remove-clip" type="button" data-remove="${item.id}" aria-label="Remove ${escapeHtml(item.name)}">×</button></div></div>`:`<div class="clip-item"><span>${escapeHtml(item.name)}</span><small>${formatBytes(item.size||item.file?.size||0)}</small><button class="remove-clip" type="button" data-remove="${item.id}" aria-label="Remove ${escapeHtml(item.name)}">×</button></div>`).join('');
  const musicSelection=document.querySelector('#music-track').value;const voiceSelection=document.querySelector('#voice-track').value;const subtitleSelection=document.querySelector('#subtitle-track').value;
  const audioItems=selectedFiles.filter(item=>!isVideoItem(item)&&!isSubtitleItem(item));
  document.querySelector('#music-track').innerHTML='<option value="">No added audio track</option>'+audioItems.map(item=>`<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');
  document.querySelector('#music-track').value=audioItems.some(item=>item.id===musicSelection)?musicSelection:'';
  document.querySelector('#music-track').disabled=audioItems.length===0;
  const voiceItems=audioItems.filter(item=>item.aiGenerated||/voice|narration/i.test(item.name));
  document.querySelector('#voice-track').innerHTML='<option value="">No generated voiceover</option>'+voiceItems.map(item=>`<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');
  document.querySelector('#voice-track').value=voiceItems.some(item=>item.id===voiceSelection)?voiceSelection:'';
  document.querySelector('#voice-track').disabled=voiceItems.length===0;
  const subtitleItems=selectedFiles.filter(isSubtitleItem);document.querySelector('#subtitle-track').innerHTML='<option value="">No subtitle track</option>'+subtitleItems.map(item=>`<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');document.querySelector('#subtitle-track').value=subtitleItems.some(item=>item.id===subtitleSelection)?subtitleSelection:'';document.querySelector('#subtitle-track').disabled=subtitleItems.length===0;
  updateDurationDisplay();
}
clipList.addEventListener('click',event=>{
  const remove=event.target.closest('[data-remove]');
  if(remove){selectedFiles=selectedFiles.filter(item=>item.id!==remove.dataset.remove);renderMediaList();const video=selectedFiles.find(isVideoItem);if(video)previewClip(video);else{videoPreview.classList.add('hidden');timeline.classList.remove('hidden')}return}
  const preview=event.target.closest('[data-preview]');if(preview){const video=selectedFiles.find(item=>item.id===preview.dataset.preview);if(video)previewClip(video);return}
  const move=event.target.closest('[data-move]');if(move){const videoIndexes=selectedFiles.map((item,index)=>isVideoItem(item)?index:-1).filter(index=>index>=0);const current=videoIndexes.findIndex(index=>selectedFiles[index].id===move.dataset.id);const other=current+(move.dataset.move==='up'?-1:1);if(current<0||other<0||other>=videoIndexes.length)return;const a=videoIndexes[current],b=videoIndexes[other];[selectedFiles[a],selectedFiles[b]]=[selectedFiles[b],selectedFiles[a]];renderMediaList()}
});
clipList.addEventListener('input',event=>{const field=event.target.closest('[data-trim]');if(!field)return;const item=selectedFiles.find(file=>file.id===field.dataset.id);if(!item)return;const value=Number(field.value);if(field.dataset.trim==='start')item.trimStart=Math.max(0,Number.isFinite(value)?value:0);else item.trimEnd=Number.isFinite(value)&&value>0?value:null;updateDurationDisplay()});
function previewClip(item){if(activeUrl.startsWith('blob:'))URL.revokeObjectURL(activeUrl);activeUrl=item.file?URL.createObjectURL(item.file):`/api/media/${item.id}`;videoPlayer.src=activeUrl;timeline.classList.add('hidden');videoPreview.classList.remove('hidden');videoPlayer.load()}
document.querySelector('#music-volume').addEventListener('input',event=>document.querySelector('#music-volume-output').value=`${event.target.value}%`);
document.querySelector('#generate-music').addEventListener('click',async()=>{
  const musicPrompt=document.querySelector('#music-prompt').value.trim();
  if(!musicPrompt){statusLine.textContent='Describe the instrumental music style first.';document.querySelector('#music-prompt').focus();return}
  if(!window.confirm('Your music prompt will be sent to Kie.ai. This can use Kie credits. Continue?'))return;
  const button=document.querySelector('#generate-music');button.disabled=true;button.textContent='Generating music…';statusLine.textContent='Kie.ai is creating your music. This may take a few minutes…';
  try{const response=await fetch('/api/generate-music',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:musicPrompt})});const result=await response.json();if(!response.ok)throw new Error(result.error||'Music generation failed.');selectedFiles.push(result);renderMediaList();document.querySelector('#music-track').value=result.id;document.querySelector('#music').checked=true;statusLine.textContent='Original music was generated and added to your local project.'}
  catch(error){statusLine.textContent=`Music generation failed: ${error.message}`}
  finally{button.disabled=false;button.textContent='✧ Generate original music'}
});
document.querySelector('#generate-voice').addEventListener('click',async()=>{
  const text=document.querySelector('#voiceover-script').value.trim();
  if(!text){statusLine.textContent='Write the narration script first.';document.querySelector('#voiceover-script').focus();return}
  if(!window.confirm('Your narration text will be sent to Google AI Studio to generate a synthetic voice. This can use your Google API quota or credits. Continue?'))return;
  const button=document.querySelector('#generate-voice');button.disabled=true;button.textContent='Generating voice…';statusLine.textContent='Google AI Studio is generating the voiceover…';
  try{const response=await fetch('/api/generate-voice',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text,voice:document.querySelector('#voice-name').value})});const result=await response.json();if(!response.ok)throw new Error(result.error||'Voice generation failed.');selectedFiles.push(result);renderMediaList();document.querySelector('#voice-track').value=result.id;document.querySelector('#voice').checked=true;statusLine.textContent='AI-generated narration is ready. It will be mixed into the final video.'}
  catch(error){statusLine.textContent=`Voice generation failed: ${error.message}`}
  finally{button.disabled=false;button.textContent='◉ Generate AI voiceover'}
});
document.querySelector('#generate-subtitles').addEventListener('click',async()=>{
  const clip=selectedFiles.find(isVideoItem);if(!clip){statusLine.textContent='Add a video clip before generating subtitles.';return}
  if(!window.confirm('The selected video’s audio will be uploaded to Google AI Studio for transcription. This can use Google API quota or credits. Continue?'))return;
  const button=document.querySelector('#generate-subtitles');button.disabled=true;button.textContent='Transcribing…';statusLine.textContent='Preparing the clip audio and asking Google AI Studio for timed captions…';
  try{const response=await fetch('/api/generate-subtitles',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileId:clip.id})});const result=await response.json();if(!response.ok)throw new Error(result.error||'Subtitle generation failed.');selectedFiles.push(result);renderMediaList();document.querySelector('#subtitle-track').value=result.id;document.querySelector('#subtitles').checked=true;statusLine.innerHTML=`Timed subtitles are ready. <a class="download-link" href="/api/media/${result.id}" download="${escapeHtml(result.name)}">Download SRT</a>. They will be burned into the export.`}
  catch(error){statusLine.textContent=`Subtitle generation failed: ${error.message}`}
  finally{button.disabled=false;button.textContent='CC Generate subtitles'}
});
document.querySelector('#generate-blender').addEventListener('click',async()=>{
  const button=document.querySelector('#generate-blender');button.disabled=true;button.textContent='Rendering…';statusLine.textContent='Blender is building a 15-second local cartoon scene. This can take several minutes…';
  try{const response=await fetch('/api/generate-blender',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({prompt:prompt.value})});const result=await response.json();if(!response.ok)throw new Error(result.error||'Local Blender render failed.');selectedFiles.push(result);renderMediaList();previewClip(result);document.querySelectorAll('.mode').forEach(item=>{const active=item.dataset.mode==='footage';item.classList.toggle('active',active);item.setAttribute('aria-selected',String(active))});document.querySelector('#upload-title').textContent='Local 3D cartoon ready';statusLine.innerHTML=`Blender rendered a 15-second cartoon locally. <a class="download-link" href="/api/media/${result.id}" download="${escapeHtml(result.name)}">Download video</a>, or add more clips and edit it below.`}
  catch(error){statusLine.textContent=`Local Blender render failed: ${error.message}`}
  finally{button.disabled=false;button.textContent='♙ Generate locally'}
});

document.querySelector('#save-project').addEventListener('click',saveProject);
async function saveProject(){
  if(!selectedFiles.length&&!prompt.value.trim()){statusLine.textContent='Add a clip or write a prompt before saving this project.';return}
  const firstVideo=selectedFiles.find(isVideoItem);
  const name=firstVideo?firstVideo.name.replace(/\.[^.]+$/,''):prompt.value.trim().slice(0,48)||'Untitled video';
  const project={id:currentProjectId,name,mode:document.querySelector('.mode.active').dataset.mode,prompt:prompt.value,format:document.querySelector('#format').value,colorPolish:document.querySelector('#color').checked,media:selectedFiles.map(item=>({id:item.id,name:item.name,type:item.type||item.file?.type||'',size:item.size||item.file?.size||0,duration:item.duration||null,trimStart:item.trimStart||0,trimEnd:item.trimEnd||null,subtitle:item.subtitle||false,localGenerated:item.localGenerated||false}))};
  try{const response=await fetch('/api/projects',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(project)});const saved=await response.json();if(!response.ok)throw new Error(saved.error||'Save failed.');currentProjectId=saved.id;statusLine.textContent=`Project “${saved.name}” saved on this device.`}
  catch(error){statusLine.textContent=`Could not save project: ${error.message}`}
}

function setPage(page){
  const isStudio=page==='studio';document.querySelector('#studio-content').classList.toggle('hidden',!isStudio);document.querySelector('#workspace-page').classList.toggle('hidden',isStudio);
  document.querySelectorAll('.nav-item').forEach(button=>button.classList.toggle('active',button.id===`nav-${page}`));
  if(isStudio){document.querySelector('#breadcrumb').innerHTML='Studio <span>/</span> New video';return}
  document.querySelector('#breadcrumb').innerHTML=`${page==='projects'?'My projects':page==='brand'?'Brand kit':'AI services'} <span>/</span> Settings`;
  if(page==='projects')showProjects();if(page==='brand')showBrandKit();if(page==='ai')showAiServices();
}
document.querySelector('#nav-studio').addEventListener('click',()=>setPage('studio'));
document.querySelector('#nav-projects').addEventListener('click',()=>setPage('projects'));
document.querySelector('#nav-brand').addEventListener('click',()=>setPage('brand'));
document.querySelector('#ai-services').addEventListener('click',()=>setPage('ai'));

async function showProjects(){
  const page=document.querySelector('#workspace-page');page.innerHTML='<div class="page-heading"><span class="eyebrow">YOUR WORKSPACE</span><h1>My projects</h1><p>Projects and uploaded media stay on this computer.</p></div><div class="project-grid" id="project-grid"><div class="empty-projects">Loading your projects…</div></div>';
  try{const response=await fetch('/api/projects');const data=await response.json();const grid=document.querySelector('#project-grid');if(!data.projects.length){grid.innerHTML='<div class="empty-projects">No saved projects yet. Make an edit and choose “Save project” to keep it here.</div>';return}grid.innerHTML=data.projects.map(project=>`<button class="project-card" data-open-project="${project.id}"><span class="project-card-icon">${project.mode==='prompt'?'✧':'▣'}</span><span><b>${escapeHtml(project.name)}</b><small>${project.media.length} media file${project.media.length===1?'':'s'} · ${new Date(project.updatedAt).toLocaleString()}</small></span><span class="project-open">Open →</span></button>`).join('')}
  catch(error){page.innerHTML+=`<p class="error-message">Could not load projects: ${escapeHtml(error.message)}</p>`}
}
document.querySelector('#workspace-page').addEventListener('click',event=>{const card=event.target.closest('[data-open-project]');if(card)openProject(card.dataset.openProject)});
async function openProject(id){
  try{const response=await fetch('/api/projects');const data=await response.json();const project=data.projects.find(item=>item.id===id);if(!project)throw new Error('Project not found.');currentProjectId=project.id;selectedFiles=project.media;prompt.value=project.prompt||'';document.querySelector('#format').value=project.format;document.querySelector('#color').checked=project.colorPolish;document.querySelectorAll('.mode').forEach(button=>{const active=button.dataset.mode===project.mode;button.classList.toggle('active',active);button.setAttribute('aria-selected',String(active))});renderMediaList();const video=selectedFiles.find(isVideoItem);if(video){videoPlayer.src=`/api/media/${video.id}`;timeline.classList.add('hidden');videoPreview.classList.remove('hidden');videoPlayer.load()}else{timeline.classList.remove('hidden');videoPreview.classList.add('hidden')}setPage('studio');statusLine.textContent=`Opened “${project.name}”.`}
  catch(error){document.querySelector('#workspace-page').innerHTML=`<p class="error-message">Could not open project: ${escapeHtml(error.message)}</p>`}
}

function showBrandKit(){
  const settings=JSON.parse(localStorage.getItem('clipilotBrand')||'{"name":"ClipPilot","accent":"#a294ff"}');
  document.querySelector('#workspace-page').innerHTML=`<div class="page-heading"><span class="eyebrow">YOUR LOOK</span><h1>Brand kit</h1><p>Set the name and accent color used in your workspace.</p></div><div class="settings-card"><label for="brand-name">Brand name</label><input id="brand-name" maxlength="40" value="${escapeHtml(settings.name)}"><label for="brand-accent">Accent color</label><div class="color-input"><input id="brand-accent" type="color" value="${escapeHtml(settings.accent)}"><span id="brand-accent-value">${escapeHtml(settings.accent)}</span></div><button class="create-btn" id="save-brand" type="button">Save brand kit</button><p class="status-line" id="brand-status"></p></div>`;
  const color=document.querySelector('#brand-accent');color.addEventListener('input',()=>document.querySelector('#brand-accent-value').textContent=color.value);
  document.querySelector('#save-brand').addEventListener('click',()=>{const brand={name:document.querySelector('#brand-name').value.trim()||'ClipPilot',accent:color.value};localStorage.setItem('clipilotBrand',JSON.stringify(brand));document.documentElement.style.setProperty('--violet',brand.accent);document.querySelector('#brand-status').textContent='Brand settings saved in this browser.'});
}
async function showAiServices(){
  const page=document.querySelector('#workspace-page');page.innerHTML='<div class="page-heading"><span class="eyebrow">CLOUD CONNECTIONS</span><h1>AI services</h1><p>Your API credentials stay in a local .env file and are never shown in the browser.</p></div><div class="settings-card" id="ai-card">Checking local setup…</div>';
  try{const response=await fetch('/api/health');const data=await response.json();document.querySelector('#ai-summary').textContent=data.cloud.google||data.cloud.kie?'Cloud keys configured':'Add your API keys';document.querySelector('#ai-card').innerHTML=`<div class="service-row"><span class="service-dot ${data.cloud.google?'ready':''}"></span><span><b>Google AI Studio · video generation</b><small>${data.cloud.google?'API key detected. Prompt-to-video is enabled.':'Not connected · add GEMINI_API_KEY to .env'}</small></span></div><div class="service-row"><span class="service-dot ${data.cloud.kie?'ready':''}"></span><span><b>Kie.ai · original music</b><small>${data.cloud.kie?'API key detected. AI music generation is enabled.':'Not connected · add KIE_API_KEY to .env'}</small></span></div><div class="setup-instructions"><b>Local setup</b><ol><li>Copy <code>.env.example</code> to <code>.env</code>.</li><li>Put your Google key next to <code>GEMINI_API_KEY=</code> and Kie key next to <code>KIE_API_KEY=</code>.</li><li>Restart ClipPilot and revisit this page.</li></ol><span>Never paste keys into this app’s prompt box, browser source, or GitHub. AI actions show a confirmation before sending a request.</span></div>`}
  catch(error){document.querySelector('#ai-card').textContent=`Could not check setup: ${error.message}`}
}

document.querySelector('#workspace-menu').addEventListener('click',()=>openModal('Workspace','<button class="modal-action" data-route="studio">Open Studio</button><button class="modal-action" data-route="projects">My projects</button><button class="modal-action" data-route="brand">Brand kit</button>'));
document.querySelector('#profile-menu').addEventListener('click',()=>openModal('Local creator profile','<p>This is a local workspace. Your project files and brand settings are stored on this computer.</p><button class="modal-action" data-route="ai">AI service settings</button>'));
document.querySelector('#help').addEventListener('click',()=>openModal('ClipPilot help','<p>Add video clips and optional audio, choose a format, then create a local render. Save a project to reopen it later.</p><p>Cloud AI features require a provider key and will ask before sending media.</p>'));
document.querySelector('#shortcuts').addEventListener('click',()=>openModal('Keyboard shortcuts','<div class="shortcut-row"><span>Save project</span><kbd>Ctrl + S</kbd></div><div class="shortcut-row"><span>Open projects</span><kbd>Ctrl + O</kbd></div><p>Shortcuts work while ClipPilot is open.</p>'));
function openModal(title,content){const root=document.querySelector('#modal-root');root.innerHTML=`<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><button class="modal-close" type="button" aria-label="Close">×</button><h2>${escapeHtml(title)}</h2>${content}</section></div>`;root.querySelector('.modal-close').addEventListener('click',()=>root.innerHTML='');root.querySelector('.modal-backdrop').addEventListener('click',event=>{if(event.target.classList.contains('modal-backdrop'))root.innerHTML=''});root.querySelectorAll('[data-route]').forEach(button=>button.addEventListener('click',()=>{root.innerHTML='';setPage(button.dataset.route)}))}
document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();saveProject()}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='o'){event.preventDefault();setPage('projects')}if(event.key==='Escape')document.querySelector('#modal-root').innerHTML=''});

const savedBrand=JSON.parse(localStorage.getItem('clipilotBrand')||'null');if(savedBrand?.accent)document.documentElement.style.setProperty('--violet',savedBrand.accent);if(savedBrand?.name){const mark=document.querySelector('.brand>span');mark.innerHTML=escapeHtml(savedBrand.name)}
showAiServices();
