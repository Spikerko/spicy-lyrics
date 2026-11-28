import { EdgeLookup } from "../API/EdgeService.ts";
import Logger from "../Logger.ts";
import { getRemoteConfig } from "../remoteConfig.ts";
import { type LegalDoc, type LegalDocId, parseLegalDoc } from "./format.ts";

export type LegalDocs = Record<LegalDocId, LegalDoc>;
export type LegalAcceptance = Partial<Record<LegalDocId, { ver: number; at: string }>>;

export const LEGAL_DOC_IDS: readonly LegalDocId[] = ["terms", "privacy"];
export const LEGAL_DOC_NAMES: Record<LegalDocId, string> = {
  terms: "Terms of Service",
  privacy: "Privacy Policy",
};

// Permanent: a new key would ask everyone to approve again. Kept out of SL:uiState,
// which an older copy of the extension rewrites whole.
const ACCEPTANCE_KEY = "SL:legalAcceptance";

const logger = new Logger("Legal");

export function readAcceptance(): LegalAcceptance {
  let stored: unknown;
  try {
    stored = JSON.parse(Spicetify.LocalStorage.get(ACCEPTANCE_KEY) ?? "null");
  } catch {
    return {};
  }
  const acceptance: LegalAcceptance = {};
  for (const id of LEGAL_DOC_IDS) {
    const entry = (stored as any)?.[id];
    if (Number.isSafeInteger(entry?.ver) && typeof entry.at === "string") {
      acceptance[id] = { ver: entry.ver, at: entry.at };
    }
  }
  return acceptance;
}

export function recordAcceptance(docs: LegalDoc[]): void {
  const acceptance = readAcceptance();
  const at = new Date().toISOString();
  for (const doc of docs) acceptance[doc.id] = { ver: doc.ver, at };
  Spicetify.LocalStorage.set(ACCEPTANCE_KEY, JSON.stringify(acceptance));
}

/** True when this version hasn't been approved. A mirror serving an older copy never asks. */
export function needsApproval(doc: LegalDoc, acceptance: LegalAcceptance): boolean {
  const accepted = acceptance[doc.id];
  return !accepted || accepted.ver < doc.ver;
}

/** The `legal` lookup answers `{ terms: [url, ...], privacy: [url, ...] }`, in the order to try. */
async function fetchMirrors(): Promise<Record<LegalDocId, string[]> | null> {
  const res = await EdgeLookup("legal", { timeoutMs: getRemoteConfig().legal.lookupTimeoutMs });
  if (!res.ok) {
    logger.warn(`Mirror lookup failed with status ${res.status}`);
    return null;
  }
  const body = await res.json().catch(() => null);
  const mirrors = {} as Record<LegalDocId, string[]>;
  for (const id of LEGAL_DOC_IDS) {
    const urls = Array.isArray(body?.[id])
      ? body[id].filter((url: unknown): url is string => typeof url === "string" && url.startsWith("https://"))
      : [];
    if (!urls.length) {
      logger.warn(`Mirror lookup has no usable URL for ${id}`);
      return null;
    }
    mirrors[id] = urls;
  }
  return mirrors;
}

async function fetchDoc(id: LegalDocId, urls: string[]): Promise<LegalDoc | null> {
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(getRemoteConfig().legal.docTimeoutMs),
      });
      const doc = res.ok ? parseLegalDoc(id, await res.text()) : null;
      if (doc) return doc;
      logger.warn(`Unusable ${id} from ${url} (status ${res.status})`);
    } catch (error) {
      logger.warn(`Could not fetch ${id} from ${url}`, error);
    }
  }
  return null;
}

let lastLoaded: LegalDocs | null = null;

/** The documents from the most recent successful load, if any. */
export const getLoadedLegalDocs = (): LegalDocs | null => lastLoaded;

/** Both documents, fresh from their mirrors. Null when either can't be read; never rejects. */
export async function loadLegalDocs(): Promise<LegalDocs | null> {
  try {
    const mirrors = await fetchMirrors();
    if (!mirrors) return null;
    const [terms, privacy] = await Promise.all([
      fetchDoc("terms", mirrors.terms),
      fetchDoc("privacy", mirrors.privacy),
    ]);
    if (!terms || !privacy) return null;
    lastLoaded = { terms, privacy };
    return lastLoaded;
  } catch (error) {
    logger.warn("Could not load the legal documents", error);
    return null;
  }
}
