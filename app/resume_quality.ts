import { createHash } from "node:crypto";
import { profileAtsEvidence, type ApplicationAnalysis, type JobInput } from "./application_engine";
import { atsKeywordKey, indexAtsKeywords } from "./ats_keywords";
import type { CandidateProfile } from "./profiles_manager";
import { isUsableResumeBullet } from "./resume_draft";
import { certificationInstructions, containsWorkSkill, declaredResumeSkills, requestedResumeProjects } from "./resume_instructions";
import { readResumeSections, resumeEntries, resumeItems, verifyResumeInstructions, visibleLatexText, type ResumeInstructionCheck } from "./resume_pdf_validation";
import { formatTechnologyName } from "./taxonomy";

type QualityArea = "instructions" | "evidence" | "writing" | "structure" | "job_match";
export type ResumeQualityIssue = { area: QualityArea; message: string; repairable: boolean };
export type ResumeQualityReport = {
  status: "ready" | "needs_review";
  issues: ResumeQualityIssue[];
  instructions: ResumeInstructionCheck[];
  documentHash: string;
  repaired?: boolean;
};

export const resumeQualityHash = (content: string) => createHash("sha256").update(content).digest("hex");

export type ResumeQualityContext = {
  profile: CandidateProfile;
  instructions?: string;
  bypassPolicy?: boolean;
  reviewJobSkillsInWork?: boolean;
};

const cliche = /\b(?:proven track record|mission-critical|seamlessly executed|cutting-edge|played a pivotal role|best-in-class|results-driven)\b/i;
const stockProse = /\b(?:strong background in|modern (?:[\p{L}-]+ ){0,4}operating model|operational visibility)\b|\b(?:supporting|improving|strengthening|enhancing)\s+(?:consistent delivery|deployment consistency|operational control|repeatable (?:platform )?delivery)\b/iu;
const promptText = /^(?:as an AI|here is (?:the|your|a) (?:draft|r[eé]sum[eé]|cv)|(?:candidate|system|user) instructions\s*:|add (?:the following|these) (?:skills?|projects?|certifications?)\s*:)/i;
const metric = /[£€$]\s*\d+(?:[.,]\d+)*|\b\d+(?:[.,]\d+)*\s*%/g;
const metricValues = (value: string) => (value.match(metric) || []).map(item => item.replace(/\s/g, ""));
const paddedKey = (value: string) => ` ${atsKeywordKey(value)} `;
const years = (value: string) => (value.match(/\b(?:19|20)\d{2}\b/g) || []).join(" ");
const summarise = (items: string[]) => {
  const distinct = [...new Set(items)];
  return distinct.slice(0, 6).join(", ") + (distinct.length > 6 ? ` and ${distinct.length - 6} more` : "");
};

