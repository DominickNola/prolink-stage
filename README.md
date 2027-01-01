# PROLINK STAGE `// V1.2`

<img width="2160" height="1303" alt="IMG_3319" src="https://github.com/user-attachments/assets/9c69e4a3-0246-4b5e-8535-255b4e4ff080" />


Lightweight **Pioneer CDJ-3000 & DJS-1000 Pro DJ Link 2-Deck Video Mixer**, **Traktor Kontrol S2 MK3 WebHID Performance Surface**, **8 Embedded GPU Pad Visuals**, **RMX & Beat GPU Stage FX Rack**, **Standalone Set Cue Player**, and **60fps WebGL2 4-Corner Projection Surface Mapper** built for **Apple Silicon (Mac mini M2)**.

Designed for live performers who pre-bake animations into `.mp4` (with optional `.json` timeline sidecars) and want zero-thought, phrase-locked stage projection—plus tactile live emphasis FX, 8 BPM-locked procedural Pad Visuals, and native USB control from a **Traktor Kontrol S2 MK3** when performing in `STANDALONE + S2` mode.

---

## Features

- **Direct Pro DJ Link Sync (Zero Extra Hardware):** Listens natively on UDP ports `50000`, `50001`, and `50002` (with built-in Virtual CDJ announcer) through your booth router. Tracks **2x CDJ-3000** + **1x DJS-1000** BPM, pitch %, `BAR : BEAT`, play/cue/loop state, and **Master** deck handoffs.
- **Hands-Off Phrase Mixing (`AUTO-FOLLOW MASTER`):** Deck A mirrors CDJ-3000 #1; Deck B mirrors CDJ-3000 #2. When Master switches at your phrase boundary, the center video crossfader automatically fires an **Instant Cut** or **1 / 4 / 8-Beat Optical Crossfade** (with `MIX`, `ADD`, or `LUMA` blend modes + `DJS-1000 Loop Overlay`).
- **Traktor Kontrol S2 MK3 WebHID Surface (`STANDALONE + S2` Mode):**
  - Plug-and-play USB `WebHID` driver (`0x17cc:0x1710`) strictly isolated to **`STANDALONE + S2`** mode so **`PRO DJ LINK SYNC`** is never affected—plus **`CDJ EXT CLOCK`** so you can lock your S2 Pad Visuals and Stage FX to a guest DJ playing on the CDJs.
  - **Left 8 RGB Pads (`PAD VISUALS` / `HOTCUES 1-8`):** Triggers **8 embedded 60fps GPU procedural visualizations** (`LASER FAN`, `SHOCKWAVE`, `CYBER GRID`, `MANDALA`, `WARP TUNNEL`, `BLINDER`, `STARBURST`, `ACID PLASMA`) that layer additively over `.mp4` decks or project solo, with full 61-byte `0x80` RGB hardware LED feedback.
  - **Right 8 RGB Pads (`STAGE FX` / `HOTCUES 1-8`):** Tactile live triggers for all **8 RMX & Beat GPU Stage FX** shaders.
  - **Full Hardware Mixer & Transport:** Crossfader, per-deck Channel Opacity faders, `SAMPLES` Pad Visuals mix knob, `BROWSE` encoder Set Cue Crate scrolling + push-to-load, Jog Wheel frame scrub & pitch bend, `LOOP` / `MOVE` phrase encoders, `TEMPO` faders, `GRID` Tap Tempo, and Mixer `FX 1–4` (`4-BAR` / `8-BAR` Auto-Builds & `RELEASE / DROP`).
- **Collapsible RMX & Beat GPU Stage FX Rack (Zero CPU Overhead):**
  - **4 Build-Up FX (`NEON EDGE`, `LIGHTBEAM`, `STROBE ROLL`, `TUNNEL ZOOM`)** + **4 Impact/Atmosphere FX (`RGB PRISM`, `SLICE GLITCH`, `KALEIDO`, `LED MATRIX`)** running in the single-pass WebGL2 shader.
  - **Touch X-Y Pad (`INTENSITY` × `1/1 .. 1/16` Beat Rate)**, rotary **Macro Dry/Wet / Sub-Param / Resonance** knobs, and **`HOLD` (Piano) / `LATCH`** pad modes.
  - **Hands-Free `4-BAR` & `8-BAR AUTO BUILD` Risers:** Tap once to ride the live BPM grid up to peak 1/16 intensity and **auto-release right on Beat 1 of the drop**.
  - **RMX `RELEASE / DROP [KILL FX · R]` Paddle:** Fires a 220ms optical exit punch and resets all active FX back to 100% clean video.
