import { analyzeApplication, analyzeTailoredResume, type ApplicationAnalysis, type JobInput } from "./application_engine";
import type { CandidateProfile } from "./profiles_manager";
import { renderTailoredResume, type SupportedLanguage } from "./resume_engine";
import { requestedResumeDesignation } from "./resume_instructions";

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
  return { base, score, profileAnalysis };
}

type CvComparison = ReturnType<typeof makeCvComparison>;
export type CvScoreCheck = { outcome: "recovered" | "kept_base" | "bypassed"; initialScore: number; retryScore?: number };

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
  options: { previousContent?: string; retry: boolean; allowBaseFallback: boolean; bypassScoreGuard?: boolean },
): Promise<{ content: string; analysis: ApplicationAnalysis; scoreCheck?: CvScoreCheck }> {
  const { base, score } = comparison;
  const previous = options.previousContent ? score(options.previousContent) : undefined;
  const usePrevious = previous && previous.overallScore >= base.analysis.overallScore;
  const reference = usePrevious ? previous : base.analysis;
  const label = usePrevious ? "saved CV" : "base CV";
  const firstContent = await generate();
  const first = score(firstContent);
  if (first.overallScore >= reference.overallScore) return { content: firstContent, analysis: first };
  if (options.bypassScoreGuard) {
    return { content: firstContent, analysis: first, scoreCheck: { outcome: "bypassed", initialScore: first.overallScore } };
  }

  let best = first;
  let retryScore: number | undefined;
  if (options.retry) {
    const feedback = [
      `The previous draft scored ${first.overallScore}% against ${reference.overallScore}% for the ${label}.`,
      describeLoss(reference, first),
      "Restore relevant skills, concrete tasks and accurate job titles supported by the source CV. Follow the candidate's requested edits. Do not invent evidence or repeat keywords to make up the difference.",
    ].filter(Boolean).join(" ");
    const retryContent = await generate(feedback);
    const retry = score(retryContent);
    retryScore = retry.overallScore;
    if (retry.overallScore >= reference.overallScore) {
      return { content: retryContent, analysis: retry, scoreCheck: { outcome: "recovered", initialScore: first.overallScore, retryScore } };
    }
    if (retry.overallScore > first.overallScore) best = retry;
  }

  if (options.allowBaseFallback && !usePrevious) {
    return { ...base, scoreCheck: { outcome: "kept_base", initialScore: first.overallScore, retryScore } };
  }

  throw new CvScoreRegression([
    `The best draft scored ${best.overallScore}%, below the ${label} at ${reference.overallScore}%. The draft was not saved.`,
    describeLoss(reference, best),
  ].filter(Boolean).join(" "));
}
