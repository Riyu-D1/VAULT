import { createContext, useContext, useReducer, type ReactNode } from "react";

export type Pane = "files" | "search" | "tags" | "graph" | "ai" | "memory";
export type RightPane = "backlinks" | "outline" | "properties" | "memory";

export interface State {
  current: string | null;
  content: string; // editor buffer
  saved: boolean;
  pane: Pane;
  rightPane: RightPane;
  notes: string[];
  theme: "dark" | "light";
  preview: boolean;
  paletteOpen: boolean;
  vaultName: string;
}

export type Action =
  | { type: "open"; path: string; content: string }
  | { type: "edit"; content: string }
  | { type: "saved" }
  | { type: "pane"; pane: Pane }
  | { type: "right"; pane: RightPane }
  | { type: "notes"; notes: string[] }
  | { type: "theme"; theme: "dark" | "light" }
  | { type: "togglePreview" }
  | { type: "palette"; open: boolean }
  | { type: "close" };

const initial: State = {
  current: null,
  content: "",
  saved: true,
  pane: "files",
  rightPane: "backlinks",
  notes: [],
  theme: (typeof window !== "undefined" && localStorage.getItem("engram-theme")) === "light" ? "light" : "dark",
  preview: true,
  paletteOpen: false,
  vaultName: "vault",
};

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case "open":
      return { ...s, current: a.path, content: a.content, saved: true };
    case "edit":
      return { ...s, content: a.content, saved: false };
    case "saved":
      return { ...s, saved: true };
    case "pane":
      return { ...s, pane: a.pane };
    case "right":
      return { ...s, rightPane: a.pane };
    case "notes":
      return { ...s, notes: a.notes };
    case "theme":
      localStorage.setItem("engram-theme", a.theme);
      return { ...s, theme: a.theme };
    case "togglePreview":
      return { ...s, preview: !s.preview };
    case "palette":
      return { ...s, paletteOpen: a.open };
    case "close":
      return { ...s, current: null, content: "", saved: true };
    default:
      return s;
  }
}

const Ctx = createContext<{ state: State; dispatch: React.Dispatch<Action> }>({
  state: initial,
  dispatch: () => {},
});

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  return <Ctx.Provider value={{ state, dispatch }}>{children}</Ctx.Provider>;
}

export const useStore = () => useContext(Ctx);
