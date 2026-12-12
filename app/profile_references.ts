import { createHash } from "node:crypto";
import { DOMParser } from "@xmldom/xmldom";
import { unzipSync } from "fflate";
import type { JobInput } from "./application_engine";
import { extractPdfText } from "./pdf_text_extractor";

export interface ProfileReferenceDocument {
  id: string;
  fileName: string;
  text: string;
}

export const MAX_REFERENCE_FILE_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENTS = 20;
const MAX_DOCUMENT_TEXT = 100_000;
const TEXT_FORMATS = new Set(["txt", "md", "markdown", "tex"]);
const ODT_TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";

function officeDocumentText(bytes: Uint8Array, extension: string): string {
  const word = extension === "docx";
  const entry = word ? "word/document.xml" : "content.xml";
  const xmlBytes = unzipSync(bytes, {
    filter(file) {
      if (file.name !== entry) return false;
      if (file.originalSize > MAX_REFERENCE_FILE_SIZE) throw new Error("The document text is too large.");
      return true;
    },
  })[entry];
  if (!xmlBytes) throw new Error("The file does not contain a readable document.");
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(xmlBytes);
  if (/<!DOCTYPE/i.test(xml)) throw new Error("The document contains an unsupported XML declaration.");
  const document = new DOMParser({ onError: (level, message) => {
    if (level !== "warning") throw new Error(message);
  } }).parseFromString(xml, "application/xml");

  if (word) {
    const namespace = document.documentElement?.namespaceURI;
    return Array.from(document.getElementsByTagNameNS(namespace, "p"), paragraph =>
      Array.from(paragraph.getElementsByTagNameNS(namespace, "t"), run => run.textContent || "").join("")
    ).join("\n");
  }
  return Array.from(document.getElementsByTagNameNS(ODT_TEXT_NS, "*"))
    .filter(node => node.localName === "p" || node.localName === "h")
    .map(node => node.textContent || "").join("\n");
}

function storedReference(fileName: string, raw: string): ProfileReferenceDocument {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!/\p{L}/u.test(text) || text.includes("\0")) {
    throw new Error("The file contains no readable text. For a scanned PDF, use a copy with selectable text.");
  }
  if (text.length > MAX_DOCUMENT_TEXT) throw new Error("The document contains more than 100,000 characters. Split it into smaller files.");
  const name = fileName.split(/[\\/]/).at(-1)?.trim().slice(0, 255);
  if (!name) throw new Error("A file name is required.");
  const id = createHash("sha256").update(text).digest("hex");
  return { id, fileName: name, text };
}

export async function readProfileReference(file: File): Promise<ProfileReferenceDocument> {
  if (!file.size || file.size > MAX_REFERENCE_FILE_SIZE) throw new Error("Choose a non-empty file of 10 MB or less.");
  const extension = file.name.toLowerCase().split(".").at(-1) || "";
  if (!TEXT_FORMATS.has(extension) && !["pdf", "docx", "odt"].includes(extension)) {
    throw new Error("Choose a PDF, Word (.docx), OpenDocument (.odt), Markdown, LaTeX, or text file.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text: string;
  if (extension === "pdf") {
    text = await extractPdfText(bytes, { maxPages: 100 });
  } else if (extension === "docx" || extension === "odt") {
    text = officeDocumentText(bytes, extension);
  } else {
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  }
  return storedReference(file.name, text);
}

export function resolveProfileReferences(input: unknown, existing: ProfileReferenceDocument[] = []): ProfileReferenceDocument[] {
  if (!Array.isArray(input) || input.length > MAX_DOCUMENTS) throw new Error("A profile can have up to 20 reference files.");
  const documents = new Map<string, ProfileReferenceDocument>();
  for (const item of input) {
    if (!item || typeof item.id !== "string") throw new Error("Invalid reference file.");
    const saved = existing.find(document => document.id === item.id);
    if (saved) {
      documents.set(saved.id, saved);
      continue;
    }
    if (typeof item.fileName !== "string" || typeof item.text !== "string") throw new Error("Add the missing reference file again.");
    const checked = storedReference(item.fileName, item.text);
    if (checked.id !== item.id) throw new Error("The reference text changed. Add the file again.");
    documents.set(checked.id, checked);
  }
  return [...documents.values()];
}

const STOP_WORDS = new Set("about above across after also and are been being candidate could for from have into more must our role should than that the their them these they this those use using was were what when where who will with work would you your".split(" "));
const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) || [])
  .map(word => word.replace(/[.-]+$/, "")).filter(word => word.length > 1 && !STOP_WORDS.has(word));

export function jobReferenceExcerpts(documents: ProfileReferenceDocument[], job: JobInput) {
  const priority = new Set(words([job.role, ...(job.keySkills || []), ...(job.atsKeywords || []).map(keyword => keyword.term)].join(" ")));
  const vocabulary = new Set(words(job.fullJd));
  const excerpts = documents.flatMap(document => {
    const parts: Array<{ document: string; text: string; score: number }> = [];
    for (let start = 0; start < document.text.length; start += 1750) {
      const text = document.text.slice(start, start + 2200);
      const score = [...new Set(words(text))].reduce((sum, word) =>
        sum + (priority.has(word) ? 5 : vocabulary.has(word) ? 1 : 0), 0);
      parts.push({ document: document.fileName, text, score });
      if (start + 2200 >= document.text.length) break;
    }
    return parts;
  });
  return excerpts.filter(excerpt => excerpt.score > 0).sort((a, b) => b.score - a.score).slice(0, 7)
    .map(({ document, text }, source) => ({ source, document, text }));
}
