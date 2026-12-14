import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

const appSource = readFileSync(join(import.meta.dir, "../public/app.js"), "utf-8");
const uiFunctions = (start: string, end: string) => appSource.slice(appSource.indexOf(start), appSource.indexOf(end));
const response = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const profile = { id: "alex", name: "Alex Example" };
const anotherProfile = { id: "sam", name: "Sam Example" };
const posting = (id: string) => ({
  id,
  title: "Platform Engineer",
  company: "Example Engineering",
  url: `https://example.test/jobs/${id}`,
  status: "drafted",
  ignored: false,
  cv_file: "",
  cover_file: "",
  user_instructions: "",
});

function pendingBrowser(fetchPath: string, first = posting("a"), second = posting("b")) {
  const otherCandidate = posting(first.id);
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const controls: string[] = [];
  const toasts: string[] = [];
  let respond!: (value: Response) => void;
  const browser = createContext({
    activeProfile: profile, selectedJob: first, activeTailoredData: null, allJobs: [first, second],
    profileJobsCache: { [profile.id]: [first, second], [anotherProfile.id]: [otherCandidate] },
    currentTab: "tab-cv", scenarioInput: { value: "Update the CV." }, scenarioSpinner: { style: {} },
    scenarioBtnText: {}, btnScenarioRun: { disabled: false }, scenarioStatus: {},
    renderJobs() {}, updateBadgeCounts() {}, renderStudioTabContent() {}, updateInstructionsButton() {},
    updateApplicationStatusControls: (job: { id: string }) => controls.push(job.id),
    showToast: (message: string) => toasts.push(message),
    console,
    fetch(url: string, options: RequestInit) {
      expect(url).toBe(fetchPath);
      calls.push({ url, body: JSON.parse(String(options.body)) });
      return new Promise<Response>(resolve => { respond = resolve; });
    },
  });
  return { browser, calls, toasts, controls, first, second, otherCandidate, finish: (value: Response) => respond(value) };
}

