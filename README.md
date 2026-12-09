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

## Print runs & labels from a CSV

The **Print run** panel prints a numbered run: *Start at*, *How many* and the gap
between labels. Every serial-number layer counts up by one per label.

**Labels from CSV…** (in the same panel, or File ▸ Labels from CSV…) prints one label
per row of a spreadsheet instead:

- Drop a CSV file on the dialog or choose one. Comma, semicolon, tab and pipe separators
  are detected, quoted cells may hold separators and line breaks, and files saved by
  Excel in a Windows code page read correctly. Workbooks (`.xlsx`, `.ods`, `.numbers`)
  have to be saved as CSV first. Up to 5,000 rows, 5 MB.
- Point columns at layers: each text layer (and each serial-number layer) has a list of
  the file's columns. Columns named like a layer are matched for you; a layer left on
  *Keep the layer's own text* prints as designed. A serial number with no column keeps
  counting from *Start at*; with a column it shows the cell as written.
- The right-hand side is the **filled sheet**: the labels as they lay out on A4 or US
  Letter with the print margin and gap, a sheet at a time (*Previous* / *Next*). Only the
  sheet on show is drawn, so a long file previews as fast as a short one.
- Nothing changes until **Use these rows**. After that the panel shows the file and row
  count, *Print* prints one label per row, *Change…* reopens the dialog and *Remove data*
  goes back to plain sequential numbering. The design itself is never edited — the
  canvas keeps showing the layers' own text.

The rows are saved with the workspace (only the columns in use) and belong to the design
they were loaded for; other designs keep printing the numbered run.

## Saving projects, autosave & recovery

**File ▸ Save project…** (Ctrl/⌘ + S) writes everything open — every design with its
layers, pictures, fonts, smart objects, guides and paths, the print run with its
spreadsheet rows, which design is showing, and each design's pixel selection — to one
`.labelproj` file. **File ▸ Open project…** opens one in place of what is open (after
asking; what was open is kept as an autosave version, and Undo brings its designs back).
*Import…* also takes a project file and adds its designs to the ones open.

The file is JSON in an envelope: `format`, `formatVersion`, `savedAt`, `revision`, `name`,
`checksum`, `body`. The checksum covers the body, so a file cut short by a crash or a full
disk is refused rather than half-opened, and a file edited by hand opens with a warning.
A file from a newer format version is refused with a message. Everything read goes
through the same checks as any import. The undo history and the workspace layout are not
part of a project.

**Autosave** is on by default. About a second after each change the project is saved by
itself — in the browser to this site's IndexedDB storage, in the Tauri desktop build to
files in `<app data>/autosave/`. A picture, mask or font is stored once and shared by
every version that holds it, so a save after a small edit writes a few kilobytes however
large the project is. When the page is closed or reloaded, a change still waiting is
written at once.

**Recovery.** When the editor starts it compares the newest autosave with what it opened
with (the small copy in `localStorage`, which stops at a few megabytes). If the autosave
is ahead — the browser's copy was full, or is gone — the autosave is loaded. If the last
session never closed (a crash, a killed browser, a power cut) the editor says so. Work
begun before the autosave could be read is never replaced: the editor says a newer
autosave exists instead. A damaged version is passed over for the one before it.

**File ▸ Autosave & recovery…** (or the *Saved 14:32* read-out in the status bar) has:

- the two switches — *Autosave the project after every change* and *When the editor
  starts, bring back the newest autosave* — both on by default. With autosave off, only the
  browser's small copy remains, and the editor warns before a reload would lose work that
  copy could not take;
- how often an earlier version is kept (every 1, 5, 10 or 30 minutes) and how many (5, 10
  or 20). Besides those, how each earlier session ended is kept, and so is what was open
  before a project was opened or a version gone back to;
- where the autosaves are and how much space they use;
- the versions: *Go back to this*, *Save as file…*, *Delete*, and *Delete all autosaves*.

Desktop build: the file backend uses Tauri 2's fs plugin (`@tauri-apps/plugin-fs`,
already a dependency here). The Tauri app has to register the plugin
(`tauri_plugin_fs::init()`) and allow it the app data folder in its capabilities
(`fs:default` plus read, write, rename, remove, mkdir, readDir and exists on `$APPDATA/**`).
Each file is written under a temporary name and renamed into place.

## Export image or PDF

**File ▸ Export image or PDF…** (Ctrl/⌘ + Shift + E) writes pictures of the design.
(*Export this design…* and *Export all designs…* save the editable design as JSON.)

- **What**: the *flattened composite* (the whole label, as the canvas shows it); the
  *selection* (the selected area cut out along the selection's edge, or, with no area
  selected, the selected layers on their own, trimmed to what they draw); or the *print
  sheet* (the whole run, numbered or from a CSV, laid out on A4 or US Letter exactly as
  it prints).
- **Format**: PNG, JPEG, WebP (where the browser can write it) or PDF. JPEG, WebP and PDF
  have a *Quality* slider; PNG and WebP can *Keep transparency* (rounded corners, a
  transparent background, the area outside a selection). JPEG and PDF are drawn on white.
- **Resolution / Scale**: one setting, two ways of typing it. 100 % is the label at
  screen size (96 DPI); 300 DPI is 312.5 %. The design is laid out again at the size asked
  for, not enlarged from the screen, and PNG and JPEG files carry the resolution so they
  open at their physical size. A print sheet page is the paper at that resolution (A4 at
  300 DPI is 2480 × 3508 px). Pictures larger than the browser can draw (64 megapixels)
  are refused, with the highest resolution that fits.
- A sheet of several pages is one PDF, or one zip of page images.
- **Estimated size** is measured: the export is drawn at up to 1024 px and encoded with
  the chosen settings, and that picture is the preview. Exports that small are exact;
  larger ones are extrapolated (multi-page sheets have come out 10–15 % above the
  estimate).

Pixel layers and filtered smart objects are stored at 300 DPI, so they gain no detail
above that; text, shapes and borders stay sharp at any resolution.

## Layers panel

Each row shows what the layer is and what is on it, without opening anything:

