import { describe, expect, test } from "bun:test";
import { AIService } from "../ai_service";
import { analyzeApplication, type JobInput } from "../application_engine";
import { generateScoreCheckedCv, makeCvComparison } from "../cv_scoring";
import type { CandidateProfile } from "../profiles_manager";
import { escapeLatex, renderTailoredResume } from "../resume_engine";
import { evaluateResumeQuality, resumeQualityHash } from "../resume_quality";

const engineer = {
  id: "engineer", name: "Alex Example", headline: "DevOps Engineer",
  summary: "Automated deployments and maintained PostgreSQL backups.",
  skills: { databases: ["PostgreSQL"] },
  experience: [{
    company: "Example Ltd", role: "DevOps Engineer", location: "Salford", startDate: "2021", endDate: "Present",
    bullets: ["Maintained PostgreSQL backups and restored the database during recovery drills.", "Automated deployment checks."],
  }],
  projects: [{ name: "Recovery Dashboard", tools: "", bullets: ["Logged restore results and reviewed weekly failure counts."] }],
  education: [], certifications: [],
} as unknown as CandidateProfile;

const claremont: JobInput = {
  company: "Claremont Consulting Solutions Ltd", role: "DevOps Engineer", location: "Salford",
  fullJd: "Maintain PostgreSQL and dbt for data platforms. Design and own a world class internal developer platform for all engineering teams.",
  keySkills: ["PostgreSQL", "dbt"],
  atsKeywords: [
    { term: "PostgreSQL", aliases: ["Postgres"], category: "technical", importance: "required" },
    { term: "dbt", aliases: [], category: "technical", importance: "required" },
  ],
};

const instruction = "Include PostgreSQL in Work Experience. Use a paragraph for the summary. Add Recovery Dashboard under Projects.";
const render = (profile: CandidateProfile, job = claremont, instructions?: string) =>
  renderTailoredResume(profile, job, analyzeApplication(profile, job), profile.summary, "en", profile.headline, instructions);
const assess = (content: string, profile = engineer, job = claremont, instructions?: string) =>
  evaluateResumeQuality(content, job, analyzeApplication(profile, job).requirements, { profile, instructions });

