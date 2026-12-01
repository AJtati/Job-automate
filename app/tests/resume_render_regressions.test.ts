import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeApplication } from "../application_engine";
import { extractPdfText } from "../pdf_text_extractor";
import type { CandidateProfile } from "../profiles_manager";
import {
  ATS_FONT_BLOCK,
  createLatexBackbone,
  getDisplayRole,
  renderTailoredResume,
  upgradeLegacyAtsBackbone,
} from "../resume_engine";
import { validateATSResumeText, verifyResumeInstructions } from "../resume_pdf_validation";

const profile = {
  id: "resume-render-fixture",
  name: "Alex Example",
  headline: "Platform Engineer",
  email: "alex@example.com",
  location: "Leeds, UK",
  summary: "Maintained CI/CD pipelines for production. Built AWS infrastructure.",
  skills: { cloud: ["AWS"], cicd: ["CI/CD"] },
  experience: [{
    role: "Platform Engineer", company: "Example Services", location: "Leeds",
    startDate: "2020", endDate: "Present",
    bullets: ["Maintained CI/CD pipelines and deployed AWS infrastructure."],
  }],
  certifications: [{ name: "AWS Certified Cloud Practitioner", issuer: "AWS", year: "2024" }],
  education: [],
} as CandidateProfile;

const job = {
  company: "Example Engineering",
  role: "CI/CD Engineer",
  location: "Leeds, UK",
  fullJd: "Maintain CI/CD pipelines and deploy AWS infrastructure.",
};

test("keeps the specialty and usable occupation when calibrating a CV title", () => {
  for (const [advertised, expected] of [
    ["CI/CD Engineer", "CI/CD Engineer"],
    ["UI/UX Designer", "UI/UX Designer"],
    ["Junior Full-Stack Engineer", "Full-Stack Engineer"],
    ["Staff Nurse", "Staff Nurse"],
    ["Head of Platform Engineering", "Platform Engineer"],
    ["Platform Lead", "Platform Engineer"],
    ["Clinical Research Associate", "Clinical Research Associate"],
  ]) {
    expect(getDisplayRole(profile, { ...job, role: advertised })).toBe(expected);
  }
});

test("upgrades the stock synthetic font setup and preserves a custom backbone", () => {
  const stock = createLatexBackbone();
  const oldFont = String.raw`\usepackage{iftex}
\ifPDFTeX
  \usepackage[T1]{fontenc}
\else
  \usepackage{fontspec}
  \setmainfont{lmroman10-regular.otf}[AutoFakeBold=2,Kerning=Off,Ligatures={TeX,NoCommon}]
\fi
`;
  const legacy = stock.replace(ATS_FONT_BLOCK, oldFont);
  expect(upgradeLegacyAtsBackbone(legacy)).toBe(stock);
  const custom = legacy.replace("a4paper,10pt", "a4paper,11pt");
  expect(upgradeLegacyAtsBackbone(custom)).toBe(custom);
});

test("verifies a scoped removal in the actual section and flags incomplete extraction", () => {
  const source = String.raw`\begin{document}
\section*{Skills}
Kubernetes (CKA)
\section{Certifications}
Certified Kubernetes Administrator (CKA)
\end{document}`;
  const unchanged = "Skills\nKubernetes (CKA)\nCertifications\nCertified Kubernetes Administrator (CKA)";
  const corrected = unchanged.replace("Kubernetes (CKA)", "Kubernetes");
  const correctedSource = source.replace("Kubernetes (CKA)", "Kubernetes");
  const instructions = "Remove CKA from Skills.";

  expect(verifyResumeInstructions(source, instructions, unchanged)[0].status).toBe("needs_review");
  expect(verifyResumeInstructions(source, instructions, corrected)[0].status).toBe("needs_review");
  expect(verifyResumeInstructions(correctedSource, instructions, corrected.replace("Skills\n", ""))[0].status).toBe("needs_review");
  expect(verifyResumeInstructions(correctedSource, instructions, corrected)[0].status).toBe("verified");
});

test("does not verify a designation found only in work history", () => {
  const source = String.raw`\begin{document}
\textbf{\large Cloud Engineer}
\section{Work Experience}
Cloud Engineer
\end{document}`;
  const instructions = "Use Cloud Engineer as my designation.";
  const extracted = "Alex Example\nPlatform Engineer\nWork Experience\nCloud Engineer";
  expect(verifyResumeInstructions(source, instructions, extracted)[0].status).toBe("needs_review");
  expect(verifyResumeInstructions(source, instructions, extracted.replace("Platform Engineer", "Cloud Engineer"))[0].status).toBe("verified");
});

const testWithTectonic = Bun.which("tectonic") ? test : test.skip;

testWithTectonic("compiles a CV without education and extracts its remaining sections in order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "resume-no-education-"));
  try {
    const request = "Add certifications.";
    const latex = renderTailoredResume(profile, job, analyzeApplication(profile, job), undefined, "en", undefined, request);
    expect(latex).toContain("\\documentclass[a4paper,10pt]{article}");
    expect(latex).toContain(ATS_FONT_BLOCK);
    expect(latex).not.toContain("\\section{Education}");
    const file = join(dir, "cv.tex");
    writeFileSync(file, latex);
    const compiled = Bun.spawnSync(["tectonic", "--only-cached", "--outdir", dir, file]);
    expect(compiled.exitCode).toBe(0);
    const extracted = await extractPdfText(readFileSync(join(dir, "cv.pdf")));
    expect(extracted).toMatch(/CI\/CD Engineer[\s\S]*Work Experience[\s\S]*Technical Skills[\s\S]*Certifications[\s\S]*AWS Certified Cloud Practitioner/);
    expect(validateATSResumeText(extracted, latex, profile, request)).toMatchObject({ status: "passed", warnings: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
