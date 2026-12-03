# 180° / 360° video and WebXR review — plan

Tracks [nsynkde/freeframe#3](https://github.com/nsynkde/freeframe/issues/3).

## What exists today

- `components/review/video-player.tsx` plays the HLS ladder through one `<video>` (`useVideoPlayer`
  / hls.js). Transport, scrubbing, comments, timecodes and the annotation overlay all hang off that
  element and the review store.
- The transcoder (`packages/transcoder/ffmpeg_transcoder.py`) maps `a:0` into every rung and
  re-encodes it to AAC **without forcing a channel count**, so a 4-channel FOA track should survive
  as 4-channel AAC. It is never checked, and AAC's 4.0 layout may reorder channels in some browsers.
- The ladder tops out at 1080p by default (`1920:1080` box). A 3840×1920 equirect becomes
  1920×960, which is soft once only ~1/4 of it fills the screen.
- No projection metadata is read or stored anywhere.

## Approach

Keep the `<video>` element as the single source of truth and draw it into a three.js canvas laid
over it. Timeline, scrubbing, comments and versioning keep working because nothing about the
element changes. Plain three.js (`renderer.xr`) instead of React Three Fiber/`@react-three/xr`:
the scene is one sphere and one camera, so R3F adds dependencies without removing code.

| Mode            | Geometry                       | Texture per eye                     |
|-----------------|--------------------------------|-------------------------------------|
| 360° mono       | full sphere                    | whole frame                         |
| 360° top-bottom | full sphere                    | top half = left eye, bottom = right |
| 360° SBS        | full sphere                    | left half = left eye, right = right |
| 180° mono       | front hemisphere               | whole frame                         |
| 180° SBS        | front hemisphere               | left half = left eye, right = right |

Outside VR the left eye is shown (mono preview). In WebXR each eye's mesh sits on its own camera
layer (1 = left, 2 = right), which is how three.js routes per-eye content.

Spatial audio: `MediaElementAudioSourceNode` → Omnitone FOA renderer (ACN/SN3D), rotation set from
the camera every frame. Off by default, because once an element is routed through Web Audio it
cannot be routed back; toggled per session.

## Phase 1 — prototype (frontend only, this branch)

1. `lib/immersive.ts`: projection modes and the per-eye UV/geometry math (unit tested).
2. `components/review/immersive-view.tsx`: three.js canvas over the video; mouse/touch drag,
   wheel/pinch FOV, gyroscope toggle, Enter VR, Omnitone FOA.
3. Player menu to pick the projection (flat / 360 mono / 360 TB / 360 SBS / 180 mono / 180 SBS),
   remembered per version in `localStorage`. Disabled while comparing versions.
4. The flat annotation overlay is hidden in immersive mode (its coordinates mean nothing on a
   sphere); timestamped comments keep working.
5. Generated test media: a labelled 360° cubemap→equirect clip with an FOA tone placed at a known
   direction, and a 180° SBS clip with "L"/"R" eyes.

## Phase 2 — full implementation (after you have tested phase 1)

- **Detection:** read `Spherical Mapping` / `Stereo 3D` side data from ffprobe at transcode time,
  store a `projection` on the version (model + Alembic migration), expose it in the API; the player
  defaults to it. Manual override persisted server-side (project editors), not just `localStorage`.
- **Resolution:** immersive sources get a taller top rung (e.g. source size up to 4K/5.7K) instead
  of the 1080p box.
- **Audio:** verify 4-channel AAC survives the ladder, add a channel-order setting / auto-map for
  Safari's AAC 4.0 ordering, and fall back cleanly for stereo. Safari native HLS is cross-origin
  for Web Audio and needs a decision (hls.js on Safari too, or no spatial audio there).
- **Comments:** store view direction (yaw/pitch/FOV) with a comment; clicking it turns the view.
  Annotations: draw on the current viewport and store them with that view, or project onto the
  sphere.
- Share links, compare mode for immersive versions, tests, docs, CHANGELOG.

## Testing

- Unit: projection math, mode persistence, the player's immersive toggle.
- Manual: desktop drag/zoom, phone gyro (needs HTTPS or a tunnel for `DeviceOrientation` on iOS),
  Quest Browser via the LAN (WebXR also needs a secure context: `adb reverse` or an HTTPS tunnel).