- **Thumbnail** — the layer's own content (pixels, text, shape, smart object contents),
  drawn by the same code as the label. A smart object carries the corner badge; a plain
  adjustment layer, which draws nothing of its own, keeps its icon.
- **Mask thumbnail** next to it when the layer has a mask (ringed while the brush paints on
  it, crossed out when disabled), and badges on the name line for a vector mask, layer
  styles (with a count), smart filters or effects (count; click to fold the list), a
  generated image and a crop.
- **Blend mode and opacity** on the row itself; **double-click the name** to rename in
  place, double-click the thumbnail for blending options (or a smart object's contents).
- **Colour labels** — right-click ▸ *Colour* tints the row's eye column and thumbnail
  frame (red, orange, yellow, green, blue, violet, gray), for layers and groups.

**Drag to reorder.** A line shows where the rows will land, stepped in to the depth they
arrive at. Drop on the upper or lower half of a layer to go above or below it; on a group
to go inside it (a closed group springs open if you hover on it). To take a layer **out of
a group**, drop it above or below the group, or under the group's last row with the
pointer moved left over the indent — each indent to the left is one level out. Dropping
in the space under the last row sends the layers to the bottom of the stack. Dragging a
selected row carries the whole selection.

The gear button opens **Layers panel options**: thumbnail size (none, small, medium,
large), whether a thumbnail shows just the layer or the layer on the whole label, what is
behind its transparent parts (checkerboard, white, black or a colour of your own), and
whether blend mode and opacity show on every row. They are kept with the workspace.

## Panels: docked, floating or icons

Every panel (Layers, Properties, Paths, Fonts, Brush settings, Print run, Generative AI)
can live in three places, and a drag of its **title bar** moves it between them:

- **Docked** in the column at either side of the canvas. Drop a panel on a dock to join
  it — a line shows which panel it lands above — or within a few pixels of a bare edge
  of the editor to start a dock there.
- **Floating** anywhere over the editor. Its edges snap to the editor's edges and to
  other floating panels; drag the bottom-right corner to resize (double-click it to fit
  the contents). Clicking the title folds it to its title bar.
- **As an icon** in a narrow strip between the dock and the canvas. Click the icon to fly
  the panel out over the canvas and again to put it away; drag the icon out to float or
  dock it. The « button at the top of a dock collapses the whole column to icons, and the
  button at the top of the strip opens it out again.

Esc cancels a drag. The same moves are in each panel's ⋯ menu (*Float*, *Dock on the
left/right*, *Collapse to icon*, *Move up/down*, *Close panel*). Closed panels come back
from the **Window** menu, and *Window ▸ Reset workspace* puts them all back where they
started. The layout is remembered between sessions.

## Small screens & distraction-free

- **Options bar.** When a tool's options don't fit one row they **wrap** onto more rows
  (the default), so Free Transform's *Apply*, the warp styles and every other control stay
  on screen. Or have them **scroll** in one row instead: the mouse wheel scrolls it
  sideways, and ‹ › buttons appear at whichever end has more. Right-click the bar's
  background, or *Window ▸ Layout ▸ Tool options that don't fit*.
- **Tool strip.** Dock it on the **left or right** edge: right-click its background, or
  *Window ▸ Layout ▸ Tools*. In a short window it scrolls (wheel), so the colour swatches at
  its foot are always reachable.
- **Narrow windows.** When the docks would leave the canvas under 480 px, they **fold to
  their icon strips** — the wider dock first, then the other — and panels open from the
  icons as flyouts. Widen the window and the docks are back as they were; your saved layout
  is never changed. Turn this off with *Window ▸ Layout ▸ Fold docks in narrow windows*.
- **Distraction-free mode (F).** Tucks away the menu bar, tool strip, options bar, tabs,
  status bar and every panel, docked or floating, so only the canvas is left. **F** again
  (or *Exit*, at the top edge of the window) brings everything back exactly where it was.
  It is also in *View* and *Window ▸ Layout*. A reload always opens with the menus showing.

The same layout settings are in *Appearance & workspace*.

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

## Smart objects & smart filters

A smart object keeps the original layers untouched inside it, so everything done to
it can be changed or undone later — exactly as in Photoshop.

- **Layer ▸ Smart Objects ▸ Convert to Smart Object** (also on the layer's right-click
  menu) puts the selected layers or groups — any kind, any number — inside one smart
  object layer, where the topmost of them was. **Filter ▸ Convert for Smart Filters**
  does the same for one layer.
- **Transforms are non-destructive.** Scale, rotate, skew, distort or warp a smart object
  as often as you like: its contents are redrawn from the originals each time, never
  resampled. **Reset Transform** brings back the original size, upright and unmirrored.
- **Edit Contents** (or double-click the layer's icon) opens the original layers in a
  tab of their own. Every change there updates the smart object at once, and undoes
  with it; close the tab when you are done.
- **Getting the original back:** **Convert to Layers** takes the layers back out, in a
  group, with the smart object's position, scale, rotation and flips applied (it asks
  first if smart filters, a layer style or a mask would be lost). **Rasterize** turns
  the smart object into a pixel layer, with its smart filters baked in.
- **Linked instances:** duplicating a smart object (Ctrl+D) makes an instance that shares
  its contents — edit one and they all change. **New Smart Object via Copy** makes an
  independent copy. **Replace Contents…** swaps in an image (instances keep their
  transform and filters); **Export Contents…** saves the contents as a design file.

### Smart filters

A filter run on a smart object becomes a *smart filter*. It is listed under the layer
in the Layers panel and never touches the contents:

- each filter has its own eye; the **Smart Filters** row's eye switches them all off;
- double-click a filter to change its settings; the sliders button sets its **blending
  options** (mode and opacity);
- drag filters to reorder them (they apply bottom to top); right-click for Edit, Disable,
  Delete, Clear Smart Filters and the filter mask;
- the **filter mask** decides where the filters show. Running a filter with a pixel
  selection active makes the mask from the selection (or add one from the right-click
  menu). Shift-click its thumbnail to turn it off, Ctrl-click to load it as a selection.

On a pixel layer or an image, a filter changes the pixels (inside the selection only,
if there is one); undo brings them back. On type, shapes and fill layers the editor asks
first — **Convert to Smart Object** (filter stays editable) or **Rasterize**.

