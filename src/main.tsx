import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

// NOTE: intentionally NOT wrapping in <StrictMode> by default — a single mount
// keeps the repro deterministic. StrictMode's double-invoke is *another* way to
// trigger the same overlap (see README), but it makes the timeline noisier.
createRoot(document.getElementById("root")!).render(<App />);

// To also see the StrictMode variant, swap the line above for:
// createRoot(document.getElementById("root")!).render(
//   <StrictMode><App /></StrictMode>
// );
void StrictMode;
