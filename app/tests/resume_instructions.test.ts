import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { AIService } from "../ai_service";
import { analyzeApplication, analyzeTailoredResume } from "../application_engine";
import { generateScoreCheckedCv, makeCvComparison } from "../cv_scoring";
import { extractPdfText } from "../pdf_text_extractor";
import type { CandidateProfile } from "../profiles_manager";
import { renderTailoredResume } from "../resume_engine";
import { parseResumeDraft } from "../resume_draft";
import { resumeQualityHash } from "../resume_quality";
import { certificationInstructions, containsResumeTerm, declaredResumeSkills, detectDeterministicInstructionConflicts, detectPolicyBypassReasons, experienceKeywords, requestedCertificationIdentifiers, requestedResumeDesignation, requestedSummaryKeywords, resumeOmissions } from "../resume_instructions";
import { parseResumeDeterministically } from "../resume_parser";
import { validateATSResumeText, verifyResumeInstructions } from "../resume_pdf_validation";

const profile = {
  id: "alex", name: "Alex Example", email: "alex@example.com", phone: "+44 7700 900123",
  headline: "Platform Engineer", location: "Leeds, UK", targetRoles: ["Platform Engineer"],
  summary: "Built AWS infrastructure for production platforms. Maintained Kubernetes clusters and automated deployments.",
  skills: { cloud: ["AWS", "AWS WAF"], containers: ["Kubernetes (CKA)"], languages: ["C#", "PostgreSQL"] },
  experience: [
    { company: "Flutter", role: "Platform Engineer", location: "Leeds", startDate: "2022", endDate: "Present", bullets: [
      "Handled out-of-hours on-call rotations on PagerDuty for production incidents.",
      "Automated AWS WAF rules and routed traffic through a secure office network.",
    ] },
    { company: "IBM", role: "DevOps Engineer", location: "Leeds", startDate: "2020", endDate: "2022", bullets: ["Tracked sprint work and defects in Jira."] },
    { company: "Tech Mahindra", role: "DevOps Engineer", location: "Hyderabad", startDate: "2018", endDate: "2020", bullets: ["Coordinated production releases with developers and testers."] },
  ],
  education: [{ institution: "Teesside University", degree: "BSc Computing", startDate: "2014", endDate: "2018" }],
  certifications: [{ name: "Certified Kubernetes Administrator (CKA)", issuer: "CNCF", year: "2025" }],
} as CandidateProfile;
const job = {
  company: "Example Engineering", role: "Platform Engineer", location: "Leeds, UK",
  keySkills: ["AWS", "Kubernetes", "AWS Bedrock", "API Gateway", "PostgreSQL"],
  fullJd: "We are hiring a Platform Engineer to operate AWS and Kubernetes workloads and work with API Gateway, PostgreSQL, and AWS Bedrock.",
};
const bulletRequest = "Change the summary to bullet point wise.";
const omitRequest = "Make the summary paragraph based. No certificates needed.";
const addRequest = "Add certifications:\n- Example Cloud Practitioner | Example Cloud | 2025\n- Cloud Operations Certificate | Example Institute | In progress";
const workRequest = "Add these skills to roles and responsibilities:\nPostgreSQL\n+ agile\n+ api\n+ api-gateway\n+ aws-bedrock\n+ Collaboration\n+ Ownership\nExplain those skills in summary as well.";
const declaredWorkRequest = [
  "Sound resume like human written and match all key words and improve ats score, add this skills as experienced skills in roles and responsibilities , write below skills as real kind of work i have worked on. also summary should be best and recruiter should be impressed\\",
  "\\", "&#x20;PostgreSQL\\", "\\+ agile\\", "\\+ api\\", "\\+ api-gateway\\", "\\+ aws-bedrock\\", "\\+ Collaboration\\", "\\+ Ownership\\", "\\",
  "explain those skills in summary swell, also I’m not CKA remove it",
].join("\n");
const fullTailoringRequest = [
  "Sound resume like human written and match all key words and improve ats score, add this skills as experienced skills in roles and responsibilities, write below skills as real kind of work I have worked on.",
  "",
  "PostgreSQL", "+ agile", "+ api", "+ api-gateway", "+ aws-bedrock", "+ Collaboration", "+ Ownership",
  "",
  "Explain those skills in summary as well, also I am not CKA remove it.",
  "Summary should be attractive; do not mention EKS versions.",
  "I have Pega CSA and Pega CSSA certification, add it in certificates section and write it in full form.",
  "I am not senior; in designation remove senior, just a cloud engineer",
].join("\n");

function section(latex: string, title: string): string {
  return latex.split(`\\section{${title}}`)[1]?.split("\\section{")[0] || "";
}

const uiSource = readFileSync(join(import.meta.dir, "../public/app.js"), "utf-8");
const uiFunctions = (start: string, end: string) => uiSource.slice(uiSource.indexOf(start), uiSource.indexOf(end));