- **PLL Micro-Pitch Video Lock:** Smoothly slews HTML5 / Apple VideoToolbox playback rate within `±6%` to hold `< 8 ms` sync without frame-dropping seeks, snapping instantaneously only on Hot Cues, loops, or track loads.
- **Standalone 2-Deck Mixer & Set Cue Crate (No-CDJ Mode):**
  - Every cue row features **`LOAD A`**, **`LOAD B`**, and an immediate **`PLAY NOW`** trigger.
  - **`GO NEXT [SPACE]`** advances your planned setlist with selectable **`NEXT BAR`**, **`1 BEAT`**, or **`INSTANT`** quantization, plus per-cue **`AUTO-ADV`** vs. **`LOOP HOLD`** modes and a Standalone Audio toggle.
  - **Fail-Safe Hold ("Never Go Black"):** Automatically loops the live visual if an Ethernet cable disconnects mid-set.
- **Single-Pass WebGL2 4-Corner Projection Surface Mapper:** Exact `3x3` projective homography shader (zero diagonal crease, zero light spill outside your mapped quad), soundcheck alignment grid, and saveable **Venue Presets**.
- **Dual-Screen Mac mini + iPad Router Remote:** Run the Control HUD on your booth monitor (or wirelessly on an iPad at `http://<mac-mini-ip>:3030`) while `/projector` outputs borderless 60fps fullscreen video to your HDMI projector.

---

## Quick Start (Mac mini M2)

```bash
git clone https://github.com/DominickNola/prolink-stage.git
cd prolink-stage
npm install

# Optional: install FFmpeg for 1-click MP4 live keyframe optimization
brew install ffmpeg

# Launch Engine + HUD + Projector Window on macOS:
npm run stage:mac
```

Or start the server directly:

```bash
npm start
```

- **Control HUD (Mac or iPad over Router):** `http://localhost:3030` (or `http://<mac-mini-lan-ip>:3030`)
- **Fullscreen HDMI Projector Output:** `http://localhost:3030/projector` (press `F` for borderless fullscreen; cursor auto-hides)

---

## Pre-Production `.mp4` Bounce & `.json` Sidecar Spec

Drop your rendered `.mp4` files (and optional `.json` sidecars from your JSON timeline generator) into `./media`—or point **Prolink Stage** at any folder on your Mac mini SSD via **MEDIA FOLDERS** in the top bar.

### Best-Practice Bounce Settings
1. **Timeline Start (`00:00.000`):** Align your animation start to `00:00.000` of the exact audio file imported into Rekordbox for `1:1` millisecond CDJ-3000 lock. For DJS-1000 loops, bounce seamless `4`, `8`, or `16`-bar loops starting on `Bar 1 : Beat 1`.
2. **Codec & FPS:** `.mp4` (`H.264` or `HEVC`), `60 fps`, **Video Only (no audio stream)**.
3. **Keyframes (GOP):** Keyframe every `15`–`30` frames (`0.25s–0.5s`) for `< 10 ms` Hot Cue jumps—or click **`OPT`** next to any unoptimized clip in the Set Cue Crate to re-index it automatically via FFmpeg.

### Optional Sidecar `<TrackName>.json` Schema
```json
{
  "title": "Cybernetic Echoes (VJ Cut)",
  "matchTitle": "Cybernetic Echoes",
  "bpm": 128,
  "bars": 64,
  "mode": "timeline",
  "offsetMs": 0,
  "rekordboxId": 1001,
  "phrases": [
    { "bar": 1, "label": "Intro", "color": "#f97316" },
    { "bar": 17, "label": "Buildup", "color": "#f59e0b" },
    { "bar": 33, "label": "Main Drop", "color": "#ef4444" }
  ],
  "fxCues": [
    { "startBar": 29, "endBar": 33, "fx": "NEON_EDGE", "intensity": 0.8, "beatDiv": 0.5 },
    { "startBar": 33, "endBar": 35, "fx": "RGB_PRISM", "intensity": 0.85, "beatDiv": 1.0 }
  ]
}
```
*(Tip: Load a track on CDJ-3000 #1 or #2 and click **`LINK ID`** on Deck A/B once—Prolink Stage writes that track's Rekordbox ID directly into its `.json` sidecar so it auto-loads instantly at every future gig.)*

---

## Testing

```bash
npm test
```
