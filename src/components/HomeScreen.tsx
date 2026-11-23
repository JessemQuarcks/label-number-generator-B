import { useState } from "react";
import type { LabelDesign } from "../types";
import type { HomePrefs, HomeSort, SavedPreset } from "../lib/home";
import { COMMON_PRESETS, editedAgo, hideProject, homeProjects, moveProject, orderedProjects, sizeLabel } from "../lib/home";
import { PX_PER_MM } from "../lib/units";
import type { MenuEntry } from "./Menu";
import type { PresetChoice } from "./NewProjectDialog";
import Label from "./Label";
import { Button, InlineSelect } from "./controls";
import { Icon } from "./icons";

interface HomeScreenProps {
  designs: LabelDesign[];
  activeDesign: LabelDesign;
  previewNumber: number;
  prefs: HomePrefs;
  onPrefs: (next: HomePrefs) => void;
  saved: SavedPreset[];
  onOpen: (id: string) => void;
  onNewProject: (choice?: PresetChoice) => void;
  onImport: () => void;
  onDelete: (id: string) => void;
  onSettings: () => void;
  onContinue: () => void;
  /** Open a menu of actions at a screen point. */
  onMenu: (x: number, y: number, items: MenuEntry[], label: string) => void;
}

const THUMB_W = 216;
const THUMB_H = 150;

/** A live, scaled-down render of a design — the same Label that prints. */
const Thumbnail = ({ design, number }: { design: LabelDesign; number: number }) => {
  const scale = Math.min((THUMB_W - 24) / (design.width * PX_PER_MM), (THUMB_H - 24) / (design.height * PX_PER_MM));
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none flex items-center justify-center overflow-hidden bg-[var(--surface-2)]"
      style={{ height: THUMB_H }}
    >
      <div className="shadow-[0_4px_14px_rgba(0,0,0,0.25)]">
        <Label design={design} number={number} scale={scale} />
      </div>
    </div>
  );
};

const SORTS: { label: string; value: HomeSort }[] = [
  { label: "Last edited", value: "recent" },
  { label: "Name", value: "name" },
  { label: "My order", value: "custom" },
];

/**
 * The landing page: start a new project (common sizes and saved presets one
 * click away) or reopen a recent one. Previews can be reordered by dragging
 * or from each card's menu, and removed from Home without deleting anything.
 */