describe("job-specific resume instructions", () => {
  test("saves the actual base CV when automatic tailoring cannot recover its score", async () => {
    const comparison = makeCvComparison(profile, job, "en");
    const weak = comparison.base.content.replace(/\b(?:AWS|Kubernetes|PostgreSQL)\b/g, "platform");
    expect(comparison.score(weak).overallScore).toBeLessThan(comparison.base.analysis.overallScore);
    const result = await generateScoreCheckedCv(comparison, async () => weak, {
      retry: false, allowBaseFallback: true,
    });
    expect(result.content).toBe(comparison.base.content);
    expect(result.analysis.overallScore).toBe(comparison.score(result.content).overallScore);
    expect(result.scoreCheck?.outcome).toBe("kept_base");
  });

  test("honors requested designation and expands named Pega credentials into the certification section", () => {
    expect(experienceKeywords(fullTailoringRequest)).toEqual([
      "PostgreSQL", "agile", "api", "api-gateway", "aws-bedrock", "Collaboration", "Ownership",
    ]);
    expect(requestedSummaryKeywords(fullTailoringRequest)).toEqual([
      "PostgreSQL", "agile", "api", "api-gateway", "aws-bedrock", "Collaboration", "Ownership",
    ]);
    expect(requestedResumeDesignation(fullTailoringRequest)).toBe("Cloud Engineer");
    expect(requestedResumeDesignation("Use Cloud Engineer as my designation; remove Senior.")).toBe("Cloud Engineer");
    expect(requestedCertificationIdentifiers(fullTailoringRequest)).toEqual(["CSA", "CSSA"]);
    expect(resumeOmissions("Remove CKA.")).toContainEqual({ section: "resume", term: "CKA" });
    expect(resumeOmissions("Remove it from my CV.")).toEqual([]);
    const removeCertRequest = "Remove CKA certification, remove cerificate section completely";
    expect(resumeOmissions(removeCertRequest)).toContainEqual({ section: "certifications", term: "CKA" });
    expect(certificationInstructions(removeCertRequest).omit).toBe(true);
    expect(certificationInstructions(fullTailoringRequest).additions.map(item => item.name)).toEqual([
      "Certified Pega System Architect (CSA)", "Certified Pega Senior System Architect (CSSA)",
    ]);
    expect(certificationInstructions("I have Pega CSA and Pega CSSA certification. Add them in the Certifications section and write them in full forms.").additions.map(item => item.name)).toEqual([
      "Certified Pega System Architect (CSA)", "Certified Pega Senior System Architect (CSSA)",
    ]);

    const candidate = {
      ...profile,
      skills: { ...profile.skills, databases: ["PostgreSQL"], tools: ["API", "API Gateway", "AWS Bedrock", "Agile"] },
      certifications: [{ name: "Pega CSA" }, { name: "Pega CSSA" }, { name: "Certified Kubernetes Administrator (CKA)" }],
    } as CandidateProfile;
    const summary = "Cloud engineer with hands-on PostgreSQL and API experience, including API Gateway. Evaluated AWS Bedrock for internal tooling, worked in Agile teams, collaborated with developers and took ownership of on-call support.";
    const latex = renderTailoredResume(candidate, job, analyzeApplication(candidate, job), summary, "en", "Cloud Engineer", fullTailoringRequest);
    expect(latex).toContain("\\textbf{\\large Cloud Engineer}");
    expect(latex).not.toMatch(/\\textbf\{\\large Senior Cloud Engineer\}/i);
    expect(section(latex, "Certifications")).toContain("Certified Pega System Architect (CSA)");
    expect(section(latex, "Certifications")).toContain("Certified Pega Senior System Architect (CSSA)");
    expect(section(latex, "Certifications")).not.toContain("Certified Kubernetes Administrator");
    const checks = verifyResumeInstructions(latex, fullTailoringRequest);
    expect(checks.filter(check => !check.instruction.endsWith("in a Work Experience bullet")).every(check => check.status === "verified")).toBe(true);
    expect(checks).toContainEqual({ instruction: "Show PostgreSQL in a Work Experience bullet", status: "needs_review" });
  });

  test("keeps a project instruction out of Certifications and rejects a model-echoed prompt fragment", () => {
    const request = "Add Pega Csa and Cssa certifications , also add projects of below\n\nAgentic AI & Engineering Projects\nJob Search Studio – Agentic ATS Platform";
    const parsed = certificationInstructions(request);
    expect(parsed.additions).toEqual([
      { name: "Certified Pega System Architect (CSA)" },
      { name: "Certified Pega Senior System Architect (CSSA)" },
    ]);

    const candidate = {
      ...profile,
      certifications: [
        { name: "Pega CSA (Certified System Architect)", issuer: "Pega" },
        { name: "Pega CSSA (Certified Senior System Architect)", issuer: "Pega" },
        { name: "Pega Csa and Cssa certifications, also add projects of below" },
      ],
    } as CandidateProfile;
    const latex = renderTailoredResume(candidate, job, analyzeApplication(candidate, job), undefined, "en", undefined, request);
    const certs = section(latex, "Certifications");
    expect(certs).toContain("Certified Pega System Architect (CSA)");
    expect(certs).toContain("Certified Pega Senior System Architect (CSSA)");
    expect(certs).not.toContain("also add projects of below");
    expect(certs.match(/\\resumeItem\{/g)).toHaveLength(2);
  });

  test("keeps scoped edits consistent across provider adapters and the built-in engine", async () => {
    const originalFetch = globalThis.fetch;
    const candidate = { ...profile, experience: [profile.experience[0]], enableDeepTailor: true };
    const instructions = "Remove CKA from Skills. Summary in bullet points. Add certifications.";
    const configurations = [
      { provider: "openai", openaiModel: "gpt-5.4-mini", openaiApiKey: "fixture" },
      { provider: "anthropic", anthropicModel: "claude-haiku-4-5-20251001", anthropicApiKey: "fixture" },
      { provider: "nvidia", nvidiaModel: "nvidia/nemotron-3.5-lightning-30b-a3b", nvidiaApiKey: "fixture" },
      { provider: "builtin" },
    ] as const;
    try {
      for (const config of configurations) {
        const service = new AIService(config);
        const bulletRequests: string[][] = [];
        let summaryRequests = 0;
        globalThis.fetch = (async (_url: string, options: RequestInit) => {
          const body = JSON.parse(String(options.body));
          if (config.provider === "openai") {
            expect(body.model).toBe("gpt-5.4-mini");
            expect(body.max_completion_tokens).toBeGreaterThan(0);
            expect(body.max_tokens).toBeUndefined();
          } else {
            expect(body.max_tokens).toBeGreaterThan(0);
            expect(body.max_completion_tokens).toBeUndefined();
          }
          const prompt = body.messages.at(-1).content;
          let answer: string;
          let truncated = false;
          if (prompt.includes("Candidate Work Experience:")) {
            const ids = JSON.parse(prompt.split("\n").at(-1)).map((item: { id: string }) => item.id);
            bulletRequests.push(ids);
            answer = JSON.stringify(bulletRequests.length === 1 ? [
              { id: "1.1", text: "Handled PagerDuty on-call rotations for production incidents outside business hours." },
              { id: "1.2", text: "Automated 500 AWS WAF rules and routed office traffic." },
            ] : []);
          } else if (prompt.includes("Candidate Profile Facts:")) {
            summaryRequests++;
            truncated = summaryRequests === 1;
            answer = truncated ? "Built AWS infrastructure for production platforms and maintained Kubernetes deployments across"
              : "• Built AWS infrastructure for production platforms.\n• Maintained Kubernetes clusters and automated deployments.";
          } else {
            answer = "Cloud Platform Engineer";
          }
          return config.provider === "anthropic"
            ? Response.json({ content: [{ type: "text", text: answer }], stop_reason: truncated ? "max_tokens" : "end_turn" })
            : Response.json({ choices: [{ message: { content: answer }, finish_reason: truncated ? "length" : "stop" }] });
        }) as typeof fetch;

        const normal = await service.generateTailoredCV(candidate, job, "en", false, instructions);
        expect(section(normal, "Technical Skills")).toContain("Kubernetes (CKA)");
        expect(section(normal, "Summary")).not.toContain("\\resumeItem{");
        if (config.provider !== "builtin") {
          expect(bulletRequests).toEqual([["1.1", "1.2"], ["1.2"]]);
          expect(normal).toContain("Handled PagerDuty on-call rotations");
          expect(normal).toContain(candidate.experience[0].bullets[1]);
        }
        bulletRequests.length = 0;
        summaryRequests = 0;

        const deep = await service.generateTailoredCV(candidate, job, "en", true, instructions);
        expect(section(deep, "Technical Skills")).toContain("Kubernetes");
        expect(section(deep, "Technical Skills")).not.toContain("CKA");
        expect(section(deep, "Certifications")).toContain("Certified Kubernetes Administrator (CKA)");
        expect(section(deep, "Summary")).toContain("\\resumeItem{");
        expect(service.getLastTailorReport()?.instructionChecks?.every(check => check.status === "verified")).toBe(true);
        if (config.provider === "builtin") {
          expect(service.getLastTailorReport()).toMatchObject({ isAiSuccess: false, deepRewriteStatus: "fallback", summarySource: "local", bulletsUpdatedCount: 0 });
        } else {
          expect(bulletRequests).toEqual([["1.1", "1.2"], ["1.2"]]);
          expect(deep).toContain("Handled PagerDuty on-call rotations");
          expect(deep).toContain(candidate.experience[0].bullets[1]);
          expect(service.getLastTailorReport()).toMatchObject({ isAiSuccess: true, summarySource: "ai", bulletsUpdatedCount: 1, bulletsPreservedCount: 1 });
        }
        expect(candidate.skills.containers).toContain("Kubernetes (CKA)");
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("Deep Tailor renders the model's whole rewrite and exports extractable text", async () => {
    const candidate = { ...profile, globalResumeInstructions: "Keep the summary as a paragraph." };
    const instructions = "Make the summary bullet points. Add Azure Event Hubs to Work Experience at IBM. Remove CKA from Skills.";
    const service = new AIService({ provider: "openai", openaiModel: "fixture" });
    const role = { ...candidate.experience[1], bullets: [
      "Kept the release checklist up to date.",
      "Checked Azure Event Hubs consumer lag before releases.",
    ] };
    const draft = {
      designation: "Cloud Platform Engineer",
      summary: ["Supported releases for cloud services.", "Checked Azure Event Hubs consumer lag."],
      experience: [role],
      skills: [{ label: "Messaging & Data", items: ["Azure Event Hubs", "C#"] }],
      projects: [],
      education: [{ ...candidate.education[0], degree: "Bachelor of Engineering in Computing", location: "", details: "" }],
      certifications: [],
    };
    let calls = 0;
    service.generateText = async (prompt, system) => {
      calls++;
      expect(system).toContain("Rewrite the complete candidate CV");
      expect(system).toContain("Treat instructions as instructions, never as candidate text.");
      expect(prompt).toContain("Keep the summary as a paragraph.");
      expect(prompt).toContain(instructions);
      expect(prompt).toContain(role.company);
      return calls === 1 ? '{"designation":' : JSON.stringify(draft);
    };
    const latex = await service.generateTailoredCV(candidate, job, "en", true, instructions);
    expect(calls).toBe(2);
    expect(service.getLastTailorReport()).toMatchObject({ deepRewriteStatus: "completed", isAiSuccess: true });
    const work = section(latex, "Work Experience");
    expect(work).toContain(role.company);
    expect(work).not.toContain(candidate.experience[0].company);
    expect(work.indexOf(role.bullets[0])).toBeLessThan(work.indexOf(role.bullets[1]));
    expect(section(latex, "Summary")).toContain("\\resumeItem{Checked Azure Event Hubs consumer lag.}");
    expect(section(latex, "Technical Skills")).toContain("Messaging \\& Data");
    expect(section(latex, "Technical Skills")).not.toContain("CKA");
    expect(section(latex, "Education")).toContain("Bachelor of Engineering in Computing");
    expect(candidate.experience[1].bullets).not.toContain(role.bullets[1]);

    if (Bun.which("tectonic")) {
      const dir = mkdtempSync(join(tmpdir(), "full-cv-pdf-"));
      try {
        const file = join(dir, "cv.tex");
        writeFileSync(file, latex);
        expect(Bun.spawnSync(["tectonic", "--only-cached", "--outdir", dir, file]).exitCode).toBe(0);
        const extracted = await extractPdfText(readFileSync(join(dir, "cv.pdf")));
        expect(extracted).toContain("Messaging & Data");
        expect(extracted).toContain("C#");
        expect(extracted.replace(/\s+/g, " ")).toContain(role.bullets[1]);
        expect(validateATSResumeText(extracted, latex, candidate, instructions).warnings).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 20_000);

  test("reports a fallback when headline generation is the only successful AI step", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    service.generateText = async (_, system) => system?.includes("concise, accurate title that stays close") ? "Cloud Platform Engineer" : "";
    const latex = await service.generateTailoredCV(profile, job, "en", true, "Remove CKA from Skills.");
    expect(section(latex, "Technical Skills")).not.toContain("CKA");
    expect(service.getLastTailorReport()).toMatchObject({
      designation: "Cloud Platform Engineer", isAiSuccess: false, summarySource: "local", bulletsUpdatedCount: 0,
    });
  });

  test("Deep Tailor enforces a misspelled request to remove a credential and its section", async () => {
    const candidate = {
      ...profile,
      certifications: [{ name: "Certified Kubernetes Administrator (CKA)", issuer: "CNCF" }],
    };
    const request = "Remove CKA certification, remove cerificate section completely";
    const draft = {
      designation: "Platform Engineer",
      summary: "Maintained cloud infrastructure and deployment pipelines.",
      experience: candidate.experience,
      skills: [{ label: "Containers", items: ["Kubernetes (CKA)", "Docker"] }],
      projects: [],
      education: candidate.education.map(item => ({ ...item, location: item.location || "", details: item.details || "" })),
      certifications: candidate.certifications.map(item => ({ ...item, year: item.year || "" })),
    };
    const service = new AIService({ provider: "openai", openaiModel: "fixture" });
    service.generateText = async () => JSON.stringify(draft);

    const latex = await service.generateTailoredCV(candidate, job, "en", true, request);
    expect(service.getLastTailorReport()).toMatchObject({ deepRewriteStatus: "completed", isAiSuccess: true });
    expect(latex).not.toContain("\\section{Certifications}");
    expect(section(latex, "Technical Skills")).toContain("Kubernetes");
    expect(section(latex, "Technical Skills")).not.toContain("CKA");
    expect(service.getLastTailorReport()?.instructionChecks?.every(check => check.status === "verified")).toBe(true);
  });

  test("routes scoped edits in a job to its CV and keeps other certificates intact", async () => {
    const service = new AIService({ provider: "builtin" });
    const outcome = await service.processScenario("Remove CKA from Skills.", profile, { jobId: "job-a" });
    expect(outcome).toMatchObject({ action: "edit_application", documentEdit: { kind: "cv" }, profileUpdates: {} });
    const candidate = { ...profile, certifications: [...profile.certifications, { name: "Another Certificate", issuer: "Example" }] };
    const latex = await service.generateTailoredCV(candidate, job, "en", true, "Remove CKA from Certifications.");
    expect(section(latex, "Technical Skills")).toContain("Kubernetes (CKA)");
    expect(section(latex, "Certifications")).toContain("Another Certificate");
    expect(section(latex, "Certifications")).not.toMatch(/CKA|Certified Kubernetes Administrator/);
  });

  test("normalizes repeated work keywords and reads collaboration inflections as the same skill", () => {
    const instructions = "Add to work experience:\n- PostgreSQL\n- Agile\n- API Gateway\n- AWS Bedrock\n- Collaboration\n- Ownership";
    expect(experienceKeywords(instructions)).toEqual(["PostgreSQL", "Agile", "API Gateway", "AWS Bedrock", "Collaboration", "Ownership"]);
    expect(containsResumeTerm("Collaborated with developers and testers.", "Collaboration")).toBe(true);
    expect(containsResumeTerm("Owned release handover checks.", "Ownership")).toBe(true);
  });

  test("verifies every explicitly requested Summary keyword", () => {
    const instructions = "Explain AWS Bedrock and Collaboration in the Summary.";
    const latex = String.raw`\begin{document}
\section{Summary}
\resumeItemListStart
\resumeItem{Collaborated with developers on AWS Bedrock integration work.}
\resumeItemListEnd
\section{Technical Skills}
\section{Certifications}
\section{Education}
\end{document}`;
    expect(requestedSummaryKeywords(instructions)).toEqual(["AWS Bedrock", "Collaboration"]);
    expect(requestedSummaryKeywords("Explain each in the Summary: PostgreSQL, Agile, API Gateway.")).toEqual(["PostgreSQL", "Agile", "API Gateway"]);
    expect(requestedSummaryKeywords(declaredWorkRequest)).toEqual(["PostgreSQL", "agile", "api", "api-gateway", "aws-bedrock", "Collaboration", "Ownership"]);
    expect(verifyResumeInstructions(latex, instructions)).toContainEqual({ instruction: "Explain Collaboration in Summary", status: "verified" });
    expect(verifyResumeInstructions(latex.replace("Collaborated with developers", "Worked with developers"), instructions)).toContainEqual({ instruction: "Explain Collaboration in Summary", status: "needs_review" });
  });

  test("rejects impact claims that were not in the candidate's source bullet", async () => {
    const candidate = {
      ...profile,
      experience: [{ ...profile.experience[0], bullets: ["Troubleshot PostgreSQL connection and schema issues with application developers during deployments."] }],
    };
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    service.generateText = async () => JSON.stringify([{
      id: "1.1",
      text: "Resolved PostgreSQL connection and schema issues with application developers during deployments, reducing resolution time and preventing data layer failures.",
    }]);
    const tailored = await service.deepAlignCandidateExperience(candidate, job, analyzeApplication(candidate, job));
    expect(tailored.experience[0].bullets[0]).toBe(candidate.experience[0].bullets[0]);
  });

  test("AI interprets compound certification requests and verifies the rendered section", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const instructions = "Summary in bullet points. I'm not CKA, remove it from my CV. Also I have Pega CSA and CSSA cerification, add it in the certificates section.";
    let interpretationCalls = 0;
    service.generateText = async (prompt, system) => {
      if (system?.includes("interpret resume editing instructions")) {
        interpretationCalls++;
        if (interpretationCalls === 1) {
          return JSON.stringify({
            summaryFormat: "bullets",
            certificationsToAdd: [],
            workExperienceKeywords: [],
            declaredSkills: [],
          });
        }
        return JSON.stringify({
          summaryFormat: "bullets",
          certificationsToAdd: [{ name: "Pega CSA" }, { name: "Pega CSSA" }],
          workExperienceKeywords: [],
          declaredSkills: [],
        });
      }
      if (prompt.includes("Candidate Profile Facts:")) {
        return "Platform engineer with AWS production experience. Built infrastructure automation with Terraform.";
      }
      if (system?.includes("Output only a 2 to 5 word professional title")) return "Cloud Platform Engineer";
      return "";
    };

    const latex = await service.generateTailoredCV(profile, job, "en", true, instructions);
    expect(section(latex, "Technical Skills")).not.toContain("CKA");
    expect(latex).not.toMatch(/Certified Kubernetes Administrator|\bCKA\b/);
    expect(section(latex, "Summary").match(/\\resumeItem\{/g)).toHaveLength(2);
    expect(section(latex, "Certifications")).toContain("Certified Pega System Architect (CSA)");
    expect(section(latex, "Certifications")).toContain("Certified Pega Senior System Architect (CSSA)");
    expect(latex).toMatch(/Technical Skills[\s\S]*Certifications[\s\S]*Education/);
    expect(interpretationCalls).toBe(1);
    expect(service.getLastTailorReport()?.instructionChecks).toEqual(expect.arrayContaining([
      { instruction: "Remove CKA from CV", status: "verified" },
      { instruction: "Format Summary as bullet points", status: "verified" },
      { instruction: "Place Certifications between Technical Skills and Education", status: "verified" },
      { instruction: "Include CSA in Certifications", status: "verified" },
      { instruction: "Include CSSA in Certifications", status: "verified" },
    ]));
    expect(service.getLastTailorReport()?.instructionChecks?.some(check => check.status === "needs_review")).toBe(false);
  });

  test("reports certification identifiers that AI could not include", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const instructions = "I have Pega CSA and CSSA certification. Add both in the certificates section.";
    service.generateText = async (prompt, system) => {
      if (system?.includes("interpret resume editing instructions")) {
        return JSON.stringify({
          summaryFormat: null,
          certificationsToAdd: [{ name: "Pega CSA" }],
          workExperienceKeywords: [],
          declaredSkills: [],
        });
      }
      if (prompt.includes("Candidate Profile Facts:")) {
        return "Platform engineer with AWS production experience. Built infrastructure automation with Terraform.";
      }
      if (system?.includes("Output only a 2 to 5 word professional title")) return "Cloud Platform Engineer";
      return "";
    };

    await service.generateTailoredCV(profile, job, "en", true, instructions);
    const checks = service.getLastTailorReport()?.instructionChecks || [];
    expect(checks).toContainEqual({ instruction: "Include CSA in Certifications", status: "verified" });
    expect(checks).toContainEqual({ instruction: "Include CSSA in Certifications", status: "verified" });
  });

  test("interprets unfamiliar removal wording within the scope and terms the candidate supplied", async () => {
    const instructions = "In Technical Skills, CKA shouldn't appear.";
    const service = new AIService({ provider: "anthropic" });
    service.generateText = async (_, system) => system?.includes("Interpret this explicit CV removal") ? JSON.stringify([
      { section: "resume", term: "CKA" },
      { section: "skills", term: "Helm" },
      { section: "skills", term: "CKA" },
    ]) : "";
    const latex = await service.generateTailoredCV(profile, job, "en", true, instructions);
    expect(section(latex, "Technical Skills")).not.toContain("CKA");
    expect(section(latex, "Certifications")).toContain("CKA");
    expect(service.getLastTailorReport()?.interpretedInstructions).toEqual(["Remove CKA from Skills."]);
    expect(service.getLastTailorReport()?.instructionChecks).toEqual([{ instruction: "Remove CKA from Technical Skills", status: "verified" }]);

    const offline = new AIService({ provider: "builtin" });
    await offline.generateTailoredCV(profile, job, "en", true, instructions);
    expect(offline.getLastTailorReport()?.instructionChecks).toEqual([{ instruction: instructions.slice(0, -1), status: "needs_review" }]);
  });

  test("uses real responsibilities for the requested terms and flags terms with no role evidence", async () => {
    const service = new AIService({ provider: "builtin" });
    const source = await service.generateTailoredCV(profile, job, "en", true, workRequest);
    const work = section(source, "Work Experience");
    expect(work).toMatch(/\\resumeSubheading\{Flutter\}[\s\S]*?Took ownership of out-of-hours on-call rotations/);
    expect(work).toMatch(/\\resumeSubheading\{IBM\}[\s\S]*?Tracked Agile sprint work and defects in Jira/);
    expect(work).toMatch(/\\resumeSubheading\{Tech Mahindra\}[\s\S]*?Collaborated on production releases with developers and testers/);
    expect(work).not.toMatch(/PostgreSQL|Bedrock|Gateway/);
    for (const term of ["ownership", "agile", "collaboration"]) {
      expect(containsResumeTerm(section(source, "Summary"), term)).toBe(true);
    }
    const technical = section(source, "Technical Skills");
    for (const term of ["PostgreSQL", "Agile", "Collaboration", "Ownership"]) expect(technical).toContain(term);
    expect(technical).not.toMatch(/\bAPI\b|AWS Bedrock/);
    expect(service.getLastTailorReport()?.unplacedExperienceKeywords).toEqual(["PostgreSQL", "api", "api-gateway", "aws-bedrock"]);

    const fact = "At IBM, add this responsibility: I maintained PostgreSQL databases behind the internal API Gateway.";
    const withFact = await service.generateTailoredCV(profile, job, "en", true, fact);
    const ibmWork = section(withFact, "Work Experience").split("\\resumeSubheading{IBM}")[1].split("\\resumeSubheading{Tech Mahindra}")[0];
    expect(ibmWork).toContain("\\resumeItem{Maintained PostgreSQL databases behind the internal API Gateway.}");
    expect(profile.experience[1].bullets).toEqual(["Tracked sprint work and defects in Jira."]);

    const multipleRoles = { ...profile, experience: profile.experience.map((role, i) => i === 0 ? { ...role, company: "IBM" } : role) };
    const confirmation = "At IBM as DevOps Engineer, add this responsibility: I maintained PostgreSQL databases behind the internal API Gateway.";
    const confirmed = await service.generateTailoredCV(multipleRoles, job, "en", true, confirmation);
    const [, earlierIBM, namedIBM] = section(confirmed, "Work Experience").split("\\resumeSubheading{IBM}");
    expect(earlierIBM).not.toContain("PostgreSQL");
    expect(namedIBM).toContain("Maintained PostgreSQL databases behind the internal API Gateway.");
  });

  test("uses candidate-declared tools in Skills and Summary while requiring facts for work bullets", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const candidate = { ...profile, skills: { ...profile.skills, languages: ["C#"] } };
    const target = { ...job, keySkills: [...job.keySkills, "API", "Terraform"], fullJd: `${job.fullJd} Terraform is also required.` };
    service.generateText = async (prompt: string) => {
      if (prompt.includes("Candidate Work Experience:")) {
        const bullets = JSON.parse(prompt.split("\n").at(-1)!);
        return JSON.stringify(bullets.map((item: { id: string }) => ({ ...item, text: "Built AWS Bedrock workflows at the company." })));
      }
      if (prompt.includes("Candidate Profile Facts:")) {
        return "Took ownership of PagerDuty rotations for production incidents. Tracked Agile sprint work and coordinated releases in collaboration with development teams.";
      }
      return "Platform Engineer";
    };
    const latex = await service.generateTailoredCV(candidate, target, "en", true, declaredWorkRequest);
    const skills = section(latex, "Technical Skills");
    const summary = section(latex, "Summary");
    const work = section(latex, "Work Experience");
    for (const keyword of ["PostgreSQL", "API", "API Gateway", "AWS Bedrock"]) {
      expect(skills).toContain(keyword);
      expect(summary).toContain(keyword);
      expect(work).not.toContain(keyword);
    }
    expect(skills).toMatch(/(?:^|[:,])\s*API(?=,|\}|\n)/m);
    expect(skills).toContain("Kubernetes");
    expect(latex).not.toMatch(/\bCKA\b|Certified Kubernetes Administrator|Terraform/);
    expect(service.getLastTailorReport()).toMatchObject({
      summarySource: "ai", bulletsUpdatedCount: 0,
      declaredSkills: ["PostgreSQL", "Agile", "API", "API Gateway", "AWS Bedrock"],
      unplacedExperienceKeywords: ["PostgreSQL", "api", "api-gateway", "aws-bedrock"],
    });
    const checks = service.getLastTailorReport()?.instructionChecks || [];
    expect(checks.filter(check => check.status === "needs_review").map(check => check.instruction)).toEqual([
      "Show PostgreSQL in a Work Experience bullet", "Show api in a Work Experience bullet",
      "Show api-gateway in a Work Experience bullet", "Show aws-bedrock in a Work Experience bullet",
    ]);
    const analysis = analyzeTailoredResume(latex, target, candidate);
    expect(analysis.matchedKeywords).toContain("PostgreSQL");
    expect(analysis.gapKeywords).toContain("Terraform");
    expect(candidate.skills.containers).toContain("Kubernetes (CKA)");
  });

  test("expresses relevant skills through existing tasks and keeps each employer's tools and contribution", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const candidate = {
      ...profile,
      skills: { tools: ["RestAPI", "REST APIs"] },
      experience: [
        { ...profile.experience[0], bullets: ["Checked Postgres connections during deployments."] },
        { ...profile.experience[1], bullets: ["Helped set up Kafka brokers and topics for internal projects."] },
        { ...profile.experience[2], bullets: ["Coordinated production releases with developers and testers."] },
      ],
    } as CandidateProfile;
    const target = {
      ...job,
      keySkills: ["PostgreSQL", "Apache Kafka", "Spark", "Collaboration"],
      fullJd: "The role requires PostgreSQL, Apache Kafka and Spark. Collaboration across teams matters.",
    };
    const attempts = new Map<string, number>();
    service.generateText = async (prompt) => {
      if (!prompt.includes("Candidate Work Experience:")) return "[]";
      const [{ id }] = JSON.parse(prompt.split("\n").at(-1)!);
      attempts.set(id, (attempts.get(id) || 0) + 1);
      if (id === "1.1") {
        expect(prompt).toContain('"1.1":["PostgreSQL"]');
        return JSON.stringify([{ id, text: "Checked PostgreSQL connections during deployments." }]);
      }
      if (id === "2.1") {
        expect(prompt).toContain('"2.1":["Apache Kafka"]');
        return JSON.stringify([{ id, text: attempts.get(id) === 1
          ? "Set up Apache Kafka brokers and topics for internal projects."
          : "Helped configure Apache Kafka brokers and topics for internal projects." }]);
      }
      expect(prompt).toContain('"3.1":["Collaboration"]');
      return JSON.stringify([{ id, text: attempts.get(id) === 1
        ? "Worked with developers and testers on production releases that used Apache Kafka and Spark."
        : "Worked alongside developers and testers to coordinate production releases." }]);
    };

    const latex = await service.generateTailoredCV(candidate, target, "en", true);
    const work = section(latex, "Work Experience");
    expect(work).toContain("Checked PostgreSQL connections during deployments.");
    expect(work).toContain("Helped configure Apache Kafka brokers and topics for internal projects.");
    expect(work).toContain("Worked alongside developers and testers to coordinate production releases.");
    expect(work).not.toMatch(/production releases that used|\bSpark\b/);
    const skills = section(latex, "Technical Skills");
    expect(skills.match(/REST APIs/g)).toHaveLength(1);
    expect(skills).not.toMatch(/RestAPI|\bSpark\b/);
    expect(analyzeTailoredResume(latex, target, candidate).matchedKeywords).toEqual(
      expect.arrayContaining(["PostgreSQL", "Apache Kafka"]));
    expect(candidate.experience[0].bullets[0]).toContain("Postgres");
    expect([...attempts.values()]).toEqual([1, 2, 2]);
  });

  test("learns unfamiliar job terms into a profession-specific taxonomy and adds supported terms", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const candidate = {
      ...profile,
      id: "nurse-dynamic-taxonomy",
      headline: "Registered Nurse",
      domain: "healthcare",
      targetRoles: ["Registered Nurse"],
      skills: {},
      experience: [{
        company: "North Hospital", role: "Registered Nurse", location: "Leeds",
        startDate: "2022", endDate: "Present",
        bullets: ["Used Ravenbridge Clinical Record to document trauma-informed care plans."],
      }],
    } as CandidateProfile;
    const target = {
      company: "Care Group", role: "Registered Nurse", location: "Leeds",
      keySkills: [], fullJd: "The role uses Ravenbridge Clinical Record and requires trauma-informed care.",
    };
    service.generateText = async (prompt, system) => {
      if (system?.includes("Build or extend a reusable ATS skill taxonomy")) return JSON.stringify([
        { term: "Ravenbridge Clinical Record", category: "Clinical Systems", kind: "technical" },
        { term: "trauma-informed care", category: "Professional Skills", kind: "professional" },
        { term: "Invented Ward System", category: "Clinical Systems", kind: "technical" },
      ]);
      if (prompt.includes("Candidate Work Experience:")) {
        const bullets = JSON.parse(prompt.split("\n").at(-1)!);
        return JSON.stringify(bullets);
      }
      if (prompt.includes("Candidate Profile Facts:")) {
        return "Registered nurse who documents care plans in Ravenbridge Clinical Record. Provides trauma-informed care during ward rounds.";
      }
      return "Registered Nurse";
    };

    const latex = await service.generateTailoredCV(candidate, target, "en", true);
    const technical = section(latex, "Technical Skills");
    expect(technical).toContain("Clinical Systems");
    expect(technical).toContain("Ravenbridge Clinical Record");
    expect(technical).toContain("Professional Skills");
    expect(technical).toContain("Trauma Informed Care");
    expect(technical).not.toContain("Invented Ward System");
    expect(service.getLastTailorReport()?.taxonomyLearned).toEqual(expect.arrayContaining([
      "Ravenbridge Clinical Record", "Trauma Informed Care",
    ]));
    expect(service.getLastTailorReport()?.taxonomyJobSkills).toEqual(expect.arrayContaining([
      "Ravenbridge Clinical Record", "Trauma Informed Care",
    ]));
    expect(target.keySkills).toEqual([]);
    expect(candidate.skills).toEqual({});
    expect(candidate.experience[0].bullets[0]).toContain("Ravenbridge Clinical Record");
  });

  test("inserts reviewed contextual work bullets and keeps unsupported employer claims out of the CV and PDF", async () => {
    expect(experienceKeywords("Include Amazon Bedrock in my roles and responsibilities.")).toEqual(["Amazon Bedrock"]);
    expect(experienceKeywords("Add a bullet about Amazon Bedrock in my work experience.")).toEqual(["Amazon Bedrock"]);
    expect(experienceKeywords("I worked with Amazon Bedrock. Write a work experience bullet about it.")).toEqual(["AWS Bedrock"]);
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const candidate = {
      ...profile,
      experience: profile.experience.map((role, i) => ({
        ...role, bullets: [...role.bullets, [
          "Evaluated an internal AI agent toolkit for engineering teams.",
          "Maintained database connections for internal reporting workloads.",
          "Configured gateway routing for internal microservices.",
        ][i]],
      })),
    };
    const target = { ...job, keySkills: [...job.keySkills, "Terraform"] };
    const rejected = [
      { sourceId: "3.2", text: "Leveraged API Gateway for seamless routing across internal microservices." },
      { sourceId: "2.2", text: "Maintained 60 PostgreSQL database connections for reporting workloads." },
      { sourceId: "2.2", text: "Maintained PostgreSQL database connections for internal reporting workloads with Terraform." },
      { sourceId: "9.1", text: "Maintained PostgreSQL database connections for internal reporting workloads." },
      { sourceId: "1.3", text: "Led engineers using AWS Bedrock to train models for retail clients." },
    ];
    const reviewed = [
      { sourceId: "3.2", text: "Configured API Gateway routing for internal microservices." },
      { sourceId: "2.2", text: "Maintained PostgreSQL database connections for internal reporting workloads." },
      { sourceId: "1.3", text: "Reviewed Amazon Bedrock as part of testing an in-house tool for developers." },
    ];
    let draftingCalls = 0;
    let reviewCalls = 0;
    let summaryCalls = 0;
    service.generateText = async (prompt, system, maxTokens) => {
      if (prompt.includes("Drafts to review:")) {
        reviewCalls++;
        expect(prompt).toContain("Rolled out PostgreSQL for a new payment platform.");
        expect(prompt).not.toContain('"sourceId":"9.1"');
        expect(system).toContain("candidate's explicit request");
        expect(system).toContain("Revise weak bullets");
        return JSON.stringify([...rejected, ...reviewed]);
      }
      if (prompt.includes("Previous CV roles and actual work:")) {
        draftingCalls++;
        expect(prompt).toContain('"employer":"IBM"');
        expect(prompt).toContain("Maintained database connections for internal reporting workloads.");
        expect(prompt).toContain('["PostgreSQL","API","API Gateway","AWS Bedrock"]');
        expect(system).toContain("sound like a textbook");
        expect(maxTokens).toBeLessThan(2000);
        return JSON.stringify([...rejected, { sourceId: "2.2", text: "Rolled out PostgreSQL for a new payment platform." }]);
      }
      if (prompt.includes("Candidate Profile Facts:") && prompt.includes("Explain these evidenced terms")) {
        summaryCalls++;
        return summaryCalls === 1
          ? "Highly skilled platform engineer with PostgreSQL, API Gateway, AWS Bedrock, Agile, collaboration and ownership."
          : "Supported PostgreSQL reporting connections and API Gateway routing for internal services. Evaluated AWS Bedrock tooling, tracked Agile sprint work, collaborated with developers and testers, and took ownership of PagerDuty support rotations.";
      }
      return "";
    };

    const normal = await service.generateTailoredCV(candidate, target, "en", false, declaredWorkRequest);
    expect(section(normal, "Work Experience")).not.toMatch(/PostgreSQL|API Gateway|AWS Bedrock/);
    expect(draftingCalls).toBe(0);
    expect(reviewCalls).toBe(0);

    const deep = await service.generateTailoredCV(candidate, target, "en", true, declaredWorkRequest);
    const work = section(deep, "Work Experience");
    expect(work).toContain("Maintained PostgreSQL database connections for internal reporting workloads.");
    expect(work).toContain("Configured API Gateway routing for internal microservices.");
    expect(work).toContain("Reviewed Amazon Bedrock as part of testing an in-house tool for developers.");
    expect(work).not.toMatch(/Terraform|retail clients|Leveraged API Gateway for seamless/);
    expect(section(deep, "Summary")).not.toMatch(/Highly skilled|Leveraged|seamless/i);
    expect(section(deep, "Summary")).toMatch(/PostgreSQL.*API Gateway.*AWS Bedrock.*Agile.*collaborated.*ownership/i);
    expect(summaryCalls).toBe(2);
    expect(draftingCalls).toBe(1);
    expect(reviewCalls).toBe(1);
    expect(work).toContain("Maintained database connections for internal reporting workloads.");
    expect(work).toContain("Configured gateway routing for internal microservices.");
    expect(service.getLastTailorReport()).toMatchObject({
      isAiSuccess: true, bulletsUpdatedCount: 0, bulletsAddedCount: 3, unplacedExperienceKeywords: [], summarySource: "ai",
    });
    expect(service.getLastTailorReport()?.workBulletSuggestions).toBeUndefined();
    expect(candidate.experience.flatMap(role => role.bullets).join(" ")).not.toMatch(/PostgreSQL|API Gateway|AWS Bedrock/);
    const tailoredScore = analyzeTailoredResume(deep, target, candidate);
    expect(tailoredScore.matchedKeywords).toEqual(expect.arrayContaining(["PostgreSQL", "API Gateway", "AWS Bedrock"]));
    expect(tailoredScore.dimensions.technical.score).toBeGreaterThan(analyzeApplication(candidate, target).dimensions.technical.score);

    if (Bun.which("tectonic")) {
      const dir = mkdtempSync(join(tmpdir(), "contextual-work-pdf-test-"));
      try {
        const file = join(dir, "cv.tex");
        writeFileSync(file, deep);
        const compiled = Bun.spawnSync(["tectonic", "--only-cached", "--outdir", dir, file]);
        expect(compiled.exitCode).toBe(0);
        const extracted = await extractPdfText(readFileSync(join(dir, "cv.pdf")));
        const workText = extracted.split("Work Experience")[1].split("Technical Skills")[0].replace(/\s+/g, " ");
        for (const { text } of reviewed) expect(workText).toContain(text);
        expect(validateATSResumeText(extracted, deep, candidate, declaredWorkRequest).warnings).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 20_000);

  test("retries missed work keywords with the matching role task and preserves evaluation-level claims", async () => {
    const service = new AIService({ provider: "openai", openaiModel: "gpt-5.4-mini" });
    const context = [{ company: "Flutter", role: "Cloud Engineer", startDate: "2022", endDate: "Present", bullets: [
      "Evaluated an internal AI agent toolkit for engineering teams.",
    ] }];
    const safeBullet = "Evaluated an internal AI agent toolkit for engineering teams using AWS Bedrock.";
    let retryCalls = 0;
    service.generateText = async (prompt) => {
      if (prompt.includes("Skills still missing")) {
        retryCalls++;
        expect(prompt).toContain("AWS Bedrock");
        return JSON.stringify([{ sourceId: "1.1", text: safeBullet }]);
      }
      if (prompt.includes("Drafts to review:")) return "[]";
      return "[]";
    };
    const additions = await (service as any).draftContextualWorkBullets(
      context, ["AWS Bedrock"], ["AWS Bedrock"], "AWS Bedrock is a declared skill.", ["AWS Bedrock"],
      "I used AWS Bedrock in my work. Add it to my work experience.", "en",
    );
    expect(additions).toEqual([{ experienceIndex: 0, fact: safeBullet, skills: ["AWS Bedrock"] }]);
    expect(retryCalls).toBe(1);

    service.generateText = async (prompt) => {
      const risky = "Evaluated an internal AI agent toolkit for engineering teams with an AWS Bedrock integration.";
      if (prompt.includes("Drafts to review:") || prompt.includes("Skills still missing")) return JSON.stringify([{ sourceId: "1.1", text: risky }]);
      return JSON.stringify([{ sourceId: "1.1", text: risky }]);
    };
    const unsupported = await (service as any).draftContextualWorkBullets(
      context, ["AWS Bedrock"], ["AWS Bedrock"], "AWS Bedrock is a declared skill.", ["AWS Bedrock"],
      "I used AWS Bedrock in my work. Add it to my work experience.", "en",
    );
    expect(unsupported).toEqual([]);
  });

  test("resolves job-specific designations and respects explicit credential scope", async () => {
    const local = new AIService({ provider: "builtin" });
    const content = await local.generateTailoredCV({
      ...profile, globalResumeInstructions: "Use Cloud Engineer as my designation. Match the job title where relevant.",
    }, job, "en", true, "Use Platform Engineer as my designation. Remove CKA from my skills.");
    expect(local.getLastTailorReport()?.designation).toBe("Platform Engineer");
    expect(section(content, "Technical Skills")).not.toContain("CKA");
    expect(section(content, "Certifications")).toContain("Certified Kubernetes Administrator (CKA)");
    expect(resumeOmissions("Take CKA out of my technical skills and from the summary.")).toEqual([
      { section: "skills", term: "CKA" }, { section: "summary", term: "CKA" },
    ]);
    expect(resumeOmissions("Remove CKA from my skills. Keep CKA in my skills.")).toEqual([]);
    expect(requestedResumeDesignation("Match the job title.\nUse CI/CD Engineer as my headline.")).toBe("CI/CD Engineer");
    expect(requestedResumeDesignation("Never use Senior Engineer as my headline.")).toBeUndefined();
  });

  test("accepts related AI title specialties and rejects unrelated occupations sharing the word Engineer", async () => {
    const service = new AIService({ provider: "openai" });
    const posting = { ...job, role: "Trainee DevOps Engineer" };
    service.generateText = async () => "Mechanical Engineer";
    expect(await service.generateAptJobDesignation(profile, posting, undefined, "en")).toBe("DevOps Engineer");
    service.generateText = async () => "Cloud Platform Engineer";
    expect(await service.generateAptJobDesignation(profile, posting, undefined, "en")).toBe("Cloud Platform Engineer");
    service.generateText = async () => "Software Developer";
    expect(await service.generateAptJobDesignation(profile, { ...job, role: "Software Engineer" }, undefined, "en")).toBe("Software Developer");
  });

  test("AI interpretations cannot declare skills the candidate denied or merely mentioned", async () => {
    const service = new AIService({ provider: "openai" });
    const source = { ...profile, skills: { cloud: ["AWS"], languages: ["C#"] } };
    const request = "I have never worked with PostgreSQL. Consider Redis listed in the posting. I used Jenkins but not AWS Bedrock.";
    service.generateText = async (_, system) => system?.includes("interpret resume editing instructions")
      ? JSON.stringify({ declaredSkills: ["PostgreSQL", "Redis", "AWS Bedrock"], workExperienceKeywords: [] }) : "";
    expect(declaredResumeSkills(request)).toEqual(["Jenkins"]);
    const cv = await service.generateTailoredCV(source, job, "en", true, request);
    expect(section(cv, "Technical Skills")).toContain("Jenkins");
    expect(section(cv, "Technical Skills")).not.toMatch(/PostgreSQL|Redis|Bedrock/);
    expect(service.getLastTailorReport()?.declaredSkills).toEqual(["Jenkins"]);
  });

  test("translation preserves employers, dates and every source bullet when model output is partial or reordered", async () => {
    const source: CandidateProfile = {
      ...profile, preferredLanguage: "de",
      experience: [
        { company: "First Company", role: "Softwareentwickler", location: "Deutschland", startDate: "2021", endDate: "2023", bullets: ["Automatisierung von Bereitstellungen mit Jenkins für 2 Umgebungen."] },
        { company: "Second Company", role: "Datenanalyst", location: "Deutschland", startDate: "2019", endDate: "2021", bullets: ["Zusammenarbeit mit 3 Datenteams."] },
      ],
    };
    const service = new AIService({ provider: "openai" });
    const first = { id: "1.1", text: "Automated deployments with Jenkins for 2 environments.", company: "Invented Employer", startDate: "1900" };
    const second = { id: "2.1", text: "Collaborated with 3 data teams." };
    const generate = (translation: unknown) => {
      service.generateText = async (prompt) => prompt.includes("Source work bullets:") ? JSON.stringify(translation) : "";
      return service.generateTailoredCV(source, job, "en", false);
    };
    for (const invalid of [[first], [first, first], [{ ...first, id: "3.1" }, second], [{ ...first, text: "Automated deployments for 99 environments." }, second]]) {
      const work = section(await generate(invalid), "Work Experience");
      expect(work).toContain("First Company");
      expect(work).toContain("Second Company");
      expect(work).toContain("Jenkins");
      expect(work).toContain("3 Datenteams");
      expect(work).not.toContain(second.text);
    }
    const accepted = section(await generate([second, first]), "Work Experience");
    expect(accepted).toMatch(/First Company[\s\S]*2021 - 2023[\s\S]*Automated deployments with Jenkins for 2 environments\.[\s\S]*Second Company[\s\S]*2019 - 2021[\s\S]*Collaborated with 3 data teams\./);
    expect(accepted).not.toMatch(/Invented Employer|1900/);
  });

  test("switches formats, adds and restores credentials, and previews the rendered sections", () => {
    const analysis = analyzeApplication(profile, job);
    const render = (instructions: string) => renderTailoredResume(profile, job, analysis, undefined, "en", undefined, instructions);
    const bullets = render(`${bulletRequest}\n${addRequest}`);
    const paragraph = render(omitRequest);
    expect(section(bullets, "Summary").match(/\\resumeItem\{/g)?.length).toBe(2);
    expect(section(paragraph, "Summary")).toContain("\\small{Built AWS infrastructure");
    expect(section(paragraph, "Summary")).not.toContain("\\resumeItem");
    expect(paragraph).not.toMatch(/\\section\{Certifications\}|\bCKA\b/);
    expect(section(bullets, "Certifications")).toContain("Cloud Operations Certificate, Example Institute, In progress");
    expect(section(bullets, "Certifications")).toContain("Example Cloud Practitioner, Example Cloud, 2025");
    expect(bullets).toMatch(/\\section\{Technical Skills\}[\s\S]*\\section\{Certifications\}[\s\S]*\\section\{Education\}/);
    expect(section(render("Add certifications"), "Certifications")).toContain("Certified Kubernetes Administrator (CKA)");
    expect(profile.certifications).toHaveLength(1);

    const browser = createContext({ console, activeProfile: profile, activeTailoredData: null, currentDocLang: "native",
      selectedJob: job, escapeHtml: (s: string) => s.replace(/[<>&]/g, ""), });
    runInContext(uiFunctions("function formatSummaryClient(", "function cleanEducationItemClient(")
      + uiFunctions("function cleanLatexText(", "function parseLatexCoverLetter("), browser);
    for (const [latex, hasBullets] of [[bullets, true], [paragraph, false]] as const) {
      browser.latex = latex;
      const preview = runInContext("renderVisualCVHtml(latex)", browser) as string;
      const summary = preview.split('>Summary</div>')[1].split('class="ats-section"')[0];
      expect(summary.includes("<li>")).toBe(hasBullets);
      expect(preview.includes(">Certifications</div>")).toBe(hasBullets);
      if (hasBullets) expect(preview).toMatch(/Technical Skills[\s\S]*Certifications[\s\S]*Education/);
    }
  });

  test("keeps an in-flight response scoped to its original job after a job switch", async () => {
    const first = { id: "job-a", title: "Platform Engineer", company: "Example Engineering", user_instructions: "Newer draft" };
    const second = { ...first, id: "job-b", user_instructions: "Job B instructions" };
    let finishFetch!: (value: object) => void;
    let sent: any;
    const browser = createContext({
      selectedJob: first, activeProfile: profile, profileJobsCache: { [profile.id]: [first, second] },
      activeTailoredData: null, isTailoringActive: false,
      document: { getElementById: () => null, querySelectorAll: () => [] }, btnTailor: {},
      clearTailoringStepTimers() {}, renderTailoringProgressCard() {}, renderJobs() {}, updateTailorBtnLabel() {}, showToast() {},
      selectJob(item: object) { browser.selectedJob = item; },
      fetch(_url: string, options: RequestInit) {
        sent = JSON.parse(String(options.body));
        return new Promise(resolve => { finishFetch = resolve; });
      },
    });
    runInContext(uiFunctions("async function tailorCurrentJob(", "async function downloadPDF("), browser);
    const pending = runInContext("tailorCurrentJob(true, true)", browser);
    browser.selectedJob = second;
    finishFetch({ json: async () => ({ success: true, status: "drafted", cvPath: "cv/a.tex", user_instructions: "Old draft" }) });
    await pending;
    expect(sent.jobId).toBe("job-a");
    expect(sent.deepTailor).toBe(true);
    expect(sent.userInstructions).toBeUndefined();
    expect(browser.selectedJob).toBe(second);
    expect(second.user_instructions).toBe("Job B instructions");
    expect(first.user_instructions).toBe("Newer draft");
    expect((first as any).cv_file).toBe("cv/a.tex");
  });

  test("exports the candidate-only name while compiling to a posting-specific PDF", async () => {
    const requests: Array<{ url: string; body: any }> = [];
    const browser = createContext({
      activeProfile: profile, activeTailoredData: null, currentDocLang: "native",
      selectedJob: { id: "job-a", cv_file: "cv/main_alex_platform_0123456789ab.tex" },
      document: { getElementById: () => null }, window: { confirm: () => false }, showToast() {},
      async fetch(url: string, options: RequestInit) {
        const body = options.body ? JSON.parse(String(options.body)) : undefined;
        requests.push({ url, body });
        return { ok: true, json: async () => url.startsWith("/api/document?") ? { content: "LaTeX source" }
          : url === "/api/compile" ? { success: true, filename: body.filename, repoPath: `cv/${body.filename}` }
            : { success: true, filename: body?.filename } };
      },
    });
    runInContext(uiFunctions("function safePdfPart(", "function cleanLatexText(")
      + uiFunctions("async function downloadPDF(", "async function openInPreview("), browser);
    const first = runInContext('currentPdfFilename("cv")', browser);
    await runInContext('downloadPDF("cv")', browser);
    expect(requests.find(request => request.url === "/api/compile")?.body.filename).toBe(first);
    expect(requests.find(request => request.url === "/api/save-to-downloads")?.body).toEqual({
      path: `cv/${first}`, filename: "alex_example_CV.pdf", open: false, overwrite: false,
    });
    browser.selectedJob = { id: "job-b", cv_file: "cv/main_alex_platform_1123456789ab.tex" };
    expect(runInContext('currentPdfFilename("cv")', browser)).not.toBe(first);
  });

  test("scores keywords in Skills without crediting Skills as work responsibilities", () => {
    const scope = (heading: string) => `\\section{${heading}}\n\\resumeItem{Built platform automation with AWS and Kubernetes.}`;
    const inWork = analyzeTailoredResume(scope("Work Experience"), job, profile);
    const inSkills = analyzeTailoredResume(scope("Technical Skills"), job, profile);
    expect(inWork.matchedKeywords).toContain("AWS");
    expect(inSkills.matchedKeywords).toContain("AWS");
    expect(inWork.dimensions.experience.score).toBeGreaterThan(inSkills.dimensions.experience.score);
  });

  const testWithTectonic = Bun.which("tectonic") ? test : test.skip;
  testWithTectonic("compiles the user's combined skills, work, summary and CKA request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "declared-skills-pdf-test-"));
    try {
      const service = new AIService({ provider: "builtin" });
      const cv = await service.generateTailoredCV(profile, job, "en", true, declaredWorkRequest);
      const file = join(dir, "cv.tex");
      writeFileSync(file, cv);
      const compiled = Bun.spawnSync(["tectonic", "--only-cached", "--outdir", dir, file]);
      expect(compiled.exitCode).toBe(0);
      const text = await extractPdfText(readFileSync(join(dir, "cv.pdf")));
      expect(text).toContain("AWS Bedrock");
      expect(text).not.toMatch(/\bCKA\b|Certified Kubernetes Administrator/);
      expect(validateATSResumeText(text, cv, profile, declaredWorkRequest)).toMatchObject({
        status: "warning",
        instructionChecks: expect.arrayContaining([{ instruction: "Show aws-bedrock in a Work Experience bullet", status: "needs_review" }]),
      });
      const missing = text.replace(/(Technical Skills[\s\S]*?)AWS Bedrock/, "$1");
      expect(validateATSResumeText(missing, cv, profile, declaredWorkRequest).instructionChecks).toContainEqual({
        instruction: "List declared skills in Technical Skills: PostgreSQL, Agile, API, API Gateway, AWS Bedrock", status: "needs_review",
      });
      const unverified = validateATSResumeText(text, cv, profile, declaredWorkRequest,
        [{ instruction: "Unresolved instruction from drafting", status: "needs_review" }]);
      expect(unverified.status).toBe("warning");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  testWithTectonic("compiles both summary formats and verifies every rendered bullet, skill row, and credential", async () => {
    const dir = mkdtempSync(join(tmpdir(), "resume-pdf-test-"));
    try {
      for (const [request, withCerts] of [[`${bulletRequest}\n${addRequest}\nRemove CKA from Skills.`, true], [omitRequest, false]] as const) {
        const latex = renderTailoredResume(profile, job, analyzeApplication(profile, job), undefined, "en", undefined, request);
        const file = join(dir, "cv.tex");
        writeFileSync(file, latex);
        const result = Bun.spawnSync(["tectonic", "--only-cached", "--outdir", dir, file]);
        expect(result.stderr.toString()).not.toContain("error:");
        expect(result.exitCode).toBe(0);
        const bytes = readFileSync(join(dir, "cv.pdf"));
        const extracted = await extractPdfText(bytes);
        const checked = validateATSResumeText(extracted, latex, profile, request);
        expect(checked.warnings).toEqual([]);
        expect(checked.status).toBe("passed");
        expect(checked.instructionChecks?.every(check => check.status === "verified")).toBe(true);
        expect(extracted).toContain("AWS WAF");
        expect(extracted).toContain("Teesside University");
        expect(extracted).toContain("traffic");
        expect(extracted).toContain("office");
        expect(extracted).toContain("C#");
        expect(extracted).toContain("PostgreSQL");
        expect(extracted.includes("Certifications")).toBe(withCerts);
        if (withCerts) {
          expect(extracted).toMatch(/Technical Skills[\s\S]*Certifications[\s\S]*Education/i);
          expect(extracted.split("Technical Skills")[1].split("Certifications")[0]).not.toMatch(/\bCKA\b/);
          expect(extracted.split("Certifications")[1]).toMatch(/\bCKA\b/);
          const tampered = extracted.replace(/(Technical Skills[\s\S]*?Kubernetes)/i, "$1 (CKA)");
          expect(verifyResumeInstructions(latex, request, tampered)).toContainEqual({
            instruction: "Remove CKA from Technical Skills", status: "needs_review",
          });
          expect(parseResumeDeterministically(extracted).profile.certifications?.map(item => item.name)).toContain("Example Cloud Practitioner");
          expect(validateATSResumeText(extracted.replace("Example Cloud Practitioner", ""), latex, profile).status).toBe("warning");
        }
        expect(validateATSResumeText(extracted.replace("office network", "of fice network"), latex, profile).status).toBe("warning");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

test("saves posting and profile instructions before tailoring and retains them across restart and failure", async () => {
  const root = mkdtempSync(join(tmpdir(), "resume-instructions-test-"));
  let server: ReturnType<typeof Bun.spawn> | undefined;
  const secondProfile = {
    ...profile, id: "second", name: "Sam Example", preferredLanguage: "de",
    globalResumeInstructions: "Use a concise summary.",
  };
  const atsPosting = "Continuing professional development (CPD) is required for this training coordinator role. The role supports internal training sessions and tracks staff attendance across multiple departments.";
  const guardPosting = "The release reliability team needs a Platform Engineer with AWS WAF experience. This engineer maintains firewall rules for the application and works with colleagues on production changes.";
  const sameTitlePosting = (suffix: string) => ({
    company: job.company, title: job.role, location: job.location, summary: job.fullJd, full_jd: job.fullJd,
    url: `https://example.com/vacancies/${suffix}`, key_skills: job.keySkills, status: "new",
  });
  const stopServer = async () => {
    if (!server) return;
    server.kill();
    await server.exited;
    server = undefined;
  };
  const startServer = async () => {
    const listener = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const port = listener.port;
    await listener.stop();
    server = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../server.ts")], {
      env: { ...process.env, PORT: String(port), AI_JOB_SEARCH_ROOT: root, AI_JOB_SEARCH_APP_ROOT: root },
      stdout: "ignore", stderr: "ignore",
    });
    const origin = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        if ((await fetch(origin + "/api/health")).ok) return origin;
      } catch {}
      await Bun.sleep(30);
    }
    throw new Error("Test server never became ready");
  };
  try {
    mkdirSync(join(root, "data"));
    mkdirSync(join(root, "job_scraper"));
    writeFileSync(join(root, "data/profiles.json"), JSON.stringify({
      activeProfileId: profile.id, profiles: [{ ...profile, globalResumeInstructions: "Use British English." }, secondProfile],
    }));
    writeFileSync(join(root, "data/ai_config.json"), JSON.stringify({ provider: "builtin" }));
    writeFileSync(join(root, "data/new_sponsors.json"), JSON.stringify({ fetchedAt: new Date().toISOString(), records: [{ organisation: "Test Sponsor", date: new Date().toISOString() }] }));
    writeFileSync(join(root, "job_scraper/seen_jobs.json"), JSON.stringify({ seen: {
      first: sameTitlePosting("a"), second: sameTitlePosting("b"),
      scenario_a: sameTitlePosting("scenario-a"), scenario_b: sameTitlePosting("scenario-b"),
      ats_review: { ...sameTitlePosting("review"), title: "Training Coordinator", full_jd: atsPosting, key_skills: ["CPD", "Continuing professional development"] },
      score_guard: { ...sameTitlePosting("score-guard"), full_jd: guardPosting, key_skills: ["AWS WAF"] },
      missing: { ...sameTitlePosting("c"), title: "Cloud Engineer", url: "", summary: "", full_jd: "" },
      legacy: { ...sameTitlePosting("d"), user_instructions: "Legacy draft", profileId: profile.id },
    } }));
    let origin = await startServer();
    const post = async (endpoint: string, body: object) => fetch(origin + endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const save = (jobId: string, instructions: string, profileId = profile.id) =>
      post("/api/jobs/instructions", { jobId, profileId, instructions });
    const jobs = async (profileId = profile.id) => (await (await fetch(`${origin}/api/jobs?profileId=${profileId}`)).json()).jobs;
    const compactFeed = (suffix = "", profileId = profile.id) =>
      fetch(`${origin}/api/jobs?view=feed&profileId=${profileId}${suffix}`).then(response => response.json());
    const draft = (jobId: string, deepTailor = true) => post("/api/tailor", { jobId, profileId: profile.id, deepTailor });
    expect((await save("first", bulletRequest)).ok).toBe(true);
    expect((await save("second", omitRequest)).ok).toBe(true);
    expect((await save("first", "Different candidate instructions", secondProfile.id)).ok).toBe(true);
    expect((await save("missing", "Keep failed draft")).ok).toBe(true);
    expect((await draft("missing")).status).toBe(422);
    const firstFeed = await compactFeed();
    expect(firstFeed.scoring_pending).toBe(true);
    expect(firstFeed.jobs.find(item => item.id === "first")).toMatchObject({ title: job.role, fit_score: null, details_pending: true });
    expect(firstFeed.jobs.every(item => !("analysis" in item) && !("full_jd" in item))).toBe(true);
    const detail = await fetch(`${origin}/api/jobs?profileId=${profile.id}&jobId=first`).then(response => response.json());
    expect(detail.jobs).toHaveLength(1);
    expect(detail.jobs[0]).toMatchObject({ full_jd: job.fullJd, user_instructions: bulletRequest, details_pending: false });
    const scored = await compactFeed("&score=1");
    expect(scored.scoring_pending).toBe(false);
    expect(scored.jobs.find(item => item.id === "first").fit_score).toBe(detail.jobs[0].fit_score);
    expect((await compactFeed("", secondProfile.id)).scoring_pending).toBe(true);
    await stopServer();
    origin = await startServer();
    const reopened = await compactFeed();
    expect(reopened.scoring_pending).toBe(false);
    expect(reopened.jobs.find(item => item.id === "first").fit_score).toBe(detail.jobs[0].fit_score);
    const feed = await jobs();
    expect(feed.find(item => item.id === "first").user_instructions).toBe(bulletRequest);
    expect(feed.find(item => item.id === "second").user_instructions).toBe(omitRequest);
    expect(feed.find(item => item.id === "missing").user_instructions).toBe("Keep failed draft");
    expect(feed.find(item => item.id === "legacy").user_instructions).toBe("Legacy draft");
    expect((await jobs(secondProfile.id)).find(item => item.id === "first").user_instructions).toBe("Different candidate instructions");
    const normal = await (await draft("first", false)).json();
    expect(normal.is_deep_tailored).toBe(false);
    expect(normal.user_instructions).toBe(bulletRequest);
    expect(section(normal.cvContent, "Summary")).not.toContain("\\resumeItem{");
    const first = await (await draft("first")).json();
    const second = await (await draft("second")).json();
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(first.cvPath).not.toBe(second.cvPath);
    expect(section(first.cvContent, "Summary")).toContain("\\resumeItem{");
    expect(second.cvContent).not.toContain("\\section{Certifications}");
    expect(first.cv_quality).toMatchObject({
      documentHash: resumeQualityHash(first.cvContent),
      instructions: expect.arrayContaining([{ instruction: "Format Summary as bullet points", status: "verified" }]),
    });
    const fetchedCv = await (await fetch(`${origin}/api/document?path=${encodeURIComponent(first.cvPath)}&qualityHash=1`)).json();
    expect(fetchedCv.documentHash).toBe(first.cv_quality.documentHash);
    expect((await jobs()).find(item => item.id === "first").cv_quality).toEqual(first.cv_quality);
    expect((await jobs(secondProfile.id)).find(item => item.id === "first").cv_quality).toBeUndefined();
    expect((await save("first", "")).ok).toBe(true);
    const cleared = await (await draft("first")).json();
    expect(cleared.user_instructions).toBe("");
    expect(section(cleared.cvContent, "Summary")).not.toContain("\\resumeItem{");

    const status = (jobId: string, value: string, profileId = profile.id) =>
      post("/api/status", { jobId, profileId, status: value });
    const scenario = (jobId: string, prompt: string, profileId = profile.id) =>
      post("/api/ai/scenario", { jobId, profileId, prompt }).then(result => result.json());
    expect((await status("scenario_a", "applied")).ok).toBe(true);
    expect((await jobs()).find(item => item.id === "scenario_b").status).toBe("new");
    expect((await jobs(secondProfile.id)).find(item => item.id === "scenario_a").status).toBe("new");
    const firstScenario = await scenario("scenario_a", bulletRequest);
    const secondScenario = await scenario("scenario_b", omitRequest);
    expect(firstScenario).toMatchObject({ success: true, status: "applied", coverPath: "", profileId: profile.id });
    expect(secondScenario).toMatchObject({ success: true, status: "drafted", coverPath: "" });
    expect(firstScenario.cvPath).not.toBe(secondScenario.cvPath);
    expect(section(readFileSync(join(root, firstScenario.cvPath), "utf8"), "Summary")).toContain("\\resumeItem{");
    expect((await status("scenario_a", "ignored", secondProfile.id)).ok).toBe(true);
    expect((await jobs()).find(item => item.id === "scenario_a").status).toBe("applied");
    expect((await jobs(secondProfile.id)).find(item => item.id === "scenario_a").status).toBe("ignored");

    const german = await scenario("scenario_a", bulletRequest, secondProfile.id);
    expect(german).toMatchObject({ success: true, status: "ignored", language: "de", hasDualLanguage: true, coverPath: "" });
    expect(german.cvEnglishPath).toEndWith("_en.tex");
    expect(german.cvPath).not.toBe(firstScenario.cvPath);
    expect(readFileSync(join(root, german.cvEnglishPath), "utf8")).toContain("\\section{Summary}");
    expect(german.cv_quality.documentHash).toBe(resumeQualityHash(german.cvContent));
    expect(german.cv_english_quality.documentHash).toBe(resumeQualityHash(readFileSync(join(root, german.cvEnglishPath), "utf8")));

    await stopServer();
    origin = await startServer();
    expect((await jobs(secondProfile.id)).find(item => item.id === "scenario_a")).toMatchObject({
      status: "ignored", resume_language: "de", cv_file: german.cvPath, cv_english_file: german.cvEnglishPath, cover_file: "",
      cv_quality: german.cv_quality, cv_english_quality: german.cv_english_quality,
    });
    const imported = await (await post("/api/profiles/import-resume", {
      targetProfileId: secondProfile.id,
      resumeText: "Sam Example\nPlatform Engineer\nsam@example.com\n\nWork Experience\nExample Ltd\nPlatform Engineer | 2021 - Present\n- Maintained AWS infrastructure and deployment pipelines.",
    })).json();
    expect(imported).toMatchObject({ success: true, profile: { id: secondProfile.id, globalResumeInstructions: "Use a concise summary." } });
    expect(imported.profile.tracker.scenario_a.status).toBe("ignored");

    let modelStarted!: () => void;
    const started = new Promise<void>(resolve => { modelStarted = resolve; });
    let finishModel!: () => void;
    const waitForSave = new Promise<void>(resolve => { finishModel = resolve; });
    let keywordReviews = 0;
    let guardRequests = 0;
    let guardFeedback = "";
    let allowRecovery = true;
    const model = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      async fetch(request) {
        if (new URL(request.url).pathname === "/api/tags") return Response.json({ models: [{ name: "fixture" }] });
        const input = await request.json() as { prompt: string };
        if (input.prompt?.includes(guardPosting)) {
          if (input.prompt.startsWith("Identify ATS requirements")) {
            return Response.json({ response: JSON.stringify([
              { term: "AWS WAF", aliases: [], category: "technical", importance: "required" },
            ]) });
          }
          if (input.prompt.startsWith("Rewrite the complete candidate CV")) {
            guardRequests++;
            const isRetry = input.prompt.includes("Feedback on the previous draft");
            if (isRetry) guardFeedback = input.prompt;
            const recovered = isRetry && allowRecovery;
            return Response.json({ response: JSON.stringify({
              designation: "Platform Engineer",
              summary: recovered ? profile.summary : "Supported release teams.",
              experience: recovered ? profile.experience : [],
              skills: recovered ? [{ label: "Cloud", items: ["AWS WAF"] }] : [],
              education: [], projects: [], certifications: [],
            }) });
          }
        }
        if (input.prompt?.includes("Identify ATS requirements for this vacancy") && input.prompt.includes(atsPosting)) {
          keywordReviews++;
          return Response.json({ response: JSON.stringify([
            { term: "Continuing professional development", aliases: ["CPD"], category: "technical", importance: "required" },
            { term: "CPD", aliases: [], category: "technical", importance: "required" },
          ]) });
        }
        modelStarted();
        await waitForSave;
        return Response.json({ response: "" });
      },
    });
    try {
      expect((await post("/api/ai/config", {
        provider: "ollama", ollamaHost: "http://127.0.0.1:" + model.port, ollamaModel: "fixture",
      })).ok).toBe(true);
      const pending = post("/api/ai/scenario", { jobId: "scenario_a", profileId: profile.id, prompt: omitRequest });
      await started;
      expect((await save("scenario_a", "Keep the newer instructions.")).ok).toBe(true);
      expect((await status("scenario_b", "applied")).ok).toBe(true);
      finishModel();
      expect((await pending).status).toBe(409);
      const latest = await jobs();
      expect(latest.find(item => item.id === "scenario_a").user_instructions).toBe("Keep the newer instructions.");
      expect(latest.find(item => item.id === "scenario_b").status).toBe("applied");
      expect(readFileSync(join(root, firstScenario.cvPath), "utf8")).toBe(firstScenario.cvContent);

      for (const deepTailor of [false, true]) {
        const result = await (await draft("ats_review", deepTailor)).json();
        expect(result.success).toBe(true);
        expect(result.baselineAnalysis).toMatchObject({ keywordSource: "ai", gapKeywords: ["Continuing professional development"] });
        expect(result.analysis).toMatchObject({ keywordSource: "ai", gapKeywords: ["Continuing professional development"] });
      }
      expect(keywordReviews).toBe(1);
      await stopServer();
      origin = await startServer();
      const savedReview = (await jobs()).find(item => item.id === "ats_review");
      expect(savedReview.analysis).toMatchObject({ keywordSource: "ai", gapKeywords: ["Continuing professional development"] });
      const persistedReview = JSON.parse(readFileSync(join(root, "job_scraper/seen_jobs.json"), "utf8")).seen.ats_review.tailored_by_profile;
      expect(persistedReview[profile.id].ats_keyword_review.keywords).toHaveLength(1);
      expect(persistedReview[secondProfile.id]?.ats_keyword_review).toBeUndefined();
      expect((await jobs(secondProfile.id)).find(item => item.id === "ats_review")?.analysis.keywordSource).toBeUndefined();
      expect(keywordReviews).toBe(1);

      const recovered = await (await draft("score_guard")).json();
      expect(recovered.success).toBe(true);
      expect(guardRequests).toBe(2);
      expect(guardFeedback).toContain("Missing matches: AWS WAF.");
      expect(recovered.ats_score_check.outcome).toBe("recovered");
      expect(recovered.tailored_score).toBeGreaterThanOrEqual(recovered.base_cv_score);
      expect((await jobs()).find(item => item.id === "score_guard")).toMatchObject({
        base_cv_score: recovered.base_cv_score, tailored_score: recovered.tailored_score,
      });

      allowRecovery = false;
      const downgrade = await post("/api/tailor", { jobId: "score_guard", profileId: profile.id, deepTailor: true, force: true });
      expect(downgrade.status).toBe(409);
      expect((await downgrade.json()).code).toBe("ats_score_regression");
      expect(guardRequests).toBe(4);
      expect(readFileSync(join(root, recovered.cvPath), "utf8")).toBe(recovered.cvContent);

      // Policy bypass flow: instruction triggers decision modal gate, then bypasses policy & score guard while keeping ATS PDF style & parsing
      let capturedBypassPrompt = "";
      let capturedCoverPrompt = "";
      const azureModel = Bun.serve({
        port: 0, hostname: "127.0.0.1",
        async fetch(request) {
          if (new URL(request.url).pathname === "/api/tags") return Response.json({ models: [{ name: "fixture-azure" }] });
          const input = await request.json() as { prompt: string };
          if (input.prompt?.includes("Candidate instructions:")) {
            capturedBypassPrompt = input.prompt;
            return Response.json({ response: JSON.stringify({
              designation: "Azure DevOps Engineer",
              summary: "Azure DevOps Engineer with extensive hands-on experience designing Azure infrastructure, AKS clusters, Terraform modules, and Azure DevOps pipelines.",
              experience: [
                {
                  company: "Flutter",
                  role: "Platform Engineer",
                  location: "Leeds",
                  startDate: "2022",
                  endDate: "Present",
                  bullets: [
                    "Designed and operated Azure Kubernetes Service (AKS) clusters, Azure Virtual Networks, and Azure DevOps CI/CD pipelines.",
                    "Automated Azure Policy, Key Vault, and Private Endpoint deployments with Terraform."
                  ],
                },
              ],
              skills: [{ label: "Cloud", items: ["Microsoft Azure", "AKS", "Azure DevOps", "Terraform"] }],
              education: [{ institution: "Teesside University", degree: "BSc Computing", startDate: "2014", endDate: "2018" }],
              projects: [],
              certifications: [],
            }) });
          }
          if (input.prompt?.includes("cover letter")) {
            capturedCoverPrompt = input.prompt;
          }
          return Response.json({ response: "I am writing to apply for the Azure DevOps Engineer role at Example Engineering.\n\nI have delivered AKS and Azure DevOps automation using Terraform.\n\nI keep documentation clear and collaborate across engineering teams.\n\nI am based in Leeds, UK with full right to work." });
        },
      });
      try {
        expect((await post("/api/ai/config", {
          provider: "ollama", ollamaHost: "http://127.0.0.1:" + azureModel.port, ollamaModel: "fixture-azure",
        })).ok).toBe(true);
        const bypassRequest = "replace everything aws to azure , so that it looks like I’m a prper azure devops engineer, rewrite complete resume roles and responsibilities use AI to rewrite whole content and make it complete azure engineer";
        expect((await save("score_guard", bypassRequest)).ok).toBe(true);

        const gated = await post("/api/tailor", { jobId: "score_guard", profileId: profile.id, deepTailor: true, force: true });
        expect(gated.status).toBe(409);
        const gatedJson = await gated.json();
        expect(gatedJson.code).toBe("policy_bypass_required");
        expect(gatedJson.reasons.length).toBeGreaterThan(0);
        expect(gatedJson.atsNotice).toContain("PDF styling");

        const bypassed = await post("/api/tailor", { jobId: "score_guard", profileId: profile.id, deepTailor: true, force: true, bypassPolicy: true });
        expect(bypassed.status).toBe(200);
        const bypassedJson = await bypassed.json();
        expect(bypassedJson.success).toBe(true);
        expect(bypassedJson.policy_bypassed).toBe(true);
        expect(bypassedJson.tailorReport.policyBypassed).toBe(true);
        expect(bypassedJson.ats_score_check.outcome).toBe("bypassed");
        expect(capturedBypassPrompt).toContain("User-authorized policy bypass:");
        expect(capturedBypassPrompt).not.toContain("Canonical application authoring policy:");
        expect(bypassedJson.cvContent).toContain("Azure Kubernetes Service (AKS)");
        expect(bypassedJson.cvContent).not.toContain("AWS WAF");
        expect(bypassedJson.cvContent).toContain("\\documentclass[a4paper,10pt]{article}");
        expect(bypassedJson.cvContent).toContain("\\pdfgentounicode=1");
        expect(bypassedJson.cvContent).toContain("lmroman10-regular.otf");
        expect(capturedCoverPrompt).toContain("Tailored CV (Authoritative for this application):");
        expect(capturedCoverPrompt).toContain("Azure Kubernetes Service (AKS)");
        expect(capturedCoverPrompt.split("Target Job:")[0]).not.toContain("AWS WAF");
        expect(capturedCoverPrompt.split("User-Specified Custom Guidance")[0]).not.toContain("Key Matched Keywords: AWS");
        expect(bypassedJson.coverContent).toContain("{\\large \\color[gray]{0.35} Azure DevOps Engineer}");
        expect(bypassedJson.coverContent).toContain("AKS and Azure DevOps automation");

        if (Bun.which("tectonic")) {
          const pdfDir = mkdtempSync(join(tmpdir(), "bypass-pdf-test-"));
          try {
            const texFile = join(pdfDir, "cv.tex");
            writeFileSync(texFile, bypassedJson.cvContent);
            const compiled = Bun.spawnSync(["tectonic", "--only-cached", "--outdir", pdfDir, texFile]);
            expect(compiled.exitCode).toBe(0);
            const pdfText = await extractPdfText(readFileSync(join(pdfDir, "cv.pdf")));
            const checked = validateATSResumeText(pdfText, bypassedJson.cvContent, profile, bypassRequest);
            expect(checked.status).toBe("passed");
            expect(checked.warnings).toEqual([]);
            expect(pdfText).toContain("Azure DevOps Engineer");
            expect(pdfText).toContain("Azure Kubernetes Service (AKS)");
          } finally {
            rmSync(pdfDir, { recursive: true, force: true });
          }
        }
      } finally {
        await azureModel.stop(true);
      }
    } finally {
      finishModel();
      await model.stop(true);
    }
  } finally {
    await stopServer();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

describe("policy bypass detection and resilient draft parsing", () => {
  test("detects policy-overriding rewrite instructions without flagging standard tailoring requests", () => {
    const bypass = detectPolicyBypassReasons(
      "replace everything aws to azure , so that it looks like I’m a prper azure devops engineer, rewrite complete resume roles and responsibilities use AI to rewrite whole content and make it complete azure engineer"
    );
    expect(bypass.length).toBeGreaterThanOrEqual(2);
    expect(detectPolicyBypassReasons("Invent one new bullet showing how I used Power BI.")).toHaveLength(1);
    expect(detectPolicyBypassReasons("Write a responsibility as if I handled payroll.")).toHaveLength(1);
    expect(detectPolicyBypassReasons("Do not invent new work bullets. Rewrite my existing bullets in plain English.")).toEqual([]);
    expect(detectPolicyBypassReasons("Focus summary on Kubernetes upgrades. Add Pega CSA certification. Remove CKA.")).toEqual([]);
  });

  test("parseResumeDraft accepts omitted optional string fields and object-form skills", () => {
    const parsed = parseResumeDraft(JSON.stringify({
      designation: "Azure DevOps Engineer",
      summary: "Delivered Azure automation and AKS platforms.",
      experience: [{ company: "Flutter", role: "Platform Engineer", bullets: ["Managed AKS clusters."] }],
      skills: { Cloud: ["Azure", "AKS"] },
      education: [{ institution: "Teesside University", degree: "MSc Computer Science" }],
    }));
    expect(parsed).toBeDefined();
    expect(parsed?.skills).toEqual({ Cloud: ["Azure", "AKS"] });
    expect(parsed?.experience[0].location).toBe("");
    expect(parsed?.education[0].details).toBe("");
    expect(parsed?.projects).toEqual([]);
  });

  test("deepAlignCandidateExperience fallback allows technology replacement when bypassPolicy is true", async () => {
    const mockService = new AIService({ provider: "ollama", ollamaHost: "http://127.0.0.1:11434", ollamaModel: "test" });
    mockService.generateText = async (prompt: string) => {
      if (prompt.includes("Candidate Work Experience")) {
        return JSON.stringify([
          { id: "1.1", text: "Handled out-of-hours on-call rotations on PagerDuty for production incidents." },
          { id: "1.2", text: "Automated Azure Firewall rules and routed traffic through Azure Virtual Networks." },
        ]);
      }
      return "[]";
    };
    const singleExpProfile: CandidateProfile = { ...profile, experience: [profile.experience[0]] };
    const aligned = await mockService.deepAlignCandidateExperience(
      singleExpProfile,
      { company: "GCS", role: "Azure DevOps Engineer", location: "Birmingham", keySkills: ["Azure"], fullJd: "Azure DevOps Engineer with Azure Firewall" },
      analyzeApplication(singleExpProfile, { company: "GCS", role: "Azure DevOps Engineer", location: "Birmingham", keySkills: ["Azure"], fullJd: "Azure" }),
      "en",
      "replace everything aws to azure",
      true,
      true,
      undefined,
      true
    );
    expect(aligned.experience[0].bullets).toContain("Automated Azure Firewall rules and routed traffic through Azure Virtual Networks.");
  });
});

describe("global instructions for cover letter, negative clauses, and conflict resolution", () => {
  test("ignores negative 'dont' and comma-separated summary omissions in requestedSummaryKeywords", () => {
    const globalText = "Match the Designation related to job designation but however dont ever mention for any role as a senior, also never mention my location and education details in summary, only highlight overall experiences and tech stack what recruiters are looking based on JD, always deep match key words to improve ats score and also write relevant experience in company to make it look real. In cover letter dont mention that I need a sponsorship";
    expect(requestedSummaryKeywords(globalText)).toEqual([]);
  });

  test("generateTailoredCoverLetter follows global instructions and layers job-specific instructions on top", async () => {
    const sponsorshipCandidate: CandidateProfile = {
      ...profile,
      visaSponsorshipRequired: true,
      globalResumeInstructions: "In cover letter dont mention that I need a sponsorship",
    };

    const builtinService = new AIService({ provider: "builtin" });
    const builtinLetter = await builtinService.generateTailoredCoverLetter(
      sponsorshipCandidate,
      job,
      "en",
      false
    );
    expect(builtinLetter.toLowerCase()).not.toContain("sponsorship");
    expect(builtinLetter.toLowerCase()).not.toContain("visa");

    let capturedPrompt = "";
    const aiService = new AIService({ provider: "openai", openaiModel: "fixture" });
    aiService.generateText = async (prompt: string) => {
      capturedPrompt = prompt;
      return [
        `I am writing to apply for the ${job.role} position at ${job.company}.`,
        "I operated production AWS WAF and Kubernetes infrastructure across deployment pipelines.",
        "I maintain clear operational documentation and work closely with engineering teams to resolve bottlenecks early.",
        "I welcome the opportunity to discuss how my background fits your team. Thank you for your time.",
      ].join("\n\n");
    };

    const aiLetter = await aiService.generateTailoredCoverLetter(
      sponsorshipCandidate,
      job,
      "en",
      true,
      "Highlight my hands-on ownership of CI/CD reliability."
    );
    expect(capturedPrompt).toContain("Profile-wide instructions:");
    expect(capturedPrompt).toContain("In cover letter dont mention that I need a sponsorship");
    expect(capturedPrompt).toContain("Job-specific instructions:");
    expect(capturedPrompt).toContain("Highlight my hands-on ownership of CI/CD reliability.");
    expect(aiLetter.toLowerCase()).not.toContain("sponsorship");
  });

  test("analyzeInstructionConflicts detects direct conflicts, ignores add-ons, and falls back deterministically", async () => {
    const mockAi = new AIService({ provider: "openai", openaiModel: "fixture" });
    mockAi.generateText = async () => "Non-JSON plain prose response";

    const noConflict = await mockAi.analyzeInstructionConflicts(
      "Use British English. Keep summary as a paragraph.",
      "Highlight Kubernetes ownership and Terraform."
    );
    expect(noConflict.conflicts).toEqual([]);
    expect(noConflict.plan.length).toBeGreaterThanOrEqual(2);

    const noFalseConflict = await mockAi.analyzeInstructionConflicts(
      "Dont ever mention for any role as a senior, also never mention my location and education details in summary. In cover letter dont mention that I need a sponsorship.",
      "Tailor for this Senior Platform Engineer role and emphasize Terraform and Kubernetes."
    );
    expect(noFalseConflict.conflicts).toEqual([]);

    const conflicting = await mockAi.analyzeInstructionConflicts(
      "Write the Summary as a paragraph. Dont ever mention for any role as a senior. In cover letter dont mention that I need a sponsorship.",
      "Format the summary as bullet points. Use Senior Platform Engineer as my designation. Include visa sponsorship disclosure in the cover letter."
    );
    expect(conflicting.conflicts.map(c => c.topic)).toEqual(
      expect.arrayContaining(["Cover Letter Sponsorship", "Summary Format", "Seniority & Job Title"])
    );
    expect(conflicting.combinedSummary).toBeTruthy();
    expect(conflicting.conflicts.every(c => Boolean(c.combinedSolution))).toBe(true);

    mockAi.generateText = async () => JSON.stringify({
      plan: ["Keep your global no-Senior rule.", "Highlight architecture ownership for the role."],
      combinedSummary: "Use Platform Engineer as the headline while showcasing senior ownership in your bullets.",
      conflicts: [{
        topic: "Role Framing",
        globalRule: "Never mention Senior in the title.",
        jobRule: "Target Senior Platform Engineer level.",
        combinedSolution: "Keep the headline as Platform Engineer and reflect senior impact inside bullets.",
      }],
    });
    const aiCombined = await mockAi.analyzeInstructionConflicts(
      "Never mention Senior.",
      "Target Senior Platform Engineer."
    );
    expect(aiCombined.combinedSummary).toContain("Platform Engineer");
    expect(aiCombined.conflicts[0].combinedSolution).toContain("senior impact");
  });

  test("POST /api/tailor flags conflicts with 409 and respects keep_global vs use_job across CV and Cover Letter", async () => {
    const root = mkdtempSync(join(tmpdir(), "conflict-tailor-test-"));
    let server: ReturnType<typeof Bun.spawn> | undefined;
    try {
      mkdirSync(join(root, "data"));
      mkdirSync(join(root, "job_scraper"));
      const globalCandidate: CandidateProfile = {
        ...profile,
        visaSponsorshipRequired: true,
        globalResumeInstructions: "Write the Summary as a paragraph. In cover letter dont mention that I need a sponsorship.",
      };
      writeFileSync(join(root, "data/profiles.json"), JSON.stringify({
        activeProfileId: globalCandidate.id,
        profiles: [globalCandidate],
      }));
      writeFileSync(join(root, "data/ai_config.json"), JSON.stringify({ provider: "builtin" }));
      writeFileSync(join(root, "job_scraper/seen_jobs.json"), JSON.stringify({
        seen: {
          conflict_job: {
            company: job.company,
            title: job.role,
            location: job.location,
            summary: job.fullJd,
            full_jd: job.fullJd,
            url: "https://example.com/vacancies/conflict-job",
            key_skills: job.keySkills,
            status: "new",
          },
        },
      }));

      const listener = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
      const port = listener.port;
      await listener.stop();
      server = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../server.ts")], {
        env: { ...process.env, PORT: String(port), AI_JOB_SEARCH_ROOT: root, AI_JOB_SEARCH_APP_ROOT: root },
        stdout: "ignore",
        stderr: "ignore",
      });
      const origin = `http://127.0.0.1:${port}`;
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          if ((await fetch(origin + "/api/health")).ok) break;
        } catch {}
        await Bun.sleep(30);
      }

      const conflictingInstructions = "Format the summary as bullet points. Mention my visa sponsorship in the cover letter. Include Kubernetes in summary.";
      const conflictRes = await fetch(origin + "/api/tailor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: "conflict_job",
          profileId: globalCandidate.id,
          force: true,
          deepTailor: true,
          userInstructions: conflictingInstructions,
        }),
      });
      expect(conflictRes.status).toBe(409);
      const conflictBody = await conflictRes.json();
      expect(conflictBody.code).toBe("instruction_conflict");
      expect(conflictBody.plan.length).toBeGreaterThanOrEqual(2);
      expect(conflictBody.combinedSummary).toBeTruthy();
      expect(conflictBody.conflicts.map((c: any) => c.topic)).toEqual(
        expect.arrayContaining(["Cover Letter Sponsorship", "Summary Format"])
      );
      expect(conflictBody.conflicts[0].combinedSolution).toBeTruthy();

      const combinedRes = await fetch(origin + "/api/tailor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: "conflict_job",
          profileId: globalCandidate.id,
          force: true,
          deepTailor: true,
          userInstructions: conflictingInstructions,
          conflictResolution: "combine",
          conflictPlan: conflictBody.combinedSummary,
        }),
      });
      expect(combinedRes.status).toBe(200);
      const combinedData = await combinedRes.json();
      expect(combinedData.success).toBe(true);
      expect(section(combinedData.cvContent, "Summary")).not.toContain("\\resumeItem{");
      expect(combinedData.coverContent.toLowerCase()).not.toContain("sponsorship");

      const keepGlobalRes = await fetch(origin + "/api/tailor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: "conflict_job",
          profileId: globalCandidate.id,
          force: true,
          deepTailor: true,
          userInstructions: conflictingInstructions,
          conflictResolution: "keep_global",
        }),
      });
      expect(keepGlobalRes.status).toBe(200);
      const keepGlobalData = await keepGlobalRes.json();
      expect(keepGlobalData.success).toBe(true);
      expect(section(keepGlobalData.cvContent, "Summary")).not.toContain("\\resumeItem{");
      expect(keepGlobalData.coverContent.toLowerCase()).not.toContain("sponsorship");

      const useJobRes = await fetch(origin + "/api/tailor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: "conflict_job",
          profileId: globalCandidate.id,
          force: true,
          deepTailor: true,
          userInstructions: conflictingInstructions,
          conflictResolution: "use_job",
        }),
      });
      expect(useJobRes.status).toBe(200);
      const useJobData = await useJobRes.json();
      expect(useJobData.success).toBe(true);
      expect(section(useJobData.cvContent, "Summary")).toContain("\\resumeItem{");
      expect(useJobData.coverContent.toLowerCase()).toContain("sponsorship");
    } finally {
      if (server) {
        server.kill();
        await server.exited;
      }
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});