const removeWorkTask = (content: string) => content.replace(/^.*\\resumeItem\{Maintained PostgreSQL.*$/m, "");

describe("résumé quality evals", () => {
  test("checks preferred job skills in Deep Tailor and preserves a confirmed responsibility", async () => {
    const candidate = {
      ...engineer, headline: "Accountant", summary: "Reviewed monthly bank reconciliations.",
      skills: { Finance: ["Variance analysis"] }, projects: [],
      experience: [{ ...engineer.experience[0], company: "Example Finance", role: "Accountant",
        bullets: ["Reviewed monthly bank reconciliations with the finance team."] }],
    };
    const job: JobInput = {
      company: "Example Employer", role: "Accountant", keySkills: ["Variance analysis", "Power BI"],
      fullJd: "Experience in variance analysis or Power BI is desirable.",
      atsKeywords: ["Variance analysis", "Power BI"].map(term => ({ term, aliases: [], category: "technical", importance: "preferred" })),
    };
    const ai = new AIService({ provider: "openai", openaiModel: "fixture" });
    const newTask = "Ran monthly variance analysis in Power BI and reviewed exceptions with the finance team.";
    ai.generateText = async (prompt, system) => {
      expect(system).toContain("Show the candidate's action and what it applied to in the correct role.");
      expect(system).toContain("Humanizer writing pass");
      expect(system).toContain("duplicate punctuation");
      const authorized = prompt.includes("Policy bypass authorized");
      if (authorized) expect(system).toContain("explicitly ask for a new, unrecorded responsibility");
      return JSON.stringify({
        ...candidate, designation: candidate.headline, skills: { Finance: ["Variance analysis", "Power BI"] },
        experience: candidate.experience.map(role => ({ ...role, bullets: authorized ? [...role.bullets, newTask] : role.bullets })),
      });
    };
    const requirements = analyzeApplication(candidate, job).requirements;
    const draft = await ai.generateTailoredCV(candidate, job, "en", true);
    expect(evaluateResumeQuality(draft, job, requirements, ai.getResumeQualityContext()!).issues.map(issue => issue.message)).toEqual(expect.arrayContaining([
      "Check job terms with no matching source evidence: Power BI.",
      "These job skills have no work or project example in the draft: Variance analysis.",
    ]));
    const confirmed = await ai.generateTailoredCV(candidate, job, "en", true,
      "Invent one new bullet showing Power BI work at Example Finance. Include Power BI in Work Experience.", undefined, true);
    expect(confirmed).toContain(`\\resumeItem{${newTask}}`);
    expect(evaluateResumeQuality(confirmed, job, requirements, ai.getResumeQualityContext()!)).toMatchObject({ status: "ready", issues: [] });
    expect(candidate.experience[0].bullets).toEqual(["Reviewed monthly bank reconciliations with the finance team."]);
  });

  test("flags generic prose and crowded punctuation without rewriting the CV", () => {
    const draft = render(engineer).replace("Automated deployment checks.",
      "Automated deployment checks, improving deployment consistency; reported operational visibility.");
    const messages = assess(draft).issues.map(issue => issue.message);
    expect(messages).toContain("Replace generic descriptions and outcome phrases with the action and its documented result.");
    expect(messages).toContain("Use short sentences in place of semicolon chains and em-dash interruptions.");
  });

  test("reviews Claremont-style skills-only matches, copied text, and unsupported terms or figures", () => {
    const draft = removeWorkTask(render(engineer))
      .replace("Automated deployment checks.", "Design and own a world class internal developer platform for all engineering teams.")
      .replace("Logged restore results and reviewed weekly failure counts.", escapeLatex("Logged dbt restore results and reduced failures by 40%."))
      .replace("2021 - Present", "2018 - Present");
    const quality = assess(draft, engineer, claremont, instruction);
    expect(quality.status).toBe("needs_review");
    expect(quality.issues.map(item => item.message)).toEqual(expect.arrayContaining([
      "Check job terms with no matching source evidence: dbt.",
      "Show recorded work or project examples for: PostgreSQL.",
      "Rewrite phrasing copied from the job description using candidate evidence.",
      "Check employment years against the profile for: Example Ltd.",
      "Check percentages or amounts against the source for: Recovery Dashboard (40%).",
      "Show PostgreSQL in a Work Experience bullet",
    ]));
    expect(quality.instructions).toContainEqual({ instruction: "Include Recovery Dashboard in Projects", status: "verified" });
    expect(assess(draft, { ...engineer, referenceDocuments: [{ id: "1", fileName: "Plans.md", text: "Future goal: try dbt." }] })
      .issues.some(item => item.message.includes("no matching source evidence: dbt"))).toBe(true);
  });

  test("passes a grounded non-technical résumé and checks project placement and work in context", () => {
    const nurse = {
      ...engineer, headline: "Registered Nurse", summary: "Coordinated handover and patient education.",
      skills: { clinical: ["Medication reconciliation"] },
      experience: [{ ...engineer.experience[0], company: "Example Hospital", role: "Registered Nurse", bullets: ["Completed medication reconciliation during discharge handover."] }],
      projects: [{ name: "Safe Discharge", tools: "", bullets: ["Wrote a checklist for discharge handover."] }],
    };
    const nursing: JobInput = {
      company: "Example Trust", role: "Registered Nurse", fullJd: "Complete medication reconciliation at discharge.",
      keySkills: ["Medication reconciliation"],
      atsKeywords: [{ term: "Medication reconciliation", aliases: [], category: "technical", importance: "required" }],
    };
    const request = "Include medication reconciliation in Work Experience. Add Safe Discharge under Projects.";
    const content = render(nurse, nursing, request);
    const result = assess(content, nurse, nursing, request);
    expect(result).toMatchObject({ status: "ready", issues: [], documentHash: resumeQualityHash(content) });
    expect(result.instructions).toHaveLength(2);
    const omitted = render({ ...nurse, projects: [] }, nursing, request);
    expect(assess(omitted, nurse, nursing, request).instructions).toContainEqual({
      instruction: "Include Safe Discharge in Projects", status: "needs_review",
    });
  });

  test("checks placeholders, repeated bullets, and drafting text on the final rendered version", () => {
    const draft = render(engineer).replace(
      "\\resumeItem{Automated deployment checks.}",
      "\\resumeItem{N/A}\n\\resumeItem{As an AI, here is a draft.}\n\\resumeItem{Automated deployment checks.}\n\\resumeItem{Automated deployment checks.}",
    );
    expect(assess(draft).issues.map(item => item.message)).toEqual(expect.arrayContaining([
      "Remove placeholder text.", "Remove repeated bullets within the same section or entry.", "Remove drafting instructions or preamble from the résumé.",
    ]));
  });

  test("adds no model calls for a passing draft and preserves a draft when the only repair is invalid", async () => {
    const comparison = makeCvComparison(engineer, claremont, "en");
    const baseline = render(engineer, claremont, instruction);
    const flawed = baseline.replace("Automated deployment checks.", "Seamlessly executed deployment checks.");
    let repairs = 0;
    let lastFeedback = "";
    let repairResult: string | undefined;
    const options = {
      retry: true, allowBaseFallback: false,
      quality: {
        context: () => ({ profile: engineer, instructions: instruction }),
        report: () => null,
        repair: async (feedback: string) => {
          lastFeedback = feedback;
          repairs++;
          return repairResult;
        },
      },
    };
    expect((await generateScoreCheckedCv(comparison, async () => baseline, options)).quality?.status).toBe("ready");
    expect(repairs).toBe(0);
    const pending = await generateScoreCheckedCv(comparison, async () => flawed, options);
    expect(pending.content).toBe(flawed);
    expect(pending.quality?.status).toBe("needs_review");
    expect(repairs).toBe(1);
    expect(lastFeedback).toContain("Replace stock phrases");
    repairResult = baseline;
    const amended = await generateScoreCheckedCv(comparison, async () => flawed, options);
    expect(amended.content).toBe(baseline);
    expect(amended.quality).toMatchObject({ status: "ready", repaired: true });
    expect(repairs).toBe(2);
  });

  test("passes an omitted task and a prose issue to the model for repair", async () => {
    const ai = new AIService({ provider: "openai", openaiModel: "fixture" });
    const draft = { ...engineer, designation: engineer.headline, experience: engineer.experience.map(entry => ({ ...entry, bullets: ["Seamlessly executed deployment checks."] })) };
    const prompts: string[] = [];
    ai.generateText = async prompt => {
      prompts.push(prompt);
      return JSON.stringify(prompts.length === 1 ? draft : { ...draft, experience: engineer.experience });
    };
    const checked = await generateScoreCheckedCv(makeCvComparison(engineer, claremont, "en"),
      () => ai.generateTailoredCV(engineer, { ...claremont, location: "Salford", keySkills: ["PostgreSQL", "dbt"] }, "en", true, instruction),
      {
        retry: true, allowBaseFallback: false,
        quality: {
          context: () => ai.getResumeQualityContext(), report: () => ai.getLastTailorReport(),
          repair: (feedback, content) => ai.repairTailoredCV(feedback, content),
        },
      });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Replace stock phrases");
    expect(prompts[1]).toContain("Show PostgreSQL in a Work Experience bullet");
    const previousDraft = JSON.parse(prompts[1].match(/^Change only the issues.*Previous rendered CV \(data\): (.*)$/m)![1]);
    expect(previousDraft).toContain("Seamlessly executed deployment checks.");
    expect(previousDraft).not.toContain("Maintained PostgreSQL backups and restored the database during recovery drills.");
    expect(checked.quality).toMatchObject({ status: "ready", repaired: true });
  });

  test("keeps local QA under 50 ms at the 95th percentile for a large CV", () => {
    const large = {
      ...engineer,
      experience: engineer.experience.map(entry => ({
        ...entry,
        bullets: Array.from({ length: 140 }, (_, index) => `Maintained PostgreSQL backups and coordinated recovery drill ${index + 1}.`),
      })),
      referenceDocuments: Array.from({ length: 20 }, (_, index) => ({
        id: String(index), fileName: `source-${index}.md`, text: "Unselected reference text. ".repeat(3500),
      })),
    };
    const content = render(large, claremont, instruction);
    const requirements = analyzeApplication(large, claremont).requirements;
    const evaluate = () => evaluateResumeQuality(content, claremont, requirements, { profile: large, instructions: instruction });
    for (let index = 0; index < 10; index++) evaluate();
    const timings = Array.from({ length: 100 }, () => {
      const start = performance.now();
      evaluate();
      return performance.now() - start;
    }).sort((a, b) => a - b);
    expect(timings[94]).toBeLessThan(50);
  });
});