const HomeScreen = ({
  designs,
  activeDesign,
  previewNumber,
  prefs,
  onPrefs,
  saved,
  onOpen,
  onNewProject,
  onImport,
  onDelete,
  onSettings,
  onContinue,
  onMenu,
}: HomeScreenProps) => {
  const shown = homeProjects(designs, prefs);
  const total = orderedProjects(designs, prefs).length;
  const hiddenCount = designs.filter((d) => prefs.hidden.includes(d.id)).length;
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const quick = COMMON_PRESETS.slice(0, 6);

  const move = (id: string, to: number) => onPrefs(moveProject(designs, prefs, id, to));

  const cardMenu = (design: LabelDesign, index: number): MenuEntry[] => [
    { label: "Open", onSelect: () => onOpen(design.id) },
    { kind: "separator" },
    { label: "Move to the front", onSelect: () => move(design.id, 0), disabled: index === 0 },
    { label: "Move earlier", onSelect: () => move(design.id, index - 1), disabled: index === 0 },
    { label: "Move later", onSelect: () => move(design.id, index + 1), disabled: index >= total - 1 },
    { kind: "separator" },
    { label: "Remove from Home", onSelect: () => onPrefs(hideProject(prefs, design.id)) },
    {
      label: "Delete project…",
      onSelect: () => onDelete(design.id),
      danger: true,
      disabled: designs.length <= 1,
    },
  ];

  return (
    <main aria-label="Home" className="home-screen flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-5">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--accent)] text-[11px] font-bold text-[var(--accent-text)]"
        >
          #
        </span>
        <h1 className="text-[13px] font-semibold">Label Studio</h1>
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="ghost" onClick={onImport} title="Open a saved design file or an image (Ctrl+O)">
            <Icon name="folderOpen" size={13} /> Open file…
          </Button>
          <Button variant="ghost" onClick={onSettings} title="Choose how many projects show here, their order and which are hidden">
            <Icon name="gear" size={13} /> Home settings
          </Button>
          <Button onClick={onContinue} title={`Back to "${activeDesign.name}"`}>
            Continue editing
          </Button>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-7">
        {/* ---------- start ---------- */}
        <section aria-labelledby="home-new" className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 id="home-new" className="text-[15px] font-semibold">
              Start a new project
            </h2>
            <Button variant="primary" onClick={() => onNewProject()}>
              <Icon name="plus" size={13} /> New project…
            </Button>
          </div>
          <ul aria-label="Quick start" className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-2.5">
            {[
              ...saved.slice(0, 4).map((p) => ({
                id: `saved:${p.id}`,
                label: p.label,
                tag: "Saved",
                s: p.settings,
                choice: { kind: "saved", id: p.id } as PresetChoice,
              })),
              ...quick.map((p) => ({
                id: p.key,
                label: p.label,
                tag: "",
                s: p.settings,
                choice: { kind: "common", key: p.key } as PresetChoice,
              })),
            ].map((tile) => {
              const k = 46 / Math.max(tile.s.width, tile.s.height);
              return (
                <li key={tile.id}>
                  <button
                    type="button"
                    onClick={() => onNewProject(tile.choice)}
                    className="flex h-full w-full flex-col items-center gap-2 rounded-[calc(var(--radius)+2px)] border border-[var(--border)] bg-[var(--surface)] px-3 pb-2.5 pt-3.5 text-center transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-2)]"
                  >
                    <span aria-hidden="true" className="flex h-12 items-center justify-center">
                      <span
                        className="block border border-[var(--border-strong)]"
                        style={{
                          width: tile.s.width * k,
                          height: tile.s.height * k,
                          background: tile.s.background,
                          borderRadius: Math.min(tile.s.cornerRadius * k, (Math.min(tile.s.width, tile.s.height) * k) / 2),
                        }}
                      />
                    </span>
                    <span className="text-[11.5px] font-medium leading-tight text-[var(--text)]">{tile.label}</span>
                    <span className="text-[10.5px] text-[var(--text-faint)]">
                      {tile.tag ? `${tile.tag} · ` : ""}
                      {sizeLabel(tile.s)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* ---------- recent ---------- */}
        <section aria-labelledby="home-recent" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="home-recent" className="text-[15px] font-semibold">
              Recent projects
            </h2>
            <span className="text-[11px] text-[var(--text-faint)]">
              {shown.length < total ? `Showing ${shown.length} of ${total}` : `${total} project${total === 1 ? "" : "s"}`}
              {hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ""}
            </span>
            <div className="ml-auto">
              <InlineSelect<HomeSort>
                label="Sort"
                value={prefs.sort}
                options={SORTS}
                onChange={(sort) => onPrefs({ ...prefs, sort })}
                width="7.5rem"
              />
            </div>
          </div>

          {shown.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-[calc(var(--radius)+2px)] border border-dashed border-[var(--border)] px-6 py-10 text-center">
              <p className="text-[12px] text-[var(--text-dim)]">No projects to show here.</p>
              {hiddenCount > 0 && (
                <Button onClick={() => onPrefs({ ...prefs, hidden: [] })}>Show {hiddenCount} hidden</Button>
              )}
            </div>
          ) : (
            <ul
              aria-label="Projects"
              className="grid grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))] gap-4"
              onDragOver={(e) => dragId && e.preventDefault()}
            >
              {shown.map((design, index) => {
                const layers = design.elements.length;
                return (
                  <li
                    key={design.id}
                    draggable
                    aria-label={design.name}
                    onDragStart={(e) => {
                      setDragId(design.id);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", design.id);
                    }}
                    onDragOver={(e) => {
                      if (!dragId) return;
                      e.preventDefault();
                      if (dropAt !== index) setDropAt(index);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragId && dragId !== design.id) move(dragId, index);
                      setDragId(null);
                      setDropAt(null);
                    }}
                    onDragEnd={() => {
                      setDragId(null);
                      setDropAt(null);
                    }}
                    className={`group relative flex flex-col overflow-hidden rounded-[calc(var(--radius)+2px)] border bg-[var(--surface)] transition-[border-color,opacity,box-shadow] ${
                      dropAt === index && dragId && dragId !== design.id
                        ? "border-[var(--accent)] shadow-[0_0_0_2px_var(--accent-soft)]"
                        : "border-[var(--border)] hover:border-[var(--border-strong)]"
                    } ${dragId === design.id ? "opacity-40" : ""}`}
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(design.id)}
                      aria-label={`Open ${design.name}`}
                      className="flex flex-col text-left"
                    >
                      <Thumbnail design={design} number={previewNumber} />
                      <span className="flex flex-col gap-0.5 border-t border-[var(--border)] px-3 py-2">
                        <span className="truncate text-[12px] font-medium text-[var(--text)]">
                          {design.name}
                          {design.id === activeDesign.id && (
                            <span className="ml-1.5 rounded-[3px] bg-[var(--accent-soft)] px-1 text-[9.5px] font-semibold text-[var(--accent)]">
                              OPEN
                            </span>
                          )}
                        </span>
                        <span className="truncate text-[10.5px] text-[var(--text-faint)]">
                          {sizeLabel(design)} · {layers} layer{layers === 1 ? "" : "s"}
                          {design.updatedAt ? ` · ${editedAgo(design.updatedAt)}` : ""}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Actions for ${design.name}`}
                      title="Move, remove from Home or delete"
                      onClick={(e) => {
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        onMenu(r.left, r.bottom + 4, cardMenu(design, index), `${design.name} actions`);
                      }}
                      className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-[5px] bg-[var(--surface)] text-[var(--text-dim)] opacity-70 shadow transition-opacity hover:text-[var(--text)] group-hover:opacity-100 focus:opacity-100"
                    >
                      <Icon name="more" size={13} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {shown.length < total && (
            <p className="text-[11px] text-[var(--text-faint)]">
              {total - shown.length} more not shown —{" "}
              <button type="button" className="underline hover:text-[var(--text)]" onClick={onSettings}>
                show more in Home settings
              </button>
              .
            </p>
          )}
        </section>
      </div>
    </main>
  );
};

export default HomeScreen;
