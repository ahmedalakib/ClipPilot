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

document.querySelectorAll('.mode').forEach(button=>button.addEventListener('click',()=>{
  document.querySelectorAll('.mode').forEach(item=>{item.classList.remove('active');item.setAttribute('aria-selected','false')});
  button.classList.add('active');button.setAttribute('aria-selected','true');
  const isPrompt=button.dataset.mode==='prompt';
  document.querySelector('#upload-title').textContent=isPrompt?'Add references or your own clips':'Drop your footage here';
  document.querySelector('#upload-hint').textContent=isPrompt?'Optional: add clips to guide the look and pacing':'Add video clips and audio to your project';
  document.querySelector('#prompt-label').textContent=isPrompt?'Describe the video you want':'Tell ClipPilot how to edit';
  prompt.placeholder=isPrompt?'Example: Create a 30-second vertical travel video about a quiet morning in Dhaka, with warm light and Bengali narration.':'Example: Make a fast, upbeat travel recap. Keep the best moments, add clean Bengali subtitles, and use warm cinematic colors.';
}));
browse.addEventListener('click',()=>fileInput.click());
fileInput.addEventListener('change',event=>addFiles([...event.target.files]));
['dragenter','dragover'].forEach(type=>dropzone.addEventListener(type,event=>{event.preventDefault();dropzone.classList.add('dragging')}));
['dragleave','drop'].forEach(type=>dropzone.addEventListener(type,event=>{event.preventDefault();dropzone.classList.remove('dragging')}));
dropzone.addEventListener('drop',event=>addFiles([...event.dataTransfer.files]));
function addFiles(files){
  const media=files.filter(file=>file.type.startsWith('video/')||file.type.startsWith('audio/'));
  if(!media.length){statusLine.textContent='Please choose video or audio files.';return}
  selectedFiles=[...selectedFiles,...media];
  const firstVideo=selectedFiles.find(file=>file.type.startsWith('video/'));
  if(firstVideo){if(activeUrl)URL.revokeObjectURL(activeUrl);activeUrl=URL.createObjectURL(firstVideo);videoPlayer.src=activeUrl;timeline.classList.add('hidden');videoPreview.classList.remove('hidden');videoPlayer.load()}
  clipList.innerHTML=selectedFiles.map(file=>`<div class="clip-item"><span>${escapeHtml(file.name)}</span><small>${formatBytes(file.size)}</small></div>`).join('');
  document.querySelector('#upload-title').textContent=`${selectedFiles.length} file${selectedFiles.length===1?'':'s'} added`;
  statusLine.textContent='Preview is ready. AI edit generation will be connected in the next build.';
}
videoPlayer.addEventListener('loadedmetadata',()=>{const seconds=videoPlayer.duration;if(Number.isFinite(seconds)){const mins=Math.floor(seconds/60).toString().padStart(2,'0');const secs=Math.floor(seconds%60).toString().padStart(2,'0');document.querySelector('#duration').textContent=`${mins}:${secs}`}});
prompt.addEventListener('input',()=>document.querySelector('#char-count').textContent=`${prompt.value.length} / 500`);
document.querySelector('#create').addEventListener('click',()=>{
  const mode=document.querySelector('.mode.active').dataset.mode;
  if(mode==='footage'&&!selectedFiles.length){statusLine.textContent='Add at least one clip first, then your edit is ready to prepare.';dropzone.scrollIntoView({behavior:'smooth',block:'center'});return}
  if(mode==='prompt'&&!prompt.value.trim()){statusLine.textContent='Write a short video idea first, then your prompt project is ready to prepare.';prompt.focus();return}
  statusLine.textContent='Project settings saved in this preview. AI generation and export will be connected after the editing pipeline is built.';
});
function formatBytes(bytes){if(bytes<1024*1024)return `${Math.max(1,Math.round(bytes/1024))} KB`;return `${(bytes/(1024*1024)).toFixed(1)} MB`}
function escapeHtml(value){return value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))}
