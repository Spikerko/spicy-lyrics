import { useStore } from "@nanostores/react";
import { atom } from "nanostores";
import React, { useEffect, useRef, useState } from "react";
import Session from "../../Global/Session.ts";
import App from "../../../utils/app.ts";
import {
  getLoadedLegalDocs,
  LEGAL_DOC_IDS,
  type LegalDocs,
  loadLegalDocs,
  readAcceptance,
} from "../../../utils/Legal/docs.ts";
import type { LegalDocId } from "../../../utils/Legal/format.ts";
import { $spicyLyricsVersion } from "../../../utils/stores.ts";
import { LegalDocRows, LegalDocView } from "../Legal/LegalReader.tsx";

interface Link {
  label: string;
  url: string;
  /** Platform tint, as an "r, g, b" triplet. Omitted for the neutral treatment. */
  brand?: string;
}

const LINKS: Link[] = [
  { label: "Website", url: "https://spicylyrics.org" },
  { label: "Discord", url: "https://discord.com/invite/uqgXU5wh8j", brand: "88, 101, 242" },
  { label: "Ko-fi", url: "https://ko-fi.com/spikerko", brand: "255, 94, 138" },
];

/** "checking" until the fetch lands; "unknown" if it never does. */
export type UpdateStatus = "checking" | "latest" | "outdated" | "unknown";

/** The latest released version, once the panel's check has answered. */
export const $latestVersion = atom<string | undefined>(undefined);

/** Checks once per mount. The panel owns it, so the sidebar can flag an update too. */
export function useUpdateStatus(): UpdateStatus {
  const [status, setStatus] = useState<UpdateStatus>("checking");

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const latest = await Session.SpicyLyrics.GetLatestVersion();
        const current = Session.SpicyLyrics.GetCurrentVersion();
        if (cancelled) return;
        // Either side missing means the check didn't conclude — saying
        // "Latest" there would be a guess dressed up as a fact.
        if (!latest || !current) {
          setStatus("unknown");
          return;
        }
        $latestVersion.set(latest.Text);
        setStatus(Session.SpicyLyrics.IsBehind(current, latest) ? "outdated" : "latest");
      } catch {
        if (!cancelled) setStatus("unknown");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return status;
}

function ExternalArrow() {
  return (
    <svg
      className="sl-sp-about-arrow"
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M2.5 7.5L7.5 2.5M7.5 2.5H3.5M7.5 2.5V6.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Fetched fresh each time About opens, without ever asking for approval: that only
 * happens when Spicy Lyrics loads. Until the fetch lands, the copy from this load stands in.
 */
function useLegalDocs() {
  const [docs, setDocs] = useState<LegalDocs | null>(getLoadedLegalDocs);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    loadLegalDocs().then((fresh) => {
      if (cancelled) return;
      if (fresh) setDocs(fresh);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return { docs, failed, retry: () => setAttempt((n) => n + 1) };
}

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function LegalSection({ onRead, rowRefs, legal }: {
  onRead: (id: LegalDocId) => void;
  rowRefs: React.MutableRefObject<Partial<Record<LegalDocId, HTMLButtonElement | null>>>;
  legal: ReturnType<typeof useLegalDocs>;
}) {
  const { docs, failed, retry } = legal;
  const acceptance = readAcceptance();

  const meta = (id: LegalDocId) => {
    const doc = docs?.[id];
    if (!doc) return failed ? "Unavailable" : "Loading...";
    const accepted = acceptance[id];
    if (accepted && accepted.ver >= doc.ver) {
      return `Version ${doc.ver} · Approved ${formatDate(accepted.at)}`;
    }
    return `Version ${doc.ver} · Updated, you'll review it on the next launch`;
  };

  return (
    <div className="sl-sp-about-legal">
      <span className="sl-sp-about-legal-label">Legal</span>
      <LegalDocRows ids={LEGAL_DOC_IDS} meta={meta} onOpen={onRead} rowRefs={rowRefs} disabled={!docs} />
      {failed && !docs && (
        <p className="sl-sp-about-legal-error">
          Couldn't load the documents.{" "}
          <button type="button" className="sl-sp-about-legal-retry" onClick={retry}>
            Try again
          </button>
        </p>
      )}
    </div>
  );
}

export default function About({ status }: { status: UpdateStatus }) {
  const version = useStore($spicyLyricsVersion);
  const build = App.isDev() ? "dev" : "public";
  const legal = useLegalDocs();
  const [reading, setReading] = useState<LegalDocId | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef<Partial<Record<LegalDocId, HTMLButtonElement | null>>>({});
  const openedFrom = useRef<LegalDocId | null>(null);

  useEffect(() => {
    if (reading) {
      backRef.current?.focus({ preventScroll: true });
      backRef.current?.closest(".sl-sp-pane-scroll")?.scrollTo({ top: 0 });
    } else if (openedFrom.current) {
      rowRefs.current[openedFrom.current]?.focus({ preventScroll: true });
      openedFrom.current = null;
    }
  }, [reading]);

  const read = (id: LegalDocId) => {
    openedFrom.current ??= id;
    setReading(id);
  };

  if (reading && legal.docs) {
    return (
      <div className="sl-sp-about">
        <LegalDocView doc={legal.docs[reading]} onBack={() => setReading(null)} onOpenDoc={read} backRef={backRef} />
      </div>
    );
  }

  return (
    <div className="sl-sp-about">
      <div className="sl-sp-about-hero">
        <span className="sl-sp-about-wordmark">Spicy Lyrics</span>
        <div className="sl-sp-about-status-row">
          <span className="sl-sp-about-version">Version {version}</span>
          {(status === "latest" || status === "outdated") && (
            <>
              <span className="sl-sp-about-sep" aria-hidden="true">
                ·
              </span>
              <span className={`sl-sp-about-status sl-sp-about-status--${status}`}>
                {status === "latest" ? "Up to date" : "Update available"}
              </span>
            </>
          )}
          {status === "outdated" && (
            <button
              type="button"
              className="sl-sp-about-update"
              onClick={() => Session.Navigate({ pathname: "/SpicyLyrics/Update" })}
            >
              Update
            </button>
          )}
        </div>
        <span className="sl-sp-about-build">
          Build <span className="sl-sp-about-build-value">{build}</span>
        </span>
      </div>

      <div className="sl-sp-about-links">
        {LINKS.map(({ label, url, brand }) => (
          <button
            key={label}
            type="button"
            className={`sl-sp-about-link${brand ? " sl-sp-about-link--brand" : ""}`}
            style={brand ? ({ "--brand": brand } as React.CSSProperties) : undefined}
            onClick={() => window.open(url, "_blank")}
          >
            <span>{label}</span>
            <ExternalArrow />
          </button>
        ))}
      </div>

      <LegalSection onRead={read} rowRefs={rowRefs} legal={legal} />
    </div>
  );
}
