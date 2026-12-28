import React, { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { SpotifyPlayer } from "../../../../components/Global/SpotifyPlayer";
import { UploadLyricsFile, type UploadMode } from "../../../../utils/Lyrics/manager/uploadLyricsFile";
import { $ttmlUploadMode } from "../../../../utils/stores";
import { ArrowLeftIcon, ClockIcon, DatabaseIcon, SpinnerIcon, UploadIcon } from "./Icons";

type UploadTTMLModalProps = {
  onBack: () => void;
  onDone: (mode: UploadMode) => void;
};

const MODES: { id: UploadMode; label: string; hint: string; icon: React.ReactNode }[] = [
  {
    id: "persistent",
    label: "Save",
    hint: "Store in the local DB — survives restarts",
    icon: <DatabaseIcon size={14} />,
  },
  {
    id: "temporary",
    label: "Just once",
    hint: "Apply to the current song only, until refresh",
    icon: <ClockIcon size={14} />,
  },
];

export default function UploadTTMLModal({ onBack, onDone }: UploadTTMLModalProps) {
  // Persisted, so the screen reopens on whichever mode was used last.
  const storedMode = useStore($ttmlUploadMode);
  const mode: UploadMode = storedMode === "temporary" ? "temporary" : "persistent";
  const setMode = (m: UploadMode) => $ttmlUploadMode.set(m);

  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  // The handlers below are re-created on every render, so keep the live values
  // in refs — the paste listener is bound once.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const uploadingRef = useRef(uploading);
  uploadingRef.current = uploading;

  const songName = SpotifyPlayer.GetName() ?? "Unknown Song";

  /** Read + apply a file straight away — picking the file *is* the upload. */
  const startUpload = useCallback(
    (file: File | null | undefined) => {
      if (!file || uploadingRef.current) return;

      const uploadMode = modeRef.current;
      setUploading(true);
      UploadLyricsFile(file, uploadMode).then((uploaded) => {
        if (uploaded) onDone(uploadMode);
        else setUploading(false);
      });
    },
    [onDone]
  );

  // Ctrl+V a copied lyrics file to upload it without touching the picker.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const file = e.clipboardData?.files?.[0];
      if (!file) return;
      e.preventDefault();
      startUpload(file);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [startUpload]);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    startUpload(e.dataTransfer.files?.[0]);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    startUpload(e.target.files?.[0]);
    // Allow re-picking the same file after a failed attempt.
    e.target.value = "";
  }

  return (
    <div className="sl-ldb-upload-root">
      <div className="sl-ldb-upload-bar">
        <button
          type="button"
          className="sl-ldb-upload-back"
          onClick={onBack}
          disabled={uploading}
          title="Back to Local Lyrics DB"
          aria-label="Back"
        >
          <ArrowLeftIcon size={14} />
        </button>

        <div className="sl-ldb-upload-modes" role="radiogroup" aria-label="Upload mode">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              className={`sl-ldb-upload-mode${mode === m.id ? " sl-ldb-upload-mode--active" : ""}`}
              onClick={() => setMode(m.id)}
              disabled={uploading}
              title={m.hint}
            >
              {m.icon}
              <span>{m.label}</span>
            </button>
          ))}
        </div>
      </div>

      <input
        type="file"
        accept=".ttml,.lrc"
        id="sl-ldb-file-input"
        className="sl-ldb-file-input"
        onChange={handleFileChange}
      />
      <label
        htmlFor="sl-ldb-file-input"
        className={`sl-ldb-dropzone${dragging ? " sl-ldb-dropzone--dragging" : ""}${uploading ? " sl-ldb-dropzone--busy" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploading) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <span className="sl-ldb-dropzone-icon">
          {uploading ? <SpinnerIcon size={26} /> : <UploadIcon size={26} />}
        </span>
        <span className="sl-ldb-dropzone-title">
          {uploading
            ? "Uploading…"
            : dragging
              ? "Drop to upload"
              : "Drop a .ttml or .lrc file or click to browse"}
        </span>
        <span className="sl-ldb-dropzone-sub">
          {mode === "persistent" ? "Saves to Local DB for" : "Applies once to"} {songName}
        </span>
      </label>
    </div>
  );
}
