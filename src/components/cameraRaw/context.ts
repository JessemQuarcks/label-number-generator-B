/**
 * What the Camera Raw panels get from the workspace.
 */
import type { Pixels } from "../../lib/filters/noise";
import type { CameraRawPanel } from "../../lib/filters/cameraRaw";
import type { CameraRawHistogram } from "../../lib/filters/cameraRawRender";
import type { Edit, Picker, S } from "./util";

export interface PanelCtx {
  s: S;
  edit: Edit;
  picker: Picker | null;
  /** Turn a picture tool on (or off, with null). Picking the same one again turns it off. */
  togglePicker: (p: Picker) => void;
  hist: CameraRawHistogram | null;
  /** The picture the filter works on (filters beneath applied), at draft size, for quick analysis. Null while loading. */
  analysis: () => Pixels | null;
  /** The eye on a panel: see the picture without it while held. */
  hold: (panel: CameraRawPanel | null) => void;
  /** A slider drag started or ended (Sharpening ▸ Masking shows its mask with Alt held). */
  setActiveSlider: (name: string | null) => void;
  /** Point Color: the swatch being edited, and Visualize range. */
  pointSel: string | null;
  setPointSel: (id: string | null) => void;
  visualizeRange: boolean;
  setVisualizeRange: (on: boolean) => void;
  /** Geometry ▸ grid over the picture. */
  showGrid: boolean;
  setShowGrid: (on: boolean) => void;
  /** Say something in the status line. */
  notify: (text: string) => void;
}
