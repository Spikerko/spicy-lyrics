import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { jitter } from "../../../utils/jitter.ts";
import {
  LEGAL_DOC_IDS,
  type LegalDocs,
  loadLegalDocs,
  needsApproval,
  readAcceptance,
  recordAcceptance,
} from "../../../utils/Legal/docs.ts";
import type { LegalDoc, LegalDocId } from "../../../utils/Legal/format.ts";
import Logger from "../../../utils/Logger.ts";
import { getRemoteConfig } from "../../../utils/remoteConfig.ts";
import { showNotice } from "../NoticeDialog.tsx";
import { ToasterReady } from "../SLToaster.tsx";
import { LegalDocRows, LegalDocView } from "./LegalReader.tsx";

const logger = new Logger("Legal");

function promptCopy(needed: LegalDocId[], firstRun: boolean) {
  if (firstRun) {
    return {
      title: "Before you start",
      text: "To use Spicy Lyrics, agree to the Terms of Service and confirm you've read the Privacy Policy.",
    };
  }
  if (needed.length > 1) {
    return {
      title: "Terms and Privacy Policy updated",
      text: "We've updated both. To keep using Spicy Lyrics, agree to the new Terms of Service and confirm you've read the new Privacy Policy.",
    };
  }
  return needed[0] === "terms"
    ? {
        title: "Terms of Service updated",
        text: "We've updated the Terms of Service. To keep using Spicy Lyrics, agree to the new version.",
      }
    : {
        title: "Privacy Policy updated",
        text: "We've updated the Privacy Policy. To keep using Spicy Lyrics, confirm you've read the new version.",
      };
}

function LegalPrompt({
  text,
  ids,
  docs,
  escapeRef,
  style,
}: {
  text: string;
  ids: LegalDocId[];
  docs: LegalDocs;
  escapeRef: React.MutableRefObject<(() => void) | null>;
  style?: React.CSSProperties;
}) {
  const [reading, setReading] = useState<LegalDocId | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef<Partial<Record<LegalDocId, HTMLButtonElement | null>>>({});
  const openedFrom = useRef<LegalDocId | null>(null);

  const open = (id: LegalDocId) => {
    openedFrom.current ??= id;
    setReading(id);
  };
  const back = () => setReading(null);

  useLayoutEffect(() => {
    const notice = rootRef.current?.closest(".sl-notice");
    notice?.classList.add("is-legal");
    notice?.classList.toggle("is-reading", reading !== null);
  }, [reading]);

  useEffect(() => {
    escapeRef.current = reading ? back : null;
    if (reading) {
      backRef.current?.focus({ preventScroll: true });
    } else if (openedFrom.current) {
      rowRefs.current[openedFrom.current]?.focus({ preventScroll: true });
      openedFrom.current = null;
    }
  }, [reading]);

  return (
    <div ref={rootRef} className="sl-legal-prompt" style={style}>
      {reading ? (
        <LegalDocView doc={docs[reading]} onBack={back} onOpenDoc={open} backRef={backRef} />
      ) : (
        <>
          <p className="sl-notice-text">{text}</p>
          <LegalDocRows ids={ids} onOpen={open} rowRefs={rowRefs} />
        </>
      )}
    </div>
  );
}

/**
 * Resolves false on Decline. Approving records it and reloads, so it never resolves.
 * The decline toast can open the prompt again; that second prompt's result is unused,
 * since only approving (which reloads) changes anything.
 */
function askForApproval(docs: LegalDocs, needed: LegalDoc[], firstRun: boolean): Promise<boolean> {
  const ids = needed.map((doc) => doc.id);
  const { title, text } = promptCopy(ids, firstRun);
  const escapeRef: React.MutableRefObject<(() => void) | null> = { current: null };

  return new Promise((resolve) => {
    showNotice({
      title,
      content: [<LegalPrompt text={text} ids={ids} docs={docs} escapeRef={escapeRef} />],
      primary: {
        label: "Approve and continue",
        onClick: () => {
          recordAcceptance(needed);
          location.reload();
        },
      },
      secondaryLabel: "Decline",
      dismissible: false,
      onEscape: () => escapeRef.current?.(),
      onDismiss: () => {
        toast("Spicy Lyrics won't continue loading", {
          description: "It needs your approval to run.",
          duration: Infinity,
          closeButton: true,
          action: {
            label: "Review",
            onClick: () => void askForApproval(docs, needed, firstRun),
          },
        });
        resolve(false);
      },
    });
  });
}

/** No documents yet and nothing approved before: keep trying, with a growing pause. */
async function loadUntilReachable(): Promise<LegalDocs> {
  // Stays up while retries run (up to minutes apart), and goes when the prompt can open.
  let notice: string | number | undefined;
  let done = false;
  void ToasterReady.then(() => {
    if (done) return;
    notice = toast("Couldn't load the Terms of Service", {
      description: "Spicy Lyrics will keep trying in the background.",
      duration: Infinity,
    });
  });
  for (let attempt = 0; ; attempt++) {
    const { retryBaseMs, retryMaxMs } = getRemoteConfig().legal;
    const pause = Math.max(retryBaseMs, Math.min(retryBaseMs * 2 ** attempt, retryMaxMs));
    await new Promise((resolve) => setTimeout(resolve, jitter(pause, 0.2)));
    const docs = await loadLegalDocs();
    if (docs) {
      done = true;
      if (notice !== undefined) toast.dismiss(notice);
      return docs;
    }
  }
}

/**
 * Runs once per load, before anything talks to /bp/init or /query. True when
 * Spicy Lyrics may continue: the current documents are approved, or they couldn't
 * be fetched and an earlier version was. A stale copy is never shown in place
 * of the remote one.
 */
export async function RunLegalGate(): Promise<boolean> {
  const acceptance = readAcceptance();
  const approvedBefore = LEGAL_DOC_IDS.every((id) => acceptance[id]);

  let docs = await loadLegalDocs();
  if (!docs) {
    if (approvedBefore) {
      logger.warn("Legal documents unreachable; continuing on the earlier approval");
      return true;
    }
    docs = await loadUntilReachable();
  }

  const loaded = docs;
  const needed = LEGAL_DOC_IDS.map((id) => loaded[id]).filter((doc) => needsApproval(doc, acceptance));
  if (!needed.length) return true;

  return askForApproval(docs, needed, !LEGAL_DOC_IDS.some((id) => acceptance[id]));
}
