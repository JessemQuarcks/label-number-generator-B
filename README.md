# Label Studio

A browser-based editor for numbered labels — layers, text, serial numbers, shapes,
images, a brush engine, effects and print runs — with Photoshop-style **pixel
selections, layer masks and AI editing**.

All AI runs on **open-source models on your own machine**. There are no API keys,
accounts, subscriptions or per-use costs.

## Quick start

```bash
npm install
npm run dev               # the editor, http://localhost:5173
```

Optional, for the AI tools (in a second terminal):

```bash
cd ai-server
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt            # the server + classical fallbacks (~100 MB, no GPU needed)
python -m label_ai                         # http://127.0.0.1:8765
```

The editor finds the server by itself (Window ▸ Generative AI shows its status and
lets you change the address). Then open **Edit ▸ AI models…** (or *Set up AI…* in the
Generative AI panel):

* it shows what this computer has (CPU, memory, graphics card) and which models suit it,
  from small CPU-friendly ones (SlimSAM, BiRefNet lite, LCM Dreamshaper at 4 steps) to
  the largest (FLUX.1, Qwen-Image-Edit);
* **Setup** installs the AI packages with one click, using the PyTorch build that fits the
  hardware (the CPU-only build is a few hundred MB instead of several GB);
* each model can be downloaded, switched to, or deleted to free disk space, with progress
  and Cancel; *Download recommended models* fetches the whole recommended set;
* the **profile** (Automatic, Lite, Standard, Quality) picks the default models. Automatic
  chooses, per tool, the best model that runs well on this computer.

(By hand: `pip install -r requirements-models.txt`.) See
[`ai-server/README.md`](ai-server/README.md) for profiles, GPU notes, model licences and
the HTTP API.

## Home screen

The app opens on a Home screen (switch that off in **Home settings**; the house button
and File ▸ Home bring it back):

- **Start a new project** — *New project…* opens a dialog where the size, units,
  orientation, background, border, corner radius and whether to start with a serial
  number are all chosen first. Pick from common label and paper sizes (product, jar,
  bottle, 4 × 6 in shipping, address, Avery L7160 / L7163, square and round stickers,
  business card, A6–A4), your **saved presets**, or a template. *Save as preset…* keeps
  the current settings; saved presets also lead the quick-start tiles on Home. The same
  dialog is File ▸ New project… in the editor.
- **Recent projects** — live previews of your designs with size, layer count and when
  they were last edited. Sort by last edited, name or your own order; drag cards to
  rearrange them, or use each card's ⋯ menu (move, remove from Home, delete).
- **Home settings** — whether Home opens at start-up, how many previews to show (1–60),
  the order (with up/down arrows), and the projects removed from Home, which can be
  shown again. Removing a preview never deletes the project.

Home preferences and saved presets are stored separately from the workspace, so
*Reset workspace* keeps them.

## Move tool & Free Transform

The Move tool's options bar has **Auto-select** (on: a click picks the layer — or,
with *Group*, its whole group — under the pointer; off: clicks never change the
selection, the selected layers stay selected and drag from anywhere, and Ctrl-click
picks a layer), **Show transform controls** (the outline and handles around the
selection) and **Free transform**. Right-click with the Move tool lists every layer
under the pointer, topmost first, so you can pick one buried under others.

**Free Transform** (Ctrl+T — or Ctrl+Alt+T, since most browsers keep Ctrl+T for a new
tab; also Edit ▸ Free Transform) frames the selection whether or not transform
controls are shown:

- Drag a handle to scale (corners keep proportions; Shift frees them, Alt scales from
  the centre), drag outside the frame to rotate (Shift: 15° steps), drag inside to move.
- Ctrl-drag a corner to distort, Ctrl-drag a side to skew, Ctrl+Alt+Shift-drag a
  corner for perspective.
- Right-click for Scale, Rotate, Skew, Distort, Perspective, Warp, Rotate 180° / 90°
  and Flip horizontal / vertical. Warp bends one layer with a 4×4 Bézier mesh or a
  preset (Arc, Arch, Bulge, Flag, Wave, Fish, Rise, Inflate, Squeeze, Twist…).