describe("application workspace races", () => {
  test("role detail requests cannot refresh a selection after a profile switch", async () => {
    const first = { ...posting("a"), details_pending: true };
    const other = { ...posting("a"), details_pending: true };
    const selected: unknown[] = [];
    let finish!: (value: Response) => void;
    const browser = createContext({
      selectedJob: first, activeProfile: profile, pendingJobDetails: new WeakMap(), URLSearchParams,
      selectJob: (job: unknown) => selected.push(job), studioContent: {}, console,
      fetch(path: string) {
        expect(path).toBe("/api/jobs?jobId=a&profileId=alex");
        return new Promise<Response>(resolve => { finish = resolve; });
      },
    });
    runInContext(uiFunctions("function loadSelectedJobDetails(", "function selectJob("), browser);
    runInContext("loadSelectedJobDetails(selectedJob)", browser);
    const pending = browser.pendingJobDetails.get(first);
    browser.activeProfile = anotherProfile;
    browser.selectedJob = other;
    finish(response({ jobs: [{ ...first, details_pending: false, full_jd: "Description for Alex." }] }));
    await pending;
    expect(selected).toEqual([]);
    expect(browser.selectedJob).toBe(other);
    expect(other).not.toHaveProperty("full_jd");
  });

  test("Scenario edits update the original job and leave a more recently saved instruction intact", async () => {
    const { browser, calls, controls, first, second, finish } = pendingBrowser("/api/ai/scenario");
    runInContext(uiFunctions("async function runScenarioPrompt(", "let providerModelsCache"), browser);
    const pending = runInContext("runScenarioPrompt()", browser);
    browser.selectedJob = second;
    first.user_instructions = "Newest saved instruction";
    finish(response({
      success: true, action: "edit_application", jobId: first.id, profileId: profile.id,
      status: "applied", cvPath: "cv/alex/a.tex", coverPath: "", tailored_score: 0,
      user_instructions: "Older scenario instruction", explanation: "Updated CV.",
    }));
    await pending;
    expect(calls[0].body).toMatchObject({ jobId: first.id, profileId: profile.id });
    expect(first).toMatchObject({
      status: "applied", cv_file: "cv/alex/a.tex", cover_file: "", user_instructions: "Newest saved instruction", tailored_score: 0,
    });
    expect(second).toMatchObject({ status: "drafted", cv_file: "", cover_file: "", user_instructions: "" });
    expect(browser.selectedJob).toBe(second);
    expect(browser.activeTailoredData).toBeNull();
    expect(controls).toEqual([]);
  });

  test("Scenario edits preserve the other profile's copy of the same posting", async () => {
    const { browser, first, otherCandidate, finish } = pendingBrowser("/api/ai/scenario");
    runInContext(uiFunctions("async function runScenarioPrompt(", "let providerModelsCache"), browser);
    const pending = runInContext("runScenarioPrompt()", browser);
    browser.activeProfile = anotherProfile;
    browser.selectedJob = otherCandidate;
    browser.allJobs = [otherCandidate];
    finish(response({
      success: true, action: "edit_application", jobId: first.id, profileId: profile.id,
      cvPath: "cv/alex/a.tex", coverPath: "", user_instructions: "Keep with Alex.",
    }));
    await pending;
    expect(first.cv_file).toBe("cv/alex/a.tex");
    expect(first.user_instructions).toBe("Keep with Alex.");
    expect(otherCandidate.cv_file).toBe("");
    expect(otherCandidate.user_instructions).toBe("");
    expect(browser.activeTailoredData).toBeNull();
  });

  test("applying and ignoring are scoped to the originating posting and candidate", async () => {
    const { browser, calls, controls, first, second, otherCandidate, finish } = pendingBrowser("/api/status");
    runInContext(uiFunctions("async function updatePostingStatus(", "function copyOutreachMessage("), browser);
    const apply = runInContext("markCurrentJobApplied()", browser);
    browser.selectedJob = second;
    finish(response({ success: true, status: "applied" }));
    await apply;
    expect(calls[0].body).toMatchObject({ jobId: first.id, profileId: profile.id, status: "applied" });
    expect(first.status).toBe("applied");
    expect(second.status).toBe("drafted");

    browser.selectedJob = first;
    const ignore = runInContext("toggleCurrentJobIgnored()", browser);
    browser.activeProfile = anotherProfile;
    browser.selectedJob = otherCandidate;
    browser.allJobs = [otherCandidate];
    finish(response({ success: true, status: "ignored" }));
    await ignore;
    expect(calls[1].body).toMatchObject({ jobId: first.id, profileId: profile.id, status: "ignored" });
    expect(first).toMatchObject({ status: "ignored", ignored: true });
    expect(otherCandidate).toMatchObject({ status: "drafted", ignored: false });
    expect(controls).toEqual([]);
  });

  test("a late CV fetch cannot replace the same posting's preview in another profile", async () => {
    const cvContainer = { innerHTML: "" };
    const first = { ...posting("a"), cv_file: "cv/alex/a.tex", cv_quality: { status: "ready", documentHash: "alex-hash" } };
    const second = { ...posting("a"), cv_file: "cv/sam/a.tex", cv_quality: { status: "needs_review", issues: [{ message: "Show PostgreSQL in Work Experience" }], documentHash: "sam-hash" } };
    const requests: Array<(value: Response) => void> = [];
    const browser = createContext({
      selectedJob: first, activeProfile: profile, currentTab: "tab-cv", currentDocLang: "native",
      currentCVViewMode: "visual", documentRenderRequest: 0, activeTailoredData: null, studioContent: {},
      document: { getElementById: (id: string) => id === "cvContainer" ? cvContainer : null },
      escapeHtml: (value: string) => value, renderVisualCVHtml: (value: string) => value,
      tailoringForSelection: () => false, console,
      fetch: () => new Promise<Response>(resolve => { requests.push(resolve); }),
    });
    runInContext(uiFunctions("function safePdfPart(", "function cleanLatexText(")
      + uiFunctions("function renderResumeQuality(", "async function renderCoverTab("), browser);
    const oldPreview = runInContext("renderCVTab()", browser);
    browser.activeProfile = anotherProfile;
    browser.selectedJob = second;
    const newPreview = runInContext("renderCVTab()", browser);
    requests[1](response({ content: "Sam's profile CV", documentHash: "sam-hash" }));
    await newPreview;
    requests[0](response({ content: "Alex's profile CV", documentHash: "alex-hash" }));
    await oldPreview;
    expect(cvContainer.innerHTML).toBe("Sam's profile CV");
    expect(browser.studioContent.innerHTML).toContain("Needs review");
    expect(browser.studioContent.innerHTML).toContain("Show PostgreSQL in Work Experience");
    const editedPreview = runInContext("renderCVTab()", browser);
    requests[2](response({ content: "Sam's edited CV", documentHash: "different-hash" }));
    await editedPreview;
    expect(browser.studioContent.innerHTML).not.toContain("Needs review");
  });
});