### Filter ▸ Blur

All eleven of Photoshop's blur filters, with their settings. Each works as a smart filter
(editable, maskable, with blending options) and on pixel layers and images.

| Filter | Settings |
| --- | --- |
| **Average** | none — fills the layer (or the selection) with its average colour |
| **Blur** / **Blur More** | none — a light softening, and one about three times as strong |
| **Box Blur…** | Radius 1–2000 px |
| **Gaussian Blur…** | Radius 0.1–1000 px |
| **Lens Blur…** | Iris: Shape (triangle–octagon), Radius 0–100, Blade Curvature, Rotation. Specular Highlights: Brightness, Threshold. Depth Map: Source (None / Transparency), Blur Focal Distance, Invert. Noise: Amount, Uniform / Gaussian, Monochromatic |
| **Motion Blur…** | Angle −360…360° (dial), Distance 1–2000 px |
| **Radial Blur…** | Amount 1–100, Method Spin / Zoom, Quality Draft / Good / Best, Blur Center (click the preview) |
| **Shape Blur…** | Radius 5–1000 px, twelve kernel shapes |
| **Smart Blur…** | Radius 0.1–100, Threshold 0.1–100, Quality Low / Medium / High, Mode Normal / Edge Only / Overlay Edge |
| **Surface Blur…** | Radius 1–100 px, Threshold 2–255 levels |

How they behave:

- **Transparency is respected.** Blurs work on premultiplied colour, so a shape's edge
  softens without a dark fringe.
- **Blurs spread past the layer's box**, as in Photoshop. A blurred smart object is drawn
  with the margin its filters need; a pixel layer grows by it (unless it has a mask, distort
  or warp, or a selection is active — then the blur stays inside). Images keep their frame:
  at its edge the outermost pixels repeat, like at the edge of a Photoshop canvas.
- **The dialog previews the whole layer**, shrunk to fit, with radii to scale — a blur
  depends on what is a radius away, and on the layer's centre and average.
- **Speed does not depend on the radius.** Gaussian is the true bell curve (within 1 %): its
  own kernel at full size up to 6 px, and on a reduced copy beyond. Box uses running sums,
  Motion a running sum along sheared rows, Shape and Lens kernel rows from prefix sums,
  Surface and Smart a sliding histogram. Radial's Draft and Good work in polar coordinates;
  **Best** samples every pixel's own arc and is the slowest filter here on large layers.
- Lens Blur has no layer-mask depth source yet (Transparency and None only) — unlike
  Photoshop, though, it works as a smart filter.

### Filter ▸ Blur Gallery

Field Blur, Iris Blur, Tilt-Shift, Path Blur and Spin Blur, placed with pins on the layer in a
full-window workspace, as in Photoshop. Any mix of them is **one filter** — a single "Blur
Gallery" smart filter on a smart object (re-open it to edit every pin), or a one-off change of a
pixel layer's pixels. Type and shapes are offered conversion first, as with every filter.

| Blur | On the canvas | Settings |
| --- | --- | --- |
| Field Blur | Click to add pins; drag the ring round a pin to set its blur | Blur per pin (0 px keeps that spot sharp); the blur blends between pins |
| Iris Blur | Ellipse handles size and turn it, the square knob rounds it, the inner dots set the feather | Blur, Focus, Feather, Roundness, Width, Height, Rotation |
| Tilt-Shift | Inner handles set the sharp band, outer ones the fade, the square ones turn it | Blur, Distortion, Symmetric Distortion, Angle, Focus band, Feather |
| Path Blur | Click to place points (Enter or double-click finishes); click a selected path to add a point; red arrows set each end's speed | Basic / Rear Sync Flash, Speed, Taper, Centered Blur, Start and End Point Speed |
| Spin Blur | Ellipse handles squash and turn it to match a wheel's perspective; the ring sets the angle | Blur Angle, Feather, Width, Height, Rotation |

- **Effects** (Field, Iris, Tilt-Shift): Light Bokeh, Bokeh Color and Light Range. **Motion
  Effects** (Path, Spin): Strobe Strength, Flashes and Flash Duration. **Noise**: Uniform,
  Gaussian or Grain; Amount, Size, Roughness, Color and Highlights — added only where the picture
  was blurred, so blurred areas keep the grain of the sharp ones.
- Several irises or tilt-shift bands keep **each** subject sharp; Field Blur adds on top.
- Pins are tied to the layer, so they follow it through any transform; blurs are in document
  pixels like every other blur, and spread past the layer's edge.
- Keys: Delete removes the selected pin or point, P toggles the preview, H hides the pins,
  Ctrl/⌘+Z steps back, Enter applies, Esc cancels. High Quality uses more blur levels and motion
  samples.
- The preview renders in the filter worker — a small draft while dragging, full size when the
  pointer is let go. Field, Iris and Tilt-Shift blur at a ladder of radii (true disc bokeh, on a
  reduced copy for large radii), so cost does not grow with the number of pins; Path and Spin
  trace each pixel's motion in two passes (a coarse weighted one, then a short even one), about
  √length samples per pixel. Not yet: Photoshop's Save Mask to Channels and Selection Bleed.

### Filter ▸ Camera Raw Filter

**Filter ▸ Camera Raw Filter…** (Shift+Ctrl+A) opens Photoshop's photo editor as a full-window
workspace. Like every filter, it is a re-editable smart filter on a smart object, or a one-off
change to a pixel layer's pixels (type and shapes are offered conversion first). It opens on a
clean slate each time; presets bring a look back.

