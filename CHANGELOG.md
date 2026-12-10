# Changelog

[中文](CHANGELOG_zh.md)

Newest first. When an entry says the ComfyUI node pack was updated, copy `comfyui/ComfyUI-Reframe` into `ComfyUI/custom_nodes` again and restart ComfyUI.

## 2026-12-10 · Layer × Timeline

No ComfyUI node pack update needed.

- **Layer timeline**: every layer has its own track. Split (Ctrl+B), move, trim, merge, change speed (0.25–4×), freeze and reverse each clip on its own. Clips of one layer may overlap; the upper row is drawn on top. A clip follows the layer's position and redraw settings, or switches to its own.
- **Background speed**: the background track has clips too. Slow it down, freeze it or rewind it while the people keep playing at normal speed. Where the background no longer lines up, H3 redraws it.
- **AI Fill (AI Reenact)**: fill the free frames before or after a clip, and write in English what the person does there. H3 performs it, for example: cut a person at frame 12, choose Fill after, type "covers her mouth in shock". The description is written into the same person in the prompt, not a new one. Each clip has a "box widen" setting for how far the redrawn box reaches.
- **Timeline toolbar**: Split · Merge · Restore | Speed · Freeze N frames · Reverse · AI Fill, plus redraw area (M) and Alpha view (A). Selecting an AI-filled segment shows its description box. The timeline no longer uses right-click menus.
- The timeline works like a video editor: track headers (eye / lock / name), a frame ruler, Ctrl+wheel zoom, snapping (hold Alt to turn it off), and a playhead line through all tracks.
- **Time** group in the right sidebar: clip list with mini timelines, clip timing synced to the original video, playback options, AI extension and the subject's mask frame ranges.
- **Import layer**: bring an outside video or image (with or without transparency) in as a layer, cut it out with SAM if needed, and match its color to the scene. **Duplicate layer** (Ctrl+D).
- **Redesigned interface**: one set of colors, sizes and spacing; one icon per meaning; the left rail keeps only canvas tools; the task monitor is a one-line status bar until a task runs; the tutorial moved to the top bar; a clearer timeline; a two-column mask panel; short tooltips with the full text behind a ? button.
- People left in place while the background changes time no longer have pinholes in their cut-out redrawn, so they flicker less.

Opening older projects:

- Old layer timing (speed, delay, trim, freeze) turns into clips, frame for frame. A backup `project.json.pre-clips.bak` is saved first.
- "Keep drawing after the layer ends" becomes an AI extension after the last clip (backup `project.json.pre-ext.bak`).
- Whole-video segments were removed. Frames that were set to "keep original" are edited again.
- Restart the backend after updating; the page warns when the server is older than the page.

## 2026-11-24

Requires ComfyUI node pack **1.2.0**.

- **Protect faces** (layer option): SAM finds the face inside the person layers you tick, and H3 does not redraw the cells that contain it. This helps when a small face sits next to a redrawn area and loses its lip movement.
- Cells that also contain empty-area pixels are no longer protected, so no gray patches are left next to faces. The node `ReframeH3InpaintMask` has a new optional input `hole_mask`.
- **Feather frame edges** and **Feather hole / subject edges** are project settings under "Global blend (all layers)", each with its own width. Frame-edge feathering is on by default and removes the visible seam where an expanded frame meets the original video. Hole feathering is off by default.
- Number inputs in the right sidebar are sized to their content instead of filling the whole column.
- Fix: "Keyframe position" no longer shows on the first-frame and last-frame tabs.

## 2026-11-23

- **Keyframe** tab in Image editing: takes the frame under the video playhead. You generate and pick candidates the same way as for the first and last frame. In video generation it is passed to H3 as a reference image, and the prompt gives its time in seconds. A version can have several keyframes.
- **Trim to selection** on the timeline: saves the selected frame range as a new project. Layers, frame settings and blend settings come along, and layers stay where they were on screen.
- A loading window shows the current step and elapsed time when opening a video, trimming, importing or switching projects takes longer than 0.3 s.
- Fixes: trimming always cuts from the working video; a failed trim no longer leaves a half-made project folder; a keyframe goes back to its old frame if grabbing the new frame fails; the loading window no longer covers the Stop button.

## 2026-11-22

Requires ComfyUI node pack **1.1.0**.

- **Subject redraw strength** (Video generation): lets H3 partly redraw the subjects you placed, so their light fits the new scene better. 0 (default) keeps them untouched, as before. Above 0, the prompt also asks H3 to re-render their light and shadows. High values can change faces.
- **Color correction (match original video)**, on by default: after generation, shifts each frame's color so the areas that were not redrawn match the original video.
- 960p resolution preset. The panel now explains that width and height are rounded to multiples of 32 (1080 becomes 1088).
- New tutorial: export from the editor and run it in your own ComfyUI ([English](web/ui/tutorial-comfyui-en.md) / [中文](web/ui/tutorial-comfyui-zh.md)).
- The merge-layers confirmation is fully translated in the English interface.

## 2026-11-20

- First public release: the video editor and the ReFrameVideo LoRA for MiniMax H3.
- English installation guide: [docs/INSTALL.md](docs/INSTALL.md).
