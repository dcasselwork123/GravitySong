import { createDefaultStudioState } from "./protocol";

const root = document.getElementById("remote-root");
if (root) {
  const s = createDefaultStudioState();
  root.textContent = s.songTitle + " Remote Loading...";
}