| Tool | What it does |
| --- | --- |
| **Edit** | Profile (7 basic and 15 creative profiles with Amount; Color / Black & White) · Basic (White Balance As Shot / Auto / Custom and its eyedropper, Temperature, Tint, Exposure, Contrast, Highlights, Shadows, Whites, Blacks, **Auto**, Texture, Clarity, Dehaze, Vibrance, Saturation) · Curve (parametric with movable splits; point curves for RGB, Red, Green, Blue; Refine Saturation; Targeted Adjustment) · Color Mixer (HSL or Color view; B&W Mix in Black & White) · Point Color · Color Grading (Shadows, Midtones, Highlights and Global wheels, Blending, Balance) · Detail (Sharpening with Masking; Luminance and Color noise reduction) · Optics (Remove Chromatic Aberration, Distortion, Vignette, Defringe with its fringe selector) · Geometry (Upright Auto / Level / Vertical / Full / Guided, manual Vertical, Horizontal, Rotate, Aspect, Scale, Offset, Constrain Crop) · Effects (Grain; post-crop Vignetting in three styles) · Calibration |
| **Masking** | Subject, Sky, Background, People and Objects (from the local AI server), Brush, Linear and Radial Gradient, Color Range, Luminance Range; combine them with Add / Subtract / Intersect, invert, rename, duplicate, show the overlay; each mask has Amount, all of Camera Raw's local sliders and a Color tint |
| **Remove / Heal** | Remove (finds its own source), Heal and Clone, as spots or brushed strokes, with Size, Feather and Opacity; drag a spot's source to change it |
| **Red Eye** | Red Eye and Pet Eye (with Catchlight), Pupil Size, Darken |
| **Lens Blur** | Blur Amount, five bokeh shapes, Boost, Focal Range, click-to-focus, Subject focus, and a view of the depth |
| **Presets** | Built-in presets, previewed on hover, with an Amount; save, rename and delete your own (kept in this browser) |

- A histogram with clipping warnings (U shadows, O highlights) and the RGB under the pointer;
  Color Sampler (up to 9 readouts); zoom (Ctrl/⌘ + / − / 0, Z, Ctrl+wheel) and pan (H, Space);
  Before/After views (Y cycles, Q swaps, P preview); each panel's eye hides it while held, and its
  reset puts it back; Ctrl/⌘+Z / Shift+Ctrl/⌘+Z; Enter applies, Esc cancels.
- Masks, spots, eyes and guides are tied to the layer, so they follow any transform. They are
  placed on the corrected picture, after Geometry.
- The preview renders in the filter worker: a small draft while dragging, full size when the
  pointer is let go. About 0.4 s for a 1000 × 700 picture with a dozen panels on.

Where it differs from Photoshop:

- There is no raw decoding and no lens-profile database, so Use Profile Corrections is missing;
  Distortion, Vignette and Chromatic Aberration are corrected by hand (CA radially only).
- Profiles are original looks built on the editing controls, not camera calibration tables.
  Temperature and Tint are relative shifts (−100…100), as Photoshop shows for non-raw images,
  not Kelvin.
- Shadows, Highlights, Texture and Clarity use edge-aware smoothing rather than Adobe's
  methods, so extreme settings can show slight halos.
- Lens Blur works on an **estimated** depth map (position, sharpness and, if available, the AI
  subject), not Photoshop's AI depth, and blur can bleed across depth edges.
- AI masks need the AI server (see `ai-server/`); without it, they are greyed out.
- Range masks measure the picture before its colour and tone are changed. Brush Flow applies
  per stroke rather than building up dab by dab.
- Not built: Denoise / Enhance (AI), Generative Remove, Depth Range masks, Auto B&W Mix, and the
  profile browser's favourites. Some views (Visualize Spots, the sharpening edge mask, Point
  Color's range view) are drawn approximately.

### Filter ▸ Filter Gallery

**Filter ▸ Filter Gallery…** opens Photoshop's gallery of artistic and stylised effects as a
full-window workspace: the live preview on the left, the filters by folder in the middle, the
chosen filter's settings and the **effect layers** on the right. Stack as many effect layers as
you like (up to 16): they apply bottom to top, each to the result of those beneath it, and the
whole stack is **one filter** — a single "Filter Gallery" smart filter on a smart object
(double-click it to edit every layer), or a one-off change of a pixel layer's pixels. Type and
shapes are offered conversion first. Each of the six folders is also its own Filter submenu
(Filter ▸ Artistic ▸ Watercolor…, …), which opens the gallery on that filter.

| Folder | Filters |
| --- | --- |
| **Artistic** | Colored Pencil, Cutout, Dry Brush, Film Grain, Fresco, Neon Glow, Paint Daubs, Palette Knife, Plastic Wrap, Poster Edges, Rough Pastels, Smudge Stick, Sponge, Underpainting, Watercolor |
| **Brush Strokes** | Accented Edges, Angled Strokes, Crosshatch, Dark Strokes, Ink Outlines, Spatter, Sprayed Strokes, Sumi-e |
| **Distort** | Diffuse Glow, Glass, Ocean Ripple |
| **Sketch** | Bas Relief, Chalk & Charcoal, Charcoal, Chrome, Conté Crayon, Graphic Pen, Halftone Pattern, Note Paper, Photocopy, Plaster, Reticulation, Stamp, Torn Edges, Water Paper |
| **Stylize** | Glowing Edges |
| **Texture** | Craquelure, Grain, Mosaic Tiles, Patchwork, Stained Glass, Texturizer |

All 47 have Photoshop's controls, ranges and factory settings (Texturizer, Rough Pastels,
Underpainting and Conté Crayon share Brick / Burlap / Canvas / Sandstone with Scaling, Relief,
Light and Invert; Glass has Blocks / Canvas / Frosted / Tiny Lens). The settings panel changes
to suit the filter picked, and each filter comes back with the settings you last gave it.

- Click a filter to put it on the selected effect layer; **Shift-click** adds it as a new layer.
  **New effect layer** duplicates the selected one; the eye hides a layer; drag or use the arrows
  to reorder; Delete removes one.
- Beyond Photoshop: the **thumbnails show your own picture**; filters can be **searched** (by
  name, folder or what they do); each effect layer has its own **Opacity and Blend mode**;
  **Split view** (\\) compares before and after with a draggable divider; Ctrl/⌘+Z and
  Shift+Ctrl/⌘+Z undo and redo inside the gallery; **New pattern** lays grain, strokes and cells
  out afresh.
