import type { LayersPanelPrefs, ThumbBackground, ThumbSize } from "../lib/workspace";
import { DEFAULT_LAYERS_PANEL, THUMB_PX } from "../lib/workspace";
import { thumbBackdrop } from "../lib/layerPanel";
import { Button, ColorInput, SegmentedControl, Toggle } from "./controls";
import { Modal } from "./Dialogs";

const SIZES: { label: string; value: ThumbSize }[] = [
  { label: "None", value: "none" },
  { label: "Small", value: "small" },
  { label: "Medium", value: "medium" },
  { label: "Large", value: "large" },
];

const BACKGROUNDS: { label: string; value: ThumbBackground; title: string }[] = [
  { label: "Checker", value: "checker", title: "A checkerboard shows through transparent parts" },
  { label: "White", value: "light", title: "White behind transparent parts" },
  { label: "Black", value: "dark", title: "Black behind transparent parts" },
  { label: "Colour", value: "custom", title: "A colour of your own behind transparent parts" },
];

/** Layers panel options, as Photoshop's Panel Options: thumbnail size, contents and backdrop. */
const LayersPanelOptions = ({
  options,
  onChange,
  onClose,
}: {
  options: LayersPanelPrefs;
  onChange: (patch: Partial<LayersPanelPrefs>) => void;
  onClose: () => void;
}) => {
  const backdrop = thumbBackdrop(options.thumbBackground, options.thumbColor);
  const size = THUMB_PX[options.thumbSize];
  return (
    <Modal title="Layers panel options" onClose={onClose} width="24rem">
      <div className="flex flex-col gap-4">
        <SegmentedControl label="Thumbnail size" value={options.thumbSize} options={SIZES} onChange={(thumbSize) => onChange({ thumbSize })} />
        <SegmentedControl
          label="Thumbnail shows"
          value={options.thumbContent}
          options={[
            { label: "Layer bounds", value: "layer", title: "Just the layer, as large as fits" },
            { label: "Entire label", value: "document", title: "The layer where it sits on the whole label" },
          ]}
          onChange={(thumbContent) => onChange({ thumbContent })}
        />
        <SegmentedControl
          label="Thumbnail background"
          value={options.thumbBackground}
          options={BACKGROUNDS}
          onChange={(thumbBackground) => onChange({ thumbBackground })}
        />
        {options.thumbBackground === "custom" && (
          <ColorInput
            label="Background colour"
            value={options.thumbColor}
            onChange={(thumbColor) => {
              if (/^#[0-9a-f]{6}$/i.test(thumbColor)) onChange({ thumbColor });
            }}
          />
        )}
        {size > 0 && (
          <div className="flex items-center gap-3 text-[11px] text-[var(--text-faint)]">
            <span
              aria-hidden="true"
              className={`shrink-0 rounded-[3px] border border-[var(--border-strong)] ${backdrop.className}`}
              style={{ width: size, height: size, ...backdrop.style }}
            />
            Thumbnails are this size, on this background.
          </div>
        )}
        <Toggle
          label="Blend mode and opacity on every row"
          checked={options.showBlending}
          onChange={(showBlending) => onChange({ showBlending })}
        />
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          To colour a layer or group, right-click its row and choose Colour.
        </p>
        <div className="flex justify-between">
          <Button onClick={() => onChange({ ...DEFAULT_LAYERS_PANEL })}>Reset</Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default LayersPanelOptions;