export function evaluateResumeQuality(
  latex: string,
  job: JobInput,
  requirements: ApplicationAnalysis["requirements"],
  context: ResumeQualityContext,
  draftChecks: ResumeInstructionCheck[] = [],
): ResumeQualityReport {
  const { profile, instructions, bypassPolicy, reviewJobSkillsInWork } = context;
  const { body, sections } = readResumeSections(latex);
  const summary = sections.get("summary") || "";
  const work = sections.get("experience") || "";
  const projects = sections.get("projects") || "";
  const skillGroups = /\\textbf\{(?:\\[{}]|[^{}])*\}\{:\s*/g;
  const skills = visibleLatexText((sections.get("skills") || "").replace(skillGroups, "{"));
  const experienceEntries = resumeEntries(work, "resumeSubheading");
  const projectEntries = resumeEntries(projects, "resumeProjectHeading");
  const instructionChecks = verifyResumeInstructions(latex, instructions);
  for (const check of draftChecks) {
    if (check.status === "needs_review" && !instructionChecks.some(item => item.instruction === check.instruction)) instructionChecks.push(check);
  }
  const issues: ResumeQualityIssue[] = [];
  const issue = (area: QualityArea, message: string, repairable = true) => issues.push({ area, message, repairable });

  const sourceEmployment = (profile.experience || []).flatMap(item => item.bullets || []).join("\n");
  const sourceWork = [sourceEmployment, ...(profile.projects || []).flatMap(item => item.bullets || [])].join("\n");
  const wholeSource = [
    ...profileAtsEvidence(profile), profile.sourceResume?.text || "", ...declaredResumeSkills(instructions),
  ].join("\n");
  const sourceKey = paddedKey(wholeSource);
  const sourceWorkKey = paddedKey(sourceWork);
  const concreteWork = [work, projects].flatMap(resumeItems).join("\n");
  const concreteWorkKey = paddedKey(concreteWork);
  const index = indexAtsKeywords(job.atsKeywords);
  const posting = paddedKey(job.fullJd);
  const bodyKey = paddedKey(visibleLatexText(body).replace(/\\[A-Za-z]+/g, " "));
  const skillKey = paddedKey(skills);
  const terms = new Map([...requirements.filter(item => item.category === "technical").map(item => [item.requirement, item.importance] as const),
    ...(job.keySkills || []).map(term => [term, undefined] as const)].reverse());
  const found = (text: string, names: string[]) => names.some(name => name && text.includes(` ${name} `));
  const unsupported: string[] = [];
  const lacksContext: string[] = [];
  const canRestore: string[] = [];
  for (const [term, importance] of terms) {
    const key = atsKeywordKey(term);
    if (!key) continue;
    const keyword = index.get(key);
    const names = [...new Set([key, ...(keyword ? [keyword.term, ...keyword.aliases].map(atsKeywordKey) : [])])];
    const present = found(bodyKey, names);
    if (!present) continue;
    const canonicalSkill = formatTechnologyName(term);
    const supported = found(sourceKey, names) || containsWorkSkill(wholeSource, canonicalSkill);
    if (!bypassPolicy && !supported) unsupported.push(term);
    if ((supported || bypassPolicy) && (reviewJobSkillsInWork || (!bypassPolicy && importance === "required")) && found(skillKey, names) &&
        !found(concreteWorkKey, names) && !containsWorkSkill(concreteWork, canonicalSkill)) {
      if (found(sourceWorkKey, names) || containsWorkSkill(sourceWork, canonicalSkill)) canRestore.push(term);
      else lacksContext.push(term);
    }
  }
  if (unsupported.length) issue("evidence", `Check job terms with no matching source evidence: ${summarise(unsupported)}.`);
  if (canRestore.length) issue("job_match", `Show recorded work or project examples for: ${summarise(canRestore)}.`);
  if (lacksContext.length) issue("job_match", `These ${reviewJobSkillsInWork ? "job" : "required"} skills have no work or project example in the draft: ${summarise(lacksContext)}.`, false);

  if (!/\\begin\{document\}/.test(latex) || !/\\end\{document\}/.test(latex) ||
      ![...sections.values()].some(text => /\p{L}/u.test(visibleLatexText(text).replace(/\\[A-Za-z]+/g, "")))) {
    issue("structure", "The draft has no usable résumé sections.");
  }

  const groups = [resumeItems(summary), ...experienceEntries.map(entry => entry.bullets), ...projectEntries.map(entry => entry.bullets)];
  const lines = [...groups.flat(), ...(!groups[0].length ? [visibleLatexText(summary).replace(/\\small|\\par|[{}]/g, "").trim()].filter(Boolean) : [])];
  if (lines.some(line => !isUsableResumeBullet(line))) issue("writing", "Remove placeholder text.");
  if (groups.some(group => new Set(group.map(atsKeywordKey)).size !== group.length)) issue("writing", "Remove repeated bullets within the same section or entry.");
  if (lines.some(line => cliche.test(line))) issue("writing", "Replace stock phrases with plain descriptions of the work.");
  if (lines.some(line => stockProse.test(line))) issue("writing", "Replace generic descriptions and outcome phrases with the action and its documented result.");
  const keepSemicolons = /\b(?:use|keep|retain|preserve)\s+(?:the\s+)?semicolons?\b/i.test(instructions || "");
  const keepDashes = /\b(?:use|keep|retain|preserve)\s+(?:the\s+)?em[- ]dashes\b/i.test(instructions || "");
  if (lines.some(line => (!keepSemicolons && /;\s*\p{L}/u.test(line)) || (!keepDashes && line.includes("—")))) {
    issue("writing", "Use short sentences in place of semicolon chains and em-dash interruptions.");
  }
  if (lines.some(line => promptText.test(line))) issue("writing", "Remove drafting instructions or preamble from the résumé.");
  if (lines.some(line => {
    const key = atsKeywordKey(line);
    return key.length >= 60 && key.split(" ").length >= 9 && posting.includes(` ${key} `) && !sourceKey.includes(` ${key} `);
  })) issue("writing", "Rewrite phrasing copied from the job description using candidate evidence.");

  const unknownEmployers: string[] = [];
  const changedDates: string[] = [];
  const newMeasurements: string[] = [];
  if (!bypassPolicy) {
    const recordsMetrics = (bullets: string[], recorded: string, label: string) => {
      const allowed = new Set(metricValues(recorded));
      const unknown = bullets.flatMap(metricValues).filter(value => !allowed.has(value));
      if (unknown.length) newMeasurements.push(`${label} (${summarise(unknown)})`);
    };
    for (const { fields: [employer, , role, dates], bullets } of experienceEntries) {
      if (!employer) continue;
      const records = (profile.experience || []).filter(item => atsKeywordKey(item.company) === atsKeywordKey(employer));
      if (!records.length && !found(paddedKey(profile.sourceResume?.text || ""), [atsKeywordKey(employer)])) unknownEmployers.push(employer);
      if (records.length && years(dates) && !records.some(item => years(`${item.startDate} ${item.endDate}`) === years(dates))) changedDates.push(employer);
      const sameRole = records.filter(item => atsKeywordKey(item.role) === atsKeywordKey(role));
      recordsMetrics(bullets, (sameRole.length ? sameRole : records).flatMap(item => item.bullets || []).join("\n"), employer);
    }
    const namedProjects = requestedResumeProjects(instructions).map(atsKeywordKey);
    const unknownProjects: string[] = [];
    for (const { fields: [title], bullets } of projectEntries) {
      const name = title.split(" | ", 1)[0].trim();
      if (!name) continue;
      const record = profile.projects?.find(item => atsKeywordKey(item.name) === atsKeywordKey(name));
      if (!record && !namedProjects.includes(atsKeywordKey(name)) && !found(sourceKey, [atsKeywordKey(name)])) unknownProjects.push(name);
      recordsMetrics(bullets, record ? [record.tools, ...(record.bullets || [])].join("\n") : wholeSource, name);
    }
    if (unknownProjects.length) issue("evidence", `Check projects with no matching source: ${summarise(unknownProjects)}.`);
    const qualifications = [
      ...(profile.certifications || []), ...certificationInstructions(instructions).additions,
    ].map(item => paddedKey(item.name));
    const unknownCredentials = resumeItems(sections.get("certifications")).filter(line => {
      const name = atsKeywordKey(line.split(",", 1)[0]);
      return name && !qualifications.some(value => value.includes(` ${name} `)) && !found(sourceKey, [name]);
    });
    if (unknownCredentials.length) issue("evidence", `Check credentials with no matching source: ${summarise(unknownCredentials)}.`);
    recordsMetrics([visibleLatexText(summary)], wholeSource, "Summary");
  }
  if (unknownEmployers.length) issue("evidence", `Check employers with no matching source: ${summarise(unknownEmployers)}.`);
  if (changedDates.length) issue("evidence", `Check employment years against the profile for: ${summarise(changedDates)}.`);
  if (newMeasurements.length) issue("evidence", `Check percentages or amounts against the source for: ${summarise(newMeasurements)}.`);

  for (const check of instructionChecks) {
    if (check.status === "verified") continue;
    const workTerm = check.instruction.match(/^Show (.+) in a Work Experience bullet$/)?.[1];
    const hasTask = !workTerm || bypassPolicy || containsWorkSkill(sourceEmployment, formatTechnologyName(workTerm));
    issue("instructions", check.instruction, hasTask);
  }
  return { status: issues.length ? "needs_review" : "ready", issues, instructions: instructionChecks, documentHash: resumeQualityHash(latex) };
}