- The Sketch filters (and Neon Glow, Diffuse Glow, Stained Glass, Grain's Sprinkles and Stippled)
  draw with the **foreground and background colours**, taken from the toolbar when the gallery
  opens and kept with the filter, so a smart filter renders the same tomorrow. Swap, Black & white
  or Use document colours change them.
- Zoom (Fit, 25–400 %) is in document pixels. P toggles the preview, Enter applies, Esc cancels.
- Sizes (brushes, tiles, cracks, textures) are in document pixels, and every pattern is laid out on
  the layer itself, so the preview matches the result and a smart filter's texture doesn't move
  when filters beneath it spread the layer.
- The preview renders in the filter worker: a quick draft as soon as anything changes, then the
  full preview once it settles.

Where it differs from Photoshop: the filters are original implementations of the same looks, not
Adobe's code, so results differ in detail; Texturizer has no Load Texture, and Glass no custom
texture file.

### Filter ▸ Liquify

**Filter ▸ Liquify…** (Shift+Ctrl+X) opens Photoshop's Liquify as a full-window workspace: the
tools down the left, the picture in the middle, the Properties on the right. On a smart object it
is a **smart filter** — the warp is kept as a mesh, so double-clicking "Liquify" in the Layers
panel re-opens it with everything still editable; on a pixel layer or an image it changes the
pixels (inside the selection, if there is one).

| Tool | Key | What it does |
| --- | --- | --- |
| **Forward Warp** | W | Pushes pixels the way you drag. Shift-click draws a straight push from the last point |
| **Reconstruct** | R | Paints the distortion away, back towards the original |
| **Smooth** | E | Evens out a distortion |
| **Twirl Clockwise** | C | Turns pixels while you hold or drag; **Alt** turns counter-clockwise |
| **Pucker** / **Bloat** | S / B | Pull pixels towards the brush's centre / push them away; **Alt** swaps them |
| **Push Left** | O | Moves pixels to the left of the way you drag (up: left, down: right); **Alt** the other way |
| **Freeze Mask** / **Thaw Mask** | F / D | Paint (or erase) a mask over areas the other tools must leave alone; **Alt** swaps them |
| **Face** | A | Drag handles on a face to change its features |
| **Hand**, **Zoom** | H, Z | Move around (or hold Space); click to zoom in, Alt-click out |

The Properties, as in Photoshop:

- **Brush Tool Options** — Size (1–15000 px, in document pixels; `[` and `]` step it, Shift for
  bigger steps), Density (how far the full effect reaches towards the brush's edge), Pressure,
  Rate (how fast a tool held still works), Stylus Pressure (a pen's pressure scales Pressure) and
  Pin Edges (the layer's edges stay put, so warping never pulls in transparency).
- **Face-Aware Liquify** — Select Face, then **Eyes** (Size, Height, Width, Tilt — each eye on its
  own or linked — and Distance), **Nose** (Height, Width), **Mouth** (Smile, Upper Lip, Lower Lip,
  Width, Height) and **Face Shape** (Forehead, Chin Height, Jawline, Face Width), each −100…100,
  with Reset and All. With the Face tool the same things are handles on the face itself.
- **Load Mesh Options** — Load Mesh…, Load Last Mesh, Save Mesh…. A mesh is stored in fractions of
  the layer, so it fits any layer it is loaded on.
- **Mask Options** — Replace, Add, Subtract, Intersect or Invert the freeze mask with the
  **Selection**, the layer's **Transparency** or its **Layer Mask**; None, Mask All, Invert All.
- **View Options** — Show Image, Show Face Overlay, Show Mesh (Small / Medium / Large, any colour),
  Show Mask (any colour), and Show Backdrop: the design's other layers (All Layers, or one of
  them) In Front, Behind or Blended, at any opacity.
- **Brush Reconstruct Options** — Reconstruct… (take back any share of the distortion; frozen areas
  stay) and Restore All.

Also: Preview (P), zoom 12.5–800 % in document pixels, undo and redo of every stroke, slider and
mask change (Ctrl/⌘+Z, Shift+Ctrl/⌘+Z), Enter applies, Esc cancels. The preview is drawn with the
same code that makes the result, a brush dab at a time.

Where it differs from Photoshop:

- **Finding faces.** Photoshop finds faces and their features itself. Here faces are found by the
  browser's own face detector where it has one (Chromium's, where enabled), or by the local AI
  server ("Detect faces" asks its text segmenter for faces and places the features where they sit
  on most faces). Without either, **Add face** puts an outline on the picture and **Place
  features** lets you drag it and its eye, nose and mouth dots into place — the sliders then work
  the same. Because the features may be placed rather than measured, check them before a strong
  adjustment.
- **The mesh** has up to 257 nodes along the layer's longer side: a brush narrower than about
  1/85 of that side works like one that wide.
- The warps are original implementations of the same tools, not Adobe's code, so a stroke differs
  in detail; mesh files are this editor's own (JSON), not Photoshop's `.msh`. Show Guides isn't
  there, and the backdrop isn't offered for a layer that is turned, flipped or warped on the canvas.

### Filter ▸ Vanishing Point

**Filter ▸ Vanishing Point…** (Alt+Ctrl+V) opens Photoshop's perspective editor: draw the planes
of a picture — a wall, a floor, the sides of a box — and clone, paint, move selections and paste
pictures **on those planes, in perspective**. From a plane's four corners the editor works out the
camera and the plane's true proportions, so a brush is round on the plane (and an ellipse on
screen), a clone keeps its size as the plane recedes, and planes torn off at an angle land where
they really are.

| Tool | Key | What it does |
| --- | --- | --- |
| **Edit Plane** | V | Select a plane; drag a corner to reshape it, an edge to stretch it, the inside to move it. **Ctrl-drag an edge** to tear off a plane at right angles; **Alt-drag** a torn-off plane's far edge (or set **Angle**) to swing it |
| **Create Plane** | C | Click the four corners of something flat and rectangular; Backspace takes the last corner back. Dragging an edge of an existing plane tears a new one off |
| **Marquee** | M | Drag a selection on a plane (Shift: square; double-click: the whole plane). **Alt-drag** it to copy its contents somewhere else; **Ctrl-drag** (or Move Mode: Source) to fill it from somewhere else. Feather, Opacity, Heal, Move Mode |
| **Stamp** | S | **Alt-click** a plane to set the source, then paint with it — on that plane or any other. Diameter, Hardness, Opacity, Heal, Aligned |
| **Brush** | B | Paint a colour. Diameter, Hardness, Opacity, Heal, Brush Color |
| **Transform** | T | Scale (from the opposite side; Shift keeps proportions), turn (outside a corner; Shift: 15° steps) and move a floating selection. Flip, Flop, W, H, Rotate |
| **Eyedropper** | I | Take the Brush's colour from the picture |
| **Measure** | R | Drag a measurement on a plane: its length and angle on the surface. Type a length you know and every measurement is scaled to it |
| **Hand**, **Zoom** | H, Z | Move around (or hold Space); click to zoom in, Alt-click out |

- **Blue** planes are good; **yellow** ones have corners that no rectangle seen in perspective
  makes (move a corner); **red** ones cross over and can't be worked on.
- Planes that hang together share **one surface**, unfolded flat like a cardboard box: a stroke, a
  selection or a moved copy runs **around the corner** onto the next plane.
- **Heal**: Off copies as is; Luminance takes on the brightness of where it lands; On takes on its
  colour and shading too — the texture you clone keeps its detail.
- **Paste** (Ctrl/⌘+V, or Menu ▸ Paste picture…) puts a picture on the layer as a floating
  selection; drag it onto a plane and it takes on the plane's perspective. Ctrl/⌘+C copies a
  marquee, Ctrl/⌘+V pastes it floating, Ctrl/⌘+D deselects, Backspace deletes what floats.
- **Menu**: Show Edges, Show Measurements, **Render Grids** and **Render Measurements** (draw them
  into the result), **Export DXF…** and **Export 3DS…** (the planes as they stand in space, with
  texture coordinates), Clear all edits.
- A stroke painted inside a marquee stays inside it. `[` and `]` size the brush; every change
  undoes and redoes (Ctrl/⌘+Z, Shift+Ctrl/⌘+Z); P toggles the preview.

Beyond Photoshop: here Vanishing Point is a **smart filter**. Every edit is kept as what was done
on the planes' surface — not as pixels — and replayed to draw the result, so a filter can be
re-opened later with its planes, strokes, copies and pasted pictures all still there: move a
plane and its edits move with it, undo one from last week, or replace the smart object's contents
and have the same edits land on the new picture. As in Photoshop, a layer's planes are still
there the next time you open Vanishing Point on it: they are taken from a Vanishing Point smart
filter already on the layer, or — until the editor is closed — from the last one applied to it.

Where it differs from Photoshop:

- Brush sizes, feathers and measurements are in the plane's own pixels (about the picture's,
  where the plane was first drawn), not Photoshop's.
