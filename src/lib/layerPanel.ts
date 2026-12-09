import type { CSSProperties } from "react";
import type { LayerColorTag } from "../types";
import type { ThumbBackground } from "./workspace";

/** Colour labels, as swatches. Shared by the rows and the menus that set them. */
export const COLOR_TAGS: { tag: LayerColorTag; label: string; color: string }[] = [
  { tag: "red", label: "Red", color: "#e5484d" },
  { tag: "orange", label: "Orange", color: "#f08c2e" },
  { tag: "yellow", label: "Yellow", color: "#e2c22f" },
  { tag: "green", label: "Green", color: "#46a758" },
  { tag: "blue", label: "Blue", color: "#3e8ef0" },
  { tag: "violet", label: "Violet", color: "#8e62d9" },
  { tag: "gray", label: "Gray", color: "#8b939e" },
];

export const colorTagHex = (tag: LayerColorTag | undefined): string | undefined =>
  COLOR_TAGS.find((c) => c.tag === tag)?.color;

/** What sits behind a thumbnail's transparent parts. */
export const thumbBackdrop = (background: ThumbBackground, custom: string): { className: string; style: CSSProperties } =>
  background === "checker"
    ? { className: "thumb-checker", style: {} }
    : { className: "", style: { backgroundColor: background === "light" ? "#ffffff" : background === "dark" ? "#16181c" : custom } };
