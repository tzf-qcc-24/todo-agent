import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { mountStickyNote } from "./sticky-note.ts";

// 带 ?note=1 打开时只渲染便签，给不支持画中画的浏览器当退路。
if (new URLSearchParams(location.search).has("note")) {
  document.body.classList.add("note-mode");
  mountStickyNote(document.body);
} else {
  createRoot(document.getElementById("root")!).render(<App />);
}