- A copy or a pasted picture is clipped to the planes of the surface it sits on; the Stamp and
  Brush work on planes only, not on the bare picture.
- Not built: Export for After Effects (.vpe), Link Measurements to Grid, exported textures (DXF
  and 3DS hold the geometry and texture coordinates only), and importing 3D layers.
- The cloning, healing and perspective are original implementations, not Adobe's code, so results
  differ in detail. Heal carries the surroundings' light and colour smoothly across the edit; it
  is not Photoshop's healing algorithm.

### Edit ▸ Puppet Warp

**Edit ▸ Puppet Warp** (also on a layer's right-click menu, and under *Reshape* on a smart
object's panel) lays a mesh over everything drawn on the layer and lets you bend it with pins,
as in Photoshop. On a smart object it is a **smart filter** — double-click "Puppet Warp" in the
Layers panel and the pins are all still there to move again; on a pixel layer or an image it
changes the pixels, and the layer grows to hold whatever was pulled past its edge. Type, shapes
and fills ask to be converted or rasterized first.

- **Pins** — click the picture to drop a pin (keep the button down to drag it at once). Drag a
  pin and the picture bends between it and the other pins, which hold their parts still: pin a
  shoulder and a hip, then drag the hand. Shift-click selects several pins, which move together;
  the arrow keys nudge the selected pins (Shift: ten times as far).
- **Delete** — Alt-click a pin, press Delete for the selected ones, or **Remove All Pins**.
- **Rotate** — hold Alt near a selected pin and a ring appears: drag it to turn the mesh about
  the pin (Shift: 15° steps). *Rotate* in the options bar then reads **Fixed** with the angle,
  which can be typed too; **Auto** lets the mesh turn about the pin as it likes again.
- **Mode** — *Rigid* keeps every part its size (a jointed paper puppet), *Normal* gives a
  little, *Distort* lets parts grow as pins pull apart and shrink as they close in.
- **Density** — *Fewer Points*, *Normal*, *More Points*: how fine the mesh is. **Expansion**
  — how far the mesh reaches past the outline of what is drawn (px). Changing either re-meshes
  and keeps the pins and the warp.
- **Pin Depth** — *Forward* / *Backward*: where the mesh folds over itself, the part by the
  higher pin lies on top.
- **Show Mesh** (Ctrl/⌘+H); hold H to hide the pins for a look at the picture.
- Ctrl/⌘+A selects every pin, Ctrl/⌘+D none; Ctrl/⌘+Z and Shift+Ctrl/⌘+Z undo and redo; Space
  is the hand; Ctrl/⌘ + / − / 0 zoom; **Enter commits, Esc cancels**. *Show Backdrop* draws the
  design's other layers behind the one being warped.

How it works: the mesh is solved "as rigid as possible" — every vertex's neighbourhood may turn
(and, in Normal and Distort, scale) but not shear — with each pin gripping the mesh around it,
so the picture bends without pinching at the pins. The mesh as it stands is what is saved, so
the result is exactly what the workspace showed, at any resolution.

Where it differs from Photoshop: it opens as a full-window workspace (like Liquify) rather than
on the canvas; a smart filter spreads at most 512 px past its layer's box, and a cropped or
*Cover*-fitted image keeps its frame (what is pulled past it is cut off) — convert it to a smart
object or rasterize it first if you need the room.

### Edit ▸ Perspective Warp

**Edit ▸ Perspective Warp** changes the angle a picture seems to have been taken from, or
stands its lines upright, in Photoshop's two steps. Like Puppet Warp it is a smart filter on a
smart object — re-open it and the planes are where you left them, on the Warp step.

- **Layout** (L) — drag on the picture to draw a plane (or click for one of a handy size), then
  drag its four corners onto the corners of a face: a wall, a side of a box. Draw another for
  the next face and bring its edge near the first one's: both edges light up blue, and letting
  go **joins** them. Drag inside a plane to move it (joined planes move as one); Delete removes
  the selected plane.
- **Warp** (W) — drag the corners. Each face is carried by its own perspective, so its straight
  lines stay straight; joined faces stay joined, and the rest of the picture follows the
  nearest face.
- **Straighten** — Shift-click an edge to stand it upright or lay it level, whichever it is
  nearer: it turns yellow and stays straight as its corners are dragged (Shift-click again to
  free it). The three buttons do it for every edge at once: *Automatically straighten near
  vertical lines*, *Automatically level near horizontal lines*, *Auto warp to horizontal and
  vertical*. **Remove Warp** puts every corner back where the layout had it.
- H shows or hides the grid; the arrow keys nudge the selected corner (Shift: ten times as far);
  Ctrl/⌘+Z and Shift+Ctrl/⌘+Z undo and redo; **Enter commits, Esc cancels**. Going back to
  Layout keeps the warp: a corner moved there takes its warp along.

A corner stops where its plane would fold over: a plane must stay one a perspective can carry.

### Image ▸ Mode

**Image ▸ Mode** sets the design's colour mode — RGB Color, Grayscale, CMYK Color or Lab Color —
and 8 or 16 bits/channel; the tab shows it when it isn't RGB/8 (e.g. "Gray/8").

- **Grayscale** shows, prints and rasterises the design in grey. Nothing is thrown away: switching
  back to RGB brings the colour back. The Filter Gallery previews in grey and picks grey
  foreground and background colours.
- As in Photoshop, the **Filter Gallery needs 8-bit RGB or Grayscale**. In CMYK, Lab or 16-bit its
  menu items say "(needs RGB/8)" and offer to convert the design to RGB; changing a design to such
  a mode switches its Filter Gallery smart filters off (after asking), in smart object contents
  too, and they can't be switched back on until the mode allows them. Edit Contents opens in the
  document's mode.
- CMYK, Lab and 16-bit record the mode the design is meant for and restrict filters as Photoshop
  does. There is no colour-managed conversion or soft-proofing: colours on screen stay as they are.

### Filter ▸ Noise

All of Photoshop's noise filters, with their settings. Radii are in document pixels
(1/300 inch), so a filter covers the same distance on paper at any layer size.

| Filter | Settings |
| --- | --- |
| **Add Noise…** | Amount 0.1–400 %, Distribution Uniform / Gaussian, Monochromatic |
| **Despeckle** | none — blurs everything except edges |
| **Dust & Scratches…** | Radius 1–500 px, Threshold 0–255 levels |
| **Median…** | Radius 1–500 px |
| **Reduce Noise…** | Basic: Strength 0–10, Preserve Details, Reduce Color Noise, Sharpen Details, Remove JPEG Artifact. Advanced ▸ Per Channel: Strength and Preserve Details for Red, Green and Blue |

### Filter ▸ Distort

Photoshop's Distort filters, with their settings: they warp, bend and reshape the picture
geometrically, along curves, waves or a displacement map. They share the **Distort** submenu
with the Filter Gallery's three (Diffuse Glow, Glass, Ocean Ripple) and are a group of their own
under **Add a smart filter**.

| Filter | Settings |
| --- | --- |
| **Displace…** | Horizontal Scale and Vertical Scale −999 to 999 %, Map (Clouds, Streaks, Blocks, or **Choose picture…** for one of your own), Displacement Map: Stretch To Fit / Tile, Undefined Areas: Wrap Around / Repeat Edge Pixels |
| **Pinch…** | Amount −100 to 100 %: squeezes towards the centre, or pushes out from it |
| **Polar Coordinates…** | Rectangular to Polar / Polar to Rectangular |
| **Ripple…** | Amount −999 to 999 %, Size: Small / Medium / Large |
| **Shear…** | A curve from the top of the layer to the bottom (click to add points, drag to bend, drag off the side or press Delete to remove), Undefined Areas: Wrap Around / Repeat Edge Pixels |
| **Spherize…** | Amount −100 to 100 %, Mode: Normal / Horizontal only / Vertical only |
| **Twirl…** | Angle −999 to 999° |
| **Wave…** | Number of Generators 1–999, Wavelength and Amplitude Min / Max 1–999 px, Scale Horiz. / Vert. 0–100 %, Type: Sine / Triangle / Square, **Randomize**, Undefined Areas: Wrap Around / Repeat Edge Pixels |
| **ZigZag…** | Amount −100 to 100, Ridges 0–20, Style: Around Center / Out From Center / Pond Ripples |

The picture is bent inside the layer's own box, about its centre; the box stands in for
Photoshop's canvas. Pinch, Spherize, Twirl and ZigZag work in the ellipse that fills it. In a
displacement map, red moves the layer across and green down: middle grey (128) leaves it,
lighter pulls it up and to the left, darker down and to the right — 128 px at 100 %. A picture
of your own is kept with the filter at up to 128 px a side; Tile repeats it at its original size.
Wave keeps its generators fixed per filter, as Add Noise keeps its grain, until **Randomize**.

### Filter ▸ Other

Photoshop's Other filters, with their settings, and Convert to Alpha. They are the last submenu
of the Filter menu and a group of their own under **Add a smart filter**.

| Filter | Settings |
| --- | --- |
| **Convert to Alpha…** | Colour to remove (white by default), Transparency Threshold and Opacity Threshold 0–100 %. Each pixel becomes as transparent as it can and still look the same over that colour, so soft edges survive |
| **Custom…** | A 5 × 5 grid of weights (−999 to 999; the middle box is the pixel itself), Scale 1–9999, Offset −9999 to 9999. Each pixel becomes the weighted sum of its neighbours ÷ Scale + Offset |
| **High Pass…** | Radius 0.1–1000 px. Keeps edges and detail, turns the rest middle grey — blend with Overlay or Soft Light to sharpen |
| **HSB/HSL…** | Input Mode and Row Order: RGB / HSB / HSL. Rewrites red, green and blue as hue, saturation and brightness (or lightness), each 0–255, or back |
| **Maximum…** | Radius 0.2–500 px, Preserve Squareness / Roundness. Spreads light areas (and what is drawn on a transparent layer) |
| **Minimum…** | Radius 0.2–500 px, Preserve Squareness / Roundness. Spreads dark areas (and chokes what is drawn) |
| **Offset…** | Horizontal (px right) and Vertical (px down), ±30000. Undefined Areas: Set to Transparent / Repeat Edge Pixels / Wrap Around |

Offset moves the picture inside the layer's own box, which stands in for Photoshop's canvas:
Wrap Around on a layer the size of a tile brings its seams to the middle. Roundness is the exact
disc up to a radius of about 40 pixels of the layer and a 24-step approximation of it beyond.

Each dialog has a preview square (a patch at 100 %; the whole layer for blurs, distortions and Offset), a **Preview** checkbox for the canvas, and
**Reset** to Photoshop's defaults; it reopens with the settings you used last.
**Filter ▸ Last Filter** (Ctrl+Alt+F) runs the last filter again with the same settings.
Add Noise keeps its grain fixed per filter, so a smart filter looks the same on every
redraw and print.

Filters run in a Web Worker at print resolution. Filtered smart objects are drawn from
the label's own HTML (fonts, layer styles and all) through an SVG `foreignObject`;
where a browser refuses that, the canvas compositor the selection tools use stands in.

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
src/lib/smartObjects.ts  smart objects: convert, linked sources, Convert to Layers, contents tabs (pure)
src/lib/smartRender.ts   filtered smart objects: rasterise contents, run filters, cache by identity
src/lib/filterOps.ts     filters on layers (smart or destructive), filter masks, Rasterize
src/lib/colorMode.ts     Image ▸ Mode: colour modes, what the Filter Gallery needs, converting
src/lib/filters/
  noise.ts             Add Noise, Despeckle, Dust & Scratches, Median, Reduce Noise (pure)
  blur.ts              Average, Blur, Blur More, Box, Gaussian, Lens, Motion, Radial, Shape, Smart, Surface (pure)
  blend.ts             blend modes and mask mixing on pixels
  galleryCatalog.ts    the Filter Gallery's folders and 47 filters, with their controls (pure)
  galleryEngine.ts     the 47 filters on pixels: Kuwahara painting, textures, cells, strokes (pure)
  filterGallery.ts     Filter Gallery settings and its stack of effect layers (pure)
  index.ts             the filter catalogue: names, defaults, limits, how far each reaches
  stack.ts             runs one filter, or a stack of them, over pixels (pure)
  liquify.ts           Liquify's settings, tools and face sliders; packing the warp mesh for saving (pure)
  liquifyEngine.ts     the warp: brush dabs on the mesh, the freeze mask, face moves, drawing it (pure)
  vanishingPoint.ts    Vanishing Point's settings, tools and limits (pure)
  vpGeometry.ts        planes in space from four corners, torn-off planes, the unfolded surface (pure)
  vanishingPointRender.ts
                       replays the edits on the planes: clone, paint, copies, pasted pictures, heal (pure)
  vpExport.ts          the planes as DXF and 3DS
  meshWarp.ts          draws a picture through a triangle mesh: what both warps below end in (pure)
  puppetWarp.ts        Puppet Warp's settings and modes; packing its mesh for saving (pure)
  puppetWarpEngine.ts  the mesh over what is drawn, and the as-rigid-as-possible solver that bends it (pure)
  perspectiveWarp.ts   Perspective Warp's planes: the map they make, joining, straightening (pure)
  perspectiveWarpRender.ts
                       the planes' map as a fine grid, drawn (pure)
  cameraRawRender.ts, filterGalleryRender.ts
                       the doors to the two big engines, kept out of the startup code
  runner.ts            runs a stack in a Web Worker (filterWorker.ts), or inline
src/lib/lazyComponent.tsx  components whose code loads on demand (components/lazy.ts lists them)
src/lib/layerOps.ts  selection × layer operations (mask from selection, Ctrl+J, …)
src/lib/layers.ts    the layer tree over a flat array: groups, moves, and where a drag in the panel lands (pure)
src/lib/workspace.ts panel layout (docked / floating / icon), where a dragged panel drops, snapping; Layers panel options
src/components/LayerList.tsx, LayerThumb.tsx   the Layers panel's rows and their live thumbnails
src/components/Dock.tsx, usePanelLayout.tsx    dock columns, icon strips, floating panels and dragging between them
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
src/lib/project/
  format.ts            the project file: envelope, checksum, versions; big strings in or beside it (pure)
src/lib/autosave/
  disks.ts             where autosaves go: IndexedDB, files through Tauri's fs plugin, memory (tests)
  store.ts             versions on a disk: shared pictures, which are kept, crash-safe write order
  session.ts           whether the session before this one closed properly
  useAutosave.ts       saving after changes, recovery at start-up, the versions list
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

### Performance

- **Startup** loads only what opening a design needs. The filter engines run in the
  worker, and the big dialogs (Camera Raw, Blur Gallery, Filter Gallery, Liquify, Vanishing
  Point, Puppet Warp, Perspective Warp, Layer Style, Memory, Models, New project, adjustment editors) are separate files,
  fetched in the background once the editor is idle or the first time one opens. Add a dialog to
  `src/components/lazy.ts` to give it the same treatment; `src/test/startupCode.test.ts`
  fails if startup code imports an engine or one of these dialogs directly.
- **The print sheet** is always in the page (so any way of printing works) but never
  holds an edit up: it updates at low priority, waits for a drag to finish, and is
  brought up to date by the browser's `beforeprint` event.
- **Labels** redraw only the layers that changed (`sameView` in `Label.tsx`). Keep
  edits immutable — a changed layer must be a new object, an unchanged one the same.

## Development

```bash
npm run ci                       # typecheck, lint, unit + integration tests, build
cd ai-server && pytest -q        # server tests (no GPU or PyTorch needed)
```