function pdfBrowser(options: { compile?: Response; copy?: Response[]; confirm?: boolean } = {}) {
  const selectedJob = {
    ...posting("a"), cv_file: "cv/main_alex_platform_0123456789ab_de.tex",
    cv_english_file: "cv/main_alex_platform_0123456789ab_en.tex",
    cover_file: "cover_letters/main_alex_platform_0123456789ab_de.tex",
    cover_english_file: "", resume_language: "de",
  };
  const toasts: string[] = [];
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const browser = createContext({
    activeProfile: profile, selectedJob, currentDocLang: "english", activeTailoredData: null,
    document: { getElementById: () => null }, window: { confirm: () => options.confirm ?? false },
    showToast: (message: string) => toasts.push(message),
    console,
    async fetch(url: string, req?: RequestInit) {
      const body = req?.body ? JSON.parse(String(req.body)) : undefined;
      calls.push({ url, body });
      if (url.startsWith("/api/document?")) return response({ content: "LaTeX from the selected edition" });
      if (url === "/api/compile") {
        return options.compile || response({
          success: true, filename: body.filename, repoPath: `cv/${body.filename}`, atsValidation: { status: "passed" },
        });
      }
      if (url === "/api/save-to-downloads") return options.copy?.shift() || response({ success: true, filename: body.filename });
      if (url === "/api/open-file") return response({ success: true });
      throw new Error(`Unexpected request to ${url}`);
    },
  });
  runInContext(uiFunctions("function safePdfPart(", "function cleanLatexText(")
    + uiFunctions("async function downloadPDF(", "async function revealInFinder("), browser);
  return { browser, calls, toasts, selectedJob };
}

describe("PDF editions and export feedback", () => {
  test("English edition uses the stored path after reload and keeps the candidate export name", async () => {
    const { browser, calls, toasts, selectedJob } = pdfBrowser();
    expect(runInContext('applicationDocument("cover")', browser)).toMatchObject({
      path: selectedJob.cover_file, isDual: false, english: false, languageName: "German",
    });
    await runInContext('downloadPDF("cv")', browser);
    expect(new URL(calls[0].url, "http://localhost").searchParams.get("path")).toBe(selectedJob.cv_english_file);
    expect(calls[1].body).toMatchObject({
      filename: "cv_alex_0123456789ab_CV_EN.pdf", profileId: profile.id, jobId: selectedJob.id,
    });
    expect(calls[2].body).toMatchObject({ filename: "alex_example_CV.pdf", overwrite: false });
    expect(toasts.at(-1)).toContain("PDF saved to Downloads as alex_example_CV.pdf.");
  });

  test("declining replacement leaves the existing file without a success toast or viewer launch", async () => {
    const { browser, calls, toasts } = pdfBrowser({ copy: [response({ success: false }, 409)] });
    await runInContext('downloadPDF("cv")', browser);
    expect(calls.filter(call => call.url === "/api/save-to-downloads")).toHaveLength(1);
    expect(calls.some(call => call.url === "/api/open-file")).toBe(false);
    expect(toasts.at(-1)).toBe("Download cancelled. The existing file was kept.");
  });

  test("accepted replacement retries once and reports success after the copy", async () => {
    const { browser, calls, toasts } = pdfBrowser({ confirm: true, copy: [response({ success: false }, 409)] });
    await runInContext('downloadPDF("cv")', browser);
    expect(calls.filter(call => call.url === "/api/save-to-downloads").map(call => call.body?.overwrite)).toEqual([false, true]);
    expect(toasts.at(-1)).toContain("PDF saved to Downloads");
  });

  test("failed PDF copy reports the failure even after the text check passes", async () => {
    const { browser, calls, toasts } = pdfBrowser({ copy: [response({ success: false, error: "Unable to write" }, 500)] });
    await runInContext('downloadPDF("cv")', browser);
    expect(calls.some(call => call.url === "/api/open-file")).toBe(false);
    expect(toasts.at(-1)).toContain("could not be saved to Downloads");
    expect(toasts.some(message => message.includes("PDF saved to Downloads"))).toBe(false);
  });

  test("opening a failed compilation never copies LaTeX to Downloads", async () => {
    const { browser, calls, toasts } = pdfBrowser({ compile: response({ success: false, error: "LaTeX error" }, 422) });
    await runInContext('openInPreview("cv")', browser);
    expect(calls.some(call => call.url === "/api/save-to-downloads")).toBe(false);
    expect(toasts.at(-1)).toContain("PDF compilation failed");
  });

  test("a failed source fallback reports both the compilation and copy errors", async () => {
    const { browser, calls, toasts } = pdfBrowser({
      compile: response({ success: false, error: "LaTeX error" }, 422),
      copy: [response({ success: false, error: "Unable to write" }, 500)],
    });
    await runInContext('downloadPDF("cv")', browser);
    expect(calls.find(call => call.url === "/api/save-to-downloads")?.body).toMatchObject({
      filename: "alex_example_CV.tex", overwrite: false,
    });
    expect(toasts.at(-1)).toContain("PDF compilation failed");
    expect(toasts.at(-1)).toContain("Could not save the LaTeX source to Downloads");
  });

  test("cover letter download exports as candidatename_coverletter.pdf and prompts before overwriting", async () => {
    const { browser, calls, toasts, selectedJob } = pdfBrowser({ confirm: true, copy: [response({ success: false }, 409)] });
    await runInContext('downloadPDF("cover")', browser);
    expect(new URL(calls[0].url, "http://localhost").searchParams.get("path")).toBe(selectedJob.cover_file);
    expect(calls[1].body).toMatchObject({
      filename: "alex_example_alex_example_engineering_platform_engineer_0123456789ab_COVER.pdf", kind: "cover",
    });
    expect(calls.filter(call => call.url === "/api/save-to-downloads").map(call => call.body)).toEqual([
      { path: `cv/${calls[1].body?.filename}`, filename: "alex_example_coverletter.pdf", open: false, overwrite: false },
      { path: `cv/${calls[1].body?.filename}`, filename: "alex_example_coverletter.pdf", open: false, overwrite: true },
    ]);
    expect(toasts.at(-1)).toContain("PDF saved to Downloads as alex_example_coverletter.pdf.");
  });
});

