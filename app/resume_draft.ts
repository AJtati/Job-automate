import type { CandidateProfile } from "./profiles_manager";

type DraftSections = Pick<CandidateProfile, "experience" | "education" | "certifications" | "projects" | "skills">;
export type ResumeDraft = DraftSections & { designation: string; summary: string | string[] };

export function isUsableResumeBullet(text: string): boolean {
  if (typeof text !== "string") return false;
  const content = text.trim().replace(/^[\s•*([\-]+|[\s.)\]:;!?]+$/g, "");
  return /[\p{L}\p{N}]/u.test(content) && !/^(?:n\s*\/?\s*a|none|null|nil|tbd|not applicable|not available)$/i.test(content);
}

export function uniqueResumeBullets(bullets: string[]): string[] {
  const unique = new Map<string, string>();
  for (const bullet of bullets) {
    if (!isUsableResumeBullet(bullet)) continue;
    const text = bullet.trim().replace(/^(?:[•●▪]+\s*)+/u, "").replace(/([.!?])\1+$/, "$1");
    const key = text.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
    if (!unique.has(key)) unique.set(key, text);
  }
  return [...unique.values()];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isOptionalText = (value: unknown): value is string => value === undefined || value === null || typeof value === "string";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

function parseRows<T extends object>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: T[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const row: Record<string, unknown> = {};
    for (const [key, accepts] of Object.entries<(value: unknown) => boolean>(fields)) {
      if (!accepts(item[key])) return undefined;
      row[key] = typeof item[key] === "string" ? item[key].trim() : (item[key] ?? "");
    }
    rows.push(row as T);
  }
  return rows;
}

// The model supplies CV text and structure. Only app-owned templates emit LaTeX.
export function parseResumeDraft(response: string): ResumeDraft | undefined {
  const start = response.indexOf("{");
  const end = response.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  let draft: unknown;
  try {
    draft = JSON.parse(response.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (!isRecord(draft) || !isText(draft.designation) ||
    !(isText(draft.summary) || isTextList(draft.summary))) return undefined;
  const experience = parseRows<CandidateProfile["experience"][number]>(draft.experience, {
    company: isText, role: isText, location: isOptionalText, startDate: isOptionalText, endDate: isOptionalText, bullets: isTextList,
  });
  const projects = draft.projects === undefined ? [] : parseRows<NonNullable<CandidateProfile["projects"]>[number]>(draft.projects, {
    name: isText, tools: isOptionalText, category: isOptionalText, bullets: isTextList,
  });
  const education = draft.education === undefined ? [] : parseRows<CandidateProfile["education"][number]>(draft.education, {
    degree: isText, institution: isText, startDate: isOptionalText, endDate: isOptionalText, location: isOptionalText, details: isOptionalText,
  });
  const certifications = draft.certifications === undefined ? [] : parseRows<CandidateProfile["certifications"][number]>(draft.certifications, {
    name: isText, issuer: isOptionalText, year: isOptionalText,
  });
  const skillGroups = Array.isArray(draft.skills)
    ? parseRows<{ label: string; items: string[] }>(draft.skills, { label: isText, items: isTextList })
    : isRecord(draft.skills) && Object.values(draft.skills).every(isTextList)
      ? Object.entries(draft.skills).map(([label, items]) => ({ label, items }))
      : undefined;
  if (!experience || !projects || !education || !certifications || !skillGroups) return undefined;
  const skills = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const { label, items } of skillGroups) {
    if (!label) continue;
    for (const item of items) {
      const name = item.trim();
      const key = name.toLowerCase().replace(/\s+/g, " ");
      if (!key || seen.has(key)) continue;
      if (!skills.has(label)) skills.set(label, []);
      skills.get(label)!.push(name);
      seen.add(key);
    }
  }
  const summary = Array.isArray(draft.summary) ? draft.summary.map(item => item.trim()).filter(Boolean) : draft.summary.trim();
  if (!summary.length && !experience.length && !projects.length && !education.length && !certifications.length && !skills.size) return undefined;
  return {
    designation: draft.designation.trim(),
    summary, experience, projects, education, certifications, skills: Object.fromEntries(skills),
  };
}
