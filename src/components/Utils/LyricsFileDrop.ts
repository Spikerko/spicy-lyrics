import { IsLyricsFileName, UploadLyricsFile } from "../../utils/Lyrics/manager/uploadLyricsFile.ts";
import Global from "../Global/Global.ts";
import { SpotifyPlayer } from "../Global/SpotifyPlayer.ts";
import PageView, { PageContainer } from "../Pages/PageView.ts";
import { Icons } from "../Styling/Icons.ts";

// Dropping a lyrics file anywhere on the window shows it on the playing song, "Just once",
// while a lyrics view is open: the page, Fullscreen, Cinema View, the sidebar card or the popup.

// Dragging a cover or a link out of the page can carry a file too. Those drags aren't ours.
let dragStartedInPage = false;

function carriesLyricsFile(event: DragEvent): boolean {
  if (!PageView.IsOpened || !PageContainer || dragStartedInPage) return false;
  const data = event.dataTransfer;
  if (!data?.types.includes("Files")) return false;
  // The upload screen has its own drop box, with its own choice of mode.
  if (document.querySelector(".sl-ldb-upload-root")) return false;
  // A file's name stays hidden until it's dropped, so only what is surely something else
  // is left to Spotify (an image for a playlist cover, say).
  return !Array.from(data.items).some((item) => /^(image|audio|video)\//.test(item.type));
}

/** Takes the drag before Spotify's own handlers, which refuse files. */
function claim(event: DragEvent): void {
  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
}

let shownHint: HTMLElement | null = null;

function showHint(): void {
  const page = PageContainer;
  if (!page || (shownHint && shownHint.parentElement === page)) return;

  let hint = page.querySelector<HTMLElement>(":scope > .LyricsDropHint");
  if (!hint) {
    hint = page.ownerDocument.createElement("div");
    hint.className = "LyricsDropHint";
    hint.setAttribute("aria-hidden", "true");
    hint.innerHTML = `${Icons.DropFile}<span class="DropHintTitle">Drop to show these lyrics</span><span class="DropHintSong"></span>`;
    page.appendChild(hint);
  }
  const song = SpotifyPlayer.GetName();
  hint.querySelector(".DropHintSong")!.textContent = song ? `Just once, for ${song}` : "";
  hint.classList.add("Shown");
  shownHint = hint;
}

function hideHint(): void {
  shownHint?.classList.remove("Shown");
  shownHint = null;
}

const watched = new WeakSet<Window>();

function watchWindow(target: Window): void {
  if (watched.has(target)) return;
  watched.add(target);

  const capture = { capture: true };
  target.addEventListener("dragstart", () => (dragStartedInPage = true), capture);
  target.addEventListener("dragend", () => (dragStartedInPage = false), capture);

  const onDragOver = (event: DragEvent) => {
    if (!carriesLyricsFile(event)) return hideHint();
    claim(event);
    showHint();
  };
  target.addEventListener("dragenter", onDragOver, capture);
  target.addEventListener("dragover", onDragOver, capture);

  // Only leaving the window itself has nothing being entered instead.
  target.addEventListener(
    "dragleave",
    (event) => {
      if (!event.relatedTarget) hideHint();
    },
    capture
  );

  target.addEventListener(
    "drop",
    (event) => {
      hideHint();
      if (!carriesLyricsFile(event)) return;
      claim(event);
      const files = Array.from(event.dataTransfer?.files ?? []);
      const file = files.find((f) => IsLyricsFileName(f.name)) ?? files[0];
      if (file) void UploadLyricsFile(file, "temporary");
    },
    capture
  );

  // The pointer only moves again once a drag is over, so a hint or flag left behind by a
  // drag that ended without telling the page goes away here.
  target.addEventListener(
    "pointermove",
    () => {
      dragStartedInPage = false;
      if (shownHint) hideHint();
    },
    { capture: true, passive: true }
  );
}

export function InitLyricsFileDrop(): void {
  watchWindow(window);
  // The popup is a window of its own, and drags over it never reach this one.
  Global.Event.listen("page:open", () => {
    const view = PageContainer?.ownerDocument.defaultView;
    if (view) watchWindow(view);
  });
}