- The options bar shows X / Y, W / H %, angle and skew to type exact values.
- Enter applies (one undo step), Esc cancels. Edit ▸ Transform ▸ Rotate / Flip apply
  straight away.

Transforms are non-destructive and work on every layer type: flips, `distort` (a
corner quad covering skew, distort and perspective) and `warp` are stored on the layer
and rendered identically on screen, in print and in the pixel compositor
(`src/lib/transform.ts`).

## Selections

A selection is a soft (anti-aliased, featherable) pixel mask over the whole label,
shown with marching ants. Shift adds, Alt subtracts, Shift+Alt intersects — or pick
the mode in the options bar.

| Tool | Key | Needs the AI server? |
|---|---|---|
| Rectangular / elliptical marquee | M (Shift+M cycles) | no |
| Lasso / polygonal lasso | L (Shift+L) | no |
| Object selection — click an object, or drag a box | W | yes (SAM; GrabCut fallback) |
| Quick selection — paint over an area | W (Shift+W) | no (AI assist uses SAM when available) |
| Magic wand — tolerance, contiguous, sample all layers | W (Shift+W) | no |

**Select menu**: All, Deselect, Reselect, Inverse; **Subject**, **Background**,
**Sky** and **Objects by description…** (AI); **Select and Mask…**; Modify ▸
Border / Smooth / Expand / Contract / Feather (in mm); load a selection from a
layer's pixels or mask.

**Select and Mask** (Ctrl+Alt+R) previews the result as an overlay, on black/white,
as a black-and-white mask or as ants. It offers an edge-detection radius with a
fine-detail (hair) mode — a guided filter that runs in the browser — smooth,
feather, contrast and shift edge. **Refine hair** uses the server's matting model
(BiRefNet-matting) when installed. Output goes to a selection, a layer mask or a
new masked layer.

## Layer masks

Any layer can have a mask: white reveals, black hides, greys blend. It is
non-destructive and prints exactly as shown.

- Layer ▸ Layer mask ▸ Reveal all / Hide all / Reveal selection / Hide selection,
  or the mask button in the Layers panel (uses the selection if there is one).
- Click the mask thumbnail to paint on it with the brush (foreground colour as a
  grey). Shift-click turns it off, Ctrl-click loads it as a selection, and
  right-click gives invert, apply (pixel layers), load and delete.
- Delete with a selection active hides those pixels via the mask (or clears them on
  a pixel layer) — it never deletes the layer. Ctrl+J copies the selected pixels to
  a new masked layer.

## Generative editing

Results land on **new layers** carrying the selection as their mask, so they can be
hidden, re-masked or deleted. Each request makes 1–4 results (3 by default, as in
Photoshop); flip between them or *Generate more* in the Generative AI panel. The
alternatives are kept for the session — the chosen one is saved with the design, and
after a reload *Generate more* rebuilds the request from the layers underneath.

| Feature | Where | Model capability |
|---|---|---|
| Generative fill (prompt, or empty = fill from surroundings) | task bar, AI panel, Edit menu | `inpaint` (`remove` when no prompt) |
| Generative replace | AI panel | `inpaint` |
| Prompt-free removal of a selection | task bar, AI panel | `remove` (LaMa) |
| Remove tool — paint over things | J | `remove` |
| Generative expand / outpainting | Image menu, task bar | `inpaint` or `remove` |
| Text to image (fills the selection, if any) | AI panel | `generate` (LCM Dreamshaper, SDXL, FLUX.1 schnell…) |
| Generate similar (variations) | Image menu, task bar | `variations` |
| Edit with instructions | AI panel | `edit` (Qwen-Image-Edit, InstructPix2Pix) |
| Remove background (as a mask) | Image menu, task bar | `subject` (BiRefNet) |

Each capability's model can be chosen in AI panel ▸ Models (★ marks the one recommended
for this computer) or in **Edit ▸ AI models…**, which also downloads and deletes models.
The server lists every configured model, rates how well it suits the hardware, and greys
out the ones whose packages are not installed.