describe("policy bypass decision popup in tailorCurrentJob", () => {
  test("opens policy decision modal on policy_bypass_required or ats_score_regression and sends bypassPolicy on Apply", async () => {
    const job = { ...posting("gcs"), cv_file: "cv/alex/gcs.tex", title: "Senior Azure DevOps Engineer", company: "GCS" };
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const decisions: Array<Record<string, unknown>> = [];
    let renderedCvCount = 0;
    let selectedTabCalls = 0;
    const responses = [
      response({
        success: false,
        code: "policy_bypass_required",
        title: "Authoring Policy Confirmation",
        error: "Your instructions ask to replace AWS with Azure.",
        reasons: ["Requests replacing recorded platforms."],
        atsNotice: "PDF styling and ATS parsing remain enforced.",
      }, 409),
      response({
        success: false,
        code: "ats_score_regression",
        title: "ATS Score Guard Notice",
        error: "Scored 78% vs 82%.",
        atsNotice: "Apply anyway to keep ATS styling.",
      }, 409),
      response({
        success: true,
        cvPath: "cv/alex/gcs.tex",
        coverPath: "cover/alex/gcs.tex",
        tailored_score: 80,
        base_cv_score: 43,
        is_deep_tailored: true,
        policy_bypassed: true,
        tailorReport: { isAiSuccess: true, deepTailored: true, policyBypassed: true, engineNotice: "AI rewrite" },
      }, 200),
    ];
    const browser = createContext({
      activeProfile: profile,
      selectedJob: job,
      allJobs: [job],
      profileJobsCache: { [profile.id]: [job] },
      currentTab: "tab-overview",
      isTailoringActive: false,
      tailoringStartedAt: 0,
      tailoringTarget: null,
      activeTailoredData: null,
      btnTailor: { disabled: false },
      studioContent: { innerHTML: "" },
      document: {
        getElementById: () => null,
        querySelectorAll: () => [],
      },
      window: {
        openPolicyDecisionModal: (d: Record<string, unknown>) => decisions.push(d),
      },
      escapeHtml: (v: string) => v,
      tailoringForSelection: () => false,
      clearTailoringStepTimers() {},
      renderTailoringProgressCard() {},
      updateTailorBtnLabel() {},
      renderJobs() {},
      selectJob() { selectedTabCalls++; },
      async renderCVTab() { renderedCvCount++; },
      showToast() {},
      console,
      async fetch(url: string, options: RequestInit) {
        calls.push({ url, body: JSON.parse(String(options.body)) });
        return responses.shift()!;
      },
    });
    runInContext(uiFunctions("async function tailorCurrentJob(", "async function downloadPDF("), browser);

    await runInContext("tailorCurrentJob(true, true)", browser);
    expect(calls[0].body.bypassPolicy).toBe(false);
    expect(renderedCvCount).toBe(1);
    expect(decisions[0]).toMatchObject({ code: "policy_bypass_required", jobId: "gcs", isDeepTailor: true });

    await runInContext("tailorCurrentJob(true, true)", browser);
    expect(renderedCvCount).toBe(2);
    expect(decisions[1]).toMatchObject({ code: "ats_score_regression", jobId: "gcs" });

    await runInContext("tailorCurrentJob(true, true, true)", browser);
    expect(calls[2].body.bypassPolicy).toBe(true);
    expect(selectedTabCalls).toBe(1);
    expect(job).toMatchObject({ is_deep_tailored: true });
  });

  test("tailorCurrentJob opens conflict modal on instruction_conflict and preserves conflictResolution across chained confirmations", async () => {
    const profile = { id: "alex", name: "Alex Example" };
    const job = { id: "gcs", company: "GCS", title: "Platform Engineer", location: "Birmingham", full_jd: "JD" };
    const calls: Array<Record<string, unknown>> = [];
    const decisions: Array<Record<string, unknown>> = [];
    let selectedTabCalls = 0;
    const responses = [
      new Response(JSON.stringify({
        success: false,
        code: "instruction_conflict",
        title: "Combine or Choose Conflicting Instructions",
        error: "Global and job-specific instructions conflict.",
        plan: ["Apply global rules.", "Combine both rules."],
        combinedSummary: "Keep summary as a paragraph while weaving all requested job skills into it.",
        conflicts: [{ topic: "Summary Format", globalRule: "Paragraph", jobRule: "Bullets", combinedSolution: "Paragraph with job keywords." }],
      }), { status: 409 }),
      new Response(JSON.stringify({
        success: false,
        code: "policy_bypass_required",
        title: "Authoring Policy Confirmation",
        error: "Bypass required.",
        reasons: ["Replace stack"],
      }), { status: 409 }),
      new Response(JSON.stringify({
        success: true,
        cvPath: "cv/alex/gcs.tex",
        coverPath: "cover/alex/gcs.tex",
        tailored_score: 82,
        base_cv_score: 45,
        is_deep_tailored: true,
      }), { status: 200 }),
    ];
    const browser = createContext({
      activeProfile: profile,
      selectedJob: job,
      allJobs: [job],
      profileJobsCache: { [profile.id]: [job] },
      currentTab: "tab-overview",
      isTailoringActive: false,
      tailoringStartedAt: 0,
      tailoringTarget: null,
      activeTailoredData: null,
      btnTailor: { disabled: false },
      studioContent: { innerHTML: "" },
      document: {
        getElementById: () => null,
        querySelectorAll: () => [],
      },
      window: {
        openPolicyDecisionModal: (d: Record<string, unknown>) => decisions.push(d),
      },
      escapeHtml: (v: string) => v,
      tailoringForSelection: () => false,
      clearTailoringStepTimers() {},
      renderTailoringProgressCard() {},
      updateTailorBtnLabel() {},
      renderJobs() {},
      selectJob() { selectedTabCalls++; },
      async renderCVTab() {},
      showToast() {},
      console,
      async fetch(_url: string, options: RequestInit) {
        calls.push(JSON.parse(String(options.body)));
        return responses.shift()!;
      },
    });
    runInContext(uiFunctions("async function tailorCurrentJob(", "async function downloadPDF("), browser);

    await runInContext("tailorCurrentJob(true, true)", browser);
    expect(decisions[0]).toMatchObject({
      code: "instruction_conflict",
      combinedSummary: "Keep summary as a paragraph while weaving all requested job skills into it.",
      conflicts: [{ topic: "Summary Format", globalRule: "Paragraph", jobRule: "Bullets", combinedSolution: "Paragraph with job keywords." }],
    });

    await runInContext("tailorCurrentJob(true, true, false, 'combine', 'Keep summary as a paragraph while weaving all requested job skills into it.')", browser);
    expect(calls[1].conflictResolution).toBe("combine");
    expect(calls[1].conflictPlan).toBe("Keep summary as a paragraph while weaving all requested job skills into it.");
    expect(decisions[1]).toMatchObject({
      code: "policy_bypass_required",
      conflictResolution: "combine",
      conflictPlan: "Keep summary as a paragraph while weaving all requested job skills into it.",
    });

    await runInContext("tailorCurrentJob(true, true, true, 'combine', 'Keep summary as a paragraph while weaving all requested job skills into it.')", browser);
    expect(calls[2]).toMatchObject({
      bypassPolicy: true,
      conflictResolution: "combine",
      conflictPlan: "Keep summary as a paragraph while weaving all requested job skills into it.",
    });
    expect(selectedTabCalls).toBe(1);
  });
});
