import type { CandidateProfile } from "./profiles_manager";
import { escapeLatex, LANGUAGE_PACKS } from "./resume_engine";
import { certificationInstructions, containsResumeTerm, containsWorkSkill, declaredResumeSkills, experienceKeywords, matchesResumeOmission, requestedCertificationIdentifiers, requestedResumeDesignation, requestedResumeProjects, requestedSummaryKeywords, resumeOmissions, summaryFormat } from "./resume_instructions";
import { formatTechnologyName } from "./taxonomy";

export type ResumeInstructionCheck = { instruction: string; status: "verified" | "needs_review" };

export type ATSValidationResult = {
  status: "passed" | "warning" | "unavailable" | "not_applicable";
  warnings: string[];
  instructionChecks?: ResumeInstructionCheck[];
};

function normalizeATSCheckText(value: string): string {
  return value.normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/--+/g, "-")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const latexArgument = String.raw`\{((?:\\[{}]|\{[^{}]*\}|[^{}])*)\}`;

export function visibleLatexText(value: string): string {
  return value.replace(/\\textbackslash\{\}/g, "\\")
    .replace(/\\textascii(tilde|circum)\{\}/g, (_, symbol) => symbol === "tilde" ? "~" : "^")
    .replace(/\\(?:textbf|textit|emph)\{([^{}]*)\}/g, "$1")
    .replace(/\\([&%$#_{}])/g, "$1");
}

const sectionAliases = {
  skills: ["Skills", "Key Skills", "Core Skills", "Core Competencies", "Technical Competencies", "Competencies", "Skills & Competencies", "Tools & Technologies", "Technologies"],
  summary: ["Profile", "Professional Profile", "Professional Summary", "Executive Summary", "About", "About Me"],
  experience: ["Experience", "Professional Experience", "Relevant Experience", "Work History", "Employment", "Employment History", "Career History"],
  certifications: ["Certificates", "Certs", "Credentials", "Professional Certifications", "Licenses & Certifications", "Licences & Certifications"],
  education: ["Academic Background", "Qualifications", "Education & Training"],
  projects: ["Technical Projects", "Key Projects", "Notable Projects"],
};

type ResumeSection = keyof typeof sectionAliases;

function normalizeHeading(value: string): string {
  return normalizeATSCheckText(visibleLatexText(value)).replace(/:$/, "").trim();
}

const sectionTitles = Object.fromEntries(Object.entries(sectionAliases).map(([section, aliases]) => {
  const titleKey = `${section}Title` as `${ResumeSection}Title`;
  return [section, new Set([...aliases, ...Object.values(LANGUAGE_PACKS).map(pack => pack[titleKey])].map(normalizeHeading))];
})) as Record<ResumeSection, Set<string>>;
const allSectionTitles = new Set(Object.values(sectionTitles).flatMap(titles => [...titles]));

function findSourceHeadings(body: string) {
  return [...body.matchAll(new RegExp(String.raw`\\section\*?(?:\s*\[[^\]]*\])?\s*${latexArgument}`, "g"))];
}

export function readResumeSections(latex: string) {
  const body = (latex.split(/\\begin\{document\}/i).at(-1) || "").replace(/(?<!\\)%.*$/gm, "");
  const headings = findSourceHeadings(body);
  const sections = new Map<ResumeSection, string>();
  for (const [index, heading] of headings.entries()) {
    const title = normalizeHeading(heading[1]);
    const section = (Object.keys(sectionTitles) as ResumeSection[]).find(key => sectionTitles[key].has(title));
    if (!section) continue;
    const content = body.slice(heading.index + heading[0].length, headings[index + 1]?.index);
    sections.set(section, [sections.get(section), content].filter(Boolean).join("\n"));
  }
  return { body, sections };
}

export function resumeItems(section = ""): string[] {
  return [...section.matchAll(new RegExp(String.raw`\\resumeItem\s*${latexArgument}`, "g"))]
    .map(item => visibleLatexText(item[1]).trim());
}

export function resumeEntries(section = "", command: "resumeSubheading" | "resumeProjectHeading") {
  const count = command === "resumeSubheading" ? 4 : 2;
  const matches = [...section.matchAll(new RegExp(`\\\\${command}\\s*${Array(count).fill(latexArgument).join("\\s*")}`, "g"))];
  return matches.map((match, index) => ({
    fields: match.slice(1).map(visibleLatexText),
    bullets: resumeItems(section.slice(match.index + match[0].length, matches[index + 1]?.index)),
  }));
}

export function verifyResumeInstructions(latex: string, instructions?: string, pdfText?: string): ResumeInstructionCheck[] {
  if (!instructions?.trim()) return [];
  const body = latex.split(/\\begin\{document\}/i).at(-1) || "";
  const headings = findSourceHeadings(body);
  const sourceTitles = headings.map(heading => normalizeHeading(heading[1]));
  const lines = pdfText?.split(/\r?\n/);
  const pdfTitles = lines?.map(normalizeHeading);
  const sourceSectionText = (index: number) => {
    const heading = headings[index];
    return heading ? body.slice(heading.index + heading[0].length, headings[index + 1]?.index) : "";
  };
  const find = (section: ResumeSection) => {
    const titles = sectionTitles[section];
    const sourceIndex = sourceTitles.findIndex(title => titles.has(title));
    if (!pdfTitles || !lines) return { index: sourceIndex, sourceIndex, text: sourceSectionText(sourceIndex) };
    const index = sourceIndex >= 0
      ? pdfTitles.indexOf(sourceTitles[sourceIndex])
      : pdfTitles.findIndex(title => titles.has(title));
    if (index < 0) return { index, sourceIndex, text: "" };
    const end = pdfTitles.findIndex((title, i) => i > index && (sourceTitles.includes(title) || allSectionTitles.has(title)));
    return { index, sourceIndex, text: lines.slice(index + 1, end < 0 ? lines.length : end).join("\n") };
  };
  const checks: ResumeInstructionCheck[] = [];
  const check = (instruction: string, passed: boolean) => checks.push({ instruction, status: passed ? "verified" : "needs_review" });
  const names = { skills: "Technical Skills", certifications: "Certifications", summary: "Summary", experience: "Work Experience", resume: "CV" };
  for (const { section, term } of resumeOmissions(instructions)) {
    const instruction = `Remove ${term} from ${names[section]}`;
    if (section === "resume") {
      check(instruction, !matchesResumeOmission(visibleLatexText(pdfText ?? body), term));
      continue;
    }
    const target = find(section);
    const unidentified = sourceTitles.some((title, index) => !allSectionTitles.has(title) &&
      matchesResumeOmission(visibleLatexText(sourceSectionText(index)), term));
    const verifiedAbsence = target.sourceIndex < 0 && target.index < 0 && !unidentified &&
      (sourceTitles.some(title => allSectionTitles.has(title)) ||
        !matchesResumeOmission(visibleLatexText(pdfText ?? body), term));
    const sourceContainsTerm = matchesResumeOmission(visibleLatexText(sourceSectionText(target.sourceIndex)), term);
    check(instruction, verifiedAbsence ||
      (target.index >= 0 && !sourceContainsTerm && !matchesResumeOmission(visibleLatexText(target.text), term)));
  }
  const declaredSkills = declaredResumeSkills(instructions);
  if (declaredSkills.length) {
    const skillList = visibleLatexText(find("skills").text);
    check(`List declared skills in Technical Skills: ${declaredSkills.join(", ")}`, declaredSkills.every(skill => containsResumeTerm(skillList, skill)));
  }

  const workTerms = experienceKeywords(instructions);
  if (workTerms.length) {
    const work = find("experience");
    const bullets = resumeItems(sourceSectionText(work.sourceIndex));
    const omissions = resumeOmissions(instructions).filter(edit => edit.section === "resume" || edit.section === "experience");
    for (const term of workTerms) {
      if (omissions.some(edit => matchesResumeOmission(term, edit.term))) continue;
      const skill = formatTechnologyName(term);
      check(`Show ${term} in a Work Experience bullet`, bullets.some(bullet => containsWorkSkill(bullet, skill)) &&
        (!lines || containsWorkSkill(visibleLatexText(work.text), skill)));
    }
  }
  for (const project of requestedResumeProjects(instructions)) {
    const section = find("projects");
    const headings = resumeEntries(sourceSectionText(section.sourceIndex), "resumeProjectHeading");
    check(`Include ${project} in Projects`, headings.some(entry => containsResumeTerm(entry.fields[0], project)) &&
      (!lines || containsResumeTerm(visibleLatexText(section.text), project)));
  }

  const format = summaryFormat(instructions);
  if (format) {
    const summary = find("summary");
    const hasBullets = lines ? /^\s*[•●∙‣–−-]\s+/m.test(summary.text) : /\\resumeItem\s*\{|\\begin\{itemize\}/.test(summary.text);
    check(`Format Summary as ${format === "bullets" ? "bullet points" : "a paragraph"}`, Boolean(summary.text.trim()) && hasBullets === (format === "bullets"));
  }
  const summaryText = visibleLatexText(find("summary").text);
  const designation = requestedResumeDesignation(instructions);
  if (designation) {
    const expected = normalizeATSCheckText(designation);
    const sourceHeader = body.slice(0, headings[0]?.index ?? body.length);
    const draftTitle = [...sourceHeader.matchAll(new RegExp(String.raw`\\textbf\s*${latexArgument}`, "g"))]
      .map(match => match[1].match(/^\\large\s+(.+)$/)?.[1])
      .find(Boolean) || "";
    const firstHeading = pdfTitles?.indexOf(sourceTitles[0]) ?? -1;
    const headerLines = lines?.slice(0, firstHeading >= 0 ? firstHeading : 2) || [];
    check(`Use designation: ${designation}`, normalizeATSCheckText(visibleLatexText(draftTitle)) === expected &&
      (!lines || (firstHeading >= 0 || !headings.length) && headerLines.some(line => normalizeATSCheckText(line) === expected)));
  }
  for (const term of requestedSummaryKeywords(instructions)) {
    check(`Explain ${term} in Summary`, containsResumeTerm(summaryText, term));
  }
  const certifications = certificationInstructions(instructions);
  const cert = find("certifications");
  for (const identifier of requestedCertificationIdentifiers(instructions)) {
    check("Include " + identifier + " in Certifications", containsResumeTerm(visibleLatexText(cert.text), identifier));
  }
  if (certifications.omit || certifications.include) {
    if (certifications.omit) check("Remove the Certifications section", cert.sourceIndex < 0 && cert.index < 0);
    else {
      const skills = find("skills").index;
      const education = find("education");
      const beforeEducation = education.index >= 0 ? cert.index < education.index : education.sourceIndex < 0;
      check("Place Certifications between Technical Skills and Education", skills >= 0 && cert.index > skills && beforeEducation && Boolean(cert.text.trim()));
    }
    for (const item of certifications.additions) check(`Include ${item.name} in Certifications`, matchesResumeOmission(visibleLatexText(cert.text), item.name));
  }
  if (!certifications.omit && !certifications.include &&
    /\b(?:certificates?|certif\w*|cerification)\b/i.test(instructions) &&
    /\b(?:add|include|place|put|insert|list|show|restore|have|hold|earned|completed)\b/i.test(instructions)) {
    check("Interpret the requested certification addition", false);
  }
  return checks;
}

function validateSections(text: string, latex: string): string[] {
  const source = latex.split(/\\begin\{document\}/i).at(-1) || "";
  const sections = findSourceHeadings(source);
  if (!sections.length) return [];

  const lines = text.split(/\r?\n/);
  const labels = lines.map(normalizeHeading);
  const indices = sections.map(section => labels.indexOf(normalizeHeading(section[1])));
  const warnings: string[] = [];
  let previous = -1;

  for (const [i, heading] of sections.entries()) {
    const index = indices[i];
    const title = visibleLatexText(heading[1]);
    if (index <= previous) {
      warnings.push(`The extracted PDF omits or misorders the ${title} heading.`);
      continue;
    }
    previous = index;
    const end = indices.find((position, next) => next > i && position > index) ?? lines.length;
    const normalizeSection = (value: string) => normalizeATSCheckText(value).replace(/\s*:\s*/g, ": ");
    const extractedSection = normalizeSection(lines.slice(index + 1, end).join(" "));
    const latexSection = source.slice(heading.index + heading[0].length, sections[i + 1]?.index ?? source.length);
    const items = [...latexSection.matchAll(new RegExp(String.raw`\\resumeItem\s*${latexArgument}`, "g"))]
      .map(match => ({ index: match.index, values: [match[1]] }));
    const paragraph = latexSection.trim().match(new RegExp(String.raw`^\{?\\small\s*${latexArgument}`));
    if (paragraph) items.push({ index: 0, values: [paragraph[1]] });
    for (const match of latexSection.matchAll(new RegExp(String.raw`\\textbf\s*${latexArgument}\s*${latexArgument}`, "g"))) {
      if (match[2].startsWith(":")) items.push({ index: match.index, values: [`${match[1]}${match[2]}`] });
    }
    for (const match of latexSection.matchAll(new RegExp(String.raw`\\resumeSubheading\s*${Array(4).fill(latexArgument).join("\\s*")}`, "g"))) {
      items.push({ index: match.index, values: match.slice(1) });
    }

    let cursor = 0;
    for (const { values } of items.sort((a, b) => a.index - b.index)) {
      for (const value of values) {
        const visible = visibleLatexText(value);
        const expected = normalizeSection(visible);
        if (!expected) continue;
        const position = extractedSection.indexOf(expected, cursor);
        if (position >= 0) cursor = position + expected.length;
        else warnings.push(`The extracted ${title} text omits, splits, or misorders: ${visible.slice(0, 100)}.`);
      }
    }
  }
  return warnings;
}

export function validateATSResumeText(text: string, latexCode: string, profile: CandidateProfile, instructions?: string, draftChecks: ResumeInstructionCheck[] = []): ATSValidationResult {
  const warnings: string[] = [];
  const normalizedText = normalizeATSCheckText(text);
  const visibleTerms = new Set<string>();
  const addIfVisible = (value?: string) => {
    const term = (value || "").trim();
    if (term.length < 2) return;
    const source = latexCode.toLowerCase();
    if (source.includes(term.toLowerCase()) || source.includes(escapeLatex(term).toLowerCase())) {
      visibleTerms.add(term);
    }
  };

  addIfVisible(profile.name);
  if (profile.headerPreferences?.showEmail !== false) addIfVisible(profile.email);
  if (profile.headerPreferences?.showPhone !== false) addIfVisible(profile.phone);
  for (const experience of profile.experience || []) {
    addIfVisible(experience.company);
    addIfVisible(experience.role);
    addIfVisible(experience.startDate);
    addIfVisible(experience.endDate);
  }
  for (const education of profile.education || []) {
    addIfVisible(education.institution);
    addIfVisible(education.degree);
    addIfVisible(education.startDate);
    addIfVisible(education.endDate);
  }
  for (const skills of Object.values(profile.skills || {})) {
    for (const skill of Array.isArray(skills) ? skills : []) addIfVisible(skill);
  }

  const normalizedLength = normalizedText.replace(/\s/g, "").length;
  if (normalizedLength < 80) warnings.push("The extracted PDF text is empty or too short.");
  if (/\(cid:\d+\)|\uFFFD/i.test(text)) warnings.push("The PDF text contains unreadable character placeholders.");

  const missing = [...visibleTerms].filter(term => !normalizedText.includes(normalizeATSCheckText(term)));
  if (missing.length) {
    const shown = missing.slice(0, 5).join(", ");
    const more = missing.length > 5 ? ` and ${missing.length - 5} more` : "";
    warnings.push(`The extracted text omits or splits: ${shown}${more}.`);
  }

  const nonAsciiDateRange = /(?<!\d)(?:19|20)\d{2}(?!\d)[ \t]*[\u2010-\u2015\u2212]|[\u2010-\u2015\u2212][ \t]*(?<!\d)(?:19|20)\d{2}(?!\d)/u;
  if (nonAsciiDateRange.test(text)) warnings.push("At least one date range uses a non-ASCII dash.");
  warnings.push(...validateSections(text, latexCode));
  const instructionChecks = verifyResumeInstructions(latexCode, instructions, text);
  for (const check of draftChecks) {
    if (check.status === "needs_review" && !instructionChecks.some(verified => verified.instruction === check.instruction)) instructionChecks.push(check);
  }
  for (const check of instructionChecks) {
    if (check.status === "needs_review") warnings.push(`Could not verify in the PDF: ${check.instruction}.`);
  }

  return { status: warnings.length ? "warning" : "passed", warnings, ...(instructionChecks.length ? { instructionChecks } : {}) };
}
