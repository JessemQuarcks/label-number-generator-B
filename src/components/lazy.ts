/**
 * The dialogs that load on demand (see `lazyComponent`): none is needed to
 * start the editor, and together they are most of its code.
 */
import { lazyComponent } from "../lib/lazyComponent";

export const BlurGallery = lazyComponent(() => import("./BlurGallery").then((m) => m.BlurGallery));
export const CameraRaw = lazyComponent(() => import("./CameraRaw").then((m) => m.CameraRaw));
export const FilterGallery = lazyComponent(() => import("./FilterGallery").then((m) => m.FilterGallery));
export const Liquify = lazyComponent(() => import("./Liquify").then((m) => m.Liquify));
export const VanishingPoint = lazyComponent(() => import("./VanishingPoint").then((m) => m.VanishingPoint));
export const PuppetWarp = lazyComponent(() => import("./PuppetWarp").then((m) => m.PuppetWarp));
export const PerspectiveWarp = lazyComponent(() => import("./PerspectiveWarp").then((m) => m.PerspectiveWarp));
export const FilterDialog = lazyComponent(() => import("./FilterDialogs").then((m) => m.FilterDialog));
export const SmartFilterBlendingDialog = lazyComponent(() => import("./FilterDialogs").then((m) => m.SmartFilterBlendingDialog));
export const ConvertForFilterDialog = lazyComponent(() => import("./FilterDialogs").then((m) => m.ConvertForFilterDialog));
export const LayerStyleDialog = lazyComponent(() => import("./LayerStyleDialog").then((m) => m.default));
export const MemoryDialog = lazyComponent(() => import("./MemoryDialog").then((m) => m.default));
export const ModelManagerDialog = lazyComponent(() => import("./ModelManagerDialog").then((m) => m.default));
export const NewProjectDialog = lazyComponent(() => import("./NewProjectDialog").then((m) => m.default));
export const HomeSettingsDialog = lazyComponent(() => import("./HomeSettingsDialog").then((m) => m.default));
export const AdjustmentEditor = lazyComponent(() => import("./AdjustmentEditor").then((m) => m.default));
export const DataMergeDialog = lazyComponent(() => import("./DataMergeDialog").then((m) => m.default));
export const ExportDialog = lazyComponent(() => import("./ExportDialog").then((m) => m.default));
export const PresetLibraryDialog = lazyComponent(() => import("./PresetLibraryDialog").then((m) => m.default));
export const FindReplaceDialog = lazyComponent(() => import("./FindReplaceDialog").then((m) => m.default));
export const AutosaveDialog = lazyComponent(() => import("./AutosaveDialog").then((m) => m.default));
