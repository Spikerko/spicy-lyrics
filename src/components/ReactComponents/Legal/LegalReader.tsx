import React, { useMemo } from "react";
import { LEGAL_DOC_NAMES } from "../../../utils/Legal/docs.ts";
import {
  type LegalDoc,
  type LegalDocId,
  linkedLegalDoc,
  parseLegalBlocks,
  parseLegalInline,
} from "../../../utils/Legal/format.ts";

/** Spotify's global shortcuts swallow Space on a focused control; keep it (and Enter) on ours. */
export const keepKeysOnControl = (event: React.KeyboardEvent) => {
  if (event.key === " " || event.key === "Enter") event.stopPropagation();
};

const Chevron = ({ back = false }: { back?: boolean }) => (
  <svg className="sl-legal-chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d={back ? "M10 3.5L5.5 8L10 12.5" : "M6 3.5L10.5 8L6 12.5"}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

type OpenDoc = (id: LegalDocId) => void;

function Inline({ text, onOpenDoc }: { text: string; onOpenDoc: OpenDoc }) {
  return (
    <>
      {parseLegalInline(text).map((part, index) => {
        if (part.type !== "link") {
          if (part.type === "bold") return <strong key={index}>{part.text}</strong>;
          if (part.type === "italic") return <em key={index}>{part.text}</em>;
          return <React.Fragment key={index}>{part.text}</React.Fragment>;
        }

        const docId = linkedLegalDoc(part.href);
        // Only web and mail links leave the app; anything else stays plain text.
        if (!docId && !/^(https:|mailto:)/.test(part.href)) {
          return <React.Fragment key={index}>{part.text}</React.Fragment>;
        }
        return (
          <a
            key={index}
            className="sl-legal-link"
            href={part.href}
            target="_blank"
            rel="noreferrer"
            onKeyDown={keepKeysOnControl}
            onClick={(event) => {
              if (!docId) return;
              event.preventDefault();
              onOpenDoc(docId);
            }}
          >
            {part.text}
          </a>
        );
      })}
    </>
  );
}

function LegalMarkdown({ body, onOpenDoc }: { body: string; onOpenDoc: OpenDoc }) {
  const blocks = useMemo(() => parseLegalBlocks(body), [body]);
  return (
    <>
      {blocks.map((block, index) => {
        switch (block.type) {
          // The reader's back row already names the document.
          case "title":
            return null;
          case "heading":
            return (
              <h3 key={index} className="sl-legal-heading">
                <Inline text={block.text} onOpenDoc={onOpenDoc} />
              </h3>
            );
          case "paragraph":
            return (
              <p key={index} className="sl-legal-paragraph">
                <Inline text={block.text} onOpenDoc={onOpenDoc} />
              </p>
            );
          default: {
            const List = block.type === "bullets" ? "ul" : "ol";
            return (
              <List key={index} className="sl-legal-list">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <Inline text={item} onOpenDoc={onOpenDoc} />
                  </li>
                ))}
              </List>
            );
          }
        }
      })}
    </>
  );
}

export function LegalDocView({
  doc,
  onBack,
  onOpenDoc,
  backRef,
}: {
  doc: LegalDoc;
  onBack: () => void;
  onOpenDoc: OpenDoc;
  backRef?: React.Ref<HTMLButtonElement>;
}) {
  const name = LEGAL_DOC_NAMES[doc.id];
  return (
    <div className="sl-legal-reader">
      <button ref={backRef} type="button" className="sl-legal-back" onClick={onBack} onKeyDown={keepKeysOnControl}>
        <Chevron back />
        <span>{name}</span>
      </button>
      {/* Focusable so the keyboard can scroll it. */}
      <div className="sl-legal-doc" tabIndex={0} role="region" aria-label={name}>
        <LegalMarkdown body={doc.body} onOpenDoc={onOpenDoc} />
      </div>
    </div>
  );
}

export function LegalDocRows({
  ids,
  meta,
  onOpen,
  rowRefs,
  disabled = false,
}: {
  ids: readonly LegalDocId[];
  meta?: (id: LegalDocId) => React.ReactNode;
  onOpen: OpenDoc;
  rowRefs?: React.MutableRefObject<Partial<Record<LegalDocId, HTMLButtonElement | null>>>;
  disabled?: boolean;
}) {
  return (
    <div className="sl-legal-rows">
      {ids.map((id) => (
        <button
          key={id}
          ref={(element) => {
            if (rowRefs) rowRefs.current[id] = element;
          }}
          type="button"
          className="sl-legal-row"
          disabled={disabled}
          onClick={() => onOpen(id)}
          onKeyDown={keepKeysOnControl}
        >
          <span className="sl-legal-row-text">
            <span className="sl-legal-row-name">{LEGAL_DOC_NAMES[id]}</span>
            {meta && <span className="sl-legal-row-meta">{meta(id)}</span>}
          </span>
          <Chevron />
        </button>
      ))}
    </div>
  );
}
