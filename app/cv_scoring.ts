import { analyzeApplication, analyzeTailoredResume, type ApplicationAnalysis, type JobInput } from "./application_engine";
import type { CandidateProfile } from "./profiles_manager";
import { renderTailoredResume, type SupportedLanguage } from "./resume_engine";
import { requestedResumeDesignation } from "./resume_instructions";
import type { TailorReport } from "./ai_service";
import { evaluateResumeQuality, type ResumeQualityContext, type ResumeQualityReport } from "./resume_quality";

const baseDocuments = new WeakMap<CandidateProfile, Map<SupportedLanguage, string>>();

function baseCvContent(profile: CandidateProfile, language: SupportedLanguage): string {
  let editions = baseDocuments.get(profile);
  if (!editions) baseDocuments.set(profile, editions = new Map());
  const cached = editions.get(language);
  if (cached !== undefined) return cached;
  const instructions = profile.globalResumeInstructions;
  const title = requestedResumeDesignation(instructions) || profile.headline?.trim() ||
    profile.experience?.find(item => item.role?.trim())?.role || "Professional";
  const neutralJob = { company: "", role: title, fullJd: "" };
  const content = renderTailoredResume(profile, neutralJob, analyzeApplication(profile, neutralJob), profile.summary, language, title, instructions);
  editions.set(language, content);
  return content;
}

export function makeCvComparison(profile: CandidateProfile, job: JobInput, language: SupportedLanguage, profileAnalysis = analyzeApplication(profile, job)) {
  const score = (content: string) => analyzeTailoredResume(content, job, profile, profileAnalysis);
  const baseContent = baseCvContent(profile, language);
  const base = { content: baseContent, analysis: score(baseContent) };
  return { base, score, profileAnalysis, profile, job };
}

type CvComparison = ReturnType<typeof makeCvComparison>;
export type CvScoreCheck = { outcome: "recovered" | "kept_base" | "bypassed"; initialScore: number; retryScore?: number };
type CvDraft = {
  content: string;
  analysis: ApplicationAnalysis;
  quality?: ResumeQualityReport;
  tailorReport?: TailorReport | null;
  scoreCheck?: CvScoreCheck;
};
type QualityOptions = {
  context: () => ResumeQualityContext | undefined;
  report: () => TailorReport | null;
  repair: (feedback: string, content: string) => Promise<string | undefined>;
};

export class CvScoreRegression extends Error {}

function describeLoss(reference: ApplicationAnalysis, draft: ApplicationAnalysis): string {
  const lost = reference.requirements.filter(requirement => requirement.status === "matched" &&
    !draft.matchedKeywords.includes(requirement.requirement));
  if (lost.length) {
    return `Missing matches: ${lost.slice(0, 8).map(item => item.requirement).join(", ")}.`;
  }
  const labels = { technical: "role skills", experience: "work examples", behavioral: "professional skills", career: "role alignment" } as const;
  const dimensions = (Object.keys(labels) as Array<keyof typeof labels>)
    .filter(key => draft.dimensions[key].score < reference.dimensions[key].score)
    .map(key => labels[key]);
  return dimensions.length ? `Weaker coverage: ${dimensions.join(", ")}.` : "";
}

export async function generateScoreCheckedCv(
  comparison: CvComparison,
  generate: (feedback?: string) => Promise<string>,
  options: { previousContent?: string; retry: boolean; allowBaseFallback: boolean; bypassScoreGuard?: boolean; quality?: QualityOptions },
): Promise<CvDraft> {
  const { base, score, profile, job, profileAnalysis } = comparison;
  const previous = options.previousContent ? score(options.previousContent) : undefined;
  const usePrevious = previous && previous.overallScore >= base.analysis.overallScore;
  const reference = usePrevious ? previous : base.analysis;
  const label = usePrevious ? "saved CV" : "base CV";
  const assess = (content: string, keptBase = false): CvDraft => {
    const analysis = keptBase ? base.analysis : score(content);
    if (!options.quality) return { content, analysis };
    const tailorReport = keptBase ? null : options.quality.report();
    const context = (!keptBase && options.quality.context()) || { profile, instructions: profile.globalResumeInstructions };
    const quality = evaluateResumeQuality(content, job, profileAnalysis.requirements, context, tailorReport?.instructionChecks);
    return { content, analysis, quality, tailorReport };
  };

  const first = assess(await generate());
  const initialScore = first.analysis.overallScore;
  const passesScore = (draft: CvDraft) => draft.analysis.overallScore >= reference.overallScore;
  const repairIssues = first.quality?.issues.filter(issue => issue.repairable) || [];
  const scoreNeedsRetry = !passesScore(first) && !options.bypassScoreGuard;
  let accepted = first;
  let retry: CvDraft | undefined;
  if (options.retry && (scoreNeedsRetry || repairIssues.length)) {
    const scoreFeedback = scoreNeedsRetry ? [
      `The previous draft scored ${initialScore}% against ${reference.overallScore}% for the ${label}.`,
      describeLoss(reference, first.analysis),
      "Restore relevant skills, concrete tasks and accurate job titles supported by the source CV. Follow the candidate's requested edits. Do not invent evidence or repeat keywords to make up the difference.",
    ].filter(Boolean).join(" ") : "";
    const feedback = [scoreFeedback, ...repairIssues.slice(0, 12).map(issue => issue.message)].filter(Boolean).join("\n");
    const retryContent = repairIssues.length && options.quality
      ? await options.quality.repair(feedback, first.content).catch((error: unknown) => {
        console.warn("Could not repair résumé quality issues:", error);
        return undefined;
      })
      : await generate(feedback);
    if (retryContent) {
      retry = assess(retryContent);
      const firstIssues = first.quality?.issues || [];
      const retryIssues = retry.quality?.issues || [];
      const repairsQuality = repairIssues.length > 0;
      const keepsQuality = retryIssues.every(issue => firstIssues.some(item => item.area === issue.area && item.message === issue.message)) &&
        (!repairsQuality || retryIssues.length < firstIssues.length);
      if (keepsQuality && (passesScore(retry) || options.bypassScoreGuard)) accepted = retry;
    }
  }

  const retryScore = retry?.analysis.overallScore;
  if (accepted !== first && accepted.quality && repairIssues.length) accepted.quality.repaired = true;
  if (passesScore(accepted)) return accepted !== first && scoreNeedsRetry
    ? { ...accepted, scoreCheck: { outcome: "recovered", initialScore, retryScore } } : accepted;
  if (options.bypassScoreGuard) return { ...accepted, scoreCheck: { outcome: "bypassed", initialScore, retryScore } };

  if (options.allowBaseFallback && !usePrevious) {
    return { ...assess(base.content, true), scoreCheck: { outcome: "kept_base", initialScore, retryScore } };
  }

  const best = retry && retry.analysis.overallScore < reference.overallScore && retry.analysis.overallScore > initialScore
    ? retry.analysis : first.analysis;
  throw new CvScoreRegression([
    `The best draft scored ${best.overallScore}%, below the ${label} at ${reference.overallScore}%. The draft was not saved.`,
    describeLoss(reference, best),
  ].filter(Boolean).join(" "));
}
