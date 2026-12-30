# ClipPilot

ClipPilot is a Windows-first video editing studio in development. Footage editing and procedural Blender animation run locally without API keys. Optional cloud features are separate and may require provider billing.

## Run locally

1. Install Node.js 20 or newer and FFmpeg.
2. Copy `.env.example` to `.env` if you have not already.
3. Put the Google AI Studio key on the `GEMINI_API_KEY=` line and the Kie.ai key on `KIE_API_KEY=`.
4. Run `npm start` in this project folder.
5. Open `http://localhost:4173`.

Never put API keys into `.env.example`, browser code, prompts, screenshots, or GitHub. `.env` and local media are excluded by `.gitignore`. The server listens on `127.0.0.1` only.

## Available now

- Studio, My projects, Brand kit, AI services, help, shortcuts, and workspace/profile menus
- Local project save/open, with media references kept under `storage/`
- Multi-file video/audio upload and preview
- Local FFmpeg assembly of up to 30 video clips, with per-clip trim in/out points and clip reordering
- Local MP4 export to vertical, landscape, or square format
- Optional light color polish
- Local edit prompt rules for portrait/landscape/square intent, warm/cool/monochrome/vivid looks, and slow motion or 2x speed
- Background audio mixing from an uploaded audio file, with a volume control
- A free Blender cartoon scene button that renders locally and adds the result to the edit timeline; prompt keywords choose a city/river, forest, or night palette
- Google AI Studio prompt-to-video generation (8-second, 720p clip) when `GEMINI_API_KEY` is configured
- Google AI Studio synthetic voiceover generation from a script when `GEMINI_API_KEY` is configured
- Google AI Studio speech transcription with word-level timing; generated SRT captions can be downloaded and burned into the render
- Kie.ai instrumental background music generation when `KIE_API_KEY` is configured
- Cloud actions show a confirmation before sending prompts, scripts, or clip audio; provider usage may consume API quota or credits
- ClipPilot logo and app icon in `public/brand/`

## Free local 3D animation demo

The Blender demo is a procedural scene rendered on this computer without a cloud API key. It creates a 15-second portrait cartoon with a tiny duck, boat, river and either a city or forest backdrop. Night keywords select a moonlit palette. The app button adds the result to the local edit timeline.

To run the generator directly:

```powershell
blender -b -t 6 --python scripts/generate_blender_demo.py
```

The result is written to `storage/exports/ClipPilot-Blender-Dhaka-15s.mp4`. This is a template-based procedural 3D scene; it does not understand arbitrary stories like a paid video model.

Generated media is saved in local project storage. Prompt-to-video sends the prompt to Google AI Studio. Voice generation sends the narration script to Google AI Studio. Subtitle generation extracts and sends the selected clip's audio to Google AI Studio for transcription. Music generation sends its music prompt to Kie.ai. The footage itself is not uploaded by subtitle generation.

## Still to build

- Scene understanding and prompt-directed footage selection
- Voiceover timing controls and separate audio levels in the interface
- Prompt-to-video reference image/video upload and longer-form scene assembly
- Project cleanup and media management tools
- Native desktop packaging

## Project structure

- `index.html`, `styles.css`, `app.js` — browser interface
- `server.js` — local project/media API, FFmpeg rendering, and cloud API routes
- `.env.example` — safe provider-key template; add real keys to ignored `.env`
- `storage/uploads/`, `storage/exports/`, and `storage/projects/` — local runtime data
- `public/brand/clipilot-logo.svg` — full wordmark
- `public/brand/clipilot-mark.svg` — app icon