## Memory & scratch disks

**Edit ▸ Memory & scratch disks…** (or the *Memory* read-out at the right of the status
bar) measures memory when you open it, and again each time you press **Refresh**. Every
figure shows its change since the check before.

- **Usage** — this tab's JavaScript heap (Chrome, Edge and other Chromium browsers only),
  decoded pictures on screen, all projects (every project is in memory, open in a tab or
  not), the undo history in memory and on scratch disks, unused AI results, and what is
  saved in browser storage. With the AI server running: its process memory, loaded
  models, graphics memory and the computer's free memory.
- **Scratch disks** — apart from the most recent undo steps (10 by default), the undo
  history moves its images out of memory onto scratch disks and reads them back when you
  undo that far. Switch on as many disks as you like and order them. They fill in order:
  a disk counts as full when its free space would drop below *Keep free on each disk*
  (1 GB by default), and the next one takes over. Switching a disk off or reordering takes
  effect immediately, and data already on a disk stays readable.
  - *Browser storage* (IndexedDB) is always available and on by default.
  - With the AI server running, every drive on the computer is listed with its free
    space, and you can add any folder by its full path. RAM-backed file systems such as
    `tmpfs` are never offered. Undo steps on these drives are lost if the server stops.
  - Scratch files are deleted when the tab closes (browser storage) or the server stops
    (other drives). **Edit ▸ Clear undo history** frees both memory and scratch space.
- **Tips** — recommended practices, in the editor and on the computer. Tips about what
  the latest check found come first, with the numbers: an undo history holding a lot of
  images, a picture far larger than it prints at 300 dpi, unused AI results, loaded
  models, low free memory. Some have a one-click fix (clear undo history, clear unused
  results, unload models). **Help ▸ Reduce memory use…** opens this page.

## Architecture

```
src/lib/selection/   pixel selection engine (pure TypeScript, unit tested)
  mask.ts              selection type, combine/invert, grid ↔ mm
  shapes.ts            anti-aliased polygon / ellipse / brush-stroke rasteriser
  morph.ts             exact distance-transform expand/contract, feather, smooth, border
  wand.ts              magic wand, classic quick selection
  refine.ts            Select and Mask (guided filter edge refinement)
  contour.ts           marching-ants outline (closed loops)
  compose.ts           renders the label/layers to pixels for analysis and AI input
  useSelection.ts      selection state, tool gestures, AI selection commands
src/lib/masks.ts     layer masks: geometry (rotation, crop, flips), CSS, storage
src/lib/layerOps.ts  selection × layer operations (mask from selection, Ctrl+J, …)
src/lib/ai/
  types.ts             capabilities, request/response shapes, the AiProvider interface
  http.ts              provider for the local server (sync calls + job queue, cancel)
  regions.ts           which part of the label a model sees, at what resolution
  useAi.ts             connection, model catalogue, the running job
  useGenerative.ts     fill / remove / expand / generate / similar / edit / variations
src/lib/scratch/
  pager.ts             moves old undo steps' images to scratch disks and back (pure)
  store.ts             scratch disks: browser (IndexedDB) and server drives, fill order
  useScratch.ts        keeps disks, settings and the AI server in step
src/lib/memory.ts    memory measurement (heap, designs, image sizes from headers)
src/lib/memoryTips.ts recommended practices built from a measurement
ai-server/           Python (FastAPI) model server with a pluggable registry
```

### Adding models

- **Another model of a supported kind** (a different SAM, an SDXL fine-tune, …): add
  an entry to `ai-server/models.toml`. It appears in the editor's model picker.
- **A new architecture**: drop an adapter file into `ai-server/label_ai/adapters/`
  implementing the capabilities it serves — see the server README.
- **A new kind of backend** (in-browser ONNX, another local runtime): implement
  `AiProvider` from `src/lib/ai/types.ts` and pass it to `useAi`.

## Development

```bash
npm run ci                       # typecheck, lint, unit + integration tests, build
cd ai-server && pytest -q        # server tests (no GPU or PyTorch needed)
```
