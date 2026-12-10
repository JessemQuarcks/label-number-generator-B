import type { LabelDesign } from "../types";
import type { HomePrefs, HomeSort } from "../lib/home";
import { DEFAULT_HOME, hideProject, MAX_PREVIEWS_LIMIT, moveProject, orderedProjects, showProject, sizeLabel } from "../lib/home";
import { Modal, ShortcutsSection } from "./Dialogs";
import { Button, IconButton, NumberInput, SegmentedControl, Toggle } from "./controls";
import { Icon } from "./icons";

/**
 * Home settings: whether Home opens at start-up, how many previews it shows,
 * their order, and which projects are on it at all. Removing a project from
 * Home never deletes it.
 */
const HomeSettingsDialog = ({
  designs,
  prefs,
  onPrefs,
  onShortcuts,
  onClose,
}: {
  designs: LabelDesign[];
  prefs: HomePrefs;
  onPrefs: (next: HomePrefs) => void;
  onShortcuts: () => void;
  onClose: () => void;
}) => {
  const ordered = orderedProjects(designs, prefs);
  const hidden = designs.filter((d) => prefs.hidden.includes(d.id));

  return (
    <Modal title="Home settings" onClose={onClose} width="34rem">
      <div className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto p-4">
        <Toggle
          label="Open the Home screen at start-up"
          checked={prefs.showOnStartup}
          onChange={(showOnStartup) => onPrefs({ ...prefs, showOnStartup })}
        />
        <NumberInput
          label="Projects shown on Home"
          value={prefs.maxPreviews}
          min={1}
          allowMin
          max={MAX_PREVIEWS_LIMIT}
          step={1}
          integer
          hint={`1–${MAX_PREVIEWS_LIMIT}. The rest stay one click away in File ▸ Open design.`}
          onChange={(maxPreviews) => onPrefs({ ...prefs, maxPreviews })}
        />
        <SegmentedControl<HomeSort>
          label="Order"
          value={prefs.sort}
          options={[
            { label: "Last edited", value: "recent" },
            { label: "Name", value: "name" },
            { label: "My order", value: "custom", title: "Arrange them yourself — drag cards on Home, or use the arrows below" },
          ]}
          onChange={(sort) => onPrefs({ ...prefs, sort })}
        />

        <section aria-label="Projects on Home" className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[var(--text-dim)]">Projects on Home</span>
            <span className="text-[10.5px] text-[var(--text-faint)]">Arrows switch to “My order”</span>
          </div>
          <ol className="flex flex-col rounded-[var(--radius)] border border-[var(--border)]">
            {ordered.map((d, i) => {
              const over = i >= prefs.maxPreviews;
              return (
                <li
                  key={d.id}
                  className={`flex items-center gap-2 border-b border-[var(--border)] px-2.5 py-1.5 last:border-b-0 ${over ? "opacity-55" : ""}`}
                >
                  <span className="w-5 text-right text-[10.5px] tabular-nums text-[var(--text-faint)]">{i + 1}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[11.5px] text-[var(--text)]">{d.name}</span>
                    <span className="text-[10px] text-[var(--text-faint)]">
                      {sizeLabel(d)}
                      {over ? " · over the limit, not shown" : ""}
                    </span>
                  </span>
                  <IconButton title={`Move ${d.name} up`} disabled={i === 0} onClick={() => onPrefs(moveProject(designs, prefs, d.id, i - 1))}>
                    <Icon name="up" size={12} />
                  </IconButton>
                  <IconButton
                    title={`Move ${d.name} down`}
                    disabled={i === ordered.length - 1}
                    onClick={() => onPrefs(moveProject(designs, prefs, d.id, i + 1))}
                  >
                    <Icon name="down" size={12} />
                  </IconButton>
                  <IconButton title={`Remove ${d.name} from Home`} onClick={() => onPrefs(hideProject(prefs, d.id))}>
                    <Icon name="eyeOff" size={12} />
                  </IconButton>
                </li>
              );
            })}
            {ordered.length === 0 && <li className="px-2.5 py-2 text-[11px] text-[var(--text-faint)]">Every project is hidden.</li>}
          </ol>
        </section>

        {hidden.length > 0 && (
          <section aria-label="Removed from Home" className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-dim)]">Removed from Home</span>
            <ul className="flex flex-col rounded-[var(--radius)] border border-[var(--border)]">
              {hidden.map((d) => (
                <li key={d.id} className="flex items-center gap-2 border-b border-[var(--border)] px-2.5 py-1.5 last:border-b-0">
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-dim)]">{d.name}</span>
                  <Button variant="ghost" onClick={() => onPrefs(showProject(prefs, d.id))}>
                    <Icon name="eye" size={12} /> Show on Home
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <ShortcutsSection onOpen={onShortcuts} />

        <div className="flex items-center justify-between border-t border-[var(--border)] pt-3">
          <Button
            variant="ghost"
            onClick={() => onPrefs({ ...DEFAULT_HOME, showOnStartup: prefs.showOnStartup, order: [], hidden: [] })}
            title="Show every project again, most recently edited first, 12 at a time"
          >
            Reset Home layout
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default HomeSettingsDialog;
