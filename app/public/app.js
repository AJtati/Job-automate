// AI Job Search Studio — Frontend App Logic
// Multi-Profile Management, In-App AI Provider, & Scenario Prompting

document.documentElement.dataset.platform = /win/i.test(navigator.platform) ? "windows" : /mac/i.test(navigator.platform) ? "mac" : "other";

const JOB_FEED_BATCH_SIZE = 50;
let allJobs = [];
let matchingFeedJobs = [];
let shownJobCount = 0;
let selectedJob = null;
let currentFilter = "all";
let currentTab = "tab-cv";
let activeTailoredData = null;
let currentSortMode = "days";
let scenarioFeedFilters = {};
let searchConfig = null;
let profileJobsCache = {};
let jobFeedRequest = 0;
let scoreRefreshController;
let refreshingJobScores = false;
const pendingJobDetails = new WeakMap();

// Multi-Selection Filter State
let multiFilter = {
  workModes: new Set(), // "remote", "hybrid", "onsite"
  source: "",
  hideSc: false,
  licensedOnly: false,
  minScore70: false
};

function isHybridJob(j) {
  if (!j) return false;
  if (j.is_hybrid) return true;
  if (j.is_remote) return false;
  const tag = (j.commute_tag || "").toLowerCase();
  const loc = (j.location || "").toLowerCase();
  const title = (j.title || "").toLowerCase();
  const summary = (j.summary || "").toLowerCase();
  const jd = (j.full_jd || "").toLowerCase();
  if (tag.includes("hybrid") || loc.includes("hybrid") || title.includes("hybrid")) return true;
  return /\b(?:hybrid\s+work|hybrid\s+model|hybrid\s+working|flexible\s+hybrid|days?\s+(?:a|per)\s+week\s+(?:in|at)\s+(?:the\s+)?office|days?\s+(?:in|at)\s+the\s+office|hybrid\s+role|hybrid\s+basis|hybrid\s+contract|\d+\s+days?\s+(?:remote|office))\b/i.test(jd || summary);
}

function isScClearanceJob(j) {
  if (!j) return false;
  if (j.requires_sc !== undefined) return Boolean(j.requires_sc);
  const title = (j.title || "").toLowerCase();
  const text = ((j.full_jd || "") + " " + (j.summary || "")).toLowerCase();
  return /\b(?:active\s+sc|must\s+hold\s+sc|sc\s+cleared|sc\s+clearance|security\s+cleared|dv\s+cleared|dv\s+clearance|security\s+check\s+clearance|mod\s+clearance|must\s+be\s+sc|hold\s+active\s+sc|obtain\s+sc\s+clearance|requires?\s+sc\s+clearance|eligib(?:le|ility)\s+for\s+sc|sc\s+status|bpss\s+and\s+sc)\b/i.test(title) ||
         /\b(?:active\s+sc|must\s+hold\s+sc|sc\s+cleared|sc\s+clearance|security\s+cleared|dv\s+cleared|dv\s+clearance|security\s+check\s+clearance|mod\s+clearance|must\s+be\s+sc|hold\s+active\s+sc|obtain\s+sc\s+clearance|requires?\s+sc\s+clearance)\b/i.test(text);
}

function updateFilterBarUI() {
  const filterWorkModes = document.getElementById("filterWorkModes");
  const chipHideSc = document.getElementById("chipHideSc");
  const chipLicensedOnly = document.getElementById("chipLicensedOnly");
  const chipMinScore = document.getElementById("chipMinScore");
  const feedSourceSelect = document.getElementById("feedSourceSelect");
  const filterResetBtn = document.getElementById("filterResetBtn");

  // 1. Work modes
  const modeButtons = filterWorkModes?.querySelectorAll(".filter-chip") || [];
  modeButtons.forEach(btn => {
    const mode = btn.dataset.mode;
    if (mode === "all") {
      btn.classList.toggle("active", multiFilter.workModes.size === 0);
    } else {
      btn.classList.toggle("active", multiFilter.workModes.has(mode));
    }
  });

  // 2. Toggle chips
  chipHideSc?.classList.toggle("active-warning", multiFilter.hideSc);
  chipLicensedOnly?.classList.toggle("active-green", multiFilter.licensedOnly);
  chipMinScore?.classList.toggle("active", multiFilter.minScore70);
  if (feedSourceSelect) feedSourceSelect.value = multiFilter.source;

  // 3. Reset button
  const defaultHideSc = Boolean(activeProfile?.excludeSecurityClearance);
  const hasActiveFilters = multiFilter.workModes.size > 0 ||
    Boolean(multiFilter.source) ||
    multiFilter.hideSc !== defaultHideSc ||
    multiFilter.licensedOnly ||
    multiFilter.minScore70;
  if (filterResetBtn) filterResetBtn.style.display = hasActiveFilters ? "inline-flex" : "none";
}

// Multi-Profile State
let allProfiles = [];
let activeProfile = null;
let selectedResumeFile = null;
let pendingModalProfileData = null;
let profileReferenceDraft = { files: [], reading: false };
let profileAutofillRequest = 0;

// AI Config State
let aiConfig = null;

// DOM Elements - Main UI
const jobListEl = document.getElementById("jobList");
const searchInput = document.getElementById("searchInput");
const feedTitle = document.getElementById("feedTitle");
const feedCount = document.getElementById("feedCount");
const btnLoadMoreJobs = document.getElementById("btnLoadMoreJobs");
const btnScrape = document.getElementById("btnScrape");
const scrapeSpinner = document.getElementById("scrapeSpinner");
const scrapeLabel = document.getElementById("scrapeLabel");
const btnRefresh = document.getElementById("btnRefresh");
const btnSearchSettings = document.getElementById("btnSearchSettings");

// Profile Switcher Elements
const topProfileName = document.getElementById("topProfileName");
const btnProfileDropdown = document.getElementById("btnProfileDropdown");
const profileDropdownMenu = document.getElementById("profileDropdownMenu");
const dropdownProfileList = document.getElementById("dropdownProfileList");
const btnOpenNewProfileModal = document.getElementById("btnOpenNewProfileModal");
const btnOpenImportResumeModal = document.getElementById("btnOpenImportResumeModal");
const btnOpenEditProfileModal = document.getElementById("btnOpenEditProfileModal");
const btnDeleteCurrentProfile = document.getElementById("btnDeleteCurrentProfile");

// Sidebar Profile Card Elements
const sidebarProfileName = document.getElementById("sidebarProfileName");
const sidebarProfileRole = document.getElementById("sidebarProfileRole");
const sidebarProfileLocation = document.getElementById("sidebarProfileLocation");
const sidebarProfileVisa = document.getElementById("sidebarProfileVisa");
const sidebarResumeSource = document.getElementById("sidebarResumeSource");
const sidebarEditProfileBtn = document.getElementById("sidebarEditProfileBtn");
const sidebarStatBase = document.getElementById("sidebarStatBase");
const sidebarStatRadius = document.getElementById("sidebarStatRadius");
const sidebarStatSalary = document.getElementById("sidebarStatSalary");
const navLabelNear = document.getElementById("navLabelNear");

// AI Status Elements
const btnAiSettings = document.getElementById("btnAiSettings");
const aiStatusDot = document.getElementById("aiStatusDot");
const aiStatusText = document.getElementById("aiStatusText");

// Scenario Prompt Elements
const scenarioInput = document.getElementById("scenarioInput");
const btnScenarioRun = document.getElementById("btnScenarioRun");
const scenarioSpinner = document.getElementById("scenarioSpinner");
const scenarioBtnText = document.getElementById("scenarioBtnText");
const scenarioStatus = document.getElementById("scenarioStatus");

// Studio Elements
const studioJobTitle = document.getElementById("studioJobTitle");
const studioCompanyName = document.getElementById("studioCompanyName");
const studioLocation = document.getElementById("studioLocation");
const studioLinkBtn = document.getElementById("studioLinkBtn");
const studioSponsorBanner = document.getElementById("studioSponsorBanner");
const studioSponsorText = document.getElementById("studioSponsorText");
const studioActionsBar = document.getElementById("studioActionsBar");
const studioTabs = document.getElementById("studioTabs");
const studioContent = document.getElementById("studioContent");
const btnTailor = document.getElementById("btnTailor");
const btnMarkApplied = document.getElementById("btnMarkApplied");
const btnIgnoreJob = document.getElementById("btnIgnoreJob");
const btnCopyRecruiterMsg = document.getElementById("btnCopyRecruiterMsg");

// Badges
const countAll = document.getElementById("countAll");
const countRemote = document.getElementById("countRemote");
const countNear = document.getElementById("countNear");
const countScotland = document.getElementById("countScotland");
const countUkHybridSponsored = document.getElementById("countUkHybridSponsored");
const countDrafted = document.getElementById("countDrafted");
const countApplied = document.getElementById("countApplied");
const countIgnored = document.getElementById("countIgnored");
const countSponsors = document.getElementById("countSponsors");
const countExplicitSponsors = document.getElementById("countExplicitSponsors");
const countNewSponsors = document.getElementById("countNewSponsors");
const sponsorStatRatio = document.getElementById("sponsorStatRatio");

// Modals
const profileModal = document.getElementById("profileModal");
const profileModalTitle = document.getElementById("profileModalTitle");
const btnCloseProfileModal = document.getElementById("btnCloseProfileModal");
const btnCancelProfileModal = document.getElementById("btnCancelProfileModal");
const profileForm = document.getElementById("profileForm");

const importResumeModal = document.getElementById("importResumeModal");
const btnCloseImportModal = document.getElementById("btnCloseImportModal");
const btnCancelImportModal = document.getElementById("btnCancelImportModal");
const btnParseResumeRun = document.getElementById("btnParseResumeRun");
const rawResumeInput = document.getElementById("rawResumeInput");
const importSpinner = document.getElementById("importSpinner");

const btnImportJobLink = document.getElementById("btnImportJobLink");
const importJobLinkModal = document.getElementById("importJobLinkModal");
const btnCloseImportJobModal = document.getElementById("btnCloseImportJobModal");
const btnCancelImportJobModal = document.getElementById("btnCancelImportJobModal");
const btnSubmitImportJob = document.getElementById("btnSubmitImportJob");
const importJobUrlInput = document.getElementById("importJobUrlInput");
const importJobSpinner = document.getElementById("importJobSpinner");
const importJobBtnText = document.getElementById("importJobBtnText");
const importJobStatus = document.getElementById("importJobStatus");

const btnAddManualJob = document.getElementById("btnAddManualJob");
const btnEditJobMetadata = document.getElementById("btnEditJobMetadata");
const jobModal = document.getElementById("jobModal");
const jobModalHeaderTitle = document.getElementById("jobModalHeaderTitle");
const btnCloseJobModal = document.getElementById("btnCloseJobModal");
const btnCancelJobModal = document.getElementById("btnCancelJobModal");
const btnSaveJobModal = document.getElementById("btnSaveJobModal");
const jobModalId = document.getElementById("jobModalId");
const jobModalCompany = document.getElementById("jobModalCompany");
const jobModalTitleInput = document.getElementById("jobModalTitleInput");
const jobModalLocation = document.getElementById("jobModalLocation");
const jobModalSalary = document.getElementById("jobModalSalary");
const jobModalUrl = document.getElementById("jobModalUrl");
const jobModalDescription = document.getElementById("jobModalDescription");

const aiConfigModal = document.getElementById("aiConfigModal");
const btnCloseAiModal = document.getElementById("btnCloseAiModal");
const btnTestAiConnection = document.getElementById("btnTestAiConnection");
const btnSaveAiConfig = document.getElementById("btnSaveAiConfig");
const aiHealthIcon = document.getElementById("aiHealthIcon");
const aiHealthMsg = document.getElementById("aiHealthMsg");
const aiOllamaHost = document.getElementById("aiOllamaHost");
const aiOllamaModelSelect = document.getElementById("aiOllamaModelSelect");
const aiAnthropicKey = document.getElementById("aiAnthropicKey");
const aiOpenAiKey = document.getElementById("aiOpenAiKey");
const aiGeminiKey = document.getElementById("aiGeminiKey");
const aiOpenrouterKey = document.getElementById("aiOpenrouterKey");
const aiOpenrouterBaseUrl = document.getElementById("aiOpenrouterBaseUrl");
const aiNvidiaKey = document.getElementById("aiNvidiaKey");
const ollamaSettings = document.getElementById("ollamaSettings");
const anthropicSettings = document.getElementById("anthropicSettings");
const openaiSettings = document.getElementById("openaiSettings");
const geminiSettings = document.getElementById("geminiSettings");
const openrouterSettings = document.getElementById("openrouterSettings");
const nvidiaSettings = document.getElementById("nvidiaSettings");

const searchConfigModal = document.getElementById("searchConfigModal");
const btnCloseSearchConfig = document.getElementById("btnCloseSearchConfig");
const btnSaveSearchConfig = document.getElementById("btnSaveSearchConfig");
const btnRefreshSponsors = document.getElementById("btnRefreshSponsors");
const btnRefreshNewSponsors = document.getElementById("btnRefreshNewSponsors");
const sponsorRegistryStatus = document.getElementById("sponsorRegistryStatus");
const newSponsorRegistryStatus = document.getElementById("newSponsorRegistryStatus");
const runtimeIssues = document.getElementById("runtimeIssues");
const sourceRunStatus = document.getElementById("sourceRunStatus");

// Scheduler Modal Elements
const btnSchedule = document.getElementById("btnSchedule");
const btnDropdownOpenScheduleModal = document.getElementById("btnDropdownOpenScheduleModal");
const scheduleModal = document.getElementById("scheduleModal");
const btnCloseScheduleModal = document.getElementById("btnCloseScheduleModal");
const btnCancelSchedule = document.getElementById("btnCancelSchedule");
const btnSaveSchedule = document.getElementById("btnSaveSchedule");
const btnTestRunSchedule = document.getElementById("btnTestRunSchedule");
const testRunSpinner = document.getElementById("testRunSpinner");
const testRunLabel = document.getElementById("testRunLabel");
const schedEnabledToggle = document.getElementById("schedEnabledToggle");
const schedToggleDesc = document.getElementById("schedToggleDesc");
const schedIntervalSelect = document.getElementById("schedIntervalSelect");
const schedDailyTimeInput = document.getElementById("schedDailyTimeInput");
const schedApplyToAll = document.getElementById("schedApplyToAll");
const scheduleCandidateSubtitle = document.getElementById("scheduleCandidateSubtitle");
const schedStatusBadge = document.getElementById("schedStatusBadge");
const schedCountdownText = document.getElementById("schedCountdownText");
const schedLastRunText = document.getElementById("schedLastRunText");
const schedResultRow = document.getElementById("schedResultRow");
const schedLastResultText = document.getElementById("schedLastResultText");
const schedIntervalSection = document.getElementById("schedIntervalSection");
const schedDailySection = document.getElementById("schedDailySection");
const scheduleOptionsContainer = document.getElementById("scheduleOptionsContainer");

// Initialize
document.addEventListener("DOMContentLoaded", async () => {
  await fetchProfiles();
  setupEventListeners();
  void Promise.all([fetchAiConfig(), fetchSearchConfig(), fetchDiagnostics()]);
  await fetchJobs();
  initAutoSync();
});

function setupEventListeners() {
  // Native macOS Titlebar Drag & Zoom
  const titlebar = document.querySelector(".titlebar");
  if (titlebar) {
    titlebar.addEventListener("mousedown", (e) => {
      // Don't drag if clicking buttons, inputs, dropdown menus, or interactive controls
      if (e.target.closest("button, input, select, a, .profile-dropdown-menu, .search-box")) return;
      if (e.detail === 2) {
        window.webkit?.messageHandlers?.doubleClickTitlebar?.postMessage({});
        return;
      }
      window.webkit?.messageHandlers?.dragWindow?.postMessage({});
    });
  }

  // Navigation filters
  document.querySelectorAll(".nav-item").forEach(item => {
    item.addEventListener("click", () => {
      document.querySelectorAll(".nav-item").forEach(i => i.classList.remove("active"));
      item.classList.add("active");
      currentFilter = item.dataset.filter;
      renderJobs();
    });
  });

  // Search input
  searchInput.addEventListener("input", () => {
    renderJobs();
  });

  jobListEl.addEventListener("scroll", () => {
    if (shownJobCount >= matchingFeedJobs.length) return;
    const remaining = jobListEl.scrollHeight - jobListEl.scrollTop - jobListEl.clientHeight;
    if (remaining <= 240) appendJobBatch();
  }, { passive: true });
  btnLoadMoreJobs.addEventListener("click", () => {
    appendJobBatch();
    if (btnLoadMoreJobs.hidden) jobListEl.focus({ preventScroll: true });
  });

  // Sort selector
  const feedSortSelect = document.getElementById("feedSortSelect");
  feedSortSelect?.addEventListener("change", (e) => {
    currentSortMode = e.target.value;
    renderJobs();
  });

  // Multi-Filter bar handlers
  const filterWorkModes = document.getElementById("filterWorkModes");
  const chipHideSc = document.getElementById("chipHideSc");
  const chipLicensedOnly = document.getElementById("chipLicensedOnly");
  const chipMinScore = document.getElementById("chipMinScore");
  const feedSourceSelect = document.getElementById("feedSourceSelect");
  const filterResetBtn = document.getElementById("filterResetBtn");

  filterWorkModes?.querySelectorAll(".filter-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode;
      if (mode === "all") {
        multiFilter.workModes.clear();
      } else {
        if (multiFilter.workModes.has(mode)) {
          multiFilter.workModes.delete(mode);
        } else {
          multiFilter.workModes.add(mode);
        }
      }
      updateFilterBarUI();
      renderJobs();
    });
  });

  chipHideSc?.addEventListener("click", () => {
    multiFilter.hideSc = !multiFilter.hideSc;
    updateFilterBarUI();
    renderJobs();
    showToast(multiFilter.hideSc ? "🔒 Hiding Security Clearance required roles" : "Showing all roles (including SC required)");
  });

  chipLicensedOnly?.addEventListener("click", () => {
    multiFilter.licensedOnly = !multiFilter.licensedOnly;
    updateFilterBarUI();
    renderJobs();
    showToast(multiFilter.licensedOnly ? "🛡️ Filtering to Verified Licensed Sponsors" : "Showing all employers");
  });

  chipMinScore?.addEventListener("click", () => {
    multiFilter.minScore70 = !multiFilter.minScore70;
    updateFilterBarUI();
    renderJobs();
    showToast(multiFilter.minScore70 ? "🎯 Filtering to ≥70% ATS Match roles" : "Showing all match scores");
  });

  feedSourceSelect?.addEventListener("change", () => {
    multiFilter.source = feedSourceSelect.value;
    updateFilterBarUI();
    renderJobs();
  });

  filterResetBtn?.addEventListener("click", () => {
    multiFilter.workModes.clear();
    multiFilter.source = "";
    multiFilter.hideSc = false;
    multiFilter.licensedOnly = false;
    multiFilter.minScore70 = false;
    updateFilterBarUI();
    renderJobs();
    showToast("Filters reset to defaults");
  });

  // Refresh
  let isRefreshingFeed = false;
  btnRefresh.addEventListener("click", async () => {
    if (isRefreshingFeed) return;
    isRefreshingFeed = true;
    btnRefresh.disabled = true;
    btnRefresh.style.opacity = "0.5";
    btnRefresh.style.pointerEvents = "none";
    try {
      await fetchJobs();
      showToast("Feed refreshed");
    } catch (err) {
      console.error(err);
      showToast("Error refreshing feed");
    } finally {
      isRefreshingFeed = false;
      btnRefresh.disabled = false;
      btnRefresh.style.opacity = "1";
      btnRefresh.style.pointerEvents = "auto";
    }
  });

  // Scrape button
  btnScrape.addEventListener("click", triggerScrape);
  btnSearchSettings?.addEventListener("click", () => {
    searchConfigModal.style.display = "flex";
    fetchDiagnostics().catch(console.error);
    fetchSearchConfig().catch(console.error);
  });
  btnCloseSearchConfig?.addEventListener("click", () => searchConfigModal.style.display = "none");
  btnSaveSearchConfig?.addEventListener("click", saveSearchConfig);
  btnRefreshSponsors?.addEventListener("click", refreshSponsorRegister);
  btnRefreshNewSponsors?.addEventListener("click", refreshNewSponsors);

  // Schedule button and modal triggers
  btnSchedule?.addEventListener("click", () => openScheduleModal());
  btnDropdownOpenScheduleModal?.addEventListener("click", () => {
    profileDropdownMenu.style.display = "none";
    openScheduleModal();
  });
  btnCloseScheduleModal?.addEventListener("click", closeScheduleModal);
  btnCancelSchedule?.addEventListener("click", closeScheduleModal);
  scheduleModal?.addEventListener("click", (e) => {
    if (e.target === scheduleModal) closeScheduleModal();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (scheduleModal?.style.display === "flex") closeScheduleModal();
      if (importJobLinkModal?.style.display === "flex") importJobLinkModal.style.display = "none";
      if (jobModal?.style.display === "flex") closeJobModal();
    }
  });
  importJobLinkModal?.addEventListener("click", (e) => {
    if (e.target === importJobLinkModal) importJobLinkModal.style.display = "none";
  });
  btnImportJobLink?.addEventListener("click", () => {
    if (importJobUrlInput) importJobUrlInput.value = "";
    if (importJobStatus) {
      importJobStatus.style.display = "none";
      importJobStatus.textContent = "";
    }
    if (importJobLinkModal) {
      importJobLinkModal.style.display = "flex";
      setTimeout(() => importJobUrlInput?.focus(), 50);
    }
  });
  const closeImportJobModal = () => {
    if (importJobLinkModal) importJobLinkModal.style.display = "none";
  };
  btnCloseImportJobModal?.addEventListener("click", closeImportJobModal);
  btnCancelImportJobModal?.addEventListener("click", closeImportJobModal);

  // Manual Job & Metadata Editing Modal
  const closeJobModal = () => {
    if (jobModal) jobModal.style.display = "none";
  };
  btnCloseJobModal?.addEventListener("click", closeJobModal);
  btnCancelJobModal?.addEventListener("click", closeJobModal);
  jobModal?.addEventListener("click", (e) => {
    if (e.target === jobModal) closeJobModal();
  });

  btnAddManualJob?.addEventListener("click", () => {
    if (jobModalHeaderTitle) jobModalHeaderTitle.textContent = "➕ Add Job Posting";
    if (jobModalId) jobModalId.value = "";
    if (jobModalCompany) jobModalCompany.value = "";
    if (jobModalTitleInput) jobModalTitleInput.value = "";
    if (jobModalLocation) jobModalLocation.value = activeProfile?.location || "";
    if (jobModalSalary) jobModalSalary.value = "";
    if (jobModalUrl) jobModalUrl.value = "";
    if (jobModalDescription) jobModalDescription.value = "";
    if (jobModal) jobModal.style.display = "flex";
    setTimeout(() => jobModalCompany?.focus(), 50);
  });

  btnEditJobMetadata?.addEventListener("click", () => {
    if (!selectedJob) {
      showToast("Select a job opportunity first.");
      return;
    }
    if (jobModalHeaderTitle) jobModalHeaderTitle.textContent = `✏️ Edit Job Details: ${selectedJob.company || selectedJob.title}`;
    if (jobModalId) jobModalId.value = selectedJob.id || "";
    if (jobModalCompany) jobModalCompany.value = selectedJob.company || "";
    if (jobModalTitleInput) jobModalTitleInput.value = selectedJob.title || selectedJob.role || "";
    if (jobModalLocation) jobModalLocation.value = selectedJob.location || "";
    if (jobModalSalary) jobModalSalary.value = selectedJob.salary || "";
    if (jobModalUrl) jobModalUrl.value = selectedJob.url || "";
    if (jobModalDescription) jobModalDescription.value = selectedJob.full_jd || selectedJob.description || "";
    if (jobModal) jobModal.style.display = "flex";
    setTimeout(() => jobModalCompany?.focus(), 50);
  });

  btnSaveJobModal?.addEventListener("click", async () => {
    const jobId = jobModalId?.value.trim() || undefined;
    const company = jobModalCompany?.value.trim();
    const title = jobModalTitleInput?.value.trim();
    const location = jobModalLocation?.value.trim();
    const salary = jobModalSalary?.value.trim();
    const url = jobModalUrl?.value.trim();
    const full_jd = jobModalDescription?.value.trim();

    const saveSpinner = document.getElementById("saveJobSpinner");
    const saveBtnText = document.getElementById("saveJobBtnText");

    if (btnSaveJobModal) btnSaveJobModal.disabled = true;
    if (saveSpinner) saveSpinner.style.display = "inline-block";
    if (saveBtnText) saveBtnText.textContent = "Saving...";

    try {
      const res = await fetch("/api/jobs/save-custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, company, title, location, salary, url, full_jd })
      });
      const data = await res.json();
      if (data.success && data.job) {
        if (activeProfile?.id) delete profileJobsCache[activeProfile.id];
        closeJobModal();
        await fetchJobs();
        renderJobs();
        const target = allJobs.find(j => j.id === data.job.id) || data.job;
        selectJob(target);
        showToast(`💾 Saved: ${target.title} at ${target.company}`);
      } else {
        showToast(data.error || "Failed to save job details");
      }
    } catch (err) {
      console.error("Save custom job error:", err);
      showToast("Network error saving job details");
    } finally {
      if (btnSaveJobModal) btnSaveJobModal.disabled = false;
      if (saveSpinner) saveSpinner.style.display = "none";
      if (saveBtnText) saveBtnText.textContent = "💾 Save Opportunity";
    }
  });

  // Custom AI Instructions Modal
  const customInstructionsModal = document.getElementById("customInstructionsModal");
  const btnCloseCustomInstructionsModal = document.getElementById("btnCloseCustomInstructionsModal");
  const btnCancelCustomInstructionsModal = document.getElementById("btnCancelCustomInstructionsModal");
  const btnCustomInstructions = document.getElementById("btnCustomInstructions");
  const txtCustomInstructions = document.getElementById("txtCustomInstructions");
  const btnClearCustomInstructions = document.getElementById("btnClearCustomInstructions");
  const btnSaveAndTailorInstructions = document.getElementById("btnSaveAndTailorInstructions");
  const btnSaveCustomInstructions = document.getElementById("btnSaveCustomInstructions");
  let instructionTarget = null;

  window.openCustomInstructionsModal = () => {
    if (!selectedJob) {
      showToast("Select a job from the feed first.");
      return;
    }
    const targetCo = document.getElementById("instructionTargetCompany");
    instructionTarget = { jobId: selectedJob.id, profileId: activeProfile?.id };
    if (targetCo) targetCo.textContent = `${selectedJob.title} at ${selectedJob.company}`;
    if (txtCustomInstructions) {
      txtCustomInstructions.value = selectedJob.user_instructions || "";
    }
    if (customInstructionsModal) customInstructionsModal.style.display = "flex";
    setTimeout(() => txtCustomInstructions?.focus(), 50);
  };

  const closeCustomInstructionsModal = () => {
    instructionTarget = null;
    if (customInstructionsModal) customInstructionsModal.style.display = "none";
  };

  btnCustomInstructions?.addEventListener("click", window.openCustomInstructionsModal);
  btnCloseCustomInstructionsModal?.addEventListener("click", closeCustomInstructionsModal);
  btnCancelCustomInstructionsModal?.addEventListener("click", closeCustomInstructionsModal);

  btnClearCustomInstructions?.addEventListener("click", () => {
    if (txtCustomInstructions) txtCustomInstructions.value = "";
  });

  const appendSuggestion = (text) => {
    if (!txtCustomInstructions) return;
    const current = txtCustomInstructions.value.trim();
    if (!current) {
      txtCustomInstructions.value = text;
    } else {
      txtCustomInstructions.value = current + (current.endsWith(".") ? " " : ". ") + text;
    }
    txtCustomInstructions.focus();
  };

  document.getElementById("chipK8s")?.addEventListener("click", () => appendSuggestion("Emphasize multi-cluster Kubernetes upgrades, AWS cloud platforms, and reusable Terraform blueprints."));
  document.getElementById("chipCicd")?.addEventListener("click", () => appendSuggestion("Highlight Platform Engineering, automated CI/CD pipelines, and developer enablement."));
  document.getElementById("chipReliability")?.addEventListener("click", () => appendSuggestion("Emphasize incident response, production on-call reliability, and observability telemetry."));
  document.getElementById("chipOmitMobile")?.addEventListener("click", () => appendSuggestion("Remove mentions of mobile and desktop app development from the summary."));

  const saveInstructions = async (tailor) => {
    const target = instructionTarget;
    if (!target) return;
    const instructions = txtCustomInstructions ? txtCustomInstructions.value.trim() : "";
    btnSaveAndTailorInstructions.disabled = btnSaveCustomInstructions.disabled = true;
    try {
      const response = await fetch("/api/jobs/instructions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, instructions }),
      });
      const result = await response.json();
      if (!result.success) throw new Error(result.error || "Could not save instructions.");
      const job = (profileJobsCache[target.profileId] || []).find(item => item.id === target.jobId);
      if (job) job.user_instructions = result.user_instructions;
      const sameSelection = activeProfile?.id === target.profileId && selectedJob?.id === target.jobId;
      if (sameSelection) {
        selectedJob.user_instructions = result.user_instructions;
        updateInstructionsButton(selectedJob);
      }
      if (instructionTarget === target) closeCustomInstructionsModal();
      if (tailor && sameSelection && !isTailoringActive) tailorCurrentJob(true, true);
      else showToast(instructions ? "Instructions saved for this posting." : "Instructions cleared for this posting.");
    } catch (err) {
      showToast(err.message || "Could not save instructions.");
    } finally {
      btnSaveAndTailorInstructions.disabled = btnSaveCustomInstructions.disabled = false;
    }
  };
  btnSaveCustomInstructions?.addEventListener("click", () => saveInstructions(false));
  btnSaveAndTailorInstructions?.addEventListener("click", () => saveInstructions(true));

  // Policy Bypass & Instruction Conflict Decision Modal
  const policyDecisionModal = document.getElementById("policyDecisionModal");
  const btnClosePolicyDecisionModal = document.getElementById("btnClosePolicyDecisionModal");
  const btnCancelPolicyDecision = document.getElementById("btnCancelPolicyDecision");
  const btnKeepGlobalConflict = document.getElementById("btnKeepGlobalConflict");
  const btnUseJobConflict = document.getElementById("btnUseJobConflict");
  const btnCombineConflict = document.getElementById("btnCombineConflict");
  const btnApplyPolicyDecision = document.getElementById("btnApplyPolicyDecision");
  const policyDecisionTitle = document.getElementById("policyDecisionTitle");
  const policyDecisionMessage = document.getElementById("policyDecisionMessage");
  const policyDecisionPlan = document.getElementById("policyDecisionPlan");
  const policyDecisionCombined = document.getElementById("policyDecisionCombined");
  const policyDecisionConflicts = document.getElementById("policyDecisionConflicts");
  const policyDecisionReasons = document.getElementById("policyDecisionReasons");
  const policyDecisionAtsNote = document.getElementById("policyDecisionAtsNote");
  let pendingPolicyDecision = null;

  window.openPolicyDecisionModal = (decision) => {
    pendingPolicyDecision = decision;
    const isConflict = decision?.code === "instruction_conflict";
    if (policyDecisionTitle) {
      policyDecisionTitle.textContent = decision?.title || (isConflict ? "⚖️ Combine or Choose Conflicting Instructions" : "⚠️ Authoring Policy Confirmation");
    }
    if (policyDecisionMessage) {
      policyDecisionMessage.textContent = decision?.message || (isConflict
        ? "Your global and job-specific instructions overlap or conflict. Use the AI Combined Solution to follow both together, or pick one side."
        : "Your instructions require bypassing strict authoring policy.");
    }
    if (policyDecisionPlan) {
      const plan = isConflict && Array.isArray(decision?.plan) ? decision.plan.filter(Boolean) : [];
      policyDecisionPlan.innerHTML = plan.length
        ? `<div style="font-weight: 600; color: var(--text-primary); margin-bottom: 4px;">AI Plan Preview</div><ul style="margin: 0 0 0 16px; padding: 0;">${plan.map(p => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`
        : "";
      policyDecisionPlan.style.display = plan.length ? "block" : "none";
    }
    if (policyDecisionCombined) {
      const combinedText = isConflict && typeof decision?.combinedSummary === "string" ? decision.combinedSummary.trim() : "";
      policyDecisionCombined.innerHTML = combinedText
        ? `<div style="font-weight: 600; margin-bottom: 4px;">Recommended: AI Combined Solution</div><div>${escapeHtml(combinedText)}</div>`
        : "";
      policyDecisionCombined.style.display = combinedText ? "block" : "none";
    }
    if (policyDecisionConflicts) {
      const conflicts = isConflict && Array.isArray(decision?.conflicts) ? decision.conflicts.filter(Boolean) : [];
      policyDecisionConflicts.innerHTML = conflicts.map(c => `
        <div style="border: 1px solid var(--border-subtle); border-radius: 8px; padding: 8px 10px; margin-bottom: 6px; font-size: 12px; line-height: 1.45;">
          <div style="font-weight: 600; color: var(--text-primary); margin-bottom: 4px;">${escapeHtml(c.topic || "Instruction Conflict")}</div>
          <div style="color: var(--text-secondary);"><strong>Global rule:</strong> ${escapeHtml(c.globalRule || "")}</div>
          <div style="color: var(--text-secondary);"><strong>Job rule:</strong> ${escapeHtml(c.jobRule || "")}</div>
          ${c.combinedSolution ? `<div style="color: var(--text-primary); margin-top: 3px;"><strong>Combined:</strong> ${escapeHtml(c.combinedSolution)}</div>` : ""}
        </div>
      `).join("");
      policyDecisionConflicts.style.display = conflicts.length ? "block" : "none";
    }
    if (policyDecisionReasons) {
      const reasons = Array.isArray(decision?.reasons) ? decision.reasons.filter(Boolean) : [];
      policyDecisionReasons.innerHTML = reasons.map(r => `<li>${escapeHtml(r)}</li>`).join("");
      policyDecisionReasons.style.display = reasons.length ? "block" : "none";
    }
    if (policyDecisionAtsNote) {
      policyDecisionAtsNote.textContent = decision?.atsNotice || "PDF styling, ATS-friendly single-column layout, and text parsing checks remain enforced.";
    }
    if (btnCancelPolicyDecision) btnCancelPolicyDecision.textContent = isConflict ? "Cancel" : "Keep Policy";
    if (btnKeepGlobalConflict) btnKeepGlobalConflict.style.display = isConflict ? "inline-flex" : "none";
    if (btnUseJobConflict) btnUseJobConflict.style.display = isConflict ? "inline-flex" : "none";
    if (btnCombineConflict) btnCombineConflict.style.display = isConflict ? "inline-flex" : "none";
    if (btnApplyPolicyDecision) btnApplyPolicyDecision.style.display = isConflict ? "none" : "inline-flex";
    if (policyDecisionModal) policyDecisionModal.style.display = "flex";
  };

  const closePolicyDecisionModal = (cancelled = false) => {
    const prev = pendingPolicyDecision;
    pendingPolicyDecision = null;
    if (policyDecisionModal) policyDecisionModal.style.display = "none";
    if (cancelled) {
      showToast(prev?.code === "instruction_conflict" ? "Cancelled tailoring so you can adjust instructions." : "Kept existing CV with strict authoring policy.");
    }
  };

  const resolveConflictDecision = (resolution) => {
    const decision = pendingPolicyDecision;
    closePolicyDecisionModal(false);
    if (!decision) return;
    if (selectedJob?.id === decision.jobId && activeProfile?.id === decision.profileId && !isTailoringActive) {
      const plan = resolution === "combine" ? (decision.combinedSummary || "") : "";
      tailorCurrentJob(true, Boolean(decision.isDeepTailor), Boolean(decision.bypassPolicy), resolution, plan);
    }
  };

  btnClosePolicyDecisionModal?.addEventListener("click", () => closePolicyDecisionModal(true));
  btnCancelPolicyDecision?.addEventListener("click", () => closePolicyDecisionModal(true));
  btnKeepGlobalConflict?.addEventListener("click", () => resolveConflictDecision("keep_global"));
  btnUseJobConflict?.addEventListener("click", () => resolveConflictDecision("use_job"));
  btnCombineConflict?.addEventListener("click", () => resolveConflictDecision("combine"));
  btnApplyPolicyDecision?.addEventListener("click", () => {
    const decision = pendingPolicyDecision;
    closePolicyDecisionModal(false);
    if (!decision) return;
    if (selectedJob?.id === decision.jobId && activeProfile?.id === decision.profileId && !isTailoringActive) {
      tailorCurrentJob(true, Boolean(decision.isDeepTailor), true, decision.conflictResolution || "", decision.conflictPlan || "");
    }
  });

  btnSubmitImportJob?.addEventListener("click", async () => {
    const urlToImport = importJobUrlInput?.value.trim();
    if (!urlToImport || !urlToImport.startsWith("http")) {
      showToast("Please enter a valid job URL starting with http:// or https://");
      return;
    }

    btnSubmitImportJob.disabled = true;
    if (importJobSpinner) importJobSpinner.style.display = "inline-block";
    if (importJobBtnText) importJobBtnText.textContent = "Importing...";
    if (importJobStatus) {
      importJobStatus.style.display = "block";
      importJobStatus.style.color = "var(--apple-blue)";
      importJobStatus.textContent = "Fetching job description and computing ATS match...";
    }

    try {
      const res = await fetch("/api/jobs/import-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: urlToImport,
          profileId: activeProfile?.id
        })
      });
      const data = await res.json();
      if (data.success && data.job) {
        if (activeProfile?.id) delete profileJobsCache[activeProfile.id];
        closeImportJobModal();
        await fetchJobs();
        currentFilter = "imported";
        document.querySelectorAll(".nav-item").forEach(i => i.classList.remove("active"));
        const importedNav = document.querySelector('.nav-item[data-filter="imported"]');
        if (importedNav) importedNav.classList.add("active");
        renderJobs();
        const target = allJobs.find(j => j.id === data.job.id) || data.job;
        selectJob(target);
        showToast(`✨ ${data.explanation || `Imported ${target.title}`}`);
      } else {
        if (importJobStatus) {
          importJobStatus.style.color = "var(--apple-red, #ff453a)";
          importJobStatus.textContent = data.error || "Failed to import job from this URL.";
        }
        showToast(data.error || "Failed to import job");
      }
    } catch (err) {
      console.error("Import URL error:", err);
      if (importJobStatus) {
        importJobStatus.style.color = "var(--apple-red, #ff453a)";
        importJobStatus.textContent = "Network error connecting to import service.";
      }
      showToast("Network error during job import");
    } finally {
      btnSubmitImportJob.disabled = false;
      if (importJobSpinner) importJobSpinner.style.display = "none";
      if (importJobBtnText) importJobBtnText.textContent = "✨ Import & Select";
    }
  });

  importJobUrlInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      btnSubmitImportJob?.click();
    }
  });

  btnSaveSchedule?.addEventListener("click", saveSchedule);
  btnTestRunSchedule?.addEventListener("click", runScheduleTestNow);

  // Frequency Mode radio switching
  document.querySelectorAll('input[name="schedMode"]').forEach(radio => {
    radio.addEventListener("change", (e) => {
      const mode = e.target.value;
      if (mode === "daily") {
        schedIntervalSection.style.display = "none";
        schedDailySection.style.display = "block";
      } else {
        schedIntervalSection.style.display = "block";
        schedDailySection.style.display = "none";
      }
    });
  });

  // Enable/disable toggle visual state
  schedEnabledToggle?.addEventListener("change", () => {
    const isEnabled = schedEnabledToggle.checked;
    scheduleOptionsContainer.style.opacity = isEnabled ? "1" : "0.5";
    scheduleOptionsContainer.style.pointerEvents = isEnabled ? "auto" : "none";
    schedStatusBadge.textContent = isEnabled ? "Active" : "Paused";
    schedStatusBadge.className = isEnabled ? "schedule-status-pill" : "schedule-status-pill paused";
    schedCountdownText.textContent = isEnabled ? "Next run: calculating on save..." : "Schedule paused";
    schedToggleDesc.textContent = isEnabled
      ? "Timer active — searches automatically according to selected frequency."
      : "Timer paused — no background searches will run until enabled.";
  });

  // Studio tabs
  document.querySelectorAll(".tab-btn").forEach(tab => {
    tab.addEventListener("click", async () => {
      if (typeof window.__saveLatexEditor_cv === "function") await window.__saveLatexEditor_cv();
      if (typeof window.__saveLatexEditor_cover === "function") await window.__saveLatexEditor_cover();
      document.querySelectorAll(".tab-btn").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      currentTab = tab.dataset.tab;
      renderStudioTabContent();
    });
  });

  // Tailor action
  btnTailor.addEventListener("click", () => tailorCurrentJob(true, false));
  document.getElementById("btnDeepTailor")?.addEventListener("click", () => tailorCurrentJob(true, true));

  // Mark applied
  btnMarkApplied.addEventListener("click", markCurrentJobApplied);

  // Ignore / Unignore job
  btnIgnoreJob?.addEventListener("click", () => toggleCurrentJobIgnored());

  // Outreach message
  btnCopyRecruiterMsg.addEventListener("click", copyOutreachMessage);

  // Open Job Chat tab
  document.getElementById("btnOpenJobChat")?.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach(t => {
      t.classList.toggle("active", t.dataset.tab === "tab-chat");
    });
    currentTab = "tab-chat";
    renderStudioTabContent();
    setTimeout(() => {
      document.getElementById("jobChatInput")?.focus();
    }, 50);
  });

  // Profile dropdown toggling
  btnProfileDropdown.addEventListener("click", (e) => {
    e.stopPropagation();
    profileDropdownMenu.style.display = profileDropdownMenu.style.display === "none" ? "block" : "none";
  });

  document.addEventListener("click", (e) => {
    if (!profileDropdownMenu.contains(e.target) && !btnProfileDropdown.contains(e.target)) {
      profileDropdownMenu.style.display = "none";
    }
  });

  // Profile modal triggers
  btnOpenNewProfileModal.addEventListener("click", () => {
    profileDropdownMenu.style.display = "none";
    openProfileModal(null);
  });

  btnOpenEditProfileModal.addEventListener("click", () => {
    profileDropdownMenu.style.display = "none";
    openProfileModal(activeProfile);
  });

  sidebarEditProfileBtn.addEventListener("click", () => {
    openProfileModal(activeProfile);
  });

  btnDeleteCurrentProfile.addEventListener("click", deleteCurrentProfile);

  btnCloseProfileModal.addEventListener("click", () => profileModal.style.display = "none");
  btnCancelProfileModal.addEventListener("click", () => profileModal.style.display = "none");
  profileForm.addEventListener("submit", handleSaveProfileForm);
  const referenceFiles = document.getElementById("profileReferenceFiles");
  document.getElementById("btnAddProfileReferences").addEventListener("click", () => referenceFiles.click());
  referenceFiles.addEventListener("change", () => {
    const files = Array.from(referenceFiles.files);
    referenceFiles.value = "";
    void addProfileReferenceFiles(files);
  });
  document.querySelectorAll("[data-add-profile-record]").forEach(button => {
    button.addEventListener("click", () => addProfileEditorRecord(button.dataset.addProfileRecord));
  });
  document.addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-remove-profile-record]");
    if (removeButton) removeButton.closest(".profile-record-card")?.remove();
  });

  // Import Resume modal triggers
  btnOpenImportResumeModal.addEventListener("click", () => {
    profileDropdownMenu.style.display = "none";
    rawResumeInput.value = "";
    selectedResumeFile = null;
    const defaultState = document.getElementById("dropzoneDefaultState");
    const selectedState = document.getElementById("dropzoneSelectedState");
    if (defaultState) defaultState.style.display = "block";
    if (selectedState) selectedState.style.display = "none";

    const newRadio = document.querySelector('input[name="importProfileMode"][value="new"]');
    if (newRadio) newRadio.checked = true;
    const updateLabel = document.getElementById("importUpdateProfileLabel");
    if (updateLabel) updateLabel.textContent = `✏️ Update Active Profile (${activeProfile?.name || 'Current'})`;

    importResumeModal.style.display = "flex";
  });
  document.getElementById("btnSidebarUploadResume")?.addEventListener("click", () => {
    rawResumeInput.value = "";
    selectedResumeFile = null;
    const defaultState = document.getElementById("dropzoneDefaultState");
    const selectedState = document.getElementById("dropzoneSelectedState");
    if (defaultState) defaultState.style.display = "block";
    if (selectedState) selectedState.style.display = "none";

    const updateRadio = document.querySelector('input[name="importProfileMode"][value="update"]');
    if (updateRadio) updateRadio.checked = true;
    const updateLabel = document.getElementById("importUpdateProfileLabel");
    if (updateLabel) updateLabel.textContent = `✏️ Update Active Profile (${activeProfile?.name || 'Current'})`;

    importResumeModal.style.display = "flex";
  });
  // In-Modal Profile Resume Dropzone & AI Auto-Fill Listeners
  const profileDropzone = document.getElementById("profileModalDropzone");
  const profileFileInput = document.getElementById("profileModalFileInput");
  const btnModalAutoFill = document.getElementById("btnProfileModalAutoFill");

  if (profileDropzone && profileFileInput) {
    profileDropzone.addEventListener("click", (e) => {
      if (e.target === profileFileInput || e.target === btnModalAutoFill) return;
      profileFileInput.click();
    });
    profileFileInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleProfileModalAutofill(file);
    });
    profileDropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      profileDropzone.classList.add("dragover");
    });
    profileDropzone.addEventListener("dragleave", () => profileDropzone.classList.remove("dragover"));
    profileDropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      profileDropzone.classList.remove("dragover");
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleProfileModalAutofill(file);
    });
  }

  btnModalAutoFill?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (profileFileInput?.files && profileFileInput.files[0]) {
      handleProfileModalAutofill(profileFileInput.files[0]);
    } else {
      profileFileInput?.click();
    }
  });

  btnCloseImportModal.addEventListener("click", () => importResumeModal.style.display = "none");
  btnCancelImportModal.addEventListener("click", () => importResumeModal.style.display = "none");
  btnParseResumeRun.addEventListener("click", handleImportResume);

  // Resume File Dropzone & Input
  const dropzone = document.getElementById("resumeDropzone");
  const fileInput = document.getElementById("resumeFileInput");
  const btnRemoveSelected = document.getElementById("btnRemoveSelectedFile");

  if (dropzone && fileInput) {
    dropzone.addEventListener("click", (e) => {
      if (e.target === fileInput) return;
      if (e.target && e.target.id === "btnRemoveSelectedFile") return;
      fileInput.click();
    });
    fileInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleResumeFileRead(file);
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleResumeFileRead(file);
    });
  }

  btnRemoveSelected?.addEventListener("click", (e) => {
    e.stopPropagation();
    selectedResumeFile = null;
    if (fileInput) {
      fileInput.value = "";
      fileInput.style.display = "";
    }
    const defaultState = document.getElementById("dropzoneDefaultState");
    const selectedState = document.getElementById("dropzoneSelectedState");
    if (defaultState) defaultState.style.display = "block";
    if (selectedState) selectedState.style.display = "none";
    if (rawResumeInput) {
      rawResumeInput.value = "";
      rawResumeInput.placeholder = "Paste full resume text or LaTeX code here...";
    }
    showToast("Attached file removed.");
  });

  // Location Preferences Modal
  const btnCustomizeLocations = document.getElementById("btnCustomizeLocations");
  const locationPrefsModal = document.getElementById("locationPrefsModal");
  const btnCloseLocationPrefsModal = document.getElementById("btnCloseLocationPrefsModal");
  const btnCancelLocationPrefsModal = document.getElementById("btnCancelLocationPrefsModal");
  const locationPrefsForm = document.getElementById("locationPrefsForm");
  const locFormRadiusSlider = document.getElementById("locFormRadiusSlider");
  const locRadiusDisplay = document.getElementById("locRadiusDisplay");
  const locFormHomeCity = document.getElementById("locFormHomeCity");
  const locFormPostcode = document.getElementById("locFormPostcode");
  const locFormCountry = document.getElementById("locFormCountry");
  const locFormTargetLocations = document.getElementById("locFormTargetLocations");
  const locFormVisaRequired = document.getElementById("locFormVisaRequired");
  const locFormExcludeSc = document.getElementById("locFormExcludeSc");

  if (btnCustomizeLocations) {
    btnCustomizeLocations.addEventListener("click", () => {
      if (!activeProfile) return;
      locFormHomeCity.value = activeProfile.location || "";
      locFormPostcode.value = activeProfile.postcode || "";
      if (locFormCountry) locFormCountry.value = activeProfile.country || "";
      locFormRadiusSlider.value = activeProfile.preferredRadiusMiles || 50;
      locRadiusDisplay.textContent = `${activeProfile.preferredRadiusMiles || 50} miles`;
      locFormTargetLocations.value = (activeProfile.targetLocations || []).join(", ");
      locFormVisaRequired.checked = !!activeProfile.visaSponsorshipRequired;
      if (locFormExcludeSc) locFormExcludeSc.checked = Boolean(activeProfile.excludeSecurityClearance);
      locationPrefsModal.style.display = "flex";
    });
  }

  locFormRadiusSlider?.addEventListener("input", (e) => {
    locRadiusDisplay.textContent = `${e.target.value} miles`;
  });

  const closeLocPrefs = () => { if (locationPrefsModal) locationPrefsModal.style.display = "none"; };
  btnCloseLocationPrefsModal?.addEventListener("click", closeLocPrefs);
  btnCancelLocationPrefsModal?.addEventListener("click", closeLocPrefs);

  locationPrefsForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activeProfile) return;

    const targets = locFormTargetLocations.value
      .split(",")
      .map(t => t.trim())
      .filter(t => t.length > 0);

    const updated = {
      ...activeProfile,
      location: locFormHomeCity.value.trim(),
      postcode: locFormPostcode.value.trim(),
      country: locFormCountry ? locFormCountry.value.trim() : activeProfile.country,
      preferredRadiusMiles: parseInt(locFormRadiusSlider.value) || 50,
      targetLocations: targets.length > 0 ? targets : ["Remote"],
      visaSponsorshipRequired: locFormVisaRequired.checked,
      excludeSecurityClearance: locFormExcludeSc ? locFormExcludeSc.checked : Boolean(activeProfile.excludeSecurityClearance)
    };

    try {
      const res = await fetch("/api/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updated)
      });
      const data = await res.json();
      if (data.success) {
        activeProfile = data.profile;
        multiFilter.hideSc = Boolean(activeProfile.excludeSecurityClearance);
        updateProfileUI();
        closeLocPrefs();
        showToast("📍 Location priorities & commute radius updated!");
        await fetchJobs();
      } else {
        showToast("Failed to update location preferences");
      }
    } catch (err) {
      console.error(err);
      showToast("Error updating location preferences");
    }
  });

  // AI Configuration triggers
  btnAiSettings.addEventListener("click", openAiModal);
  btnCloseAiModal.addEventListener("click", () => aiConfigModal.style.display = "none");
  btnTestAiConnection.addEventListener("click", testAiConnection);
  btnSaveAiConfig.addEventListener("click", saveAiConfig);
  document.getElementById("btnAutoSelectBestModel")?.addEventListener("click", handleAutoSelectBestModel);

  document.querySelectorAll('input[name="aiProvider"]').forEach(radio => {
    radio.addEventListener("change", (e) => {
      const val = e.target.value;
      ollamaSettings.style.display = val === "ollama" ? "block" : "none";
      anthropicSettings.style.display = val === "anthropic" ? "block" : "none";
      openaiSettings.style.display = val === "openai" ? "block" : "none";
      geminiSettings.style.display = val === "gemini" ? "block" : "none";
      openrouterSettings.style.display = val === "openrouter" ? "block" : "none";
      nvidiaSettings.style.display = val === "nvidia" ? "block" : "none";
      if (val !== "builtin") {
        scanProviderModels(val);
      }
    });
  });

  // Scenario Bar
  btnScenarioRun.addEventListener("click", runScenarioPrompt);
  scenarioInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runScenarioPrompt();
    }
  });

  // Quick Scenario Chips
  document.querySelectorAll(".scenario-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      scenarioInput.value = chip.dataset.prompt;
      runScenarioPrompt();
    });
  });

  // Keyboard shortcut: cmd+k for search
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "k") {
      e.preventDefault();
      searchInput.focus();
    }
  });
}

// --------------------------------------------------------------------------
// Multi-Profile Management
// --------------------------------------------------------------------------

async function fetchProfiles() {
  try {
    const res = await fetch("/api/profiles");
    if (!res.ok) return;
    const data = await res.json();
    allProfiles = data.profiles || [];
    const activeId = data.activeProfileId;
    activeProfile = allProfiles.find(p => p.id === activeId) || allProfiles[0];
    multiFilter.hideSc = Boolean(activeProfile?.excludeSecurityClearance);

    updateProfileUI();
    renderProfileDropdownList();
    if (activeProfile?.schedule) {
      applyScheduleUI(activeProfile.schedule);
    }
  } catch (err) {
    console.error("Failed to load candidate profiles:", err);
  }
}

function getProfileCurrencySymbol(profile = activeProfile) {
  if (!profile) return "£";
  const loc = ((profile.location || "") + " " + (profile.country || "")).toLowerCase();
  const isDe = /germany|deutschland|berlin|munich|chemnitz|leipzig|dresden|frankfurt|hamburg|sachsen|\bde\b/i.test(loc);
  const isUs = /united states|\busa\b|\bus\b|america|new york|california|austin|texas|san francisco|seattle/i.test(loc);
  const isIndia = /india|\bin\b|bangalore|hyderabad|mumbai|delhi|pune|chennai|noida/i.test(loc);
  return isDe ? "€" : (isIndia ? "₹" : (isUs ? "$" : "£"));
}

function updateProfileUI() {
  if (!activeProfile) return;

  const loc = (activeProfile.location || "").toLowerCase();
  const isUk = /united kingdom|\buk\b|england|scotland|wales|hartlepool|london|manchester|leeds|birmingham/i.test(loc);
  const isDe = /germany|deutschland|berlin|munich|chemnitz|leipzig|dresden|frankfurt|hamburg|sachsen/i.test(loc);
  const isUs = /united states|\busa\b|america|new york|california/i.test(loc);
  const isIndia = /india|bangalore|hyderabad|mumbai|delhi|pune/i.test(loc);

  topProfileName.textContent = activeProfile.name;
  sidebarProfileName.textContent = activeProfile.name;
  sidebarProfileRole.textContent = activeProfile.headline;
  sidebarProfileLocation.textContent = `📍 ${activeProfile.location}`;

  let visaText = "";
  if (activeProfile.visaSponsorshipRequired) {
    visaText = isUk ? "🛡️ Skilled Worker Sponsor Required" : "🛡️ Visa Sponsorship Required";
  } else {
    if (isDe) visaText = "✅ Direct EU / German Work Authorisation";
    else if (isUk) visaText = "✅ Direct UK Work Authorisation";
    else if (isUs) visaText = "✅ Direct US Work Authorisation";
    else if (isIndia) visaText = "✅ Direct Work Authorisation (India)";
    else visaText = "✅ Direct Work Authorisation";
  }
  sidebarProfileVisa.textContent = visaText;
  sidebarProfileVisa.style.background = activeProfile.visaSponsorshipRequired ? "var(--apple-purple-bg)" : "var(--apple-green-bg)";
  sidebarProfileVisa.style.color = activeProfile.visaSponsorshipRequired ? "var(--apple-purple)" : "var(--apple-green)";

  if (sidebarResumeSource) {
    const source = activeProfile.sourceResume;
    sidebarResumeSource.textContent = source?.fileName
      ? `Source stored locally: ${source.fileName}`
      : "No source résumé stored";
    sidebarResumeSource.title = source?.importedAt ? `Imported ${new Date(source.importedAt).toLocaleString()}` : "";
  }

  const currencySymbol = getProfileCurrencySymbol(activeProfile);
  sidebarStatBase.textContent = `${activeProfile.location.split(",")[0]}${activeProfile.postcode ? ` (${activeProfile.postcode})` : ''}`;
  sidebarStatRadius.textContent = `${activeProfile.preferredRadiusMiles || 50} miles`;
  const minSal = (typeof activeProfile.minSalary === "number") ? activeProfile.minSalary : 0;
  sidebarStatSalary.textContent = minSal > 0 ? `${currencySymbol}${minSal.toLocaleString()}` : "Open / Flexible";

  renderLocationNavFilters();
}

function renderProfileDropdownList() {
  dropdownProfileList.innerHTML = "";
  allProfiles.forEach(p => {
    const item = document.createElement("div");
    item.className = `dropdown-profile-item ${p.id === activeProfile?.id ? "active" : ""}`;
    item.style.display = "flex";
    item.style.alignItems = "center";
    item.style.justifyContent = "space-between";
    item.style.padding = "8px 12px";

    const left = document.createElement("div");
    left.style.flex = "1";
    left.style.minWidth = "0";
    left.style.cursor = "pointer";
    left.innerHTML = `
      <div style="font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(p.name)}</div>
      <div style="font-size: 11px; opacity: 0.8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(p.headline || "Candidate Profile")}</div>
    `;
    left.addEventListener("click", () => switchActiveProfile(p.id));

    const right = document.createElement("div");
    right.style.display = "flex";
    right.style.alignItems = "center";
    right.style.gap = "8px";
    right.style.marginLeft = "8px";

    if (p.id === activeProfile?.id) {
      const check = document.createElement("span");
      check.textContent = "✓";
      check.style.color = "#22c55e";
      check.style.fontWeight = "bold";
      right.appendChild(check);
    }

    if (allProfiles.length > 1) {
      const btnDel = document.createElement("button");
      btnDel.title = `Delete profile: ${p.name}`;
      btnDel.innerHTML = "🗑️";
      btnDel.style.background = "transparent";
      btnDel.style.border = "none";
      btnDel.style.cursor = "pointer";
      btnDel.style.padding = "2px 4px";
      btnDel.style.fontSize = "12px";
      btnDel.style.opacity = "0.6";
      btnDel.style.borderRadius = "4px";
      btnDel.addEventListener("mouseenter", () => { btnDel.style.opacity = "1"; btnDel.style.background = "rgba(239, 68, 68, 0.2)"; });
      btnDel.addEventListener("mouseleave", () => { btnDel.style.opacity = "0.6"; btnDel.style.background = "transparent"; });
      btnDel.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteProfileById(p.id, p.name);
      });
      right.appendChild(btnDel);
    }

    item.appendChild(left);
    item.appendChild(right);
    dropdownProfileList.appendChild(item);
  });

  // Hide or show delete button (can't delete if only 1 profile)
  btnDeleteCurrentProfile.style.display = allProfiles.length > 1 ? "flex" : "none";
}

function clearStudioView() {
  activeTailoredData = null;
  selectedJob = null;
  studioJobTitle.textContent = "Selecting opportunity...";
  studioCompanyName.textContent = "";
  studioLocation.textContent = "";
  if (btnEditJobMetadata) btnEditJobMetadata.style.display = "none";
  const atsBadge = document.getElementById("studioAtsBadge");
  if (atsBadge) atsBadge.style.display = "none";
  studioLinkBtn.style.display = "none";
  studioSponsorBanner.style.display = "none";
  studioActionsBar.style.display = "none";
  studioTabs.style.display = "none";
  studioContent.innerHTML = `
    <div style="text-align: center; color: var(--text-tertiary); padding: 60px 20px;">
      <div style="font-size: 32px; margin-bottom: 12px; opacity: 0.6;">🎯</div>
      <div style="font-weight: 600; font-size: 14px; margin-bottom: 6px; color: var(--text-secondary);">Select an opportunity from the feed</div>
      <div style="font-size: 12px; max-width: 360px; margin: 0 auto; line-height: 1.5;">Choose any vacancy on the left to inspect the grounded multi-dimensional ATS evaluation, tailored CV, and cover letter.</div>
    </div>
  `;
}

async function switchActiveProfile(profileId) {
  profileDropdownMenu.style.display = "none";
  clearStudioView();
  currentDocLang = "native";
  const targetProfile = allProfiles.find(p => p.id === profileId);

  // 1. Instant optimistic UI switch (0ms latency)
  if (targetProfile) {
    activeProfile = targetProfile;
    multiFilter.hideSc = Boolean(activeProfile.excludeSecurityClearance);
    updateProfileUI();
    renderProfileDropdownList();
    if (targetProfile.schedule) {
      applyScheduleUI(targetProfile.schedule);
      updateFeedSyncStatus({
        scheduleStatus: targetProfile.schedule,
        lastSearch: targetProfile.schedule.lastRunResult ? {
          completedAt: targetProfile.schedule.lastRunAt,
          addedCount: targetProfile.schedule.lastRunResult.addedCount
        } : null
      });
    } else {
      applyScheduleUI(null);
    }

    // Instantly dynamically switch feed to this profile's cached jobs
    if (profileJobsCache[profileId] && profileJobsCache[profileId].length > 0) {
      allJobs = profileJobsCache[profileId];
      renderLocationNavFilters();
      updateBadgeCounts();
      renderJobs();
      if (allJobs.length > 0) {
        selectJob(allJobs[0]);
      }
    } else {
      // Clear previous candidate's opportunities immediately so the list never shows mismatched jobs
      allJobs = [];
      matchingFeedJobs = [];
      shownJobCount = 0;
      btnLoadMoreJobs.hidden = true;
      renderLocationNavFilters();
      updateBadgeCounts();
      if (feedCount) feedCount.textContent = "Loading...";
      if (jobListEl) {
        jobListEl.innerHTML = `
          <div style="text-align: center; color: var(--text-tertiary); padding: 50px 15px; font-size: 13px;">
            <div class="spinner" style="display: inline-block; margin-bottom: 12px; width: 22px; height: 22px; border: 2px solid var(--border-color); border-top-color: var(--apple-blue); border-radius: 50%; animation: spin 0.8s linear infinite;"></div>
            <div style="font-weight: 500; color: var(--text-secondary);">Loading opportunities for ${escapeHtml(targetProfile.name)}...</div>
          </div>
        `;
      }
    }
  }

  try {
    const res = await fetch("/api/profiles/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: profileId })
    });
    const data = await res.json();
    if (data.success) {
      activeProfile = data.activeProfile;
      multiFilter.hideSc = Boolean(activeProfile.excludeSecurityClearance);
      updateProfileUI();
      renderProfileDropdownList();
      showToast(`Switched active profile to ${activeProfile.name}`);

      // 2. Authoritative schedule and sync status from server
      if (data.scheduleStatus) {
        applyScheduleUI(data.scheduleStatus);
      } else if (activeProfile.schedule) {
        applyScheduleUI(activeProfile.schedule);
      }
      updateFeedSyncStatus(data);

      // 3. Reset sync baseline to prevent cross-profile count diff notifications
      lastKnownProfileId = activeProfile.id;
      lastKnownSearchCompletedAt = data.lastSearch?.completedAt || data.scheduleStatus?.lastRunAt || null;
      lastKnownJobsCount = data.relevantJobsCount !== undefined ? data.relevantJobsCount : 0;

      await fetchJobs(true);
      await fetchDiagnostics();
    }
  } catch (err) {
    console.error("Failed to switch profile:", err);
    showToast("Error switching profile");
  }
}

function unwrapCompoundSkillItem(raw) {
  if (!raw || typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed.includes("(") && !trimmed.includes(",")) return [trimmed];

  const stripped = trimmed.replace(/^.*?\{:\s*/, "").replace(/\}\s*$/, "").trim();
  const parenMatch = stripped.match(/^([A-Za-z0-9\s/]+)\s*\(([\s\S]*)\)$/);
  if (parenMatch) {
    const prefix = parenMatch[1].trim();
    const inner = parenMatch[2].trim();
    const hasCrossCategory = /\b(?:kubernetes|docker|helm|argocd|terraform|ansible|jenkins|github\s*actions|prometheus|grafana|sonarqube|python|bash|typescript)\b/i.test(inner);
    if (hasCrossCategory && (inner.includes(",") || inner.length > 40)) {
      const items = inner.split(/,(?![^(]*\))/g).map(s => s.trim()).filter(Boolean);
      if (/^(?:aws|azure|gcp)$/i.test(prefix)) {
        const cloudServices = [];
        const otherSkills = [];
        for (const item of items) {
          if (/^(?:eks|ec2|vpc|rds|lambda|nlb|alb|nlb\/alb|cloudfront|s3|iam|irsa|route53|secrets\s*manager|ssm|parameter\s*store|sqs|sns)$/i.test(item.toLowerCase())) {
            cloudServices.push(item);
          } else {
            otherSkills.push(item);
          }
        }
        const res = otherSkills;
        if (cloudServices.length > 0) res.unshift(`${prefix.toUpperCase()} (${cloudServices.join(", ")})`);
        else res.unshift(prefix.toUpperCase());
        return res;
      }
      return items;
    }
  }

  if (stripped.includes("(") && !stripped.includes(")") && stripped.length > 30) {
    return stripped.split(/[,()]/g).map(s => s.trim()).filter(Boolean);
  }

  return [stripped];
}

function extractAllSkillsFlat(skillsObj, keywords) {
  const set = new Set();
  const addSkill = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    const items = unwrapCompoundSkillItem(raw);
    for (const item of items) {
      if (item && item.trim()) set.add(item.trim());
    }
  };

  if (skillsObj && typeof skillsObj === "object") {
    for (const [key, val] of Object.entries(skillsObj)) {
      if (Array.isArray(val)) {
        for (const s of val) addSkill(s);
      }
    }
  }
  if (Array.isArray(keywords)) {
    for (const k of keywords) addSkill(k);
  }
  return Array.from(set);
}

function splitSkillsList(text) {
  if (!text) return [];
  const results = [];
  let current = "";
  let parenDepth = 0;
  let charsSinceParen = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "[" || ch === "{") {
      parenDepth++;
      charsSinceParen = 0;
      current += ch;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (parenDepth > 0) parenDepth--;
      charsSinceParen = 0;
      current += ch;
    } else if (ch === ",") {
      // Check if text immediately after comma looks like a new top-level skill
      const remainder = text.slice(i + 1).trim();
      const nextWord = remainder.split(/[\s,()]/)[0].toLowerCase();
      const topLevelKeywords = ["aws", "azure", "gcp", "docker", "kubernetes", "k8s", "helm", "terraform", "ansible", "jenkins", "gitlab", "github", "prometheus", "grafana", "splunk", "python", "bash", "typescript", "react", "c#", ".net", "dynamics", "power", "sql"];
      const isNextKeyword = topLevelKeywords.includes(nextWord);

      if (parenDepth > 0 && (charsSinceParen > 40 || isNextKeyword)) {
        parenDepth = 0;
      }

      if (parenDepth === 0) {
        const trimmed = current.trim();
        if (trimmed) results.push(trimmed);
        current = "";
        charsSinceParen = 0;
      } else {
        current += ch;
        charsSinceParen++;
      }
    } else {
      current += ch;
      if (parenDepth > 0) charsSinceParen++;
    }
  }
  const lastTrimmed = current.trim();
  if (lastTrimmed) results.push(lastTrimmed);

  // Clean dangling unmatched leading closing parens and extra commas
  return results.flatMap(s => unwrapCompoundSkillItem(s.replace(/^\s*\)+\s*/, "").replace(/^[,\s]+|[,\s]+$/g, ""))).filter(Boolean);
}

function groupManualSkills(rawSkills, baseSkills) {
  const rawTrimmed = (rawSkills || []).map(s => s.trim()).filter(Boolean);
  const rawLowerMap = new Map();
  for (const s of rawTrimmed) {
    rawLowerMap.set(s.toLowerCase(), s);
  }
  const remaining = new Set(rawLowerMap.keys());

  const result = {};
  const knownCategories = baseSkills && typeof baseSkills === "object"
    ? Object.keys(baseSkills)
    : ["cloud", "containers", "iac", "cicd", "monitoring", "security", "languages", "devops", "tools"];

  for (const cat of knownCategories) {
    result[cat] = [];
  }
  if (!result.cloud) result.cloud = [];
  if (!result.containers) result.containers = [];
  if (!result.devops) result.devops = [];
  if (!result.iac) result.iac = [];
  if (!result.cicd) result.cicd = [];
  if (!result.monitoring) result.monitoring = [];
  if (!result.security) result.security = [];
  if (!result.languages) result.languages = [];
  if (!result.tools) result.tools = [];

  // Filter existing categories: ONLY retain skills that the user kept in rawSkills
  if (baseSkills && typeof baseSkills === "object") {
    for (const [cat, arr] of Object.entries(baseSkills)) {
      if (!Array.isArray(arr)) continue;
      if (!result[cat]) result[cat] = [];
      for (const item of arr) {
        if (typeof item !== "string") continue;
        const lower = item.trim().toLowerCase();
        if (rawLowerMap.has(lower)) {
          const userVersion = rawLowerMap.get(lower);
          if (!result[cat].includes(userVersion)) {
            result[cat].push(userVersion);
          }
          remaining.delete(lower);
        }
      }
    }
  }

  // Categorize any newly added or renamed skills across technical, cloud, enterprise, and domain categories
  const dynamicsKw = ["dynamics", "power platform", "dataverse", "power apps", "power automate", "x++", "d365", "crm", "power bi", "pac cli"];
  const qaKw = ["selenium", "cypress", "playwright", "appium", "cucumber", "postman", "jmeter", "soapui", "k6", "testrail", "xray", "zephyr", "istqb", "manual test", "functional test", "automation test", "regression"];
  const healthKw = ["nursing", "clinical", "triage", "patient care", "medication", "ehr", "epic", "cerner", "wound care", "bls", "acls", "phlebotomy"];
  const financeKw = ["accounting", "financial", "audit", "tax", "gaap", "ifrs", "ledger", "payroll", "cpa", "acca", "sap fico", "quickbooks"];
  const cloudKw = ["aws", "azure", "gcp", "cloud", "google cloud", "bicep", "cloudformation", "cloudfront", "route53", "vpc", "s3", "ec2", "parameter store", "secrets manager", "lambda", "rds", "iam", "irsa"];
  const containerKw = ["kubernetes", "k8s", "docker", "helm", "argocd", "argo rollouts", "istio", "ecr", "container", "containerd", "podman"];
  const iacKw = ["terraform", "cdk", "ansible", "cloudformation", "pulumi", "puppet", "chef", "bicep", "packer"];
  const cicdKw = ["jenkins", "github actions", "gitlab", "concourse", "gocd", "git", "ci/cd", "artifactory", "nexus", "vsts", "bitbucket", "circleci", "travis"];
  const monitorKw = ["prometheus", "grafana", "alertmanager", "splunk", "zabbix", "cloudwatch", "datadog", "dynatrace", "new relic", "pagerduty", "elk", "kibana", "loki", "opentelemetry"];
  const secKw = ["sonatype", "veracode", "sonarqube", "waf", "vault", "trivy", "snyk", "zero trust", "cis", "nist", "iso27001"];
  const langKw = ["python", "bash", "shell", "typescript", "javascript", "golang", "go", "php", "ruby", "rust", "c++", "c#", ".net", "dotnet", "java", "sql", "html", "css", "react", "angular", "vue", "fastapi", "django", "flask", "spring", "node", "next.js", "ffmpeg"];

  for (const lower of remaining) {
    const s = rawLowerMap.get(lower);
    if (dynamicsKw.some(k => lower.includes(k))) {
      const dynCat = Object.keys(result).find(k => /dynamics|power\s*platform|crm/i.test(k));
      if (dynCat) result[dynCat].push(s);
      else result.tools.push(s);
    } else if (qaKw.some(k => lower.includes(k))) {
      const qaCat = Object.keys(result).find(k => /qa|test|automation/i.test(k));
      if (qaCat) result[qaCat].push(s);
      else result.tools.push(s);
    } else if (healthKw.some(k => lower.includes(k))) {
      const hCat = Object.keys(result).find(k => /clinical|nursing|health|patient/i.test(k));
      if (hCat) result[hCat].push(s);
      else result.tools.push(s);
    } else if (financeKw.some(k => lower.includes(k))) {
      const fCat = Object.keys(result).find(k => /finance|accounting|audit|tax/i.test(k));
      if (fCat) result[fCat].push(s);
      else result.tools.push(s);
    } else if (cloudKw.some(k => lower.includes(k))) {
      result.cloud.push(s);
    } else if (containerKw.some(k => lower.includes(k))) {
      result.containers.push(s);
    } else if (iacKw.some(k => lower.includes(k))) {
      result.iac.push(s);
    } else if (cicdKw.some(k => lower.includes(k))) {
      result.cicd.push(s);
    } else if (monitorKw.some(k => lower.includes(k))) {
      result.monitoring.push(s);
    } else if (secKw.some(k => lower.includes(k))) {
      result.security.push(s);
    } else if (langKw.some(k => lower.includes(k))) {
      result.languages.push(s);
    } else {
      result.tools.push(s);
    }
  }

  // Remove empty categories so non-devops candidates are not polluted
  for (const cat of Object.keys(result)) {
    if (!result[cat] || result[cat].length === 0) {
      delete result[cat];
    }
  }

  return result;
}

async function handleProfileModalAutofill(file) {
  if (!file) return;
  const request = ++profileAutofillRequest;
  const profileId = document.getElementById("formProfileId").value;
  const statusEl = document.getElementById("profileModalAutofillStatus");
  const primaryText = document.getElementById("profileDropzonePrimaryText");
  const icon = document.getElementById("profileDropzoneIcon");
  const spinner = document.getElementById("profileAutoFillBtnSpinner");
  const btnText = document.getElementById("profileAutoFillBtnText");
  const btn = document.getElementById("btnProfileModalAutoFill");

  if (primaryText) primaryText.textContent = `📄 ${file.name} (${Math.round(file.size / 1024) || 1} KB)`;
  if (icon) icon.textContent = file.name.toLowerCase().endsWith(".pdf") ? "📑" : file.name.toLowerCase().endsWith(".tex") ? "📝" : "📄";
  if (statusEl) {
    statusEl.style.display = "flex";
    statusEl.innerHTML = `<span class="spinner" style="display:inline-block; width:12px; height:12px; margin-right:6px;"></span> Extracting candidate profile with AI...`;
  }
  if (spinner) spinner.style.display = "inline-block";
  if (btnText) btnText.textContent = "Auto-filling...";
  if (btn) btn.disabled = true;

  try {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("previewOnly", "true");
    if (profileId) formData.append("targetProfileId", profileId);

    const res = await fetch("/api/profiles/parse-resume", {
      method: "POST",
      body: formData
    });
    const data = await res.json();
    if (request !== profileAutofillRequest || profileModal.style.display === "none") return;
    if (data.success && data.profile) {
      const p = data.profile;
      pendingModalProfileData = p;

      if (p.name) document.getElementById("formName").value = p.name;
      if (p.headline) document.getElementById("formHeadline").value = p.headline;
      if (p.email) document.getElementById("formEmail").value = p.email;
      if (p.phone) document.getElementById("formPhone").value = p.phone;
      if (p.location) document.getElementById("formLocation").value = p.location;
      if (p.postcode) document.getElementById("formPostcode").value = p.postcode;
      if (p.country && document.getElementById("formCountry")) document.getElementById("formCountry").value = p.country;
      if (p.linkedin) document.getElementById("formLinkedin").value = p.linkedin;
      if (p.github) document.getElementById("formGithub").value = p.github;
      if (p.portfolio && document.getElementById("formPortfolio")) document.getElementById("formPortfolio").value = p.portfolio;
      document.getElementById("formSummary").value = p.summary || "";
      document.getElementById("formSpokenLanguages").value = (p.spokenLanguages || []).join(", ");
      if (p.preferredRadiusMiles) document.getElementById("formRadius").value = p.preferredRadiusMiles;
      if (typeof p.minSalary === "number") document.getElementById("formMinSalary").value = p.minSalary;
      if (typeof p.visaSponsorshipRequired === "boolean") document.getElementById("formVisaRequired").checked = p.visaSponsorshipRequired;
      if (typeof p.enableDeepTailor === "boolean") document.getElementById("formEnableDeepTailor").checked = p.enableDeepTailor;

      const roles = (p.targetRoles && p.targetRoles.length) ? p.targetRoles : (p.headline ? [p.headline] : []);
      if (roles.length) document.getElementById("formTargetRoles").value = roles.join(", ");

      const locations = (p.targetLocations && p.targetLocations.length) ? p.targetLocations : (p.location ? ["Remote", p.location] : []);
      if (locations.length) document.getElementById("formTargetLocations").value = locations.join(", ");

      const allSkills = extractAllSkillsFlat(p.skills, p.keywords);
      if (allSkills.length) document.getElementById("formSkills").value = allSkills.join(", ");
      renderProfileEditorRecords(p);

      if (statusEl) {
        statusEl.innerHTML = `<span style="color: var(--apple-green); font-weight: 600;">✅ Auto-filled all fields with AI from ${escapeHtml(file.name)}!</span> <span style="color: var(--text-secondary); margin-left: 6px;">Review or customize any field below before saving.</span>`;
      }
      if (icon) icon.textContent = "✨";
      showToast(`✨ Auto-filled profile fields for ${p.name || "candidate"}!`);
    } else {
      if (statusEl) {
        statusEl.innerHTML = `<span style="color: var(--apple-red); font-weight: 500;">⚠️ ${escapeHtml(data.error || "Could not parse resume")}</span>`;
      }
      showToast(data.error || "Failed to parse resume");
    }
  } catch (err) {
    if (request !== profileAutofillRequest || profileModal.style.display === "none") return;
    console.error("Auto-fill error:", err);
    if (statusEl) {
      statusEl.innerHTML = `<span style="color: var(--apple-red); font-weight: 500;">⚠️ Error parsing resume</span>`;
    }
    showToast("Error during AI auto-fill");
  } finally {
    if (request === profileAutofillRequest) resetProfileAutofillButton();
  }
}

function resetProfileAutofillButton() {
  const spinner = document.getElementById("profileAutoFillBtnSpinner");
  const text = document.getElementById("profileAutoFillBtnText");
  const button = document.getElementById("btnProfileModalAutoFill");
  if (spinner) spinner.style.display = "none";
  if (text) text.textContent = "✨ Auto-Fill with AI";
  if (button) button.disabled = false;
}

const profileRecordEditorFields = {
  experience: {
    container: "experienceEditorList", heading: "Position",
    fields: [
      { key: "role", label: "Job title", placeholder: "Cloud Engineer" },
      { key: "company", label: "Employer", placeholder: "Company name" },
      { key: "location", label: "Location", placeholder: "City, Country" },
      { key: "startDate", label: "Start date", placeholder: "Jan 2021" },
      { key: "endDate", label: "End date", placeholder: "Present" },
      { key: "bullets", label: "Responsibilities (one per line)", type: "textarea", span: true, placeholder: "Describe work you actually did, one point per line." },
    ]
  },
  education: {
    container: "educationEditorList", heading: "Education",
    fields: [
      { key: "degree", label: "Degree or qualification", placeholder: "B.Tech in Electrical and Electronics Engineering" },
      { key: "institution", label: "Institution", placeholder: "University or college" },
      { key: "location", label: "Location", placeholder: "City, Country" },
      { key: "startDate", label: "Start date", placeholder: "Aug 2012" },
      { key: "endDate", label: "End date", placeholder: "May 2016" },
      { key: "details", label: "Additional details", type: "textarea", span: true, placeholder: "Optional course or thesis details" },
    ]
  },
  certification: {
    container: "certificationEditorList", heading: "Certification",
    fields: [
      { key: "name", label: "Certificate", placeholder: "Certification name" },
      { key: "issuer", label: "Issuing organisation", placeholder: "Issuer" },
      { key: "year", label: "Year", placeholder: "2025", span: true },
    ]
  },
  project: {
    container: "projectEditorList", heading: "Project",
    fields: [
      { key: "name", label: "Project name", placeholder: "Project name" },
      { key: "tools", label: "Tools and technologies", placeholder: "AWS, Terraform, Python" },
      { key: "category", label: "Category", placeholder: "Cloud platform" },
      { key: "bullets", label: "Work or outcomes (one per line)", type: "textarea", span: true, placeholder: "Describe the work, one point per line." },
    ]
  }
};

function profileRecordCardHtml(kind, item = {}) {
  const config = profileRecordEditorFields[kind];
  if (!config) return "";
  const fields = config.fields.map(field => {
    const value = field.key === "bullets"
      ? (Array.isArray(item[field.key]) ? item[field.key].join("\n") : (item[field.key] || ""))
      : (item[field.key] || "");
    const control = field.type === "textarea"
      ? `<textarea rows="3" data-field="${field.key}" placeholder="${escapeHtml(field.placeholder || "")}">${escapeHtml(value)}</textarea>`
      : `<input type="text" data-field="${field.key}" value="${escapeHtml(value)}" placeholder="${escapeHtml(field.placeholder || "")}" />`;
    return `<div class="form-group${field.span ? " profile-record-span" : ""}"><label>${escapeHtml(field.label)}</label>${control}</div>`;
  }).join("");
  return `<div class="profile-record-card" data-record-kind="${kind}">
    <div class="profile-record-card-heading"><span>${config.heading}</span><button type="button" class="profile-record-remove" data-remove-profile-record aria-label="Remove ${config.heading.toLowerCase()}">Remove</button></div>
    <div class="profile-record-grid">${fields}</div>
  </div>`;
}

function renderProfileEditorRecords(profile = {}) {
  for (const [kind, config] of Object.entries(profileRecordEditorFields)) {
    const list = document.getElementById(config.container);
    if (!list) continue;
    const profileKey = kind === "certification" ? "certifications" : kind === "project" ? "projects" : kind;
    const records = Array.isArray(profile[profileKey]) ? profile[profileKey] : [];
    list.innerHTML = records.map(item => profileRecordCardHtml(kind, item)).join("");
  }
}

function addProfileEditorRecord(kind) {
  const config = profileRecordEditorFields[kind];
  const list = config && document.getElementById(config.container);
  if (list) list.insertAdjacentHTML("beforeend", profileRecordCardHtml(kind));
  list?.lastElementChild?.querySelector("input, textarea")?.focus();
}

function readProfileEditorRecords(kind) {
  const config = profileRecordEditorFields[kind];
  const list = config && document.getElementById(config.container);
  if (!list) return [];
  return Array.from(list.querySelectorAll(".profile-record-card")).map(card => {
    const record = {};
    for (const field of config.fields) {
      const input = card.querySelector(`[data-field="${field.key}"]`);
      if (!input) continue;
      record[field.key] = field.key === "bullets"
        ? input.value.split(/\r?\n/).map(item => item.trim()).filter(Boolean)
        : input.value.trim();
    }
    return record;
  }).filter(record => Object.values(record).some(value => Array.isArray(value) ? value.length : Boolean(value)));
}

function renderProfileReferenceFiles() {
  const list = document.getElementById("profileReferenceList");
  list.replaceChildren();
  for (const file of profileReferenceDraft.files) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = file.fileName;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-secondary";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${file.fileName}`);
    remove.addEventListener("click", () => {
      profileReferenceDraft.files = profileReferenceDraft.files.filter(item => item.id !== file.id);
      renderProfileReferenceFiles();
      document.getElementById("profileReferenceStatus").textContent = "Save the profile to apply this change.";
    });
    row.append(name, remove);
    list.append(row);
  }
}

async function addProfileReferenceFiles(files) {
  const draft = profileReferenceDraft;
  if (!files.length || draft.reading) return;
  draft.reading = true;
  const status = document.getElementById("profileReferenceStatus");
  const addButton = document.getElementById("btnAddProfileReferences");
  const saveButton = document.getElementById("btnSaveProfile");
  addButton.disabled = saveButton.disabled = true;
  status.textContent = "Reading files…";
  const messages = [];
  let added = 0;
  try {
    for (const file of files) {
      if (draft !== profileReferenceDraft || profileModal.style.display === "none") return;
      if (draft.files.length >= 20) {
        messages.push("A profile can have up to 20 reference files.");
        break;
      }
      const data = new FormData();
      data.append("file", file);
      try {
        const response = await fetch("/api/profiles/reference-document", { method: "POST", body: data });
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error || "The file could not be read.");
        if (draft.files.some(item => item.id === result.document.id)) {
          messages.push(`${file.name} is already in the list.`);
        } else {
          draft.files.push(result.document);
          added++;
        }
      } catch (error) {
        messages.push(`${file.name}. ${error.message}`);
      }
    }
  } finally {
    draft.reading = false;
    if (draft === profileReferenceDraft) {
      addButton.disabled = saveButton.disabled = false;
      renderProfileReferenceFiles();
      status.textContent = [...(added ? ["Save the profile to keep the added files."] : []), ...messages].join(" ");
    }
  }
}

function openProfileModal(profileToEdit) {
  profileAutofillRequest++;
  resetProfileAutofillButton();
  pendingModalProfileData = null;
  profileReferenceDraft = { files: [...(profileToEdit?.referenceDocuments || [])], reading: false };
  document.getElementById("btnAddProfileReferences").disabled = false;
  document.getElementById("btnSaveProfile").disabled = false;
  document.getElementById("profileReferenceStatus").textContent = "";
  renderProfileReferenceFiles();
  const statusEl = document.getElementById("profileModalAutofillStatus");
  if (statusEl) {
    statusEl.style.display = "none";
    statusEl.innerHTML = "";
  }
  const primaryText = document.getElementById("profileDropzonePrimaryText");
  if (primaryText) primaryText.textContent = "Upload Resume to Auto-Fill All Fields with AI";
  const icon = document.getElementById("profileDropzoneIcon");
  if (icon) icon.textContent = "📁";
  const fileInput = document.getElementById("profileModalFileInput");
  if (fileInput) fileInput.value = "";

  if (profileToEdit) {
    profileModalTitle.textContent = `Edit Profile: ${profileToEdit.name}`;
    document.getElementById("formProfileId").value = profileToEdit.id;
    document.getElementById("formName").value = profileToEdit.name;
    document.getElementById("formHeadline").value = profileToEdit.headline;
    document.getElementById("formEmail").value = profileToEdit.email;
    document.getElementById("formPhone").value = profileToEdit.phone || "";
    document.getElementById("formLocation").value = profileToEdit.location;
    document.getElementById("formPostcode").value = profileToEdit.postcode || "";
    if (document.getElementById("formCountry")) document.getElementById("formCountry").value = profileToEdit.country || "";
    document.getElementById("formLinkedin").value = profileToEdit.linkedin || "";
    document.getElementById("formGithub").value = profileToEdit.github || "";
    if (document.getElementById("formPortfolio")) document.getElementById("formPortfolio").value = profileToEdit.portfolio || "";
    document.getElementById("formRadius").value = profileToEdit.preferredRadiusMiles || 70;
    document.getElementById("formMinSalary").value = (profileToEdit.minSalary !== undefined && profileToEdit.minSalary !== null) ? profileToEdit.minSalary : 0;
    document.getElementById("formVisaRequired").checked = profileToEdit.visaSponsorshipRequired;
    if (document.getElementById("formExcludeSecurityClearance")) {
      document.getElementById("formExcludeSecurityClearance").checked = Boolean(profileToEdit.excludeSecurityClearance);
    }
    document.getElementById("formEnableDeepTailor").checked = Boolean(profileToEdit.enableDeepTailor);
    document.getElementById("formSummary").value = profileToEdit.summary || "";
    document.getElementById("formSpokenLanguages").value = (profileToEdit.spokenLanguages || []).join(", ");
    document.getElementById("formGlobalResumeInstructions").value = profileToEdit.globalResumeInstructions || "";
    document.getElementById("formTargetRoles").value = (profileToEdit.targetRoles || []).join(", ");
    document.getElementById("formTargetLocations").value = (profileToEdit.targetLocations || []).join(", ");

    const allSkills = extractAllSkillsFlat(profileToEdit.skills, profileToEdit.keywords);
    document.getElementById("formSkills").value = allSkills.join(", ");

    const headerPrefs = profileToEdit.headerPreferences || {};
    if (document.getElementById("formHeaderShowLocation")) document.getElementById("formHeaderShowLocation").checked = headerPrefs.showLocation !== false;
    if (document.getElementById("formHeaderShowPhone")) document.getElementById("formHeaderShowPhone").checked = headerPrefs.showPhone !== false;
    if (document.getElementById("formHeaderShowEmail")) document.getElementById("formHeaderShowEmail").checked = headerPrefs.showEmail !== false;
    if (document.getElementById("formHeaderShowLinkedin")) document.getElementById("formHeaderShowLinkedin").checked = headerPrefs.showLinkedin !== false;
    if (document.getElementById("formHeaderShowGithub")) document.getElementById("formHeaderShowGithub").checked = headerPrefs.showGithub !== false;
    if (document.getElementById("formHeaderShowPortfolio")) document.getElementById("formHeaderShowPortfolio").checked = headerPrefs.showPortfolio !== false;
    if (document.getElementById("formHeaderRelocationNote")) document.getElementById("formHeaderRelocationNote").value = headerPrefs.relocationNote || "";
  } else {
    profileModalTitle.textContent = "Create New Candidate Profile";
    profileForm.reset();
    document.getElementById("formProfileId").value = "";
    if (document.getElementById("formCountry")) document.getElementById("formCountry").value = "";
    if (document.getElementById("formPortfolio")) document.getElementById("formPortfolio").value = "";
    document.getElementById("formRadius").value = "70";
    document.getElementById("formMinSalary").value = "0";
    document.getElementById("formVisaRequired").checked = true;
    if (document.getElementById("formExcludeSecurityClearance")) document.getElementById("formExcludeSecurityClearance").checked = false;
    document.getElementById("formEnableDeepTailor").checked = false;
    document.getElementById("formSummary").value = "";
    document.getElementById("formSpokenLanguages").value = "";
    document.getElementById("formGlobalResumeInstructions").value = "";
    if (document.getElementById("formHeaderShowLocation")) document.getElementById("formHeaderShowLocation").checked = true;
    if (document.getElementById("formHeaderShowPhone")) document.getElementById("formHeaderShowPhone").checked = true;
    if (document.getElementById("formHeaderShowEmail")) document.getElementById("formHeaderShowEmail").checked = true;
    if (document.getElementById("formHeaderShowLinkedin")) document.getElementById("formHeaderShowLinkedin").checked = true;
    if (document.getElementById("formHeaderShowGithub")) document.getElementById("formHeaderShowGithub").checked = true;
    if (document.getElementById("formHeaderShowPortfolio")) document.getElementById("formHeaderShowPortfolio").checked = true;
    if (document.getElementById("formHeaderRelocationNote")) document.getElementById("formHeaderRelocationNote").value = "";
  }
  renderProfileEditorRecords(profileToEdit || {});
  profileModal.style.display = "flex";
}

async function handleSaveProfileForm(e) {
  e.preventDefault();
  if (profileReferenceDraft.reading) return;
  const id = document.getElementById("formProfileId").value;
  const name = document.getElementById("formName").value.trim();
  const headline = document.getElementById("formHeadline").value.trim();
  const email = document.getElementById("formEmail").value.trim();
  const phone = document.getElementById("formPhone").value.trim();
  const location = document.getElementById("formLocation").value.trim();
  const postcode = document.getElementById("formPostcode").value.trim();
  let country = document.getElementById("formCountry") ? document.getElementById("formCountry").value.trim() : "";
  const linkedin = document.getElementById("formLinkedin").value.trim();
  const github = document.getElementById("formGithub").value.trim();
  const portfolio = document.getElementById("formPortfolio") ? document.getElementById("formPortfolio").value.trim() : "";
  const preferredRadiusMiles = parseInt(document.getElementById("formRadius").value) || 70;
  const rawSalary = document.getElementById("formMinSalary").value.trim();
  const parsedSalary = parseInt(rawSalary, 10);
  const minSalary = (!rawSalary || isNaN(parsedSalary) || parsedSalary < 0) ? 0 : parsedSalary;
  const visaSponsorshipRequired = document.getElementById("formVisaRequired").checked;
  const targetRoles = document.getElementById("formTargetRoles").value.split(",").map(s => s.trim()).filter(Boolean);
  const targetLocations = document.getElementById("formTargetLocations").value.split(",").map(s => s.trim()).filter(Boolean);
  const rawSkills = splitSkillsList(document.getElementById("formSkills").value);
  const experience = readProfileEditorRecords("experience");
  const education = readProfileEditorRecords("education");
  const certifications = readProfileEditorRecords("certification");
  const projects = readProfileEditorRecords("project");

  // If country was not explicitly specified, derive it from the location and postcode provided:
  if (!country && (location || postcode || targetLocations.length)) {
    country = detectCandidateCountry(location, targetLocations, postcode).countryName;
  }

  const existing = id ? allProfiles.find(p => p.id === id) : null;
  let resolvedId = id;
  if (!resolvedId) {
    const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "candidate";
    const roleWord = headline.toLowerCase().match(/dynamics|devops|qa|tester|frontend|backend|cloud|sre|platform|data|security|mobile|nurse|accountant|analyst/)?.[0];
    const candidateRoleSlug = roleWord ? `${baseSlug}-${roleWord}` : "";
    if (candidateRoleSlug && !allProfiles.some(p => p.id === candidateRoleSlug)) {
      resolvedId = candidateRoleSlug;
    } else if (!allProfiles.some(p => p.id === baseSlug)) {
      resolvedId = baseSlug;
    } else {
      let counter = 2;
      resolvedId = `${baseSlug}-${counter}`;
      while (allProfiles.some(p => p.id === resolvedId)) {
        resolvedId = `${baseSlug}-${++counter}`;
      }
    }
  }

  const baseSkills = pendingModalProfileData?.skills || existing?.skills;
  const finalSkills = groupManualSkills(rawSkills, baseSkills);

  const headerPreferences = {
    showLocation: document.getElementById("formHeaderShowLocation") ? document.getElementById("formHeaderShowLocation").checked : true,
    showPhone: document.getElementById("formHeaderShowPhone") ? document.getElementById("formHeaderShowPhone").checked : true,
    showEmail: document.getElementById("formHeaderShowEmail") ? document.getElementById("formHeaderShowEmail").checked : true,
    showLinkedin: document.getElementById("formHeaderShowLinkedin") ? document.getElementById("formHeaderShowLinkedin").checked : true,
    showGithub: document.getElementById("formHeaderShowGithub") ? document.getElementById("formHeaderShowGithub").checked : true,
    showPortfolio: document.getElementById("formHeaderShowPortfolio") ? document.getElementById("formHeaderShowPortfolio").checked : true,
    relocationNote: document.getElementById("formHeaderRelocationNote") ? document.getElementById("formHeaderRelocationNote").value.trim() : "",
  };

  const profilePayload = {
    id: resolvedId,
    name,
    headline,
    email,
    phone,
    location,
    postcode,
    country: country || undefined,
    linkedin,
    github,
    portfolio,
    headerPreferences,
    preferredRadiusMiles,
    minSalary,
    visaSponsorshipRequired,
    excludeSecurityClearance: Boolean(document.getElementById("formExcludeSecurityClearance")?.checked),
    enableDeepTailor: Boolean(document.getElementById("formEnableDeepTailor")?.checked),
    globalResumeInstructions: document.getElementById("formGlobalResumeInstructions").value.trim(),
    targetRoles: targetRoles.length > 0 ? targetRoles : [headline],
    targetLocations: targetLocations.length > 0 ? targetLocations : ["Remote", location],
    skills: finalSkills,
    keywords: [],
    experience,
    education,
    certifications,
    projects,
    latexBackbone: existing?.latexBackbone || pendingModalProfileData?.latexBackbone,
    sourceResume: pendingModalProfileData?.sourceResume || existing?.sourceResume,
    referenceDocuments: profileReferenceDraft.files,
    summary: document.getElementById("formSummary").value.trim(),
    spokenLanguages: document.getElementById("formSpokenLanguages").value.split(",").map(item => item.trim()).filter(Boolean),
  };

  try {
    const res = await fetch("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profilePayload)
    });
    const data = await res.json();
    if (data.success) {
      pendingModalProfileData = null;
      profileModal.style.display = "none";
      showToast(`Saved profile for ${name}`);
      await fetchProfiles();
      await switchActiveProfile(data.profile.id);
    } else {
      showToast(data.error || "Could not save the profile.");
    }
  } catch (err) {
    showToast("Error saving profile");
  }
}

async function deleteProfileById(profileId, profileName) {
  if (allProfiles.length <= 1) {
    showToast("Cannot delete the only profile");
    return;
  }
  const confirmed = confirm(`Are you sure you want to delete profile: ${profileName}? This action cannot be undone.`);
  if (!confirmed) return;

  try {
    const res = await fetch("/api/profiles", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: profileId })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Deleted profile: ${profileName}`);
      await fetchProfiles();
      renderProfileDropdownList();
      updateProfileUI();
      await fetchJobs();
      await fetchDiagnostics();
      await checkBackgroundSync();
    } else {
      showToast(data.error || "Failed to delete profile");
    }
  } catch (err) {
    console.error("Delete profile error:", err);
    showToast("Error deleting profile");
  }
}

async function deleteCurrentProfile() {
  if (!activeProfile) return;
  await deleteProfileById(activeProfile.id, activeProfile.name);
}

function handleResumeFileRead(file) {
  if (!file) return;
  selectedResumeFile = file;

  const defaultState = document.getElementById("dropzoneDefaultState");
  const selectedState = document.getElementById("dropzoneSelectedState");
  const fileInput = document.getElementById("resumeFileInput");
  const nameEl = document.getElementById("selectedFileName");
  const sizeEl = document.getElementById("selectedFileSize");
  const iconEl = document.getElementById("selectedFileIcon");

  if (fileInput) fileInput.style.display = "none";
  if (defaultState) defaultState.style.display = "none";
  if (selectedState) selectedState.style.display = "flex";
  if (nameEl) nameEl.textContent = file.name;
  if (sizeEl) sizeEl.textContent = `${Math.round(file.size / 1024) || 1} KB · Ready to parse with AI`;
  if (iconEl) iconEl.textContent = file.name.toLowerCase().endsWith(".pdf") ? "📑" : file.name.toLowerCase().endsWith(".tex") ? "📝" : "📄";

  if (file.name.toLowerCase().endsWith(".pdf")) {
    rawResumeInput.value = "";
    rawResumeInput.placeholder = `[PDF File Attached: "${file.name}" (${Math.round(file.size / 1024) || 1} KB)]\nClick "✨ Parse & Create Profile" to extract text with pypdf and build profile.`;
    showToast(`📑 Attached PDF "${file.name}". Click "Parse & Create Profile".`);
  } else {
    const reader = new FileReader();
    reader.onload = (e) => {
      const content = e.target?.result || "";
      if (typeof content === "string") {
        rawResumeInput.value = content;
        showToast(`📁 Loaded "${file.name}" (${Math.round(content.length / 1024) || 1} KB).`);
      }
    };
    reader.onerror = () => showToast("Error reading file.");
    reader.readAsText(file);
  }
}

async function handleImportResume() {
  const hasFile = !!selectedResumeFile;
  const text = rawResumeInput.value.trim();

  if (!hasFile && (!text || text.length < 50)) {
    showToast("Please select a resume file (.pdf, .tex, .txt) or paste resume text.");
    return;
  }

  btnParseResumeRun.disabled = true;
  importSpinner.style.display = "inline-block";

  try {
    const isUpdate = document.querySelector('input[name="importProfileMode"]:checked')?.value === "update";
    const targetProfileId = isUpdate ? activeProfile?.id : undefined;

    let res;
    if (selectedResumeFile) {
      const formData = new FormData();
      formData.append("file", selectedResumeFile);
      if (targetProfileId) {
        formData.append("targetProfileId", targetProfileId);
      }
      if (text && !selectedResumeFile.name.toLowerCase().endsWith(".pdf")) {
        formData.append("resumeText", text);
      }
      res = await fetch("/api/profiles/import-resume", {
        method: "POST",
        body: formData
      });
    } else {
      const payload = { resumeText: text };
      if (targetProfileId) payload.targetProfileId = targetProfileId;
      res = await fetch("/api/profiles/import-resume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    }

    const data = await res.json();
    if (data.success && data.profile) {
      importResumeModal.style.display = "none";
      selectedResumeFile = null;
      const defaultState = document.getElementById("dropzoneDefaultState");
      const selectedState = document.getElementById("dropzoneSelectedState");
      if (defaultState) defaultState.style.display = "block";
      if (selectedState) selectedState.style.display = "none";
      rawResumeInput.value = "";

      showToast(`✨ Successfully imported profile for ${data.profile.name}!`);
      activeProfile = data.profile;
      await fetchProfiles();
      updateProfileUI();
      renderLocationNavFilters();
      await fetchJobs();
      await fetchDiagnostics();
      await checkBackgroundSync();
    } else {
      showToast(data.error || "Failed to parse resume");
    }
  } catch (err) {
    console.error(err);
    showToast("Error parsing resume");
  } finally {
    btnParseResumeRun.disabled = false;
    importSpinner.style.display = "none";
  }
}

// --------------------------------------------------------------------------
// Scenario AI Prompt Bar
// --------------------------------------------------------------------------

async function runScenarioPrompt() {
  const prompt = scenarioInput.value.trim();
  if (!prompt || btnScenarioRun.disabled) return;
  const job = selectedJob;
  const profileId = activeProfile?.id;
  const startingInstructions = job?.user_instructions;
  const sameProfile = () => activeProfile?.id === profileId;

  btnScenarioRun.disabled = true;
  scenarioSpinner.style.display = "inline-block";
  scenarioBtnText.textContent = "AI Processing...";
  if (scenarioStatus) scenarioStatus.textContent = job ? `Working on ${job.title}…` : "Interpreting command…";

  try {
    const res = await fetch("/api/ai/scenario", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, jobId: job?.id || null, profileId, currentTab })
    });
    const data = await res.json();
    if (data.success) {
      if (scenarioInput.value.trim() === prompt) scenarioInput.value = "";
      if (data.action === "scrape_and_tailor" && data.job) {
        if (!sameProfile()) {
          showToast(data.explanation);
          return;
        }
        await fetchJobs();
        if (!sameProfile()) return;
        currentFilter = "imported";
        document.querySelectorAll(".nav-item").forEach(i => i.classList.remove("active"));
        const importedNav = document.querySelector('.nav-item[data-filter="imported"]');
        if (importedNav) importedNav.classList.add("active");
        renderJobs();
        const targetJob = allJobs.find(j => j.id === data.job.id) || data.job;
        selectJob(targetJob);
        showToast(data.explanation);
        await tailorCurrentJob(true, Boolean(activeProfile?.enableDeepTailor));
      } else if (data.action === "search_jobs") {
        if (!sameProfile()) return;
        scenarioFeedFilters = data.feedFilters || {};
        searchInput.value = scenarioFeedFilters.query || "";
        currentFilter = scenarioFeedFilters.sponsorshipMode === "explicit" ? "sponsorship_explicit"
          : scenarioFeedFilters.sponsorshipMode === "licensed" ? "sponsor_verified"
          : scenarioFeedFilters.location?.toLowerCase() === "remote" ? "remote" : "all";
        scenarioBtnText.textContent = "Searching...";
        const searchRes = await fetch("/api/scrape", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(scenarioFeedFilters)
        });
        const searchData = await searchRes.json();
        if (!searchRes.ok || !searchData.success) throw new Error(searchData.error || "Live search failed");
        if (!sameProfile()) return;
        renderSourceStatus(searchData);
        await fetchJobs();
        renderJobs();
        showToast(`${data.explanation} ${searchData.addedCount || 0} new roles added.`);
        if (scenarioStatus) scenarioStatus.textContent = `Search complete · ${searchData.addedCount || 0} new roles`;
      } else if (data.action === "edit_application") {
        if (!job || (data.jobId && data.jobId !== job.id) || (data.profileId && data.profileId !== profileId)) return;
        const jobs = profileJobsCache[profileId] || (sameProfile() ? allJobs : []);
        const savedJob = jobs.find(item => item.id === job.id) || job;
        const updatedFields = {
          status: data.status ?? savedJob.status,
          cv_file: data.cvPath ?? savedJob.cv_file,
          cover_file: data.coverPath ?? savedJob.cover_file,
          cv_english_file: data.cvEnglishPath ?? savedJob.cv_english_file,
          cover_english_file: data.coverEnglishPath ?? savedJob.cover_english_file,
          resume_language: data.language ?? savedJob.resume_language,
          resume_language_name: data.languageName ?? savedJob.resume_language_name,
          analysis: data.analysis ?? savedJob.analysis,
          baseline_analysis: data.baselineAnalysis ?? savedJob.baseline_analysis,
          fit_score: data.fit_score ?? savedJob.fit_score,
          tailored_score: data.tailored_score ?? savedJob.tailored_score,
          baseline_score: data.baseline_score ?? savedJob.baseline_score,
          base_cv_score: data.base_cv_score ?? savedJob.base_cv_score,
          ats_score_check: data.ats_score_check,
          cv_quality: data.cv_quality ?? savedJob.cv_quality,
          cv_english_quality: data.cv_english_quality ?? savedJob.cv_english_quality,
          tailor_report: data.tailorReport ?? savedJob.tailor_report,
          is_deep_tailored: data.is_deep_tailored ?? savedJob.is_deep_tailored,
          ignored: data.status === undefined ? savedJob.ignored : data.status === "ignored",
        };
        if (typeof data.user_instructions === "string" && savedJob.user_instructions === startingInstructions) {
          updatedFields.user_instructions = data.user_instructions;
        }
        Object.assign(savedJob, updatedFields);
        if (sameProfile()) {
          renderJobs({ preserveScroll: true });
          updateBadgeCounts();
          if (selectedJob?.id === job.id) {
            Object.assign(selectedJob, updatedFields);
            activeTailoredData = { ...data, jobId: job.id, profileId };
            updateInstructionsButton(selectedJob);
            updateApplicationStatusControls(selectedJob);
            renderStudioTabContent();
          }
        }
        showToast(sameProfile() && selectedJob?.id === job.id ? data.explanation : `Updated the application for ${job.title} at ${job.company}.`);
        if (scenarioStatus) scenarioStatus.textContent = "Application updated";
      } else {
        if (!sameProfile()) {
          showToast(data.explanation);
          return;
        }
        scenarioFeedFilters = data.feedFilters || {};
        if (scenarioFeedFilters.query) searchInput.value = scenarioFeedFilters.query;
        showToast(data.explanation);
        await fetchProfiles();
        await fetchJobs();
        if (selectedJob) renderStudioTabContent();
        if (scenarioStatus) scenarioStatus.textContent = "Command applied";
      }
    } else {
      showToast(data.error || "Failed to run scenario");
      if (scenarioStatus) scenarioStatus.textContent = data.error || "Command not applied";
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || "Scenario action failed. Try a more specific request.");
    if (scenarioStatus) scenarioStatus.textContent = err.message || "Command failed";
  } finally {
    btnScenarioRun.disabled = false;
    scenarioSpinner.style.display = "none";
    scenarioBtnText.textContent = "Run";
  }
}

// --------------------------------------------------------------------------
// AI Engine Configuration & Health
// --------------------------------------------------------------------------

let providerModelsCache = {};

async function fetchAiConfig() {
  try {
    const res = await fetch("/api/ai/config");
    if (!res.ok) return;
    const data = await res.json();
    aiConfig = data.config;

    // Update titlebar pill
    const provider = aiConfig.provider;
    if (data.health?.status === "connected") {
      aiStatusDot.className = "ai-status-dot online";
      if (provider === "ollama") {
        aiStatusText.textContent = `Ollama: ${aiConfig.ollamaModel}`;
      } else if (provider === "anthropic") {
        aiStatusText.textContent = `Claude: ${aiConfig.anthropicModel || "Active"}`;
      } else if (provider === "openai") {
        aiStatusText.textContent = `OpenAI: ${aiConfig.openaiModel || "Active"}`;
      } else if (provider === "gemini") {
        aiStatusText.textContent = `Gemini: ${aiConfig.geminiModel || "Active"}`;
      } else if (provider === "openrouter") {
        aiStatusText.textContent = `OpenRouter: ${aiConfig.openrouterModel || "Active"}`;
      } else if (provider === "nvidia") {
        aiStatusText.textContent = `NVIDIA: ${aiConfig.nvidiaModel || "Active"}`;
      } else if (provider === "builtin") {
        aiStatusText.textContent = "Built-in · local";
      } else {
        aiStatusText.textContent = "AI provider ready";
      }
    } else {
      aiStatusDot.className = "ai-status-dot offline";
      aiStatusText.textContent = `AI: ${provider} (Offline)`;
    }

    // Populate model options for ollama if provided
    if (data.models && data.models.length > 0) {
      aiOllamaModelSelect.innerHTML = "";
      data.models.forEach(m => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        if (m === aiConfig.ollamaModel) opt.selected = true;
        aiOllamaModelSelect.appendChild(opt);
      });
    }
  } catch (err) {
    console.error("AI config load error:", err);
  }
}

function getProviderElementIds(provider) {
  if (provider === "anthropic") {
    return {
      select: "aiAnthropicModelSelect",
      status: "anthropicKeyStatusMsg",
      hint: "anthropicModelHint",
      btnUseRec: "btnUseAnthropicRecommended",
      scanBtn: "btnScanAnthropicModels",
      keyInput: "aiAnthropicKey",
      modelProp: "anthropicModel"
    };
  }
  if (provider === "openai") {
    return {
      select: "aiOpenAiModelSelect",
      status: "openAiKeyStatusMsg",
      hint: "openAiModelHint",
      btnUseRec: "btnUseOpenAiRecommended",
      scanBtn: "btnScanOpenAiModels",
      keyInput: "aiOpenAiKey",
      modelProp: "openaiModel"
    };
  }
  if (provider === "gemini") {
    return {
      select: "aiGeminiModelSelect",
      status: "geminiKeyStatusMsg",
      hint: "geminiModelHint",
      btnUseRec: "btnUseGeminiRecommended",
      scanBtn: "btnScanGeminiModels",
      keyInput: "aiGeminiKey",
      modelProp: "geminiModel"
    };
  }
  if (provider === "openrouter") {
    return {
      select: "aiOpenrouterModelSelect",
      status: "openrouterKeyStatusMsg",
      hint: "openrouterModelHint",
      btnUseRec: "btnUseOpenrouterRecommended",
      scanBtn: "btnScanOpenrouterModels",
      keyInput: "aiOpenrouterKey",
      modelProp: "openrouterModel"
    };
  }
  if (provider === "nvidia") {
    return {
      select: "aiNvidiaModelSelect",
      status: "nvidiaKeyStatusMsg",
      hint: "nvidiaModelHint",
      btnUseRec: "btnUseNvidiaRecommended",
      scanBtn: "btnScanNvidiaModels",
      keyInput: "aiNvidiaKey",
      modelProp: "nvidiaModel"
    };
  }
  return {
    select: "aiOllamaModelSelect",
    status: "ollamaStatusMsg",
    hint: "ollamaModelHint",
    btnUseRec: "btnUseOllamaRecommended",
    scanBtn: "btnScanOllamaModels",
    keyInput: "",
    modelProp: "ollamaModel"
  };
}

async function scanProviderModels(provider, explicitKey = "", force = false) {
  if (!provider || provider === "builtin") return;

  const ids = getProviderElementIds(provider);
  const selectElem = document.getElementById(ids.select);
  const statusElem = document.getElementById(ids.status);
  const hintElem = document.getElementById(ids.hint);
  const btnUseRec = document.getElementById(ids.btnUseRec);
  const scanBtn = document.getElementById(ids.scanBtn);
  const keyInputElem = ids.keyInput ? document.getElementById(ids.keyInput) : null;

  if (!selectElem) return;

  if (!force && providerModelsCache[provider]?.models?.length > 0 && selectElem.options.length > 1) {
    updateModelHintAndBadge(provider);
    return;
  }

  const originalBtnText = scanBtn ? scanBtn.textContent : "";
  if (scanBtn) {
    scanBtn.disabled = true;
    scanBtn.textContent = "⏳ Scanning...";
  }

  if (statusElem) {
    statusElem.style.display = "block";
    statusElem.style.color = "var(--apple-blue)";
    statusElem.textContent = "Querying API for verified available models...";
  }

  try {
    const host = provider === "ollama" ? (aiOllamaHost?.value.trim() || "http://localhost:11434") : undefined;
    const baseUrl = provider === "openrouter" ? (document.getElementById("aiOpenrouterBaseUrl")?.value.trim() || "https://openrouter.ai/api/v1") : undefined;
    const apiKey = explicitKey || (keyInputElem ? keyInputElem.value.trim() : "");

    const res = await fetch("/api/ai/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, apiKey, host, baseUrl })
    });

    const data = await res.json();

    if (data.success && Array.isArray(data.models) && data.models.length > 0) {
      providerModelsCache[provider] = data;

      const currentConfigModel = aiConfig ? aiConfig[ids.modelProp] : null;
      const previouslySelected = selectElem.value || currentConfigModel;

      selectElem.innerHTML = "";
      data.models.forEach(m => {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.name;
        if (m.recommended) opt.dataset.recommended = "true";
        if (m.reason) opt.dataset.reason = m.reason;
        if (m.badge) opt.dataset.badge = m.badge;
        selectElem.appendChild(opt);
      });

      // User flexibility: if user's previously picked model is among the verified available models, keep it!
      // Otherwise, pick the best recommended model.
      const matchExists = data.models.some(m => m.id === previouslySelected);
      if (matchExists && previouslySelected) {
        selectElem.value = previouslySelected;
      } else if (data.recommendedModel) {
        selectElem.value = data.recommendedModel;
      }

      if (statusElem) {
        statusElem.style.display = "block";
        statusElem.style.color = "var(--apple-green)";
        statusElem.textContent = `✅ Found ${data.models.length} active models on ${data.provider}.`;
        setTimeout(() => {
          if (statusElem) statusElem.style.display = "none";
        }, 4000);
      }

      updateModelHintAndBadge(provider);
    } else {
      if (statusElem) {
        statusElem.style.display = "block";
        statusElem.style.color = "var(--apple-red, #ff453a)";
        statusElem.textContent = data.error || "Could not retrieve models. Check credentials or connection.";
      }
      if (hintElem) hintElem.textContent = "";
      if (btnUseRec) btnUseRec.style.display = "none";
    }
  } catch (err) {
    if (statusElem) {
      statusElem.style.display = "block";
      statusElem.style.color = "var(--apple-red, #ff453a)";
      statusElem.textContent = "Error scanning models.";
    }
  } finally {
    if (scanBtn) {
      scanBtn.disabled = false;
      scanBtn.textContent = originalBtnText || (provider === "ollama" ? "🔍 Detect Models" : "🔍 Scan Available Models");
    }
  }
}

function updateModelHintAndBadge(provider) {
  const ids = getProviderElementIds(provider);
  const selectElem = document.getElementById(ids.select);
  const hintElem = document.getElementById(ids.hint);
  const btnUseRec = document.getElementById(ids.btnUseRec);

  if (!selectElem) return;

  const cache = providerModelsCache[provider];
  const selectedId = selectElem.value;
  const modelInfo = cache?.models?.find(m => m.id === selectedId);
  const recommendedId = cache?.recommendedModel;

  if (hintElem) {
    if (modelInfo) {
      if (modelInfo.recommended) {
        hintElem.innerHTML = `<span style="color: var(--apple-green); font-weight: 600;">✨ Best Recommended:</span> ${modelInfo.reason || "Optimal balance of intelligence, speed, and low token cost."}`;
      } else {
        hintElem.innerHTML = `<span style="color: var(--apple-blue); font-weight: 500;">User Choice:</span> ${modelInfo.badge ? modelInfo.badge + ' · ' : ''}<code>${modelInfo.id}</code>`;
      }
    } else {
      hintElem.textContent = selectedId ? `Selected model: ${selectedId}` : "";
    }
  }

  if (btnUseRec) {
    // Only show button if user has currently picked something different from recommended
    if (recommendedId && selectedId !== recommendedId) {
      btnUseRec.style.display = "inline-block";
      btnUseRec.textContent = `✨ Switch to Recommended (${recommendedId})`;
    } else {
      btnUseRec.style.display = "none";
    }
  }
}

function useRecommendedModel(provider) {
  const cache = providerModelsCache[provider];
  if (!cache || !cache.recommendedModel) return;
  const ids = getProviderElementIds(provider);
  const selectElem = document.getElementById(ids.select);
  if (selectElem) {
    selectElem.value = cache.recommendedModel;
    updateModelHintAndBadge(provider);
    showToast(`✨ Set to recommended: ${cache.recommendedModel}`);
  }
}

function openAiModal() {
  if (!aiConfig) {
    aiConfig = {
      provider: "builtin",
      ollamaHost: "http://localhost:11434",
      ollamaModel: "qwen2.5-coder:3b",
      anthropicModel: "claude-haiku-4-5-20251001",
      openaiModel: "gpt-4o-mini",
      geminiModel: "gemini-2.5-flash",
      openrouterModel: "openai/gpt-4o-mini",
      nvidiaModel: "nvidia/nemotron-3.5-lightning-30b-a3b"
    };
    fetchAiConfig().catch(console.error);
  }
  const radio = document.querySelector(`input[name="aiProvider"][value="${aiConfig.provider}"]`);
  if (radio) radio.checked = true;

  ollamaSettings.style.display = aiConfig.provider === "ollama" ? "block" : "none";
  anthropicSettings.style.display = aiConfig.provider === "anthropic" ? "block" : "none";
  openaiSettings.style.display = aiConfig.provider === "openai" ? "block" : "none";
  geminiSettings.style.display = aiConfig.provider === "gemini" ? "block" : "none";
  openrouterSettings.style.display = aiConfig.provider === "openrouter" ? "block" : "none";
  nvidiaSettings.style.display = aiConfig.provider === "nvidia" ? "block" : "none";

  aiOllamaHost.value = aiConfig.ollamaHost || "http://localhost:11434";
  aiAnthropicKey.value = aiConfig.anthropicApiKey || "";
  aiOpenAiKey.value = aiConfig.openaiApiKey || "";
  if (aiGeminiKey) aiGeminiKey.value = aiConfig.geminiApiKey || "";
  if (aiOpenrouterKey) aiOpenrouterKey.value = aiConfig.openrouterApiKey || "";
  if (aiOpenrouterBaseUrl) aiOpenrouterBaseUrl.value = aiConfig.openrouterBaseUrl || "https://openrouter.ai/api/v1";
  if (aiNvidiaKey) aiNvidiaKey.value = aiConfig.nvidiaApiKey || "";

  aiAnthropicKey.placeholder = aiConfig.hasAnthropicKey ? "Configured · leave blank to keep" : "Anthropic API key (sk-ant-...)";
  aiOpenAiKey.placeholder = aiConfig.hasOpenAiKey ? "Configured · leave blank to keep" : "OpenAI API key (sk-...)";
  if (aiGeminiKey) aiGeminiKey.placeholder = aiConfig.hasGeminiKey ? "Configured · leave blank to keep" : "Google Gemini API key (AIzaSy...)";
  if (aiOpenrouterKey) aiOpenrouterKey.placeholder = aiConfig.hasOpenRouterKey ? "Configured · leave blank to keep" : "OpenRouter API key (sk-or-v1-...)";
  if (aiNvidiaKey) aiNvidiaKey.placeholder = aiConfig.hasNvidiaKey ? "Configured · leave blank to keep" : "NVIDIA Build API key (nvapi-...)";

  // Bind key visibility toggle buttons once
  const toggleMap = [
    { btnId: "btnToggleAnthropicKey", input: aiAnthropicKey },
    { btnId: "btnToggleOpenAiKey", input: aiOpenAiKey },
    { btnId: "btnToggleGeminiKey", input: aiGeminiKey },
    { btnId: "btnToggleOpenrouterKey", input: aiOpenrouterKey },
    { btnId: "btnToggleNvidiaKey", input: aiNvidiaKey }
  ];
  toggleMap.forEach(({ btnId, input }) => {
    const btn = document.getElementById(btnId);
    if (btn && input && !btn.dataset.bound) {
      btn.dataset.bound = "true";
      btn.addEventListener("click", () => {
        input.type = input.type === "password" ? "text" : "password";
        btn.textContent = input.type === "password" ? "👁️" : "🔒";
      });
    }
  });

  // Bind manual scan buttons once
  const scanMap = [
    { btnId: "btnScanAnthropicModels", provider: "anthropic" },
    { btnId: "btnScanOpenAiModels", provider: "openai" },
    { btnId: "btnScanOllamaModels", provider: "ollama" },
    { btnId: "btnScanGeminiModels", provider: "gemini" },
    { btnId: "btnScanOpenrouterModels", provider: "openrouter" },
    { btnId: "btnScanNvidiaModels", provider: "nvidia" }
  ];
  scanMap.forEach(({ btnId, provider }) => {
    const btn = document.getElementById(btnId);
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = "true";
      btn.addEventListener("click", () => {
        const ids = getProviderElementIds(provider);
        const kElem = ids.keyInput ? document.getElementById(ids.keyInput) : null;
        scanProviderModels(provider, kElem?.value.trim() || "", true);
      });
    }
  });

  // Bind 'Use Recommended' quick-select buttons once
  ["anthropic", "openai", "ollama", "gemini", "openrouter", "nvidia"].forEach(p => {
    const ids = getProviderElementIds(p);
    const btn = document.getElementById(ids.btnUseRec);
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = "true";
      btn.addEventListener("click", () => useRecommendedModel(p));
    }
  });

  // Bind select dropdown changes once so user can freely choose any model
  ["anthropic", "openai", "ollama", "gemini", "openrouter", "nvidia"].forEach(p => {
    const ids = getProviderElementIds(p);
    const sel = document.getElementById(ids.select);
    if (sel && !sel.dataset.bound) {
      sel.dataset.bound = "true";
      sel.addEventListener("change", () => updateModelHintAndBadge(p));
    }
  });

  // Bind API key blur to scan models automatically if user pastes a key
  [
    { elem: aiAnthropicKey, provider: "anthropic" },
    { elem: aiOpenAiKey, provider: "openai" },
    { elem: aiGeminiKey, provider: "gemini" },
    { elem: aiOpenrouterKey, provider: "openrouter" },
    { elem: aiNvidiaKey, provider: "nvidia" }
  ].forEach(({ elem, provider }) => {
    if (elem && !elem.dataset.bound) {
      elem.dataset.bound = "true";
      elem.addEventListener("blur", () => {
        const k = elem.value.trim();
        if (k && k.length > 8) scanProviderModels(provider, k, true);
      });
    }
  });

  testAiConnection();
  aiConfigModal.style.display = "flex";

  // Automatically scan available models for the currently active provider
  if (aiConfig.provider !== "builtin") {
    scanProviderModels(aiConfig.provider);
  }
}

async function testAiConnection() {
  aiHealthIcon.textContent = "⏳";
  aiHealthMsg.textContent = "Probing AI engine...";

  try {
    const res = await fetch("/api/ai/config");
    const data = await res.json();
    if (data.health?.status === "connected") {
      aiHealthIcon.textContent = "🟢";
      aiHealthMsg.textContent = data.health.message;
    } else {
      aiHealthIcon.textContent = "🟡";
      aiHealthMsg.textContent = data.health.message;
    }
  } catch {
    aiHealthIcon.textContent = "🔴";
    aiHealthMsg.textContent = "Connection refused";
  }
}

async function saveAiConfig() {
  const provider = document.querySelector('input[name="aiProvider"]:checked')?.value || "ollama";
  const anthropicModelSelect = document.getElementById("aiAnthropicModelSelect");
  const openAiModelSelect = document.getElementById("aiOpenAiModelSelect");
  const geminiModelSelect = document.getElementById("aiGeminiModelSelect");
  const openrouterModelSelect = document.getElementById("aiOpenrouterModelSelect");
  const nvidiaModelSelect = document.getElementById("aiNvidiaModelSelect");

  const payload = {
    provider,
    ollamaHost: aiOllamaHost.value.trim(),
    ollamaModel: aiOllamaModelSelect.value,
    anthropicModel: anthropicModelSelect?.value || "claude-haiku-4-5-20251001",
    openaiModel: openAiModelSelect?.value || "gpt-4o-mini",
    geminiModel: geminiModelSelect?.value || "gemini-2.5-flash",
    openrouterModel: openrouterModelSelect?.value || "openai/gpt-4o-mini",
    openrouterBaseUrl: aiOpenrouterBaseUrl?.value.trim() || "https://openrouter.ai/api/v1",
    nvidiaModel: nvidiaModelSelect?.value || "nvidia/nemotron-3.5-lightning-30b-a3b"
  };
  if (aiAnthropicKey.value.trim()) payload.anthropicApiKey = aiAnthropicKey.value.trim();
  if (aiOpenAiKey.value.trim()) payload.openaiApiKey = aiOpenAiKey.value.trim();
  if (aiGeminiKey?.value.trim()) payload.geminiApiKey = aiGeminiKey.value.trim();
  if (aiOpenrouterKey?.value.trim()) payload.openrouterApiKey = aiOpenrouterKey.value.trim();
  if (aiNvidiaKey?.value.trim()) payload.nvidiaApiKey = aiNvidiaKey.value.trim();

  try {
    const res = await fetch("/api/ai/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.success) {
      aiConfig = data.config;
      aiConfigModal.style.display = "none";
      showToast("AI engine configuration saved!");
      await fetchAiConfig();
      if (currentTab === "tab-chat") renderJobChatTab();
    } else {
      showToast(data.error || "Failed to save AI configuration");
    }
  } catch (err) {
    showToast("Error saving AI configuration");
  }
}

async function handleAutoSelectBestModel() {
  const provider = document.querySelector('input[name="aiProvider"]:checked')?.value || "ollama";
  const ids = getProviderElementIds(provider);
  const keyInputElem = ids.keyInput ? document.getElementById(ids.keyInput) : null;
  const apiKey = keyInputElem?.value.trim() || "";

  showToast("Scanning live models and selecting best value recommendation...");
  await scanProviderModels(provider, apiKey, true);
  useRecommendedModel(provider);
}

// --------------------------------------------------------------------------
// Job Feed & Application Tailoring
// --------------------------------------------------------------------------

async function fetchJobs(silent = false) {
  const request = ++jobFeedRequest;
  scoreRefreshController?.abort();
  refreshingJobScores = false;
  try {
    const profileId = activeProfile?.id;
    const params = new URLSearchParams({ view: "feed" });
    if (profileId) params.set("profileId", profileId);
    const res = await fetch(`/api/jobs?${params}`);
    if (!res.ok) throw new Error("Could not load jobs");
    const data = await res.json();
    if (activeProfile?.id !== profileId || request !== jobFeedRequest) return;
    allJobs = (data.jobs || []).map(j => { normalizeJobDisplay(j); return j; });
    if (silent && selectedJob && !selectedJob.details_pending) {
      const index = allJobs.findIndex(job => job.id === selectedJob.id && job.details_revision === selectedJob.details_revision);
      if (index >= 0) {
        Object.assign(selectedJob, allJobs[index], { details_pending: false });
        allJobs[index] = selectedJob;
      }
    }
    if (activeProfile?.id) {
      profileJobsCache[activeProfile.id] = allJobs;
    }
    refreshingJobScores = Boolean(data.scoring_pending);
    renderLocationNavFilters();
    updateBadgeCounts();
    renderJobs({ preserveScroll: silent });

    // Keep selected job or select first
    if (selectedJob) {
      const match = allJobs.find(j => j.id === selectedJob.id);
      if (match) {
        if (!silent || match !== selectedJob) selectJob(match);
      } else if (allJobs.length > 0 && !silent) {
        selectJob(allJobs[0]);
      }
    } else if (allJobs.length > 0) {
      selectJob(allJobs[0]);
    }
    if (refreshingJobScores) void refreshJobScores(params, request, profileId);
  } catch (err) {
    if (request !== jobFeedRequest) return;
    console.error("Failed to fetch jobs:", err);
    const loadingMessage = document.getElementById("initialFeedLoading");
    if (loadingMessage) loadingMessage.textContent = "Could not load jobs. Use Refresh to try again.";
    if (!silent) showToast("Error loading jobs");
  }
}

async function refreshJobScores(params, request, profileId) {
  const controller = new AbortController();
  scoreRefreshController = controller;
  const current = () => request === jobFeedRequest && activeProfile?.id === profileId;
  try {
    params.set("score", "1");
    const res = await fetch(`/api/jobs?${params}`, { signal: controller.signal });
    if (!res.ok || !current()) return;
    const data = await res.json();
    if (!current()) return;
    const scores = new Map((data.jobs || []).map(job => [job.id, job]));
    for (const job of allJobs) {
      const score = scores.get(job.id);
      if (!score || score.details_revision !== job.details_revision || Number.isFinite(job.fit_score)) continue;
      for (const key of ["fit_score", "baseline_score", "base_cv_score", "tailored_score", "fit_verdict", "key_skills"]) {
        job[key] = score[key];
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) console.error("Could not refresh job scores:", error);
  } finally {
    if (current()) {
      refreshingJobScores = false;
      renderJobs({ preserveScroll: true });
    }
  }
}

function renderLocationNavFilters() {
  const container = document.getElementById("navListLocations");
  if (!container || !activeProfile) return;

  const loc = (activeProfile.location || "").toLowerCase();
  const isUk = /united kingdom|\buk\b|england|scotland|wales|hartlepool|london|manchester|leeds|birmingham/i.test(loc);
  const isDe = /germany|deutschland|berlin|munich|chemnitz|leipzig|dresden|frankfurt|hamburg|sachsen/i.test(loc);

  const cityName = (activeProfile.location || "Candidate").split(",")[0].trim();
  const radius = activeProfile.preferredRadiusMiles || 50;

  // Extract custom target locations (ignoring Remote and Home City)
  const targets = (activeProfile.targetLocations || [])
    .map(t => t.trim())
    .filter(t => t && t.toLowerCase() !== "remote" && !t.toLowerCase().includes(cityName.toLowerCase()));

  const remoteLabel = isUk ? "🌐 Priority 1: Remote (UK)" : "🌐 Priority 1: Remote";

  let itemsHtml = `
    <li class="nav-item ${currentFilter === 'all' ? 'active' : ''}" data-filter="all">
      <span class="nav-item-left">💼 All Opportunities</span>
      <span class="nav-badge" id="countAll">0</span>
    </li>
    <li class="nav-item ${currentFilter === 'remote' ? 'active' : ''}" data-filter="remote">
      <span class="nav-item-left">${remoteLabel}</span>
      <span class="nav-badge" id="countRemote">0</span>
    </li>
    <li class="nav-item ${currentFilter === 'nearby' || currentFilter === 'hartlepool_radius' ? 'active' : ''}" data-filter="nearby">
      <span class="nav-item-left" id="navLabelNear">📍 Priority 2: Near ${escapeHtml(cityName)} (~${radius}mi)</span>
      <span class="nav-badge" id="countNear">0</span>
    </li>
  `;

  let rankNum = 3;
  targets.forEach((targetCity, idx) => {
    const isHybridTarget = targetCity.toLowerCase() === "hybrid";
    const filterKey = `target_loc_${targetCity.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
    const icon = isHybridTarget ? "🏢" : "🎯";
    itemsHtml += `
      <li class="nav-item ${currentFilter === filterKey ? 'active' : ''}" data-filter="${filterKey}" data-target-city="${escapeHtml(targetCity)}">
        <span class="nav-item-left">${icon} Priority ${rankNum}: ${escapeHtml(targetCity)}</span>
        <span class="nav-badge" id="count_loc_${idx}">0</span>
      </li>
    `;
    rankNum++;
  });

  if (isUk) {
    itemsHtml += `
      <li class="nav-item ${currentFilter === 'uk_hybrid_sponsored' ? 'active' : ''}" data-filter="uk_hybrid_sponsored">
        <span class="nav-item-left">🇬🇧 Nationwide · Licensed</span>
        <span class="nav-badge" id="countUkHybridSponsored">0</span>
      </li>
    `;
  } else if (isDe) {
    itemsHtml += `
      <li class="nav-item ${currentFilter === 'nationwide_de' ? 'active' : ''}" data-filter="nationwide_de">
        <span class="nav-item-left">🇩🇪 Nationwide · Germany</span>
        <span class="nav-badge" id="countNationwideDe">0</span>
      </li>
    `;
  }

  container.innerHTML = itemsHtml;

  // Re-attach event listeners
  container.querySelectorAll(".nav-item").forEach(item => {
    item.addEventListener("click", () => {
      document.querySelectorAll(".nav-item").forEach(i => i.classList.remove("active"));
      item.classList.add("active");
      currentFilter = item.dataset.filter;
      renderJobs();
    });
  });

  updateBadgeCounts();
}

function updateBadgeCounts() {
  const isIgnored = j => j.status === "ignored" || Boolean(j.ignored);
  const isExpired = j => j.availability_status === "expired";
  const unappliedJobs = allJobs.filter(j => j.status !== "applied" && !isIgnored(j) && !isExpired(j));
  const total = unappliedJobs.length;
  const radius = activeProfile?.preferredRadiusMiles || 50;
  const remote = unappliedJobs.filter(j => j.is_remote).length;
  const near = unappliedJobs.filter(j => j.distance_miles <= radius && !j.is_remote).length;
  const ukHybridSponsored = unappliedJobs.filter(j => !j.is_remote && j.sponsor_verified && !j.distance_tag?.includes("Cross Border")).length;
  const drafted = allJobs.filter(j => j.status === "drafted" && !isIgnored(j)).length;
  const applied = allJobs.filter(j => j.status === "applied" && !isIgnored(j)).length;
  const ignored = allJobs.filter(isIgnored).length;
  const expired = allJobs.filter(isExpired).length;
  const sponsors = unappliedJobs.filter(j => j.sponsor_verified).length;
  const explicitSponsors = unappliedJobs.filter(j => j.sponsor_verified && j.sponsorship_status === "offered").length;

  const countAllEl = document.getElementById("countAll");
  const countRemoteEl = document.getElementById("countRemote");
  const countNearEl = document.getElementById("countNear");
  const countUkHybridSponsoredEl = document.getElementById("countUkHybridSponsored");
  const countDraftedEl = document.getElementById("countDrafted");
  const countAppliedEl = document.getElementById("countApplied");
  const countIgnoredEl = document.getElementById("countIgnored");
  const countExpiredEl = document.getElementById("countExpired");
  const countSponsorsEl = document.getElementById("countSponsors");
  const countExplicitSponsorsEl = document.getElementById("countExplicitSponsors");

  if (countAllEl) countAllEl.textContent = total;
  if (countRemoteEl) countRemoteEl.textContent = remote;
  if (countNearEl) countNearEl.textContent = near;
  if (countUkHybridSponsoredEl) countUkHybridSponsoredEl.textContent = ukHybridSponsored;
  const countNationwideDeEl = document.getElementById("countNationwideDe");
  if (countNationwideDeEl) {
    countNationwideDeEl.textContent = unappliedJobs.filter(j => !j.is_remote && /germany|deutschland|berlin|munich|chemnitz|leipzig|dresden|frankfurt/i.test(j.location)).length;
  }
  if (countDraftedEl) countDraftedEl.textContent = drafted;
  if (countAppliedEl) countAppliedEl.textContent = applied;
  if (countIgnoredEl) countIgnoredEl.textContent = ignored;
  if (countExpiredEl) countExpiredEl.textContent = expired;
  const countImportedEl = document.getElementById("countImported");
  if (countImportedEl) countImportedEl.textContent = allJobs.filter(j => isImportedJob(j) && !isIgnored(j)).length;
  if (countSponsorsEl) countSponsorsEl.textContent = sponsors;
  if (countExplicitSponsorsEl) countExplicitSponsorsEl.textContent = explicitSponsors;
  const countNewSponsorsEl = document.getElementById("countNewSponsors");
  const newSponsors = unappliedJobs.filter(j => j.is_new_sponsor).length;
  if (countNewSponsorsEl) countNewSponsorsEl.textContent = newSponsors;

  // Update dynamic target location counts
  const cityName = (activeProfile?.location || "").split(",")[0].trim().toLowerCase();
  const targets = (activeProfile?.targetLocations || [])
    .map(t => t.trim())
    .filter(t => t && t.toLowerCase() !== "remote" && !t.toLowerCase().includes(cityName));

  targets.forEach((targetCity, idx) => {
    const el = document.getElementById(`count_loc_${idx}`);
    if (el) {
      const tc = targetCity.toLowerCase();
      const c = unappliedJobs.filter(j => {
        if (tc === "hybrid") return isHybridJob(j);
        return (j.location || "").toLowerCase().includes(tc);
      }).length;
      el.textContent = c;
    }
  });

  const ratio = total > 0 ? Math.round((sponsors / total) * 100) : 100;
  if (sponsorStatRatio) sponsorStatRatio.textContent = `${ratio}%`;
}

function getJobTimestamp(j) {
  if (!j) return 0;
  if (j.posted_at) {
    const t = new Date(j.posted_at).getTime();
    if (!isNaN(t)) return t;
  }
  if (j.posted_date && j.posted_date.includes("T")) {
    const t = new Date(j.posted_date).getTime();
    if (!isNaN(t)) return t;
  }
  if (j.first_seen_at) {
    const t = new Date(j.first_seen_at).getTime();
    if (!isNaN(t)) return t;
  }
  const dateStr = j.posted_date || j.first_seen || "2026-01-01";
  const baseDay = dateStr.slice(0, 10);
  const baseTime = new Date(`${baseDay}T00:00:00Z`).getTime();
  const orderOffset = typeof j.seen_order === "number" ? j.seen_order * 1000 : 0;
  return (isNaN(baseTime) ? 0 : baseTime) + orderOffset;
}

function compareJobsByNewest(a, b) {
  const dateA = a.posted_date || a.first_seen || "2026-01-01";
  const dateB = b.posted_date || b.first_seen || "2026-01-01";
  const dayA = dateA.slice(0, 10);
  const dayB = dateB.slice(0, 10);
  if (dayB !== dayA) {
    return dayB.localeCompare(dayA);
  }

  // Same calendar day: rank highest match percentage first!
  const scoreDiff = (b.fit_score || 0) - (a.fit_score || 0);
  if (scoreDiff !== 0) {
    return scoreDiff;
  }

  // Same day and same percentage: latest posted/discovered timestamp first
  const tsA = getJobTimestamp(a);
  const tsB = getJobTimestamp(b);
  if (tsB !== tsA && !isNaN(tsA) && !isNaN(tsB)) {
    return tsB - tsA;
  }

  return (a.seen_order ?? 0) - (b.seen_order ?? 0);
}

function isImportedJob(j) {
  if (!j) return false;
  const isImported = Boolean(
    j.is_imported ||
    j.imported ||
    j.portal === "external-url" ||
    (j.source && /import|external-url/i.test(j.source)) ||
    (typeof j.id === "string" && (j.id.startsWith("ext_") || j.id.startsWith("imported_")))
  );
  if (!isImported) return false;
  if (j.profileId && activeProfile && j.profileId !== activeProfile.id) {
    if (Array.isArray(j.imported_by_profiles) && j.imported_by_profiles.includes(activeProfile.id)) {
      return true;
    }
    return false;
  }
  return true;
}

function getJobSourceLabel(job) {
  if (isImportedJob(job)) return "Imported";

  const portal = String(job?.portal || "").toLowerCase();
  if (portal === "jobspy" || (job?.source && /jobspy/i.test(job.source))) {
    return String(job.source || job.sourceLabel || "JobSpy").trim();
  }

  const portalNames = {
    "freehire-ats": "Direct ATS",
    "linkedin-search": "LinkedIn",
    "cv-library": "CV-Library",
    reed: "Reed",
    "google-jobs": "Google Jobs",
    adzuna: "Adzuna",
    jobicy: "Jobicy",
    arbeitnow: "Arbeitnow",
    remotive: "Remotive",
    greenhouse: "Greenhouse",
    lever: "Lever",
    ashby: "Ashby",
    manual: "Manual"
  };
  if (portalNames[portal]) return portalNames[portal];

  const explicitSource = String(job?.sourceLabel || job?.source || "").trim();
  if (explicitSource && !/^(?:api|cli)$/i.test(explicitSource)) return explicitSource;
  return portal ? portal.replace(/[-_]/g, " ").replace(/\b\w/g, letter => letter.toUpperCase()) : "Unknown Source";
}

function updateSourceFilterOptions(jobsBySource) {
  const select = document.getElementById("feedSourceSelect");
  if (!select) return;

  select.replaceChildren();
  const allSourcesOption = document.createElement("option");
  allSourcesOption.value = "";
  allSourcesOption.textContent = "All Sources";
  select.append(allSourcesOption);

  [...jobsBySource.entries()]
    .sort(([, a], [, b]) => a.label.localeCompare(b.label))
    .forEach(([key, source]) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = `${source.label} (${source.jobs.length})`;
      select.append(option);
    });

  select.disabled = jobsBySource.size === 0;
  select.value = multiFilter.source;
}

function filterJobsList() {
  const query = (searchInput.value || "").toLowerCase().trim();
  const radius = activeProfile?.preferredRadiusMiles || 50;
  const targetNav = currentFilter.startsWith("target_loc_")
    ? document.querySelector(`.nav-item[data-filter="${currentFilter}"]`)
    : null;
  const targetCity = targetNav?.dataset.targetCity?.toLowerCase();

  const matched = allJobs.filter(j => {
    // Cross-profile job isolation check on client:
    if (j.profileId && activeProfile && j.profileId !== activeProfile.id) {
      if (!(Array.isArray(j.imported_by_profiles) && j.imported_by_profiles.includes(activeProfile.id))) {
        return false;
      }
    }

    // Search match: title, trading company, registered sponsor entity, location, and key skills
    const matchSearch = !query ||
      (j.title && j.title.toLowerCase().includes(query)) ||
      (j.company && j.company.toLowerCase().includes(query)) ||
      (j.location && j.location.toLowerCase().includes(query)) ||
      (j.sponsorship_employer && j.sponsorship_employer.toLowerCase().includes(query)) ||
      (j.new_sponsor_org && j.new_sponsor_org.toLowerCase().includes(query)) ||
      (j.sponsor_label && j.sponsor_label.toLowerCase().includes(query)) ||
      (j.key_skills || []).some(s => s.toLowerCase().includes(query));

    if (!matchSearch) return false;

    if (scenarioFeedFilters.location && scenarioFeedFilters.location.toLowerCase() !== "remote" && !j.location.toLowerCase().includes(scenarioFeedFilters.location.toLowerCase())) return false;
    if (scenarioFeedFilters.minSalary) {
      const salaryNumbers = String(j.salary || "").replace(/,/g, "").match(/\d{4,6}/g)?.map(Number) || [];
      const advertisedMaximum = salaryNumbers.length ? Math.max(...salaryNumbers) : 0;
      if (!advertisedMaximum || advertisedMaximum < scenarioFeedFilters.minSalary) return false;
    }
    if (scenarioFeedFilters.sponsorshipMode === "licensed" && !j.sponsor_verified) return false;
    if (scenarioFeedFilters.sponsorshipMode === "explicit" && !(j.sponsor_verified && j.sponsorship_status === "offered")) return false;

    // Multi-Filter: SC Clearance Exclusion (Profile setting or Quick Filter Toggle)
    const requiresSc = isScClearanceJob(j);
    j.requires_sc = requiresSc;
    const shouldHideSc = multiFilter.hideSc;
    if (shouldHideSc && requiresSc) {
      return false;
    }

    // Multi-Filter: Work Mode (Remote / Hybrid / On-site)
    if (multiFilter.workModes.size > 0) {
      const isRem = Boolean(j.is_remote);
      const isHyb = isHybridJob(j);
      const isOnsite = !isRem && !isHyb;

      let modeMatch = false;
      if (multiFilter.workModes.has("remote") && isRem) modeMatch = true;
      if (multiFilter.workModes.has("hybrid") && isHyb) modeMatch = true;
      if (multiFilter.workModes.has("onsite") && isOnsite) modeMatch = true;
      if (!modeMatch) return false;
    }

    // Multi-Filter: Licensed Sponsor Only
    if (multiFilter.licensedOnly && !j.sponsor_verified) {
      return false;
    }

    // Multi-Filter: Min 70% Match Score
    if (multiFilter.minScore70 && (j.fit_score || 0) < 70) {
      return false;
    }

    const isExpired = j.availability_status === "expired";

    // Availability is separate from application progress: applied expired roles remain visible in both sections.
    const isIgnored = j.status === "ignored" || Boolean(j.ignored);
    if (currentFilter === "expired") return isExpired;
    if (currentFilter === "ignored") {
      return isIgnored;
    }
    if (isIgnored) {
      return false;
    }
    if (isExpired && currentFilter !== "applied") return false;

    // Once marked as applied, keep it in Applied; expired roles also remain accessible in their archive section.
    if (currentFilter !== "applied" && currentFilter !== "imported" && currentFilter !== "expired" && j.status === "applied") {
      return false;
    }

    // Filter match
    if (currentFilter === "imported") return isImportedJob(j);
    if (currentFilter === "remote") return j.is_remote;
    if (currentFilter === "nearby" || currentFilter === "hartlepool_radius") return j.distance_miles <= radius && !j.is_remote;
    if (currentFilter === "nationwide_de") return !j.is_remote && /germany|deutschland|berlin|munich|chemnitz|leipzig|dresden|frankfurt/i.test(j.location);
    if (currentFilter === "scotland") return j.location.toLowerCase().includes("edinburgh") || j.location.toLowerCase().includes("glasgow");
    if (targetCity) {
      if (targetCity === "hybrid") return isHybridJob(j);
      return (j.location || "").toLowerCase().includes(targetCity);
    }
    if (currentFilter === "uk_hybrid_sponsored") return !j.is_remote && j.sponsor_verified && !j.distance_tag?.includes("Cross Border");
    if (currentFilter === "drafted") return j.status === "drafted";
    if (currentFilter === "applied") return j.status === "applied";
    if (currentFilter === "ignored") return isIgnored;
    if (currentFilter === "sponsor_verified") return j.sponsor_verified;
    if (currentFilter === "sponsorship_explicit") return j.sponsor_verified && j.sponsorship_status === "offered";
    if (currentFilter === "sponsor_new") return Boolean(j.is_new_sponsor);

    return true;
  });

  return matched.sort((a, b) => {
    if (currentSortMode === "sponsor_new_first") {
      // 1. Newly licensed sponsors (last 30d) first, ordered by license date descending
      const isNewA = a.is_new_sponsor ? 1 : 0;
      const isNewB = b.is_new_sponsor ? 1 : 0;
      if (isNewB !== isNewA) return isNewB - isNewA;

      if (isNewA && isNewB) {
        const dateA = a.new_sponsor_date || "";
        const dateB = b.new_sponsor_date || "";
        if (dateB !== dateA) return dateB.localeCompare(dateA);
      }

      // 2. Then regular verified sponsors
      const isVerA = a.sponsor_verified ? 1 : 0;
      const isVerB = b.sponsor_verified ? 1 : 0;
      if (isVerB !== isVerA) return isVerB - isVerA;

      // 3. Fallback to newest date and same-day time
      return compareJobsByNewest(a, b);
    } else if (currentSortMode === "sponsors_first") {
      // All verified sponsors first (with newly licensed at the top)
      const rankA = a.is_new_sponsor ? 3 : a.sponsor_verified ? 2 : 1;
      const rankB = b.is_new_sponsor ? 3 : b.sponsor_verified ? 2 : 1;
      if (rankB !== rankA) return rankB - rankA;

      return compareJobsByNewest(a, b);
    } else if (currentSortMode === "sponsors_old_first") {
      // Established/older licensed sponsors first, then newly licensed, then unverified
      const rankA = (a.sponsor_verified && !a.is_new_sponsor) ? 3 : a.is_new_sponsor ? 2 : 1;
      const rankB = (b.sponsor_verified && !b.is_new_sponsor) ? 3 : b.is_new_sponsor ? 2 : 1;
      if (rankB !== rankA) return rankB - rankA;

      return compareJobsByNewest(a, b);
    } else if (currentSortMode === "days") {
      // Days wise: newest date first, with highest percentage on the same day first, then latest time
      return compareJobsByNewest(a, b);
    } else if (currentSortMode === "score") {
      // Percentage score wise: highest fit_score first, then newest date and same-day time
      const scoreDiff = (b.fit_score || 0) - (a.fit_score || 0);
      if (scoreDiff !== 0) return scoreDiff;
      // Tie breaker for equal score: newest date first!
      const dateA = a.posted_date || a.first_seen || "2026-01-01";
      const dateB = b.posted_date || b.first_seen || "2026-01-01";
      if (dateB !== dateA) return dateB.localeCompare(dateA);
      const tsA = getJobTimestamp(a);
      const tsB = getJobTimestamp(b);
      if (tsB !== tsA && !isNaN(tsA) && !isNaN(tsB)) return tsB - tsA;
      return (a.seen_order ?? 0) - (b.seen_order ?? 0);
    } else if (currentSortMode === "top_fresh") {
      // Best fresh matches: Last 7 days first (sorted by score descending), then older
      const now = Date.now();
      const ms7d = 7 * 24 * 60 * 60 * 1000;
      const tsA = getJobTimestamp(a);
      const tsB = getJobTimestamp(b);
      const isFreshA = (now - tsA) <= ms7d ? 1 : 0;
      const isFreshB = (now - tsB) <= ms7d ? 1 : 0;
      if (isFreshB !== isFreshA) return isFreshB - isFreshA;
      const scoreDiff = (b.fit_score || 0) - (a.fit_score || 0);
      if (scoreDiff !== 0) return scoreDiff;
      return compareJobsByNewest(a, b);
    } else if (currentSortMode === "pipeline") {
      // Status priority (applied > drafted > unapplied), then newest date/time, then score
      const statusRank = (s) => s === "applied" ? 3 : s === "drafted" ? 2 : 1;
      const rankDiff = statusRank(b.status) - statusRank(a.status);
      if (rankDiff !== 0) return rankDiff;
      return compareJobsByNewest(a, b);
    }
    return 0;
  });
}

function normalizeJobDisplay(job) {
  if (!job) return;
  if (job.title && (/^(?:Job Application for|Apply for)\s+/i.test(job.title) || /\s+at\s+/i.test(job.title))) {
    let clean = job.title.replace(/^(?:Job Application for|Apply for)\s+/i, "");
    if ((!job.company || job.company === "Hiring Company" || job.company === "Company") && /\s+at\s+/i.test(clean)) {
      const parts = clean.split(/\s+at\s+/i);
      clean = parts[0].trim();
      job.company = parts.slice(1).join(" at ").trim();
    } else if (job.company && clean.toLowerCase().includes(` at ${job.company.toLowerCase()}`)) {
      clean = clean.replace(new RegExp(`\\s+at\\s+${job.company}`, "i"), "").trim();
    }
    job.title = clean;
  }
  if ((!job.company || job.company === "Hiring Company" || job.company === "Company") && job.url) {
    try {
      const u = new URL(job.url);
      const host = u.hostname.toLowerCase();
      const path = u.pathname;
      if (host.includes("greenhouse.io")) {
        const forParam = u.searchParams.get("for") || u.searchParams.get("b");
        if (forParam) {
          job.company = forParam.replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
        } else {
          const match = path.match(/^\/(?:embed\/job_board\/|v1\/boards\/)?([^/]+)/);
          if (match && match[1] && !["jobs", "careers", "posting", "postings", "search", "embed", "v1"].includes(match[1].toLowerCase())) {
            job.company = match[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
          }
        }
      } else if (host.includes("lever.co") || host.includes("ashbyhq.com") || host.includes("smartrecruiters.com") || host.includes("rippling.com") || host.includes("workable.com")) {
        const match = path.match(/^\/(?:jobs\/|careers\/|ats\/)?([^/]+)/);
        if (match && match[1] && !["jobs", "careers", "posting", "postings", "search", "j", "apply"].includes(match[1].toLowerCase())) {
          job.company = match[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
        }
      } else {
        const workdayMatch = host.match(/^([a-z0-9_-]+)\.(?:[a-z0-9_-]+\.)?myworkdayjobs\.com/i);
        if (workdayMatch && workdayMatch[1] && !["jobs", "careers", "apply", "wd1", "wd2", "wd3", "wd4", "wd5"].includes(workdayMatch[1].toLowerCase())) {
          job.company = workdayMatch[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
        } else {
          const submatch = host.match(/^([a-z0-9_-]+)\.(?:workable|bamboohr|pinpointhq|breezy\.hr|jobs\.personio|teamtailor)\./i);
          if (submatch && submatch[1] && !["jobs", "careers", "apply", "app"].includes(submatch[1].toLowerCase())) {
            job.company = submatch[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
          }
        }
      }
    } catch {}
  }
}

function renderJobs({ preserveScroll = false } = {}) {
  const scrollTop = preserveScroll ? jobListEl.scrollTop : 0;
  const batchSize = preserveScroll ? Math.max(shownJobCount, JOB_FEED_BATCH_SIZE) : JOB_FEED_BATCH_SIZE;
  const filtered = filterJobsList();
  const jobsBySource = new Map();
  for (const job of filtered) {
    const label = getJobSourceLabel(job);
    const key = label.trim().toLowerCase();
    if (!key) continue;
    if (!jobsBySource.has(key)) jobsBySource.set(key, { label, jobs: [] });
    jobsBySource.get(key).jobs.push(job);
  }

  if (!jobsBySource.has(multiFilter.source)) multiFilter.source = "";
  matchingFeedJobs = jobsBySource.get(multiFilter.source)?.jobs || filtered;
  updateSourceFilterOptions(jobsBySource);
  updateFilterBarUI();

  const cityName = activeProfile?.location?.split(",")[0] || "Candidate";
  const radius = activeProfile?.preferredRadiusMiles || 50;
  const loc = (activeProfile?.location || "").toLowerCase();
  const isUk = /united kingdom|\buk\b|england|scotland|wales|hartlepool|london|manchester/i.test(loc);

  const filterNames = {
    all: "All Opportunities",
    imported: "🔗 Imported Postings (via Link)",
    remote: isUk ? "Priority 1: Remote (UK)" : "Priority 1: Remote",
    nearby: `Priority 2: Near ${cityName} (~${radius}mi)`,
    hartlepool_radius: `Priority 2: Near ${cityName} (~${radius}mi)`,
    scotland: "Edinburgh & Glasgow",
    uk_hybrid_sponsored: "🇬🇧 Nationwide · Licensed Employers",
    nationwide_de: "🇩🇪 Nationwide · Germany",
    drafted: "Drafted Applications",
    applied: "Applied Roles",
    ignored: "🚫 Ignored Roles",
    expired: "⌛ Expired Postings",
    sponsor_verified: "Licensed Employers",
    sponsorship_explicit: "Vacancies Stating Sponsorship",
    sponsor_new: "✨ Newly Licensed Sponsors (Last 30 Days)"
  };

  let titleText = filterNames[currentFilter];
  if (!titleText && currentFilter.startsWith("target_loc_")) {
    const activeNav = document.querySelector(`.nav-item[data-filter="${currentFilter}"]`);
    const targetCity = activeNav?.dataset.targetCity || "Target Location";
    if (targetCity.toLowerCase() === "hybrid") {
      titleText = "Priority: Hybrid Opportunities";
    } else {
      titleText = `Priority: ${targetCity}`;
    }
  }
  feedTitle.textContent = titleText || "All Opportunities";

  jobListEl.replaceChildren();
  shownJobCount = 0;

  if (matchingFeedJobs.length === 0) {
    jobListEl.innerHTML = `
      <div class="job-feed-message">No postings match the current filter or search.</div>
    `;
  }
  appendJobBatch(batchSize);
  jobListEl.scrollTop = scrollTop;
}

function appendJobBatch(batchSize = JOB_FEED_BATCH_SIZE) {
  const batch = matchingFeedJobs.slice(shownJobCount, shownJobCount + batchSize);
  const cards = document.createDocumentFragment();
  for (const job of batch) {
    normalizeJobDisplay(job);
    const card = document.createElement("div");
    card.dataset.jobId = job.id;
    card.className = `job-card ${selectedJob && selectedJob.id === job.id ? 'active' : ''}`;

    // Status Badge
    let statusBadge = "";
    if (job.status === "ignored" || Boolean(job.ignored)) {
      statusBadge = '<span class="meta-pill" style="color: #f87171; border-color: rgba(248, 113, 113, 0.4); font-weight: 600;">🚫 Ignored</span>';
    } else if (job.status === "applied") {
      statusBadge = '<span class="meta-pill status-applied">✓ Applied</span>';
    } else if (job.status === "drafted") {
      statusBadge = '<span class="meta-pill status-tailored">✓ Tailored</span>';
    }
    if (job.availability_status === "expired") {
      const expiryTitle = job.availability_reason ? ` title="${escapeHtml(job.availability_reason)}"` : "";
      statusBadge += `<span class="meta-pill" style="color: #fbbf24; border-color: rgba(251, 191, 36, 0.4); font-weight: 600;"${expiryTitle}>⌛ Expired</span>`;
    }
    if (job.relisted_from || job.relisted_to) {
      statusBadge += '<span class="meta-pill" style="color: #38bdf8; border-color: rgba(56, 189, 248, 0.4); font-weight: 600;">↻ Reposted</span>';
    }

    const relativeDateBadge = formatRelativeDate(job.posted_date, job.posted_at || job.first_seen_at);
    const portalNames = {
      "freehire-ats": "Direct ATS", "linkedin-search": "LinkedIn", "cv-library": "CV-Library",
      reed: "Reed", "google-jobs": "Google Jobs", adzuna: "Adzuna", jobicy: "Jobicy",
      arbeitnow: "Arbeitnow", remotive: "Remotive", "external-url": "Imported",
      jobspy: "JobSpy",
    };
    const isImported = isImportedJob(job);
    const isJobSpy = job.portal === "jobspy" || (job.source && /jobspy/i.test(job.source));
    const portalTag = isImported
      ? `<span class="meta-pill pill-imported">🔗 Imported</span>`
      : isJobSpy
      ? `<span class="meta-pill pill-jobspy" style="color: #c084fc; border-color: rgba(192,132,252,0.35); font-weight: 600;">🕵️ ${escapeHtml(job.source || job.sourceLabel || "JobSpy")}</span>`
      : `<span class="meta-pill" style="color: #93c5fd; border-color: rgba(147,197,253,0.3); font-weight: 500;">${escapeHtml(portalNames[job.portal] || job.portal || "Source")}</span>`;
    const isTailored = hasTailoredCvScore(job);
    const scoreLabel = isTailored
      ? `${Number.isFinite(job.base_cv_score) ? `<span style="font-size: 11px; opacity: 0.75; margin-right: 5px;">Base CV ${job.base_cv_score}%</span>` : ""}<span style="color: #93c5fd; font-weight: 700;">${job.ats_score_check?.outcome === "kept_base" ? "Saved" : "Tailored"} ${job.tailored_score}%</span>`
      : (job.fit_score === null ? "Match pending" : job.fit_score > 0 ? `${job.fit_score}% match` : "Needs full JD");

    const isIgnoredRole = job.status === "ignored" || Boolean(job.ignored);
    card.innerHTML = `
      <div class="job-card-header">
        <div class="job-card-title">${escapeHtml(job.title)}</div>
        <div style="display: flex; align-items: center; gap: 6px;">
          <div class="job-card-fit">${scoreLabel}</div>
          <button class="card-quick-ignore" data-job-id="${escapeHtml(job.id)}" title="${isIgnoredRole ? 'Unignore role (restore to active feeds)' : 'Ignore expired or unwanted role'}">
            ${isIgnoredRole ? '↩️' : '✕'}
          </button>
        </div>
      </div>
      <div class="job-card-company">${escapeHtml(job.company)}${job.is_new_sponsor && job.sponsorship_employer && job.sponsorship_employer.toLowerCase() !== job.company.toLowerCase() ? ` <span style="font-size: 11px; opacity: 0.7; font-weight: normal;">(Reg: ${escapeHtml(job.sponsorship_employer)})</span>` : ''}</div>
      <div class="job-card-meta">
        ${relativeDateBadge}
        ${portalTag}
        ${job.is_contract ? '<span class="meta-pill" style="color: #c084fc; border-color: rgba(192, 132, 252, 0.4); font-weight: 600;" title="Contract, fixed-term, temporary, or freelance role">Contract</span>' : ''}
        <span class="meta-pill">${escapeHtml(job.commute_tag)}</span>
        ${(isHybridJob(job) && !job.is_remote)
          ? '<span class="meta-pill" style="color: #38bdf8; border-color: rgba(56, 189, 248, 0.35); font-weight: 500;">🏢 Hybrid</span>'
          : ''}
        ${isScClearanceJob(job)
          ? '<span class="meta-pill" style="color: #fb923c; border-color: rgba(251, 146, 60, 0.4); font-weight: 600;" title="Requires active UK Security Clearance (SC/DV)">🔒 SC Required</span>'
          : ''}
        ${job.is_new_sponsor
          ? `<span class="meta-pill pill-new-sponsor" title="Approved sponsor on ${escapeHtml(job.new_sponsor_formatted || '')}: ${escapeHtml(job.sponsorship_employer || job.company)}">✨ New Sponsor (${escapeHtml(job.new_sponsor_formatted ? job.new_sponsor_formatted.replace(/ \d{4}$/, '') : 'Recent')})</span>`
          : (job.sponsorship_status === "offered" && job.sponsor_verified
            ? '<span class="meta-pill sponsor">✓ Sponsorship stated</span>'
            : (job.sponsor_verified ? '<span class="meta-pill sponsor">🛡️ Licensed employer</span>' : ''))}
        ${statusBadge}
      </div>
    `;

    card.querySelector(".card-quick-ignore")?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleCurrentJobIgnored(job);
    });

    card.addEventListener("click", () => selectJob(job));
    cards.appendChild(card);
  }
  jobListEl.appendChild(cards);

  shownJobCount += batch.length;
  const total = matchingFeedJobs.length.toLocaleString();
  const hasMore = shownJobCount < matchingFeedJobs.length;
  feedCount.textContent = hasMore
    ? `${shownJobCount.toLocaleString()} of ${total} shown`
    : `${total} roles`;
  if (refreshingJobScores) feedCount.textContent += " · Updating matches";
  btnLoadMoreJobs.hidden = !hasMore;
}

function formatRelativeDate(dateStr, timeStr) {
  if (!dateStr && !timeStr) return "";
  try {
    const today = new Date();
    // If timeStr or full ISO is provided and valid, compute hour/minute granularity for today
    const fullTimeStr = timeStr || (dateStr && dateStr.includes("T") ? dateStr : null);
    if (fullTimeStr) {
      const postedTime = new Date(fullTimeStr);
      if (!isNaN(postedTime.getTime())) {
        const diffMs = today.getTime() - postedTime.getTime();
        if (diffMs >= 0) {
          const diffMins = Math.floor(diffMs / (1000 * 60));
          const diffHours = Math.floor(diffMins / 60);
          if (diffMins < 60) {
            const m = Math.max(1, diffMins);
            return `<span class="meta-pill" style="color: var(--apple-green); border-color: rgba(48, 209, 88, 0.4); font-weight: 600;">🔥 ${m}m ago</span>`;
          }
          if (diffHours < 24 && postedTime.getDate() === today.getDate() && postedTime.getMonth() === today.getMonth() && postedTime.getFullYear() === today.getFullYear()) {
            return `<span class="meta-pill" style="color: var(--apple-green); border-color: rgba(48, 209, 88, 0.4); font-weight: 600;">🔥 ${diffHours}h ago</span>`;
          }
        }
      }
    }

    const cleanDate = (dateStr || "").split("T")[0];
    const parts = cleanDate.split("-");
    if (parts.length < 3) return `<span class="meta-pill">${escapeHtml(dateStr || "")}</span>`;
    const posted = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    const diffMs = today.getTime() - posted.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays <= 0) return `<span class="meta-pill" style="color: var(--apple-green); border-color: rgba(48, 209, 88, 0.4); font-weight: 600;">🔥 Today</span>`;
    if (diffDays === 1) return `<span class="meta-pill" style="color: #ffd60a; border-color: rgba(255, 214, 10, 0.4); font-weight: 600;">⚡ 1d ago</span>`;
    if (diffDays <= 3) return `<span class="meta-pill" style="color: #64d2ff; border-color: rgba(100, 210, 255, 0.35); font-weight: 500;">${diffDays}d ago</span>`;
    if (diffDays <= 7) return `<span class="meta-pill" style="font-weight: 500;">${diffDays}d ago</span>`;
    return `<span class="meta-pill" style="opacity: 0.65;">${parts.join("-")}</span>`;
  } catch {
    return `<span class="meta-pill">${escapeHtml(dateStr || "")}</span>`;
  }
}

function loadSelectedJobDetails(job) {
  if (pendingJobDetails.has(job)) return;
  const profileId = activeProfile?.id;
  const current = () => selectedJob === job && activeProfile?.id === profileId;
  const params = new URLSearchParams({ jobId: job.id });
  if (profileId) params.set("profileId", profileId);
  const request = fetch(`/api/jobs?${params}`).then(async res => {
    if (!res.ok) throw new Error("Could not load role details");
    const { jobs } = await res.json();
    if (!jobs?.[0]) throw new Error("Could not find this role");
    if (!current()) return;
    Object.assign(job, jobs[0]);
    selectJob(job);
  }).catch(error => {
    if (current()) {
      studioContent.textContent = "Could not load role details. Select the role again to retry.";
      console.error(error);
    }
  }).finally(() => pendingJobDetails.delete(job));
  pendingJobDetails.set(job, request);
}

function selectJob(job) {
  normalizeJobDisplay(job);
  if (selectedJob?.id !== job.id) currentDocLang = "native";
  selectedJob = job;
  window.__saveLatexEditor_cv = null;
  window.__saveLatexEditor_cover = null;

  // Clear stale tailored cache if it belonged to another job
  if (activeTailoredData && (activeTailoredData.jobId !== job.id || activeTailoredData.profileId !== activeProfile?.id)) {
    activeTailoredData = null;
  }

  // Fast DOM active-toggle: do NOT wipe and re-render hundreds of cards!
  document.querySelectorAll(".job-card.active").forEach(c => c.classList.remove("active"));
  const activeCard = document.querySelector(`.job-card[data-job-id="${job.id}"]`);
  if (activeCard) {
    activeCard.classList.add("active");
  }

  // Update Studio Header
  studioJobTitle.textContent = job.title;
  studioCompanyName.textContent = job.company;
  if (btnEditJobMetadata) btnEditJobMetadata.style.display = "inline-flex";
  const distanceStr = (job.distance_miles !== undefined && job.distance_miles !== null && !isNaN(Number(job.distance_miles)))
    ? ` (~${job.distance_miles} mi)`
    : "";
  studioLocation.textContent = ` · ${job.location || "Remote"}${distanceStr}`;

  const studioImportedBadge = document.getElementById("studioImportedBadge");
  if (studioImportedBadge) {
    studioImportedBadge.style.display = isImportedJob(job) ? "inline-flex" : "none";
  }

  const atsBadge = document.getElementById("studioAtsBadge");
  if (atsBadge) {
    if (hasTailoredCvScore(job)) {
      atsBadge.innerHTML = `🎯 ${Number.isFinite(job.base_cv_score) ? `<span style="opacity: 0.8; font-size: 11.5px; margin-right: 3px;">Base CV ${job.base_cv_score}%</span>` : ""} <span style="color: #93c5fd; font-weight: 800;">${job.ats_score_check?.outcome === "kept_base" ? "Saved CV" : "Tailored CV"} ${job.tailored_score}%</span>`;
    } else {
      atsBadge.innerHTML = `🎯 <span id="studioAtsScore">${job.fit_score === null ? "Pending" : job.fit_score > 0 ? `${job.fit_score}%` : "Needs JD"}</span> Match`;
    }
    atsBadge.style.display = "inline-flex";
  }

  const studioDirectApplyBtn = document.getElementById("studioDirectApplyBtn");
  const studioAggregatorNotice = document.getElementById("studioAggregatorNotice");
  const studioAggregatorNoticeText = document.getElementById("studioAggregatorNoticeText");

  const cleanCompany = (job.company || "").replace(/\b(ltd|limited|plc|inc|corp|llc)\b/gi, "").trim();
  const searchCompany = cleanCompany || job.company || "Employer";
  const searchRole = job.title || "Job";
  const locCity = (job.location || "").split(",")[0].trim();

  // 1. Direct Apply / Employer Careers compact pill
  if (studioDirectApplyBtn) {
    const directQuery = `"${searchCompany}" "${searchRole}" ${locCity ? `"${locCity}" ` : ''}careers OR jobs`;
    studioDirectApplyBtn.href = `https://www.google.com/search?q=${encodeURIComponent(directQuery)}`;
    studioDirectApplyBtn.textContent = `🏢 Employer Careers ↗`;
    studioDirectApplyBtn.title = `Search and apply directly on ${searchCompany}'s official careers portal without intermediary signups`;
    studioDirectApplyBtn.style.display = "inline-flex";
  }

  // 2. Original listing button & Aggregator detection
  const isWhatJobs = /whatjobs|whatajob/i.test(job.url || "") || (job.portal === "freehire-ats" && /whatjobs/i.test(job.url || ""));
  const isAggregator = isWhatJobs || /jobrapido|neuvoo|talent\.com|jooble/i.test(job.url || "");

  if (job.url) {
    studioLinkBtn.href = job.url;
    studioLinkBtn.style.display = "inline-flex";
    if (isWhatJobs) {
      studioLinkBtn.textContent = "WhatJobs ↗";
      studioLinkBtn.title = "WhatJobs asks candidates to create an account. Use 'Employer Careers' to apply directly.";
    } else if (job.portal === "linkedin-search" || job.url.includes("linkedin.com")) {
      studioLinkBtn.textContent = "LinkedIn ↗";
    } else if (job.url.includes("reed.co.uk")) {
      studioLinkBtn.textContent = "Reed ↗";
    } else if (job.url.includes("cv-library.co.uk")) {
      studioLinkBtn.textContent = "CV-Library ↗";
    } else if (job.portal === "jobspy" || (job.source && /jobspy/i.test(job.source))) {
      const src = (job.source || job.sourceLabel || "").toLowerCase();
      if (src.includes("indeed") || job.url.includes("indeed.com")) {
        studioLinkBtn.textContent = "Indeed ↗";
      } else if (src.includes("glassdoor") || job.url.includes("glassdoor.com")) {
        studioLinkBtn.textContent = "Glassdoor ↗";
      } else if (src.includes("google") || job.url.includes("google.com")) {
        studioLinkBtn.textContent = "Google Jobs ↗";
      } else if (src.includes("ziprecruiter") || job.url.includes("ziprecruiter.com")) {
        studioLinkBtn.textContent = "ZipRecruiter ↗";
      } else {
        studioLinkBtn.textContent = "JobSpy ↗";
      }
    } else {
      studioLinkBtn.textContent = "Portal ↗";
    }
  } else {
    studioLinkBtn.style.display = "none";
  }

  // 3. Consolidated Sleek Apple Status Strip
  const studioStatusStrip = document.getElementById("studioStatusStrip");
  const statusStripDivider = document.getElementById("statusStripDivider");

  let hasSponsor = false;
  if (job.sponsor_verified) {
    hasSponsor = true;
    studioSponsorBanner.style.display = "inline-flex";
    if (job.is_new_sponsor) {
      studioSponsorBanner.className = "status-strip-left new-sponsor";
      const matchedOrg = job.sponsorship_employer || job.new_sponsor_org || job.company;
      studioSponsorText.innerHTML = `<strong>✨ Newly Approved Sponsor (${escapeHtml(job.new_sponsor_formatted || 'Last 30 Days')})</strong>: <strong>${escapeHtml(matchedOrg)}</strong>`;
    } else {
      studioSponsorBanner.className = "status-strip-left";
      studioSponsorText.textContent = job.sponsorship_status === "offered"
        ? `Licensed employer · sponsorship offered`
        : `Licensed employer · sponsorship unconfirmed`;
    }
  } else {
    studioSponsorBanner.style.display = "none";
  }

  let hasAggregator = false;
  if (studioAggregatorNotice && studioAggregatorNoticeText) {
    if (isWhatJobs) {
      hasAggregator = true;
      studioAggregatorNotice.style.display = "inline-flex";
      studioAggregatorNotice.className = "status-strip-right";
      studioAggregatorNoticeText.innerHTML = `Discovered on <strong>WhatJobs</strong> (prompts registration) · Use <strong>Employer Careers ↗</strong> for direct apply`;
    } else if (isAggregator) {
      hasAggregator = true;
      studioAggregatorNotice.style.display = "inline-flex";
      studioAggregatorNotice.className = "status-strip-right";
      studioAggregatorNoticeText.innerHTML = `Aggregator portal · Use <strong>Employer Careers ↗</strong> for direct apply`;
    } else {
      studioAggregatorNotice.style.display = "none";
    }
  }

  const isScRole = isScClearanceJob(job);
  const studioScBanner = document.getElementById("studioScBanner");
  if (studioScBanner) {
    studioScBanner.style.display = isScRole ? "inline-flex" : "none";
  }

  if (statusStripDivider) {
    statusStripDivider.style.display = (hasSponsor && (hasAggregator || isScRole)) ? "block" : "none";
  }
  if (studioStatusStrip) {
    studioStatusStrip.style.display = (hasSponsor || hasAggregator || isScRole) ? "flex" : "none";
  }

  if (job.details_pending) {
    if (btnEditJobMetadata) btnEditJobMetadata.style.display = "none";
    studioActionsBar.style.display = "none";
    studioTabs.style.display = "none";
    studioContent.textContent = "Loading role details…";
    loadSelectedJobDetails(job);
    return;
  }

  // Actions Bar
  studioActionsBar.style.display = "flex";
  studioTabs.style.display = "flex";

  updateInstructionsButton(job);
  updateApplicationStatusControls(job);

  // Auto-hydrate incomplete descriptions without replacing a tailored CV's score.
  const profileId = activeProfile?.id;
  const isSnippet = !job.full_jd ||
    job.full_jd.length < 500 ||
    job.full_jd.endsWith("...") ||
    job.full_jd.endsWith("…") ||
    (job.portal === "reed" && job.full_jd.length < 800);

  if (isSnippet && job.url) {
    fetch("/api/jobs/hydrate-jd", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId: job.id, force: true })
    })
      .then(res => res.json())
      .then(data => {
        if (!data.success || !data.fullJd || selectedJob?.id !== job.id || activeProfile?.id !== profileId) return;
        selectedJob.full_jd = data.fullJd;
        if (data.analysis && !selectedJob.cv_file) {
          selectedJob.analysis = data.analysis;
          selectedJob.fit_score = data.analysis.overallScore;
          const scoreEl = document.getElementById("studioAtsScore");
          if (scoreEl) scoreEl.textContent = `${data.analysis.overallScore}%`;
        }
        if (currentTab === "tab-details") renderDetailsTab();
      })
      .catch(() => {});
  }

  renderStudioTabContent();
}

function updateApplicationStatusControls(job) {
  const appliedSvgCheck = document.getElementById("appliedSvgCheck");
  const markAppliedText = document.getElementById("markAppliedText");
  if (job.status === "applied") {
    if (appliedSvgCheck) appliedSvgCheck.style.display = "inline";
    if (markAppliedText) markAppliedText.textContent = "Applied (Click to Unmark)";
    btnMarkApplied.classList.add("btn-applied-active");
    btnMarkApplied.disabled = false;
    btnMarkApplied.title = "Marked as applied. Click to unmark and return to All Opportunities.";
  } else {
    if (appliedSvgCheck) appliedSvgCheck.style.display = "none";
    if (markAppliedText) markAppliedText.textContent = "Mark Applied";
    btnMarkApplied.classList.remove("btn-applied-active");
    btnMarkApplied.disabled = false;
    btnMarkApplied.title = "Mark this vacancy as applied";
  }

  // Update Ignore Button State
  const ignoreJobText = document.getElementById("ignoreJobText");
  const ignoreJobSvg = document.getElementById("ignoreJobSvg");
  const isJobIgnored = job.status === "ignored" || Boolean(job.ignored);
  if (btnIgnoreJob && ignoreJobText) {
    if (isJobIgnored) {
      ignoreJobText.textContent = "Unignore";
      btnIgnoreJob.classList.add("btn-ignored-active");
      btnIgnoreJob.title = "Restore this role back to active discovery feeds";
      if (ignoreJobSvg) ignoreJobSvg.innerHTML = `<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>`;
    } else {
      ignoreJobText.textContent = "Ignore";
      btnIgnoreJob.classList.remove("btn-ignored-active");
      btnIgnoreJob.title = "Hide expired or unwanted role from active feeds (moves to Ignored section)";
      if (ignoreJobSvg) ignoreJobSvg.innerHTML = `<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>`;
    }
  }
}

function hasTailoredCvScore(job) {
  return Boolean(job?.cv_file && Number.isFinite(job.baseline_score) && Number.isFinite(job.tailored_score));
}

function updateInstructionsButton(job) {
  const btnCustomInstructions = document.getElementById("btnCustomInstructions");
  const customInstructionsLabel = document.getElementById("customInstructionsLabel");
  if (btnCustomInstructions && customInstructionsLabel) {
    const hasInstructions = Boolean(job.user_instructions && job.user_instructions.trim());
    if (hasInstructions) {
      customInstructionsLabel.textContent = "AI Instructions (Active)";
      btnCustomInstructions.style.borderColor = "var(--apple-blue)";
      btnCustomInstructions.style.color = "var(--apple-blue)";
    } else {
      customInstructionsLabel.textContent = "AI Instructions";
      btnCustomInstructions.style.borderColor = "";
      btnCustomInstructions.style.color = "";
    }
  }
}

function formatSummaryClient(text) {
  if (!text) return "";
  return text
    .replace(/\\resumeItemListStart|\\resumeItemListEnd/g, "")
    .replace(/\\resumeItem\{([^}]*)\}/g, "$1 ")
    .replace(/(?:^|\n)\s*[•\-\*]\s*|(?<=[^•\-\*])\s*•\s*/g, " ")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanEducationItemClient(item) {
  let degree = (item.degree || "").trim();
  let institution = (item.institution || "").trim();
  let startDate = (item.startDate || "").trim();
  let endDate = (item.endDate || "").trim();
  let details = (item.details || "").trim();

  const dateRangeRegex = /\b(?:19|20)\d{2}\s*(?:--|–|—|-|to)\s*(?:(?:19|20)\d{2}|present)\b/i;
  const singleYearRegex = /\b(19\d{2}|20\d{2})\b/g;

  if (!startDate || !endDate) {
    const combined = `${institution} ${degree}`;
    const rangeMatch = combined.match(dateRangeRegex);
    if (rangeMatch) {
      const years = rangeMatch[0].match(/\b(?:19|20)\d{2}|present\b/gi);
      if (years && years.length >= 2) {
        if (!startDate) startDate = years[0];
        if (!endDate) endDate = years[1];
      }
    } else {
      const allYears = Array.from(combined.matchAll(singleYearRegex)).map(m => m[1]);
      if (allYears.length >= 2) {
        if (!startDate) startDate = allYears[0];
        if (!endDate) endDate = allYears[1];
      } else if (allYears.length === 1 && !endDate) {
        endDate = allYears[0];
      }
    }
  }

  institution = institution.replace(dateRangeRegex, "").replace(singleYearRegex, "").replace(/\s*-\s*$/, "").trim();
  degree = degree.replace(dateRangeRegex, "").replace(singleYearRegex, "").replace(/\s*-\s*$/, "").trim();

  const prefixRegex = /^(?:bachelor[’']?s?(?:\s+degree)?|master[’']?s?(?:\s+degree)?|doctor[’']?s?(?:\s+degree)?|ph\.?d(?:\s+degree)?|degree|institution|university)\s*:\s*/i;
  institution = institution.replace(prefixRegex, "").trim();
  degree = degree.replace(prefixRegex, "").trim();

  const degreeInstitSeparators = [
    /^(.*?(?:bachelor|master|b\.?tech|m\.?tech|b\.?sc|m\.?sc|b\.?eng|m\.?eng|ph\.?d|diploma|associate|bba|mba|llb|llm|degree)[^)]*(?:\([^)]*\))?)\s+(.*(?:university|college|institute|polytechnic|academy|school|hochschule|universit[aä]t|universidad).*)$/i,
    /^(.*?(?:university|college|institute|polytechnic|academy|school|hochschule|universit[aä]t|universidad)[^,]*),\s*(.*?(?:bachelor|master|b\.?tech|m\.?tech|b\.?sc|m\.?sc|b\.?eng|m\.?eng|ph\.?d|diploma|associate|bba|mba|llb|llm|degree).*)$/i
  ];

  for (const sep of degreeInstitSeparators) {
    const match = institution.match(sep);
    if (match) {
      if (sep === degreeInstitSeparators[0]) {
        if (!degree || degree === institution || degree.toLowerCase().includes(match[2].toLowerCase())) {
          degree = match[1].trim();
        }
        institution = match[2].trim();
      } else {
        if (!degree || degree === institution) {
          degree = match[2].trim();
        }
        institution = match[1].trim();
      }
      break;
    }
  }

  for (const sep of degreeInstitSeparators) {
    const match = degree.match(sep);
    if (match) {
      if (sep === degreeInstitSeparators[0]) {
        if (!institution || institution === "University" || institution === degree) {
          institution = match[2].trim();
        }
        degree = match[1].trim();
      }
      break;
    }
  }

  if (institution && institution !== "University" && degree.toLowerCase().includes(institution.toLowerCase())) {
    degree = degree.replace(new RegExp(institution.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "").trim();
  }
  if (degree && degree !== "Degree" && institution.toLowerCase().includes(degree.toLowerCase())) {
    institution = institution.replace(new RegExp(degree.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "").trim();
  }

  const locMatch = institution.match(/(?:,\s*|\s+)([A-Z][a-zA-Z\s]+,\s*[A-Z][a-zA-Z\s]+)$/);
  if (locMatch && !details) {
    details = locMatch[1].trim();
    institution = institution.replace(locMatch[0], "").trim();
  }

  institution = institution.replace(/\)([A-Za-z])/g, ") $1").replace(/[:,\-\s]+$/, "").trim();
  degree = degree.replace(/\)([A-Za-z])/g, ") $1").replace(/[:,\-\s]+$/, "").trim();

  const dates = [startDate, endDate].filter(Boolean).join(" – ");

  return {
    degree: degree || "Bachelor's Degree",
    institution: institution || "University",
    dates,
    details
  };
}

function renderStudioTabContent() {
  if (!selectedJob) return;

  if (tailoringForSelection()) {
    if (currentTab === "tab-cv") {
      if (!document.querySelector(".tailoring-loader-card")) {
        renderTailoringProgressCard();
      }
      return;
    }
  }

  if (currentTab === "tab-cv") {
    renderCVTab();
  } else if (currentTab === "tab-cover") {
    renderCoverTab();
  } else if (currentTab === "tab-details") {
    renderDetailsTab();
  } else if (currentTab === "tab-chat") {
    renderJobChatTab();
  } else if (currentTab === "tab-answers") {
    renderAnswersTab();
  }
}

let currentCVViewMode = "visual";
let currentCoverViewMode = "visual";
let currentDocLang = "native"; // "native" (original language) or "english"
let documentRenderRequest = 0;

function safePdfPart(value, fallback = "item") {
  const clean = String(value || fallback).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return clean || fallback;
}

function applicationDocument(type, job = selectedJob) {
  const nativePath = type === "cover" ? job?.cover_file : job?.cv_file;
  const englishPath = type === "cover" ? job?.cover_english_file : job?.cv_english_file;
  const isDual = Boolean(nativePath && englishPath && nativePath !== englishPath);
  const english = isDual && currentDocLang === "english";
  const languageNames = { de: "German", es: "Spanish", fr: "French", it: "Italian", nl: "Dutch" };
  return {
    path: (english ? englishPath : nativePath) || "",
    isDual,
    english,
    languageName: job?.resume_language_name || languageNames[job?.resume_language] || "Original",
  };
}

function currentPdfFilename(type) {
  const { path, english } = applicationDocument(type);
  const langSuffix = english ? "_EN" : "";
  const posting = path.match(/_([0-9a-f]{12})(?:_[a-z]{2})?\.tex$/)?.[1] || safePdfPart(selectedJob?.id, "posting").slice(-24);
  if (type === "cv") {
    return `cv_${safePdfPart(activeProfile?.id, "profile")}_${posting}_CV${langSuffix}.pdf`;
  }
  return `${safePdfPart(activeProfile?.name, "candidate")}_${safePdfPart(activeProfile?.id, "profile")}_${safePdfPart(selectedJob?.company, "company")}_${safePdfPart(selectedJob?.title, "role")}_${posting}_COVER${langSuffix}.pdf`;
}

function cleanLatexText(str) {
  if (!str) return "";
  let s = str;
  // 1. Sanitize HTML entities first for XSS safety
  s = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 2. Format tags and macros into clean inline elements
  s = s.replace(/\\href\{([^}]+)\}\{([^}]+)\}/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$2</a>');
  s = s.replace(/\\textbf\{([^}]*)\}/g, '<strong>$1</strong>');
  s = s.replace(/\\(?:textit|emph)\{([^}]*)\}/g, '<em>$1</em>');
  s = s.replace(/\\underline\{([^}]*)\}/g, '<u>$1</u>');
  s = s.replace(/\\&amp;/g, "&")
       .replace(/\\&/g, "&")
       .replace(/\\%/g, "%")
       .replace(/\\#/g, "#")
       .replace(/\\\$/g, "$")
       .replace(/\\_/g, "_");
  s = s.replace(/\\quad\s*(?:\$\s*\\cdot\s*\$|·|\$·\$)\s*\\quad/g, " &nbsp;·&nbsp; ");
  s = s.replace(/(?:\\quad\s*)?\$\\cdot\$(?:\s*\\quad)?/g, " &nbsp;·&nbsp; ");
  s = s.replace(/\\quad/g, " ");
  s = s.replace(/\$\|\$/g, " &nbsp;|&nbsp; ");
  s = s.replace(/--/g, "–");
  s = s.replace(/\\(?:color(?:\[[^\]]*\])?\{[^}]*\}|fontsize\{[^}]*\}\{[^}]*\}|selectfont|raggedright|raggedbottom)/g, "");
  s = s.replace(/\\(?:vspace|hspace)\*?\{[^}]*\}/g, "");
  s = s.replace(/\\(?:small|large|Large|Huge|huge|scshape|bfseries|itshape)\b/g, "");
  s = s.replace(/[{}]/g, "");
  return s.trim();
}

function convertLatexCoverInline(str) {
  return cleanLatexText(str);
}

function extractSectionContent(latex, sectionPattern) {
  if (!latex) return "";
  const match = latex.match(sectionPattern);
  if (!match) return "";
  const startIdx = match.index + match[0].length;
  const afterStart = latex.slice(startIdx);
  const nextSectionMatch = afterStart.match(/\\section\{|\\end\{document\}/i);
  const endIdx = nextSectionMatch ? nextSectionMatch.index : afterStart.length;
  return afterStart.slice(0, endIdx).trim();
}

function extractSubheadingArgs(text) {
  const args = [];
  let i = 0;
  while (i < text.length && args.length < 4) {
    if (text[i] === "{") {
      let depth = 1;
      let start = i + 1;
      let j = start;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      args.push(text.substring(start, j - 1));
      i = j;
    } else {
      i++;
    }
  }
  return args;
}

function extractResumeItems(blockText) {
  if (!blockText) return [];
  const items = [];
  if (/\\resumeItem\s*\{/i.test(blockText)) {
    const pieces = blockText.split(/\\resumeItem\s*\{/).slice(1);
    for (const piece of pieces) {
      let depth = 1;
      let endIdx = piece.length;
      for (let i = 0; i < piece.length; i++) {
        if (piece[i] === "{") depth++;
        else if (piece[i] === "}") {
          depth--;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      const rawItem = piece.substring(0, endIdx);
      const cleaned = cleanLatexText(rawItem);
      if (cleaned) items.push(cleaned);
    }
  }

  // Fallback for standard \item bullets if \resumeItem was not used
  if (items.length === 0 && /\\item\b/i.test(blockText)) {
    const pieces = blockText.split(/\\item\b\s*/i).slice(1);
    for (const piece of pieces) {
      const line = piece.split(/\\resumeItem|\\resumeSubheading|\\end\{itemize\}|\\end\{document\}/)[0];
      const cleaned = cleanLatexText(line);
      if (cleaned) items.push(cleaned);
    }
  }

  return items;
}

function parseLatexCV(latex) {
  const result = {
    summary: "",
    summaryItems: [],
    certifications: [],
    certificationsTitle: "",
    experience: [],
    skillsHtml: "",
    skillsCategories: [],
    projects: [],
    education: [],
    educationTitle: "",
    language: "en",
    hasParsedSummarySection: false,
    hasParsedExperienceSection: false,
    hasParsedSkillsSection: false,
    hasParsedProjectsSection: false,
    hasParsedEducationSection: false
  };
  if (!latex) return result;

  try {
    // Detect document language from babel, section headers, or keywords
    if (/\\usepackage\[(?:ngerman|german)\]\{babel\}/i.test(latex) || /\\section\{Profil\}/i.test(latex) || /\\section\{Berufserfahrung\}/i.test(latex)) {
      result.language = "de";
    } else if (/\\usepackage\[spanish\]\{babel\}/i.test(latex) || /\\section\{Perfil/i.test(latex)) {
      result.language = "es";
    } else if (/\\usepackage\[french\]\{babel\}/i.test(latex) || /\\section\{Expérience/i.test(latex)) {
      result.language = "fr";
    } else if (/\\usepackage\[italian\]\{babel\}/i.test(latex) || /\\section\{Profilo/i.test(latex)) {
      result.language = "it";
    } else if (/\\usepackage\[dutch\]\{babel\}/i.test(latex) || /\\section\{Profiel/i.test(latex)) {
      result.language = "nl";
    }

    // Header extraction (Candidate name, role, contact)
    const nameMatch = latex.match(/\\textbf\{\\Huge\s*(?:\\scshape\s*)?([^}]+)\}/i) ||
                      latex.match(/\\Huge\s*\{?\\scshape\s*([^\\}\n]+)\}?/i) ||
                      latex.match(/\\textbf\{\\huge\s*([^}]+)\}/i) ||
                      latex.match(/\\textbf\{\\Large\s*([^}]+)\}/i);
    if (nameMatch) {
      result.name = cleanLatexText(nameMatch[1]);
    }

    const roleMatch = latex.match(/\\textbf\{\\large\s*([^}]+)\}/i) ||
                      latex.match(/\\large\s*\{?([^\\}\n]+)\}?\s*\\\\\s*\\small/i);
    if (roleMatch) {
      result.role = cleanLatexText(roleMatch[1]);
    }

    const centerMatch = latex.match(/\\begin\{center\}([\s\S]*?)\\end\{center\}/i);
    if (centerMatch) {
      const smallMatch = centerMatch[1].match(/\\small\s*([\s\S]*?)$/i);
      if (smallMatch) {
        result.contactHtml = cleanLatexText(smallMatch[1]);
      }
    }

    // 1. Summary
    const summaryPattern = /\\section\{(?:(?:Professional\s+|Executive\s+)?Summary|Profil|Profil\s+Professionnel|Profilo\s+Professionale|Perfil(?:\s+Profesional)?|Profiel|Sommario|About(?:\s+Me)?|Profile)\}/i;
    if (summaryPattern.test(latex)) {
      result.hasParsedSummarySection = true;
      const rawSummaryContent = extractSectionContent(latex, summaryPattern);
      if (rawSummaryContent) {
        if (/\\resumeItem\s*\{|\\begin\{itemize\}/i.test(rawSummaryContent)) {
          result.summaryItems = extractResumeItems(rawSummaryContent);
        } else {
          let s = rawSummaryContent
            .replace(/\\resumeItemListStart|\\resumeItemListEnd/g, "")
            .replace(/\\small\s*\{/g, "")
            .replace(/(?:^|\n)\s*[•\-\*]\s*/g, " ")
            .replace(/\s+/g, " ");
          result.summary = cleanLatexText(s);
        }
      }
    }

    // 2. Experience
    const expPattern = /\\section\{(?:(?:Professional\s+|Work\s+|Relevant\s+)?Experience|Berufserfahrung|Experiencia\s+Laboral|Expérience\s+Professionnelle|Esperienza\s+Lavorativa|Werkervaring|Work\s+History|Employment(?:\s+History)?)\}/i;
    if (expPattern.test(latex)) {
      result.hasParsedExperienceSection = true;
      const expContent = extractSectionContent(latex, expPattern);
      if (expContent) {
        const blocks = expContent.split(/\\resumeSubheading/).slice(1);
        for (const block of blocks) {
          const [rawCo, rawLoc, rawTitle, rawDates] = extractSubheadingArgs(block);
          const company = cleanLatexText(rawCo);
          const location = cleanLatexText(rawLoc);
          const title = cleanLatexText(rawTitle);
          const dates = cleanLatexText(rawDates);
          const items = extractResumeItems(block);
          if (company || title) {
            result.experience.push({ company, location, title, dates, items });
          }
        }
      }
    }

    // 3. Technical Projects
    const projPattern = /\\section\{(?:(?:Technical\s+)?Projects|Projekte|Proyectos|Projets|Progetti|Projecten)\}/i;
    if (projPattern.test(latex)) {
      result.hasParsedProjectsSection = true;
      const projContent = extractSectionContent(latex, projPattern);
      if (projContent) {
        const blocks = projContent.split(/\\resumeProjectHeading/).slice(1);
        for (const block of blocks) {
          const [rawHeading, rawCat] = extractSubheadingArgs(block);
          let name = "";
          let tools = "";
          const m = (rawHeading || "").match(/\\textbf\{([^}]*)\}\s*\$?\|\$?\s*\\emph\{([^}]*)\}/i);
          if (m) {
            name = cleanLatexText(m[1]);
            tools = cleanLatexText(m[2]);
          } else {
            name = cleanLatexText(rawHeading);
          }
          const category = cleanLatexText(rawCat);
          const items = extractResumeItems(block);
          if (name) {
            result.projects.push({ name, tools, category, items });
          }
        }
      }
    }

    // 4. Skills
    const skillsPattern = /\\section\{(?:Technical\s+Skills|Skills|Core\s+Competencies|Kenntnisse(?:\s+und\s+Fähigkeiten)?|Habilidades\s+Técnicas|Compétences\s+Techniques|Competenze\s+Tecniche|Technische\s+Vaardigheden)\}/i;
    if (skillsPattern.test(latex)) {
      result.hasParsedSkillsSection = true;
      const skillsContent = extractSectionContent(latex, skillsPattern);
      if (skillsContent) {
        const lines = skillsContent.split(/\\\\|\n/).map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
          if (/^\\begin\{itemize\}|^\\end\{itemize\}|^\\small|^\[/i.test(line)) continue;
          const cleanLine = line.replace(/^\\item\s*/, "").replace(/^\{\\item\s*/, "");
          if (!cleanLine || cleanLine === "}" || cleanLine === "}}") continue;
          const m = cleanLine.match(/^(?:\\textbf\{([^}]+)\}|([^:{]+))\s*(?:\{:\s*|:\s*|\s*)\s*([\s\S]*)/);
          if (m) {
            const cat = cleanLatexText(m[1] || m[2] || "");
            const itemsStr = cleanLatexText((m[3] || "").replace(/^\{:\s*/, "").replace(/^\s*:\s*/, "").replace(/\}\s*$/, ""));
            if (cat || itemsStr) {
              result.skillsCategories.push({ category: cat, items: itemsStr });
            }
          } else {
            const textOnly = cleanLatexText(cleanLine);
            if (textOnly) {
              result.skillsCategories.push({ category: "", items: textOnly });
            }
          }
        }
        result.skillsHtml = result.skillsCategories.map(c => c.category ? `${c.category}: ${c.items}` : c.items).join("\n");
      }
    }

    const certPattern = /\\section\{(?:Certifications|Zertifizierungen|Certificaciones|Certificazioni|Certificeringen)\}/i;
    const certHeading = latex.match(certPattern);
    if (certHeading) {
      result.certificationsTitle = cleanLatexText(certHeading[0].replace(/\\section\{|\}/g, ""));
      result.certifications = extractResumeItems(extractSectionContent(latex, certPattern));
    }

    // 5. Education
    const eduPattern = /\\section\{(?:(?:Education(?:\s*(?:&|and)\s*Certifications?)?)|Ausbildung|Formación|Formation|Formazione|Opleiding)\}/i;
    const eduTitleMatch = latex.match(eduPattern);
    if (eduTitleMatch) {
      result.educationTitle = cleanLatexText(eduTitleMatch[0].replace(/\\section\{|\}/g, ""));
    }
    if (eduPattern.test(latex)) {
      result.hasParsedEducationSection = true;
      const eduContent = extractSectionContent(latex, eduPattern);
      if (eduContent) {
        const blocks = eduContent.split(/\\resumeSubheading/).slice(1);
        for (const block of blocks) {
          const [rawInst, rawLoc, rawDeg, rawDates] = extractSubheadingArgs(block);
          const institution = cleanLatexText(rawInst);
          const location = cleanLatexText(rawLoc);
          const degree = cleanLatexText(rawDeg);
          const dates = cleanLatexText(rawDates);
          if (institution || degree) {
            result.education.push({ institution, location, degree, dates });
          }
        }
      }
    }
  } catch (err) {
    console.error("LaTeX parse error:", err);
  }
  return result;
}

function renderVisualCVHtml(texCode) {
  if (!texCode) return "";
  const parsed = parseLatexCV(texCode);
  const isGermanDoc = parsed.language === "de";
  const nameToRender = parsed.name || activeProfile?.name || "Candidate";
  const latexRoleMatch = texCode.match(/\\textbf\{\\large\s*([^}]+)\}/i) || texCode.match(/\\large\s*\{?([^\\}\n]+)\}?\s*\\\\\s*\\small/i);
  const rawHeadline = parsed.role || (latexRoleMatch ? cleanLatexText(latexRoleMatch[1]) : (selectedJob?.title || activeProfile?.headline));
  const headlineRole = rawHeadline || selectedJob?.title || activeProfile?.headline || "";

  let contactHtml = parsed.contactHtml;
  if (!contactHtml) {
    const contactParts = [];
    if (activeProfile?.location) contactParts.push(escapeHtml(activeProfile.location));
    if (activeProfile?.phone) contactParts.push(escapeHtml(activeProfile.phone));
    if (activeProfile?.email) contactParts.push(escapeHtml(activeProfile.email));
    if (activeProfile?.linkedin) contactParts.push(`<a href="${escapeHtml(activeProfile.linkedin)}" target="_blank" rel="noopener noreferrer">LinkedIn</a>`);
    if (activeProfile?.github) contactParts.push(`<a href="${escapeHtml(activeProfile.github)}" target="_blank" rel="noopener noreferrer">GitHub</a>`);
    contactHtml = contactParts.join(" &nbsp;|&nbsp; ");
  }

  const expToRender = (parsed.experience && parsed.experience.length > 0)
    ? parsed.experience
    : (parsed.hasParsedExperienceSection ? [] : (activeProfile?.experience || []).map(exp => ({
        company: exp.company,
        title: exp.role,
        location: exp.location,
        dates: `${exp.startDate} – ${exp.endDate}`,
        items: (exp.bullets || []).map(cleanLatexText)
      })));

  const projectsToRender = (parsed.projects && parsed.projects.length > 0)
    ? parsed.projects
    : (parsed.hasParsedProjectsSection ? [] : ((activeProfile?.projects || []).map(p => ({
        name: p.name,
        tools: p.tools,
        category: p.category,
        items: (p.bullets || []).map(cleanLatexText)
      }))));

  let summaryToRender = parsed.summary;
  if (!summaryToRender && !parsed.hasParsedSummarySection && !texCode.includes("\\newcommand{\\resumeItem}")) {
    if (activeProfile?.summary) {
      summaryToRender = cleanLatexText(activeProfile.summary);
    } else if (isGermanDoc) {
      summaryToRender = activeProfile?.headline
        ? `${escapeHtml(activeProfile.headline)} mit fundierter Praxiserfahrung und Fokus auf verlässliche Ergebnisse.`
        : "Erfahrene Fachkraft mit strukturierter Arbeitsweise und Fokus auf verlässliche Ergebnisse.";
    } else {
      summaryToRender = activeProfile?.headline
        ? `${escapeHtml(activeProfile.headline)} experienced in delivering dependable outcomes and collaborating effectively with multidisciplinary teams.`
        : "";
    }
  }

  let skillsTextToRender = parsed.skillsHtml;
  if (!skillsTextToRender && (!parsed.skillsCategories || parsed.skillsCategories.length === 0) && !parsed.hasParsedSkillsSection && activeProfile?.skills) {
    const s = activeProfile.skills;
    const parts = [];
    for (const [cat, items] of Object.entries(s)) {
      if (Array.isArray(items) && items.length) {
        const catLabel = cat.replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
        parts.push(`${catLabel}: ${items.join(", ")}`);
      }
    }
    skillsTextToRender = parts.join("\n");
  }

  const eduToRender = (parsed.education && parsed.education.length > 0)
    ? parsed.education
    : (parsed.hasParsedEducationSection ? [] : (activeProfile?.education || []).map(rawEdu => {
        const cleanEdu = cleanEducationItemClient(rawEdu);
        return {
          institution: cleanEdu.institution || "University",
          location: cleanEdu.details || "",
          degree: cleanEdu.degree || "Degree",
          dates: cleanEdu.dates || ""
        };
      }));

  return `
    <div class="doc-preview-container ats-resume-sheet">
      <div class="ats-header">
        <h1 class="ats-name">${escapeHtml(nameToRender)}</h1>
        ${headlineRole ? `<div class="ats-role">${escapeHtml(headlineRole)}</div>` : ''}
        <div class="ats-contact">
          ${contactHtml}
        </div>
      </div>

      ${summaryToRender || parsed.summaryItems.length ? `
      <div class="ats-section">
        <div class="ats-section-title">${isGermanDoc ? 'Profil' : 'Summary'}</div>
        ${parsed.summaryItems.length
          ? `<ul class="ats-bullet-list">${parsed.summaryItems.map(item => `<li>${item}</li>`).join("")}</ul>`
          : `<div class="ats-summary">${formatSummaryClient(summaryToRender)}</div>`}
      </div>` : ''}

      ${expToRender.length > 0 ? `
      <div class="ats-section">
        <div class="ats-section-title">${isGermanDoc ? 'Berufserfahrung' : 'Work Experience'}</div>
        ${expToRender.map(exp => `
          <div class="ats-entry">
            <div class="ats-subheading-row1">
              <span class="ats-company">${escapeHtml(exp.company)}</span>
              <span class="ats-location">${escapeHtml(exp.location)}</span>
            </div>
            <div class="ats-subheading-row2">
              <span class="ats-title">${escapeHtml(exp.title)}</span>
              <span class="ats-dates">${escapeHtml(exp.dates)}</span>
            </div>
            <ul class="ats-bullet-list">
              ${exp.items.map(bullet => `<li>${bullet}</li>`).join("")}
            </ul>
          </div>
        `).join("")}
      </div>` : ''}

      ${projectsToRender.length > 0 ? `
      <div class="ats-section">
        <div class="ats-section-title">${isGermanDoc ? 'Projekte' : 'Technical Projects'}</div>
        ${projectsToRender.map(proj => `
          <div class="ats-entry">
            <div class="ats-subheading-row1">
              <span class="ats-company">${escapeHtml(proj.name)} ${proj.tools ? `<span style="font-weight: 400; font-style: italic;">| ${escapeHtml(proj.tools)}</span>` : ''}</span>
              <span class="ats-location">${escapeHtml(proj.category || "")}</span>
            </div>
            <ul class="ats-bullet-list">
              ${proj.items.map(b => `<li>${b}</li>`).join("")}
            </ul>
          </div>
        `).join("")}
      </div>` : ''}

      ${(parsed.skillsCategories && parsed.skillsCategories.length > 0) ? `
      <div class="ats-section">
        <div class="ats-section-title">${isGermanDoc ? 'Kenntnisse und Fähigkeiten' : 'Technical Skills'}</div>
        <div class="ats-skills-block">
          ${parsed.skillsCategories.map(c => `
            <div class="ats-skills-line">
              ${c.category ? `<span class="ats-skill-cat">${escapeHtml(c.category)}:</span>` : ''}
              <span class="ats-skill-items"> ${escapeHtml(c.items)}</span>
            </div>
          `).join("")}
        </div>
      </div>` : (skillsTextToRender ? `
      <div class="ats-section">
        <div class="ats-section-title">${isGermanDoc ? 'Kenntnisse und Fähigkeiten' : 'Technical Skills'}</div>
        <div class="ats-skills-block">
          <div class="ats-skills-line" style="white-space: pre-line;">${escapeHtml(skillsTextToRender)}</div>
        </div>
      </div>` : '')}

      ${parsed.certifications.length > 0 ? `
      <div class="ats-section">
        <div class="ats-section-title">${parsed.certificationsTitle}</div>
        <ul class="ats-bullet-list">${parsed.certifications.map(item => `<li>${item}</li>`).join("")}</ul>
      </div>` : ''}

      ${eduToRender.length > 0 ? `
      <div class="ats-section">
        <div class="ats-section-title">${parsed.educationTitle || (isGermanDoc ? 'Ausbildung' : 'Education')}</div>
        ${eduToRender.map(edu => `
          <div class="ats-entry">
            <div class="ats-subheading-row1">
              <span class="ats-company">${escapeHtml(edu.institution || "University")}</span>
              <span class="ats-location">${escapeHtml(edu.location || "")}</span>
            </div>
            <div class="ats-subheading-row2">
              <span class="ats-title">${escapeHtml(edu.degree || "Degree")}</span>
              <span class="ats-dates">${escapeHtml(edu.dates || "")}</span>
            </div>
          </div>
        `).join("")}
      </div>` : ''}

    </div>
  `;
}

function parseLatexCoverLetter(texCode) {
  const result = {
    name: "",
    headline: "",
    contactHtml: "",
    isCentered: false,
    hasDivider: false,
    date: "",
    recipientLines: [],
    subject: "",
    salutation: "",
    paragraphsHtml: "",
    closing: "Sincerely,",
    signer: "",
    signerTitle: ""
  };

  if (!texCode) return result;

  if (/\\begin\{center\}/i.test(texCode)) result.isCentered = true;
  if (/\\hrule/i.test(texCode)) result.hasDivider = true;

  // 1. Candidate Name
  const nameMatch = texCode.match(/\\textbf\{\\Huge\s*(?:\\scshape\s*)?([^}]+)\}/) ||
                    texCode.match(/\\namesection\{[^{}]*\}\{\\Huge\{?([^}]+)\}?\}/) ||
                    texCode.match(/\\textbf\{\\Large\s*(?:\\scshape\s*)?([^}]+)\}/) ||
                    texCode.match(/\\Large\s*\{?\\textbf\{([^}]+)\}\}/) ||
                    texCode.match(/\\textbf\{([^}\n]+)\}\s*\\\\\s*(?:\[[^\]]*\])?\s*\{?\\large/);
  if (nameMatch) {
    result.name = cleanLatexText(nameMatch[1]);
  } else {
    result.name = activeProfile?.name || "Candidate";
  }

  // 2. Headline
  const headlineMatch = texCode.match(/\{\\large\s*(?:\\color\[[^\]]*\]\{[^}]*\})?\s*\\textbf\{([^}]+)\}\}/) ||
                        texCode.match(/\{\\large\s*(?:\\color\[[^\]]*\]\{[^}]*\})?\s*([^\n\\{}]+)\}/) ||
                        texCode.match(/(?<!\\textbf\{)\\textbf\{\\large\s+(?!Application for)([^}]+)\}/);
  if (headlineMatch) {
    const rawHeadline = cleanLatexText(headlineMatch[1]);
    if (rawHeadline && rawHeadline.toLowerCase() !== result.name.toLowerCase() && !rawHeadline.toLowerCase().startsWith("application for")) {
      result.headline = rawHeadline;
    } else {
      result.headline = "";
    }
  } else {
    result.headline = "";
  }

  // 3. Contact Info (before \hrule)
  const beforeHrule = texCode.split(/\\hrule/)[0] || texCode;
  const smallMatches = [...beforeHrule.matchAll(/\{\\small\s*(?:\\color\[[^\]]*\]\{[^}]*\})?\s*([\s\S]*?)\}/g)];
  for (const sm of smallMatches) {
    const raw = sm[1].trim();
    const cleaned = cleanLatexText(raw);
    if (/\b\d{1,2}\s+[A-Za-z]+\s+\d{4}\b/.test(cleaned) || /\\today\b/.test(raw)) continue;
    if (cleaned.length > 0) {
      result.contactHtml = cleaned;
      break;
    }
  }

  if (!result.contactHtml) {
    const centerBlock = texCode.match(/\\begin\{center\}([\s\S]*?)\\end\{center\}/);
    if (centerBlock) {
      const smallContact = centerBlock[1].match(/\\small\s*([\s\S]*?)$/);
      if (smallContact) {
        const cleaned = cleanLatexText(smallContact[1]);
        if (!/\b\d{1,2}\s+[A-Za-z]+\s+\d{4}\b/.test(cleaned) && !/\\today\b/.test(smallContact[1])) {
          result.contactHtml = cleaned;
        }
      }
    }
  }

  // 4. Date
  const dateMatch = texCode.match(/\{\\small\s*(?:\\color\[[^\]]*\]\{[^}]*\})?\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})\}/i) ||
                    texCode.match(/(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i) ||
                    texCode.match(/\\currentdate\{([^}]+)\}/i);
  if (dateMatch) {
    result.date = dateMatch[1].trim();
    if (result.date === "\\today") {
      result.date = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    }
  } else {
    result.date = "";
  }

  // 5. Recipient
  let recipientLines = [];
  const afterHeader = texCode.split(/\\hrule/)[1] || texCode;
  let contentAfterDate = afterHeader;
  const datePosMatch = afterHeader.match(/(?:\d{1,2}\s+[A-Za-z]+\s+\d{4}|\\today|\\currentdate\{[^}]*\})/i);
  if (datePosMatch && datePosMatch.index !== undefined) {
    contentAfterDate = afterHeader.slice(datePosMatch.index + datePosMatch[0].length);
  }
  const stopMatch = contentAfterDate.match(/(?:\\textbf\{\\large\s+Application|\\textbf\{Application|Application for|Dear\s+|To\s+the\s+|Sehr geehrte|Estimad|Ch[eè]re|Geachte)/i);
  const recipientBlockRaw = stopMatch ? contentAfterDate.slice(0, stopMatch.index) : "";
  const cleanRecipientText = recipientBlockRaw
    .replace(/%.*$/gm, "")
    .replace(/\\(?:vspace|hspace|setlength)\*?\{[^}]*\}/g, "")
    .replace(/\\par\b/g, "\n")
    .trim();

  if (cleanRecipientText) {
    const lines = cleanRecipientText
      .split(/\n|\\\\/)
      .map(cleanLatexText)
      .filter(l => Boolean(l) && !/^\[\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em)\s*\]$/.test(l));
    if (lines.length > 0) {
      recipientLines = lines;
    }
  }
  result.recipientLines = recipientLines;

  // 6. Subject
  const subjectMatch = texCode.match(/\\textbf\{\\large\s+((?:Application|Bewerbung|Candidature|Postulaci[oó]n|Sollicitatie)[^}]+)\}/i) ||
                       texCode.match(/\\textbf\{((?:Application|Bewerbung|Candidature|Postulaci[oó]n|Sollicitatie)[^}]+)\}/i) ||
                       texCode.match(/\\subject\{([^}]+)\}/i) ||
                       texCode.match(/(?:Application for|Bewerbung als|Candidature pour|Postulaci[oó]n a|Sollicitatie voor)\s+([^\n\\]+)/i);
  if (subjectMatch) {
    const rawSubj = cleanLatexText(subjectMatch[1]);
    if (rawSubj && !/^(?:Hiring Team|Dear|Sincerely)/i.test(rawSubj) && rawSubj.toLowerCase() !== result.name.toLowerCase()) {
      result.subject = rawSubj.startsWith("Application for") || /^(?:Bewerbung|Candidature|Postulaci|Sollicitatie)/i.test(rawSubj) ? rawSubj : "Application for " + rawSubj;
    } else {
      result.subject = "";
    }
  } else {
    result.subject = "";
  }

  // 7. Salutation
  const salPattern = /(?:\\textbf\{)?(Dear\s+[^,\n]+|To\s+the\s+[^,\n]+|Sehr geehrte[^,\n]+|Estimad[^,\n]+|Ch[eè]re[^,\n]+|Geachte[^,\n]+)\}?,?/i;
  const salMatch = texCode.match(salPattern) || texCode.match(/\\lettercontent\{(Dear\s+[^}]+|Sehr geehrte[^}]+|Estimad[^}]+)\}/i);
  if (salMatch) {
    let sal = salMatch[1].trim();
    if (!sal.endsWith(",")) sal += ",";
    result.salutation = cleanLatexText(sal);
  } else {
    result.salutation = "";
  }

  // 8. Body & Paragraphs
  const closePattern = /(?:Sincerely|Yours sincerely|Kind regards|Best regards|Mit freundlichen Grüßen|Atentamente|Cordialement|Met vriendelijke groet|\\closing\{)/i;
  let rawBody = "";

  if (/\\lettercontent\{/i.test(texCode)) {
    const contentMatches = [...texCode.matchAll(/\\lettercontent\{([\s\S]*?)\}/gi)];
    const pList = [];
    for (const cm of contentMatches) {
      const text = cm[1].trim();
      if (/^(?:Dear|Sehr geehrte|Estimad|To the)/i.test(text)) continue;
      pList.push(text);
    }
    const itemizeMatch = texCode.match(/\\begin\{itemize\}([\s\S]*?)\\end\{itemize\}/i);
    if (itemizeMatch && pList.length >= 2) {
      const bulletMatches = [...itemizeMatch[1].matchAll(/\\item\s*([\s\S]*?)(?=\\item|\s*$)/gi)];
      const bullets = bulletMatches.map(bm => cleanLatexText(bm[1])).filter(Boolean);
      if (bullets.length) {
        const ulHtml = "<ul>" + bullets.map(b => "<li>" + b + "</li>").join("") + "</ul>";
        pList.splice(2, 0, ulHtml);
      }
    }
    rawBody = pList.join("\n\n");
  } else {
    const salIdx = texCode.search(salPattern);
    if (salIdx !== -1) {
      const matchedSalStr = (texCode.match(salPattern) || [""])[0];
      const afterSal = texCode.slice(salIdx + matchedSalStr.length);
      const closeIdx = afterSal.search(closePattern);
      rawBody = closeIdx !== -1 ? afterSal.slice(0, closeIdx).trim() : afterSal.replace(/\\end\{document\}[\s\S]*$/, "").trim();
    } else {
      const docMatch = texCode.match(/\\begin\{document\}([\s\S]*?)(?:\\end\{document\}|$)/i);
      rawBody = docMatch ? docMatch[1] : texCode;
      const subjMatch = rawBody.match(/\\textbf\{\\large\s+Application[^\}]+\}/i);
      if (subjMatch) {
        rawBody = rawBody.slice(subjMatch.index + subjMatch[0].length);
      }
      const closeIdx = rawBody.search(closePattern);
      if (closeIdx !== -1) rawBody = rawBody.slice(0, closeIdx).trim();
    }
  }

  if (rawBody) {
    const rawBlocks = rawBody
      .replace(/%.*$/gm, "")
      .replace(/\\par\b/gi, "\n\n")
      .split(/\n\s*\n/)
      .map(b => b.trim())
      .filter(b => {
        if (!b) return false;
        if (/^\\begin\{document\}|^\\end\{document\}/i.test(b)) return false;
        if (/^\\(?:vspace|hspace|setlength|rule|fontsize|pagestyle|thispagestyle)/i.test(b)) return false;
        if (/^\[\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em|ex|px)\s*\]$/i.test(b)) return false;
        return true;
      });

    const renderedBlocks = [];
    for (const block of rawBlocks) {
      if (block.startsWith("<ul") && block.endsWith("</ul>")) {
        renderedBlocks.push(block);
        continue;
      }
      if (/\\begin\{itemize\}/i.test(block)) {
        const items = [...block.matchAll(/\\item\s*([\s\S]*?)(?=\\item|\\end\{itemize\}|\s*$)/gi)]
          .map(im => cleanLatexText(im[1]))
          .filter(Boolean);
        if (items.length) {
          renderedBlocks.push("<ul>" + items.map(it => "<li>" + it + "</li>").join("") + "</ul>");
        }
        continue;
      }
      const inlineClean = cleanLatexText(block)
        .replace(/\\\\(?:\s*\[[^\]]*\])?/g, "<br>")
        .replace(/\n/g, " ")
        .trim();
      if (inlineClean) {
        renderedBlocks.push("<p>" + inlineClean + "</p>");
      }
    }
    result.paragraphsHtml = renderedBlocks.join("\n");
  }

  // 9. Closing
  const closingMatch = texCode.match(/(Sincerely|Yours sincerely|Kind regards|Best regards|Mit freundlichen Grüßen|Atentamente|Cordialement|Met vriendelijke groet)(?:,)?/i) ||
                       texCode.match(/\\closing\{([^}]+)\}/i);
  if (closingMatch) {
    let cl = closingMatch[1].trim();
    if (!cl.endsWith(",")) cl += ",";
    result.closing = cl;
  }

  // 10. Signer
  const closeIdx = texCode.search(closePattern);
  if (closeIdx !== -1) {
    const afterClose = texCode.slice(closeIdx);
    const sm = afterClose.match(/\\textbf\{([^}]+)\}/i) || afterClose.match(/\\signature\{([^}]+)\}/i);
    if (sm) {
      result.signer = cleanLatexText(sm[1]);
    }
  }
  if (!result.signer) {
    result.signer = result.name || activeProfile?.name || "Candidate";
  }

  // 11. Signer Title
  const signerTitleMatch = texCode.match(/\\textbf\{[^}]+\}\s*\\\\\s*(?:\[[^\]]*\])?\s*([^\n\\{}]+)(?=\s*\\end\{document\}|\s*$)/i);
  if (signerTitleMatch) {
    const rawTitle = signerTitleMatch[1].trim();
    if (rawTitle && !/\\end\{document\}/i.test(rawTitle)) {
      result.signerTitle = cleanLatexText(rawTitle);
    }
  }

  return result;
}

function renderVisualCoverHtml(texCode) {
  if (!texCode) return "";
  const parsedCover = parseLatexCoverLetter(texCode);

  return `
    <div class="doc-preview-container ats-cover-sheet">
      <div class="ats-cover-header ${parsedCover.isCentered ? "centered" : ""}">
        <div class="ats-cover-name">${parsedCover.name}</div>
        ${parsedCover.headline ? `<div class="ats-cover-headline">${parsedCover.headline}</div>` : ""}
        ${parsedCover.contactHtml ? `<div class="ats-cover-contact">${parsedCover.contactHtml}</div>` : ""}
        ${parsedCover.hasDivider ? `<div class="ats-cover-divider"></div>` : ""}
      </div>

      ${parsedCover.date ? `<div class="ats-cover-date">${parsedCover.date}</div>` : ""}

      ${parsedCover.recipientLines && parsedCover.recipientLines.length ? `
        <div class="ats-cover-recipient">
          ${parsedCover.recipientLines.join("<br>")}
        </div>
      ` : ""}

      ${parsedCover.subject ? `
        <div class="ats-cover-subject">
          ${parsedCover.subject}
        </div>
      ` : ""}

      ${parsedCover.salutation ? `
        <div class="ats-cover-salutation">
          ${parsedCover.salutation}
        </div>
      ` : ""}

      <div class="ats-cover-body">
        ${parsedCover.paragraphsHtml || `<p>The generated cover letter could not be previewed. Switch to Raw LaTeX to review the source.</p>`}
      </div>

      <div class="ats-cover-signoff">
        ${parsedCover.closing}
        <div class="ats-cover-signature-gap"></div>
        <div class="ats-cover-signer">${parsedCover.signer}</div>
        ${parsedCover.signerTitle ? `<div class="ats-cover-signer-title">${parsedCover.signerTitle}</div>` : ""}
      </div>
    </div>
  `;
}

function extractCoverParagraphs(texCode) {
  const parsed = parseLatexCoverLetter(texCode);
  if (!parsed.paragraphsHtml) return [];
  const tempDiv = document.createElement("div");
  tempDiv.innerHTML = parsed.paragraphsHtml;
  return [...tempDiv.querySelectorAll("p, li")].map(el => el.textContent.trim()).filter(Boolean);
}

function setupLatexEditor(containerId, type, docPath, initialCode, onSaved) {
  let lastSavedCode = initialCode;
  const container = document.getElementById(containerId);
  if (!container) return;

  const docLabel = type === "cover" ? "Cover Letter" : "Curated CV";

  container.innerHTML = `
    <div class="latex-editor-container">
      <div class="latex-editor-toolbar">
        <div class="latex-editor-info">
          <span class="latex-editor-badge">${docLabel} LaTeX</span>
          <span class="latex-editor-filename">${escapeHtml(docPath)}</span>
          <span class="latex-editor-status" id="latexStatus_${type}">Ready to edit</span>
        </div>
        <div class="latex-editor-actions">
          <button type="button" class="btn btn-secondary btn-action" id="btnRevertLatex_${type}" style="font-size: 11.5px; padding: 4px 10px;" title="Discard unsaved edits and restore saved version">Revert</button>
          <button type="button" class="btn btn-primary btn-action" id="btnSaveLatex_${type}" style="font-size: 11.5px; padding: 4px 12px;" title="Save changes to disk and update visual preview (Cmd+S / Ctrl+S)">💾 Save & Apply</button>
        </div>
      </div>
      <textarea id="latexTextarea_${type}" class="latex-code-textarea" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off">${escapeHtml(initialCode)}</textarea>
      <div class="latex-editor-footer">
        <span>Shortcuts: <b>Cmd+S</b> / <b>Ctrl+S</b> to save &bull; <b>Tab</b> inserts 2 spaces</span>
        <span id="latexCharCount_${type}">${initialCode.length.toLocaleString()} characters</span>
      </div>

      <div class="latex-live-preview-wrapper" id="latexLivePreviewSection_${type}">
        <div class="latex-live-preview-header">
          <div class="latex-live-preview-title">
            <span class="latex-live-preview-dot"></span>
            <span>Dynamic Live Preview (updates as you type)</span>
          </div>
          <div style="font-size: 11px; color: var(--text-tertiary);">
            Instant visual rendering &bull; Save & Apply (Cmd+S) persists to disk
          </div>
        </div>
        <div id="latexLivePreview_${type}" class="latex-live-preview-canvas"></div>
      </div>
    </div>
  `;

  const textarea = document.getElementById(`latexTextarea_${type}`);
  const statusEl = document.getElementById(`latexStatus_${type}`);
  const charCountEl = document.getElementById(`latexCharCount_${type}`);
  const btnSave = document.getElementById(`btnSaveLatex_${type}`);
  const btnRevert = document.getElementById(`btnRevertLatex_${type}`);
  const livePreviewCanvas = document.getElementById(`latexLivePreview_${type}`);

  let livePreviewDebounce = null;
  function updateLivePreview() {
    if (!livePreviewCanvas || !textarea) return;
    const currentCode = textarea.value;
    try {
      if (type === "cv") {
        livePreviewCanvas.innerHTML = renderVisualCVHtml(currentCode);
      } else {
        livePreviewCanvas.innerHTML = renderVisualCoverHtml(currentCode);
      }
    } catch (err) {
      console.warn("Live preview parse error:", err);
    }
  }

  // Render preview immediately on load
  updateLivePreview();

  function updateState() {
    if (!textarea) return;
    const isDirty = textarea.value !== lastSavedCode;
    if (charCountEl) {
      charCountEl.textContent = `${textarea.value.length.toLocaleString()} characters`;
    }
    if (btnRevert) {
      btnRevert.disabled = !isDirty;
      btnRevert.style.opacity = isDirty ? "1" : "0.5";
      btnRevert.style.cursor = isDirty ? "pointer" : "default";
    }
    if (statusEl) {
      if (isDirty) {
        statusEl.innerHTML = `<span style="color: #f59e0b; font-weight: 600;">● Unsaved changes</span>`;
      } else if (statusEl.textContent !== "✓ Saved to disk" && statusEl.textContent !== "Saving...") {
        statusEl.textContent = "Ready to edit";
        statusEl.style.color = "var(--text-tertiary)";
      }
    }
  }

  updateState();

  let autoSaveDebounce = null;

  async function doSave(silent = false) {
    if (!textarea) return false;
    const newContent = textarea.value;
    if (statusEl && !silent) {
      statusEl.textContent = "Saving...";
      statusEl.style.color = "var(--text-secondary)";
    }
    try {
      const res = await fetch("/api/document", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath, content: newContent })
      });
      const data = await res.json();
      if (data.success) {
        lastSavedCode = newContent;
        if (statusEl) {
          statusEl.textContent = silent ? "✓ Auto-saved" : "✓ Saved to disk";
          statusEl.style.color = "#10b981";
        }
        if (typeof onSaved === "function") {
          onSaved(newContent);
        }
        updateLivePreview();
        if (!silent) {
          showToast("LaTeX saved successfully!");
        }
        setTimeout(() => {
          if (textarea && textarea.value === lastSavedCode && statusEl) {
            statusEl.textContent = "Ready to edit";
            statusEl.style.color = "var(--text-tertiary)";
          }
        }, 2200);
        updateState();
        return true;
      } else {
        if (statusEl) {
          statusEl.textContent = "⚠️ Save failed";
          statusEl.style.color = "#ef4444";
        }
        if (!silent) {
          showToast(`Save failed: ${data.error || "Unknown error"}`);
        }
        return false;
      }
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = "⚠️ Save error";
        statusEl.style.color = "#ef4444";
      }
      if (!silent) {
        showToast(`Save error: ${err.message || err}`);
      }
      return false;
    }
  }

  window[`__saveLatexEditor_${type}`] = async () => {
    clearTimeout(autoSaveDebounce);
    if (textarea && textarea.value !== lastSavedCode) {
      return doSave(false);
    }
    return true;
  };

  textarea.addEventListener("input", () => {
    updateState();
    clearTimeout(livePreviewDebounce);
    livePreviewDebounce = setTimeout(updateLivePreview, 100);

    // Debounced automatic persistence so switching tabs or modes preserves edits
    clearTimeout(autoSaveDebounce);
    autoSaveDebounce = setTimeout(() => {
      if (textarea && textarea.value !== lastSavedCode) {
        doSave(true);
      }
    }, 600);
  });

  textarea.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      doSave();
      return;
    }

    if (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = textarea.value;
      textarea.value = val.substring(0, start) + "  " + val.substring(end);
      textarea.selectionStart = textarea.selectionEnd = start + 2;
      updateState();
      clearTimeout(livePreviewDebounce);
      livePreviewDebounce = setTimeout(updateLivePreview, 120);
    }
  });

  btnSave?.addEventListener("click", () => doSave());

  btnRevert?.addEventListener("click", () => {
    if (!textarea || textarea.value === lastSavedCode) return;
    textarea.value = lastSavedCode;
    updateState();
    updateLivePreview();
    showToast("Restored last saved LaTeX code");
  });
}

function renderResumeQuality(quality) {
  if (!quality) return "";
  const needsReview = quality.status === "needs_review";
  const verified = (quality.instructions || []).filter(check => check.status === "verified");
  const issues = quality.issues || [];
  return `
    <details class="resume-quality-report">
      <summary>
        <span class="meta-pill ${needsReview ? "status-needs-review" : "status-tailored"}">CV quality · ${needsReview ? "Needs review" : "Ready"}</span>
        ${issues.length ? `<span>${issues.length} ${issues.length === 1 ? "item" : "items"}</span>` : ""}
      </summary>
      ${quality.repaired ? "<p>Checked again after an AI repair.</p>" : ""}
      ${issues.length ? `<ul>${issues.map(issue => `<li>${escapeHtml(issue.message)}</li>`).join("")}</ul>` : "<p>The draft passed the automated content and format checks.</p>"}
      ${verified.length ? `<p>Verified instructions</p><ul>${verified.map(check => `<li>${escapeHtml(check.instruction)}</li>`).join("")}</ul>` : ""}
      <p>PDF text checks run when you export.</p>
    </details>
  `;
}

async function renderCVTab() {
  const targetJob = selectedJob;
  if (!targetJob || currentTab !== "tab-cv") return;
  if (tailoringForSelection()) {
    if (!document.querySelector(".tailoring-loader-card")) {
      renderTailoringProgressCard();
    }
    return;
  }
  const profileId = activeProfile?.id;
  const renderRequest = ++documentRenderRequest;
  const { path: cvPath, isDual, english, languageName } = applicationDocument("cv", targetJob);

  if (!cvPath) {
    if (tailoringForSelection()) {
      if (!document.querySelector(".tailoring-loader-card")) {
        renderTailoringProgressCard();
      }
      return;
    }
    studioContent.innerHTML = `
      <div class="empty-doc-card">
        <div class="empty-card-icon">📄</div>
        <h3 class="empty-card-title">Tailored CV Not Yet Generated</h3>
        <p class="empty-card-subtitle">Generate a bespoke ATS-optimized resume tailored to <b>${escapeHtml(targetJob.company)}</b>'s requirements for candidate <b>${escapeHtml(activeProfile?.name || 'Candidate')}</b>.</p>
        <button class="btn-primary btn-action" id="btnEmptyTailor" onclick="tailorCurrentJob()">
          <span class="btn-icon">✦</span>
          <span id="btnEmptyTailorText">Tailor Application Now</span>
        </button>
      </div>
    `;
    return;
  }

  // Fast loading skeleton to prevent showing previous job's resume during fetch
  studioContent.innerHTML = `
    <div style="padding: 24px; display: flex; flex-direction: column; gap: 14px; opacity: 0.85;">
      <div style="display: flex; justify-content: space-between; align-items: center;">
        <div style="height: 20px; width: 35%; background: rgba(255,255,255,0.08); border-radius: 6px;"></div>
        <div style="height: 28px; width: 120px; background: rgba(255,255,255,0.06); border-radius: 6px;"></div>
      </div>
      <div style="height: 14px; width: 55%; background: rgba(255,255,255,0.05); border-radius: 4px;"></div>
      <div style="height: 480px; width: 100%; background: rgba(255,255,255,0.03); border-radius: 8px; border: 1px solid rgba(255,255,255,0.05); display: flex; align-items: center; justify-content: center; color: var(--text-tertiary); font-size: 13px;">
        <span class="spinner" style="margin-right: 8px;"></span> Loading tailored CV...
      </div>
    </div>
  `;

  let texCode = "";
  let quality = english ? targetJob.cv_english_quality : targetJob.cv_quality;
  try {
    const res = await fetch(`/api/document?path=${encodeURIComponent(cvPath)}${quality ? "&qualityHash=1" : ""}&_t=${Date.now()}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      texCode = data.content || "";
      if (quality?.documentHash !== data.documentHash) quality = undefined;
    }
  } catch (e) {
    console.error(e);
  }

  if (renderRequest !== documentRenderRequest || selectedJob?.id !== targetJob.id || activeProfile?.id !== profileId || currentTab !== "tab-cv") return;
  if (tailoringForSelection()) {
    if (!document.querySelector(".tailoring-loader-card")) {
      renderTailoringProgressCard();
    }
    return;
  }

  if (!texCode) {
    studioContent.innerHTML = `
      <div class="empty-doc-card">
        <div class="empty-card-icon">📄</div>
        <h3 class="empty-card-title">Tailored CV Not Yet Generated</h3>
        <p class="empty-card-subtitle">Generate a bespoke ATS-optimized resume tailored to <b>${escapeHtml(targetJob.company)}</b>'s requirements for candidate <b>${escapeHtml(activeProfile?.name || 'Candidate')}</b>.</p>
        <button class="btn-primary btn-action" onclick="tailorCurrentJob()">
          <span class="btn-icon">✦</span>
          <span>Tailor Application Now</span>
        </button>
      </div>
    `;
    return;
  }

  const langPills = isDual ? `
    <div style="display: flex; align-items: center; gap: 4px; background: rgba(255,255,255,0.06); padding: 2px 6px; border-radius: 6px; border: 1px solid var(--border-subtle); margin-right: 6px;">
      <span style="font-size: 11px; font-weight: 600; color: var(--text-tertiary); text-transform: uppercase;">Edition:</span>
      <button type="button" class="btn ${english ? 'btn-secondary' : 'btn-primary'}" id="btnCvLangNative" style="font-size: 11px; padding: 2px 7px; border-radius: 4px;">${escapeHtml(languageName)}</button>
      <button type="button" class="btn ${english ? 'btn-primary' : 'btn-secondary'}" id="btnCvLangEnglish" style="font-size: 11px; padding: 2px 7px; border-radius: 4px;">🇬🇧 English</button>
    </div>
  ` : '';

  studioContent.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; max-width: 820px; margin-left: auto; margin-right: auto; flex-wrap: wrap; gap: 8px;">
      <div style="font-size: 12.5px; color: var(--text-secondary); display: flex; align-items: center; gap: 8px;">
        <span><b>Format:</b> ATS CV</span>
        ${(selectedJob.is_deep_tailored || activeTailoredData?.is_deep_tailored) ? '<span class="meta-pill status-tailored" style="font-size: 10.5px; padding: 1px 7px;">🎯 Deep Tech Match</span>' : ''}
      </div>
      <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
        ${langPills}
        <button class="btn-primary btn-action" id="btnDownloadCVPdf">Download PDF</button>
        <button class="btn-secondary btn-action" id="btnOpenPreviewCV" title="Open PDF with system viewer">Open</button>
        <button class="btn-secondary btn-action" id="btnRevealCV" title="Show PDF in Finder">Finder</button>
        <button class="btn-secondary btn-action" id="btnInstructCV" title="Guide AI with custom instructions (e.g. emphasize tools, change summary)">AI Instructions ✎</button>
        <button class="btn-secondary btn-action" id="btnToggleCVMode">${currentCVViewMode === "visual" ? "Raw LaTeX" : "Visual View"}</button>
        <button class="btn-secondary btn-action" id="btnCopyCV">Copy LaTeX</button>
        <button class="btn-secondary btn-action" id="btnOpenOverleaf">Overleaf ↗</button>
      </div>
    </div>
    <div id="cvQuality">${renderResumeQuality(quality)}</div>
    <div id="cvContainer" style="max-width: 820px; margin: 0 auto;"></div>
  `;

  document.getElementById("btnInstructCV")?.addEventListener("click", openCustomInstructionsModal);
  document.getElementById("btnCvLangNative")?.addEventListener("click", () => {
    currentDocLang = "native";
    renderCVTab();
  });
  document.getElementById("btnCvLangEnglish")?.addEventListener("click", () => {
    currentDocLang = "english";
    renderCVTab();
  });
  document.getElementById("btnOpenOverleaf")?.addEventListener("click", () => window.open("https://www.overleaf.com/project", "_blank"));
  document.getElementById("btnDownloadCVPdf")?.addEventListener("click", () => downloadPDF("cv"));
  document.getElementById("btnOpenPreviewCV")?.addEventListener("click", () => openInPreview("cv"));
  document.getElementById("btnRevealCV")?.addEventListener("click", () => revealInFinder("cv"));

  document.getElementById("btnCopyCV")?.addEventListener("click", () => {
    const editor = document.getElementById("latexTextarea_cv");
    const textToCopy = (currentCVViewMode === "code" && editor) ? editor.value : texCode;
    navigator.clipboard.writeText(textToCopy);
    showToast("LaTeX CV code copied to clipboard!");
  });

  document.getElementById("btnToggleCVMode")?.addEventListener("click", async () => {
    if (currentCVViewMode === "code") {
      const saver = window.__saveLatexEditor_cv;
      if (typeof saver === "function") {
        await saver();
      }
    }
    currentCVViewMode = currentCVViewMode === "visual" ? "code" : "visual";
    renderCVTab();
  });

  if (currentCVViewMode === "code") {
    setupLatexEditor("cvContainer", "cv", cvPath, texCode, (saved) => {
      if (saved !== texCode) document.getElementById("cvQuality")?.replaceChildren();
      texCode = saved;
    });
    return;
  }

  document.getElementById("cvContainer").innerHTML = renderVisualCVHtml(texCode);
}

async function renderCoverTab() {
  const targetJob = selectedJob;
  if (!targetJob || currentTab !== "tab-cover") return;
  if (tailoringForSelection()) {
    return;
  }
  const profileId = activeProfile?.id;
  const renderRequest = ++documentRenderRequest;
  const { path: coverPath, isDual, english, languageName } = applicationDocument("cover", targetJob);

  if (!coverPath) {
    studioContent.innerHTML = `
      <div class="empty-doc-card">
        <div class="empty-card-icon">✉️</div>
        <h3 class="empty-card-title">Cover Letter Not Yet Generated</h3>
        <p class="empty-card-subtitle">Generate bespoke, humanized cover letter materials tailored directly to <b>${escapeHtml(targetJob.company)}</b>.</p>
        <button class="btn-primary btn-action" onclick="tailorCurrentJob()">
          <span class="btn-icon">✦</span>
          <span>Tailor Application Now</span>
        </button>
      </div>
    `;
    return;
  }

  // Fast loading skeleton to prevent showing previous job's cover letter during fetch
  studioContent.innerHTML = `
    <div style="padding: 24px; display: flex; flex-direction: column; gap: 14px; opacity: 0.85;">
      <div style="display: flex; justify-content: space-between; align-items: center;">
        <div style="height: 20px; width: 35%; background: rgba(255,255,255,0.08); border-radius: 6px;"></div>
        <div style="height: 28px; width: 120px; background: rgba(255,255,255,0.06); border-radius: 6px;"></div>
      </div>
      <div style="height: 14px; width: 55%; background: rgba(255,255,255,0.05); border-radius: 4px;"></div>
      <div style="height: 480px; width: 100%; background: rgba(255,255,255,0.03); border-radius: 8px; border: 1px solid rgba(255,255,255,0.05); display: flex; align-items: center; justify-content: center; color: var(--text-tertiary); font-size: 13px;">
        <span class="spinner" style="margin-right: 8px;"></span> Loading tailored cover letter...
      </div>
    </div>
  `;

  let texCode = "";
  try {
    const res = await fetch(`/api/document?path=${encodeURIComponent(coverPath)}&_t=${Date.now()}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      texCode = data.content || "";
    }
  } catch (e) {
    console.error(e);
  }

  if (renderRequest !== documentRenderRequest || selectedJob?.id !== targetJob.id || activeProfile?.id !== profileId || currentTab !== "tab-cover") return;

  if (!texCode) {
    studioContent.innerHTML = `
      <div class="empty-doc-card">
        <div class="empty-card-icon">✉️</div>
        <h3 class="empty-card-title">Cover Letter Not Yet Generated</h3>
        <p class="empty-card-subtitle">Generate bespoke, humanized cover letter materials tailored directly to <b>${escapeHtml(targetJob.company)}</b>.</p>
        <button class="btn-primary btn-action" onclick="tailorCurrentJob()">
          <span class="btn-icon">✦</span>
          <span>Tailor Application Now</span>
        </button>
      </div>
    `;
    return;
  }

  const langPills = isDual ? `
    <div style="display: flex; align-items: center; gap: 4px; background: rgba(255,255,255,0.06); padding: 2px 6px; border-radius: 6px; border: 1px solid var(--border-subtle); margin-right: 6px;">
      <span style="font-size: 11px; font-weight: 600; color: var(--text-tertiary); text-transform: uppercase;">Edition:</span>
      <button type="button" class="btn ${english ? 'btn-secondary' : 'btn-primary'}" id="btnCoverLangNative" style="font-size: 11px; padding: 2px 7px; border-radius: 4px;">${escapeHtml(languageName)}</button>
      <button type="button" class="btn ${english ? 'btn-primary' : 'btn-secondary'}" id="btnCoverLangEnglish" style="font-size: 11px; padding: 2px 7px; border-radius: 4px;">🇬🇧 English</button>
    </div>
  ` : '';

  studioContent.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; max-width: 820px; margin-left: auto; margin-right: auto; flex-wrap: wrap; gap: 8px;">
      <div style="font-size: 12.5px; color: var(--text-secondary); display: flex; align-items: center; gap: 8px;">
        <span><b>Format:</b> Formal Letterhead (${escapeHtml(selectedJob.company)})</span>
        ${(selectedJob.is_deep_tailored || activeTailoredData?.is_deep_tailored) ? '<span class="meta-pill status-tailored" style="font-size: 10.5px; padding: 1px 7px;">🎯 Deep Tech Match</span>' : ''}
      </div>
      <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
        ${langPills}
        <button class="btn-primary btn-action" id="btnDownloadCoverPdf">Download PDF</button>
        <button class="btn-secondary btn-action" id="btnOpenPreviewCover" title="Open PDF with system viewer">Open</button>
        <button class="btn-secondary btn-action" id="btnRevealCover" title="Show PDF in Finder">Finder</button>
        <button class="btn-secondary btn-action" id="btnInstructCover" title="Guide AI with custom instructions for this cover letter">AI Instructions ✎</button>
        <button class="btn-secondary btn-action" id="btnToggleCoverMode">${currentCoverViewMode === "visual" ? "Raw LaTeX" : "Visual View"}</button>
        <button class="btn-secondary btn-action" id="btnCopyCoverText" title="Copy clean plain text to clipboard">Copy Text</button>
        <button class="btn-secondary btn-action" id="btnCopyCover">Copy LaTeX</button>
      </div>
    </div>
    <div id="coverContainer" style="max-width: 820px; margin: 0 auto;"></div>
  `;

  document.getElementById("btnInstructCover")?.addEventListener("click", openCustomInstructionsModal);
  document.getElementById("btnCoverLangNative")?.addEventListener("click", () => {
    currentDocLang = "native";
    renderCoverTab();
  });
  document.getElementById("btnCoverLangEnglish")?.addEventListener("click", () => {
    currentDocLang = "english";
    renderCoverTab();
  });
  document.getElementById("btnDownloadCoverPdf")?.addEventListener("click", () => downloadPDF("cover"));
  document.getElementById("btnOpenPreviewCover")?.addEventListener("click", () => openInPreview("cover"));
  document.getElementById("btnRevealCover")?.addEventListener("click", () => revealInFinder("cover"));

  const coverParagraphs = extractCoverParagraphs(texCode);

  document.getElementById("btnCopyCoverText")?.addEventListener("click", () => {
    const editor = document.getElementById("latexTextarea_cover");
    const activeTex = (currentCoverViewMode === "code" && editor) ? editor.value : texCode;
    const paras = extractCoverParagraphs(activeTex);
    const textToCopy = paras.length ? paras.join("\n\n") : activeTex;
    navigator.clipboard.writeText(textToCopy);
    showToast("Plain text cover letter copied!");
  });

  document.getElementById("btnCopyCover")?.addEventListener("click", () => {
    const editor = document.getElementById("latexTextarea_cover");
    const textToCopy = (currentCoverViewMode === "code" && editor) ? editor.value : texCode;
    navigator.clipboard.writeText(textToCopy);
    showToast("Cover Letter code copied!");
  });

  document.getElementById("btnToggleCoverMode")?.addEventListener("click", async () => {
    if (currentCoverViewMode === "code") {
      const saver = window.__saveLatexEditor_cover;
      if (typeof saver === "function") {
        await saver();
      }
    }
    currentCoverViewMode = currentCoverViewMode === "visual" ? "code" : "visual";
    renderCoverTab();
  });

  if (currentCoverViewMode === "code") {
    setupLatexEditor("coverContainer", "cover", coverPath, texCode, (saved) => {
      texCode = saved;
    });
    return;
  }

  document.getElementById("coverContainer").innerHTML = renderVisualCoverHtml(texCode);
}

function renderDetailsTab() {
  if (!selectedJob) return;
  try {
    const currencySymbol = getProfileCurrencySymbol(activeProfile);
    const jdText = selectedJob.full_jd || selectedJob.summary || "Full Job Description not available.";
    const analysis = selectedJob.analysis || {};
  const fitScore = Number(analysis.overallScore ?? selectedJob.fit_score ?? 0);
  const verdict = analysis.verdict || "Not scored";

  const techScore = Number(analysis.dimensions?.technical?.score ?? 0);
  const techNote = analysis.dimensions?.technical?.note || "Not scored. Add the complete job description.";
  const expScore = Number(analysis.dimensions?.experience?.score ?? 0);
  const expNote = analysis.dimensions?.experience?.note || "Not scored. Add the complete job description.";
  const behScore = Number(analysis.dimensions?.behavioral?.score ?? 0);
  const behNote = analysis.dimensions?.behavioral?.note || "No behavioral evidence has been scored.";

  const locVerdict = analysis.gates?.location?.verdict || "UNVERIFIED";
  const eligVerdict = analysis.gates?.eligibility?.verdict || (selectedJob.sponsor_verified ? "PASS" : "UNVERIFIED");

  // Matched vs Gap skills
  const matchedSkills = analysis.matchedKeywords?.length 
    ? analysis.matchedKeywords 
    : [];
  const gapSkills = analysis.gapKeywords?.length 
    ? analysis.gapKeywords 
    : [];
  const aliasesByTerm = new Map((analysis.requirements || []).map(item => [item.requirement, item.aliases || []]));
  const keywordTooltip = term => {
    const aliases = aliasesByTerm.get(term);
    return aliases?.length ? ` title="${escapeHtml(`Also checks ${aliases.join(", ")}`)}"` : "";
  };

  const isTailored = hasTailoredCvScore(selectedJob);
  const baselineScore = selectedJob.baseline_score ?? fitScore;
  const baseCvScore = selectedJob.base_cv_score;
  const tailoredScore = selectedJob.tailored_score ?? fitScore;
  const keptBase = selectedJob.ats_score_check?.outcome === "kept_base";

  studioContent.innerHTML = `
    <div style="max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px;">
      
      <!-- ATS Compatibility Overview Header -->
      <div class="ats-overview-card">
        <div>
          <div style="font-size: 11px; text-transform: uppercase; font-weight: 700; color: #34d399; letter-spacing: 0.5px;">
            ${isTailored ? "CV match comparison" : "Profile fit"}
          </div>
          <div class="ats-overall-number">
            ${isTailored ? `
              <div style="display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;">
                ${Number.isFinite(baseCvScore) ? `<span style="font-size: 16px; color: #94a3b8;" title="CV rendered from your saved profile before job-specific tailoring">Base CV ${baseCvScore}%</span>` : ""}
                <span style="font-size: 22px; color: #93c5fd; font-weight: 800;">${keptBase ? "Saved CV" : "Tailored CV"} ${tailoredScore}%</span>
                <span style="font-size: 13px; font-weight: 600; color: #34d399;">✨ ${verdict}</span>
              </div>
            ` : `
              🎯 ${fitScore}% Match
              <span style="font-size: 13.5px; font-weight: 600; color: #34d399; margin-left: 8px;">
                ✨ ${verdict}
              </span>
            `}
          </div>
          <div style="font-size: 12px; color: var(--text-secondary); margin-top: 4px;">
            ${isTailored 
              ? `Profile fit ${baselineScore}% · Both CV scores use the same job requirements`
              : `Benchmarked for <b>${escapeHtml(activeProfile?.name || "Candidate")}</b> against <b>${escapeHtml(selectedJob.company)}</b>`
            }
          </div>
          ${isTailored ? `
            ${keptBase ? '<div style="margin-top: 8px; font-size: 12px;">Kept the base CV because the rewrite scored lower.</div>' : ""}
            ${Number.isFinite(baseCvScore) && tailoredScore < baseCvScore ? '<div style="margin-top: 8px; font-size: 12px;">This saved draft scores below the current base CV. Tailor again to check a new version.</div>' : ""}
            ${(selectedJob.tailor_report || activeTailoredData?.tailorReport) ? (() => {
              const r = selectedJob.tailor_report || activeTailoredData?.tailorReport;
              const checks = r.pdfInstructionChecks || r.instructionChecks || [];
              return `
                <div style="display: flex; gap: 8px; margin-top: 10px; align-items: center; flex-wrap: wrap;">
                  <span class="meta-pill" style="font-size: 11px; padding: 3px 8px; ${r.isAiSuccess ? 'background: rgba(52,211,153,0.15); border-color: rgba(52,211,153,0.35); color: #34d399;' : 'background: rgba(251,191,36,0.15); border-color: rgba(251,191,36,0.35); color: #fbbf24;'}">
                    ${escapeHtml(r.engineNotice || (r.isAiSuccess ? r.engineModel : "Local fallback"))}
                  </span>
                  ${r.summarySource ? `<span>Summary ${r.summarySource === "ai" ? "written with AI" : "from the local engine"}</span>` : ""}
                  ${r.deepTailored && r.bulletsPreservedCount !== undefined ? `<span>${r.bulletsUpdatedCount} work bullets rewritten with AI${r.bulletsPreservedCount ? ` · ${r.bulletsPreservedCount} kept from source after fallback` : ""}</span>` : ""}
                  ${r.bulletsAddedCount ? `<span>${r.bulletsAddedCount} evidence-checked work ${r.bulletsAddedCount === 1 ? "bullet" : "bullets"} added</span>` : ""}
                  ${r.removedUnsupportedTerms?.length ? `<span>Removed unsupported terms from the draft. ${r.removedUnsupportedTerms.map(escapeHtml).join(", ")}</span>` : ""}
                  ${r.designation ? `
                    <span class="meta-pill" style="font-size: 11px; padding: 3px 8px; background: rgba(59, 130, 246, 0.15); border-color: rgba(59, 130, 246, 0.35); color: #60a5fa;" title="AI-synthesized humanly believable title for CV">
                      Title ${escapeHtml(r.designation)}
                    </span>
                  ` : ''}
                  ${r.deepTailored ? `
                    <span class="meta-pill" style="font-size: 11px; padding: 3px 8px; background: rgba(10, 132, 255, 0.15); border-color: rgba(10, 132, 255, 0.35); color: #93c5fd;">
                      Deep Tailoring
                    </span>
                  ` : ''}
                  ${r.policyBypassed ? `
                    <span class="meta-pill" style="font-size: 11px; padding: 3px 8px; background: rgba(245, 158, 11, 0.15); border-color: rgba(245, 158, 11, 0.35); color: #fbbf24;">
                      Policy Bypassed
                    </span>
                  ` : ''}
                  ${r.skillsAdded && r.skillsAdded.length ? `
                    <span style="font-size: 11.5px; color: #94a3b8;">
                      Skills integrated: <b style="color: #34d399;">${r.skillsAdded.map(s => escapeHtml(s)).join(', ')}</b>
                    </span>
                  ` : ''}
                  ${r.taxonomyLearned?.length ? `
                    <span style="font-size: 11.5px; color: #94a3b8;">
                      Taxonomy learned for this profession: <b style="color: #60a5fa;">${r.taxonomyLearned.map(s => escapeHtml(s)).join(', ')}</b>
                    </span>
                  ` : ''}
                  ${r.unplacedExperienceKeywords?.length ? `
                    <span style="font-size: 11.5px; color: #fbbf24;">
                      No matching source task was available for ${r.unplacedExperienceKeywords.map(escapeHtml).join(', ')}. Add an accurate task to the profile to place these terms in work history.
                    </span>
                  ` : ''}
                  ${checks.map(check => `<span class="meta-pill">${check.status === "verified" ? (r.pdfInstructionChecks ? "PDF verified" : "Draft checked") : "Needs review"} · ${escapeHtml(check.instruction)}</span>`).join("")}
                </div>
                ${r.workBulletSuggestions?.length ? `
                  <div style="margin-top: 10px; color: var(--text-secondary); font-size: 12px;">
                    <strong>Draft work bullets to verify</strong>
                    <p>If a draft is accurate, enter it in AI Instructions as “At [employer], add this responsibility: I [task].” Then tailor the CV again.</p>
                    <ul>
                      ${r.workBulletSuggestions.map(item => `<li><strong>${escapeHtml([item.company, item.role].filter(Boolean).join(" · "))}</strong> ${escapeHtml(item.text)}</li>`).join("")}
                    </ul>
                  </div>` : ""}
              `;
            })() : ''}
          ` : `
            <div style="margin-top: 8px; font-size: 11.5px; color: #93c5fd;">
              Tailor the application to see a score based on the generated CV.
            </div>
          `}
        </div>
        <div style="text-align: right;">
          <div class="meta-pill" style="font-size: 12px; padding: 5px 12px; background: rgba(10, 132, 255, 0.15); border-color: rgba(10, 132, 255, 0.35); color: #93c5fd;">
            ${escapeHtml(selectedJob.title)}
          </div>
          ${selectedJob.is_contract ? '<div class="meta-pill" style="display: inline-block; margin-top: 6px; color: #c084fc; border-color: rgba(192, 132, 252, 0.4); font-weight: 600;">Contract role</div>' : ''}
        </div>
      </div>

      <!-- 5-Dimension ATS Radar Scorecard -->
      <div class="ats-scorecard">
        <div style="font-size: 13px; font-weight: 700; color: var(--text-primary); display: flex; justify-content: space-between;">
          <span>Multi-Dimensional Competency & Gate Evaluation</span>
          <span style="font-size: 11px; font-weight: normal; color: var(--text-tertiary);">${analysis.keywordSource === "ai" ? "Keywords grouped by AI" : "Local keyword matching"}</span>
        </div>

        <div class="ats-radar-grid">
          <!-- 1. Technical -->
          <div class="ats-dim-card">
            <div class="ats-dim-header">Role Skills</div>
            <div class="ats-dim-score">${techScore}%</div>
            <div class="ats-dim-bar"><div class="ats-dim-fill" style="width: ${techScore}%; background: #34d399;"></div></div>
            <div class="ats-dim-note">${escapeHtml(techNote)}</div>
          </div>

          <!-- 2. Experience -->
          <div class="ats-dim-card">
            <div class="ats-dim-header">💼 Experience & Level</div>
            <div class="ats-dim-score">${expScore}%</div>
            <div class="ats-dim-bar"><div class="ats-dim-fill" style="width: ${expScore}%; background: var(--apple-blue);"></div></div>
            <div class="ats-dim-note">${escapeHtml(expNote)}</div>
          </div>

          <!-- 3. Behavioral -->
          <div class="ats-dim-card">
            <div class="ats-dim-header">🤝 Behavioral & SRE</div>
            <div class="ats-dim-score">${behScore}%</div>
            <div class="ats-dim-bar"><div class="ats-dim-fill" style="width: ${behScore}%; background: #bf5af2;"></div></div>
            <div class="ats-dim-note">${escapeHtml(behNote)}</div>
          </div>

          <!-- 4. Location Gate -->
          <div class="ats-dim-card">
            <div class="ats-dim-header">📍 Location Gate</div>
            <div class="ats-dim-score" style="color: ${locVerdict === 'PASS' ? '#34d399' : '#ff9f0a'};">${locVerdict}</div>
            <div class="ats-dim-bar"><div class="ats-dim-fill" style="width: 100%; background: ${locVerdict === 'PASS' ? '#34d399' : '#ff9f0a'};"></div></div>
            <div class="ats-dim-note">${escapeHtml(selectedJob.commute_tag)}${(selectedJob.distance_miles !== undefined && selectedJob.distance_miles !== null && !isNaN(Number(selectedJob.distance_miles))) ? ` (~${selectedJob.distance_miles} mi)` : ''}</div>
          </div>

          <!-- 5. Visa Sponsorship Gate -->
          <div class="ats-dim-card">
            <div class="ats-dim-header">🛡️ Visa Gate</div>
            <div class="ats-dim-score" style="color: ${selectedJob.sponsorship_status === 'offered' && selectedJob.sponsor_verified ? '#34d399' : '#38bdf8'};">
              ${selectedJob.sponsorship_status === 'offered' && selectedJob.sponsor_verified ? "OFFERED" : selectedJob.sponsor_verified ? "LICENSED" : "VERIFY"}
            </div>
            <div class="ats-dim-bar"><div class="ats-dim-fill" style="width: 100%; background: ${selectedJob.sponsorship_status === 'offered' && selectedJob.sponsor_verified ? '#34d399' : '#38bdf8'};"></div></div>
            <div class="ats-dim-note">${selectedJob.sponsorship_status === 'offered' && selectedJob.sponsor_verified ? "Vacancy wording and register match" : selectedJob.sponsor_verified ? "Employer licensed; vacancy not confirmed" : "Register check recommended"}</div>
          </div>
        </div>

        <!-- Skills Breakdown -->
        <div style="border-top: 1px solid var(--border-subtle); padding-top: 14px; margin-top: 4px;">
          <div style="font-size: 12px; font-weight: 600; margin-bottom: 8px; color: #cbd5e1;">Matched Core Competencies (${matchedSkills.length}):</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px;">
            ${matchedSkills.map(s => `<span${keywordTooltip(s)} style="padding: 3px 9px; background: rgba(48, 209, 88, 0.18); border: 1px solid rgba(48, 209, 88, 0.35); color: #34d399; border-radius: 4px; font-size: 11.5px; font-weight: 600;">✓ ${escapeHtml(s)}</span>`).join("")}
            ${matchedSkills.length === 0 ? '<span style="font-size: 12px; color: #94a3b8;">No verified matches yet. Add the complete job description.</span>' : ''}
          </div>

          ${gapSkills.length > 0 ? `
          <div style="font-size: 12px; font-weight: 600; margin-bottom: 8px; color: #cbd5e1;">Target Focus / Complementary Keywords (${gapSkills.length}):</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px;">
            ${gapSkills.map(s => `<span${keywordTooltip(s)} style="padding: 3px 9px; background: rgba(255, 214, 10, 0.12); border: 1px solid rgba(255, 214, 10, 0.3); color: #fde047; border-radius: 4px; font-size: 11.5px;">+ ${escapeHtml(s)}</span>`).join("")}
          </div>` : ''}
        </div>
      </div>

      <!-- Verified UK Home Office Sponsorship Assessment -->
      <div class="sponsor-detail-card">
        <span style="font-size: 24px;">🛡️</span>
        <div style="flex: 1;">
          <div class="sponsor-detail-title">
            ${selectedJob.sponsor_verified ? "GOV.UK Licensed Employer" : "UK Right to Work & Visa Assessment"}
          </div>
          <div class="sponsor-detail-text">
            <b>Employer:</b> ${escapeHtml(selectedJob.company)} &nbsp;·&nbsp; 
            <b>License Type:</b> ${escapeHtml(selectedJob.sponsor_label)} &nbsp;·&nbsp;
            <b>Status:</b> ${selectedJob.sponsorship_status === "offered" && selectedJob.sponsor_verified ? "Employer is licensed and the vacancy explicitly states sponsorship is offered" : selectedJob.sponsor_verified ? "Employer appears on the register; this vacancy does not confirm sponsorship" : "Employer was not matched to the cached register"}<br>
            <b>Candidate Work Status:</b> ${activeProfile?.visaSponsorshipRequired ? "Candidate profile records a Skilled Worker sponsorship requirement." : "Candidate profile records no sponsorship requirement."}<br>
            <b>Application Advice:</b> ${selectedJob.sponsorship_status === "offered" && selectedJob.sponsor_verified ? "Confirm eligibility, occupation code, salary threshold and sponsorship terms with the employer." : selectedJob.sponsor_verified ? "Ask the recruiter whether this specific role can issue a Certificate of Sponsorship." : "Check the vacancy and current GOV.UK sponsor register before submission."}
          </div>
        </div>
      </div>

      <!-- Full Job Description Viewer & In-Place Editor -->
      <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-subtle); border-radius: 10px; padding: 18px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
          <h3 style="font-size: 14.5px; display: flex; align-items: center; gap: 8px; margin: 0;">
            <span>📄 Full Job Description</span>
            <span style="font-size: 11px; font-weight: normal; color: var(--text-tertiary);">(${jdText.length} characters)</span>
          </h3>
          <div style="display: flex; gap: 8px;">
            ${(jdText.length < 500 || jdText.endsWith("...") || jdText.endsWith("…") || (selectedJob?.portal === "reed" && jdText.length < 800)) ? '<button class="btn-primary" id="btnHydrateJD" style="font-size: 11px; padding: 4px 10px;">🔄 Fetch Complete JD</button>' : ''}
            <button class="btn-secondary" id="btnToggleEditJD" style="font-size: 11px; padding: 4px 10px;">✏️ Edit / Paste Complete JD</button>
            <button class="btn-secondary" id="btnCopyJD" style="font-size: 11px; padding: 4px 10px;">📋 Copy JD</button>
          </div>
        </div>

        <div id="jdViewContainer">
          <div style="background: #0f1217; border: 1px solid var(--border-subtle); border-radius: 6px; padding: 16px; font-size: 12.5px; color: #e2e8f0; line-height: 1.65; white-space: pre-wrap; max-height: 380px; overflow-y: auto;">${escapeHtml(jdText)}</div>
        </div>

        <div id="jdEditContainer" style="display: none; margin-top: 10px;">
          <textarea id="jdEditTextarea" rows="14" style="width: 100%; background: #0f1217; border: 1px solid var(--apple-blue); border-radius: 6px; padding: 12px; font-size: 12px; color: #f8fafc; font-family: var(--font-mono); resize: vertical; box-sizing: border-box;">${escapeHtml(jdText)}</textarea>
          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 8px;">
            <button class="btn-secondary" id="btnCancelEditJD" style="font-size: 11.5px; padding: 5px 12px;">Cancel</button>
            <button class="btn-primary" id="btnSaveEditJD" style="font-size: 11.5px; padding: 5px 12px;">💾 Save Complete JD</button>
          </div>
        </div>
      </div>

      <!-- Logistics & Commute Details -->
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px;">
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 16px;">
          <h4 style="font-size: 13px; margin-bottom: 8px; color: #fff;">📍 Location & Commute Matrix</h4>
          <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.6; margin: 0;">
            <b>Job Location:</b> ${escapeHtml(selectedJob.location)}<br>
            <b>Candidate Base:</b> ${escapeHtml(activeProfile?.location || "")}${activeProfile?.postcode ? ` (${activeProfile.postcode})` : ''}<br>
            <b>Commute Distance:</b> ${(selectedJob.distance_miles !== undefined && selectedJob.distance_miles !== null && !isNaN(Number(selectedJob.distance_miles))) ? `~${selectedJob.distance_miles} mi (${escapeHtml(selectedJob.commute_tag)})` : escapeHtml(selectedJob.commute_tag || "Remote")}<br>
            <b>Candidate Max Radius:</b> ${activeProfile?.preferredRadiusMiles || 50} miles
          </p>
        </div>
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 16px;">
          <h4 style="font-size: 13px; margin-bottom: 8px; color: #fff;">💰 Compensation & Portal</h4>
          <p style="font-size: 12px; color: var(--text-secondary); line-height: 1.6; margin: 0;">
            <b>Advertised Compensation:</b> ${escapeHtml(selectedJob.salary)}<br>
            <b>Candidate Target:</b> ${(activeProfile?.minSalary && activeProfile.minSalary > 0) ? `≥${currencySymbol}${activeProfile.minSalary.toLocaleString()}` : "Open / Flexible"}<br>
            <b>Job Sourcing Portal:</b> ${escapeHtml(selectedJob.portal)}<br>
            <b>Current Application Status:</b> <span class="status-badge ${selectedJob.status}">${selectedJob.status.toUpperCase()}</span>
          </p>
        </div>
      </div>
    </div>
  `;

  // Hook up Auto-Fetch Full JD
  document.getElementById("btnHydrateJD")?.addEventListener("click", async () => {
    const btn = document.getElementById("btnHydrateJD");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "⏳ Fetching...";
    }
    try {
      const res = await fetch("/api/jobs/hydrate-jd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: selectedJob.id, force: true })
      });
      const data = await res.json();
      if (data.success && data.fullJd) {
        selectedJob.full_jd = data.fullJd;
        if (data.analysis) {
          selectedJob.analysis = data.analysis;
          selectedJob.fit_score = data.analysis.overallScore;
        }
        showToast("✨ Complete Job Description fetched from portal!");
        renderDetailsTab();
      } else {
        showToast(data.error || "Could not fetch full JD. You can paste it below.");
        if (btn) {
          btn.disabled = false;
          btn.textContent = "🔄 Retry Auto-Fetch";
        }
      }
    } catch {
      showToast("Error connecting to server.");
    }
  });

  // Hook up JD copy
  document.getElementById("btnCopyJD")?.addEventListener("click", () => {
    navigator.clipboard.writeText(jdText);
    showToast("Full Job Description copied to clipboard!");
  });

  // Hook up Edit/Paste Full JD toggle
  const btnToggle = document.getElementById("btnToggleEditJD");
  const viewCont = document.getElementById("jdViewContainer");
  const editCont = document.getElementById("jdEditContainer");
  const btnCancel = document.getElementById("btnCancelEditJD");
  const btnSave = document.getElementById("btnSaveEditJD");
  const editTextarea = document.getElementById("jdEditTextarea");

  btnToggle?.addEventListener("click", () => {
    viewCont.style.display = "none";
    editCont.style.display = "block";
    editTextarea.focus();
  });

  btnCancel?.addEventListener("click", () => {
    editCont.style.display = "none";
    viewCont.style.display = "block";
  });

  btnSave?.addEventListener("click", async () => {
    const updated = editTextarea.value.trim();
    if (!updated) {
      showToast("Job description cannot be empty.");
      return;
    }
    btnSave.disabled = true;
    btnSave.textContent = "Saving...";

    try {
      const res = await fetch("/api/jobs/update-jd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: selectedJob.id, fullJd: updated })
      });
      const data = await res.json();
      if (data.success) {
        selectedJob.full_jd = updated;
        showToast("✨ Complete Job Description updated!");
        renderDetailsTab();
      } else {
        showToast(data.error || "Failed to update JD");
      }
    } catch {
      showToast("Error updating job description.");
    }
  });
  } catch (err) {
    console.error("Error rendering details tab:", err);
    studioContent.innerHTML = `
      <div style="padding: 30px; text-align: center; color: var(--text-secondary);">
        <p>⚠️ Unable to display ATS details for this role.</p>
        <p style="font-size: 12px; color: var(--text-tertiary);">${escapeHtml(err?.message || String(err))}</p>
      </div>
    `;
  }
}

function renderAnswersTab() {
  if (!selectedJob) return;
  const visaText = activeProfile?.visaSponsorshipRequired ?
    `Yes. My candidate profile records that I require Skilled Worker sponsorship. I would confirm the exact arrangement with ${selectedJob.company}.` :
    "No, I have unrestricted right to work in the UK and do not require sponsorship.";
  const unverifiedAnswer = "Not recorded in the candidate profile. Confirm this before submitting.";
  const locationAnswer = `The role is listed in ${selectedJob.location || "an unspecified location"}. Confirm the required schedule and commute before submitting.`;

  studioContent.innerHTML = `
    <div style="max-width: 820px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px;">
      <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 16px;">
        <h4 style="font-size: 14px; color: var(--apple-blue); margin-bottom: 6px;">Do you require visa sponsorship to work in the UK?</h4>
        <p style="font-size: 13px; color: var(--text-primary); margin-bottom: 8px;"><b>${activeProfile?.visaSponsorshipRequired ? 'Yes' : 'No'}</b></p>
        <div style="font-size: 12px; color: var(--text-secondary); background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          "${escapeHtml(visaText)}"
        </div>
      </div>

      <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 16px;">
        <h4 style="font-size: 14px; color: var(--apple-blue); margin-bottom: 6px;">What is your notice period?</h4>
        <div style="font-size: 12px; color: var(--text-secondary); background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          "${unverifiedAnswer}"
        </div>
      </div>

      <div style="background: rgba(255, 255, 255, 0.04); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 16px;">
        <h4 style="font-size: 14px; color: var(--apple-blue); margin-bottom: 6px;">Are you willing to work in a hybrid schedule in ${selectedJob.location}?</h4>
        <div style="font-size: 12px; color: var(--text-secondary); background: rgba(0,0,0,0.25); padding: 8px; border-radius: 6px;">
          "${escapeHtml(locationAnswer)}"
        </div>
      </div>
    </div>
  `;
}

// Persistent Multi-Session Chat Storage for In-Posting Job AI Assistant
const CHAT_STORAGE_KEY = "ai_job_search_chat_sessions_v2";

function loadAllJobChatSessions() {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch (e) {
    console.warn("Failed to load chat sessions from localStorage:", e);
    return {};
  }
}

function saveAllJobChatSessions(allSessions) {
  try {
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(allSessions));
  } catch (e) {
    console.warn("Failed to save chat sessions to localStorage:", e);
  }
}

function getJobSessionsData(jobId) {
  const all = loadAllJobChatSessions();
  if (!all[jobId] || !Array.isArray(all[jobId].sessions) || all[jobId].sessions.length === 0) {
    const initialSession = {
      id: "session_" + Date.now(),
      title: "General Chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: []
    };
    all[jobId] = {
      activeSessionId: initialSession.id,
      sessions: [initialSession]
    };
    saveAllJobChatSessions(all);
  }
  return all[jobId];
}

function getActiveJobSession(jobId) {
  const data = getJobSessionsData(jobId);
  let active = (data.sessions || []).find(s => s.id === data.activeSessionId);
  if (!active) {
    active = data.sessions[0];
    data.activeSessionId = active.id;
    const all = loadAllJobChatSessions();
    all[jobId] = data;
    saveAllJobChatSessions(all);
  }
  return { active, data };
}

function createNewJobChatSession(jobId, customTitle) {
  const all = loadAllJobChatSessions();
  const data = all[jobId] || { activeSessionId: "", sessions: [] };
  const num = (data.sessions || []).length + 1;
  const newSession = {
    id: "session_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    title: customTitle || `Chat ${num}`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: []
  };
  data.sessions = data.sessions || [];
  data.sessions.unshift(newSession);
  data.activeSessionId = newSession.id;
  all[jobId] = data;
  saveAllJobChatSessions(all);
  return newSession;
}

function switchJobChatSession(jobId, sessionId) {
  const all = loadAllJobChatSessions();
  if (all[jobId]) {
    const exists = all[jobId].sessions.some(s => s.id === sessionId);
    if (exists) {
      all[jobId].activeSessionId = sessionId;
      saveAllJobChatSessions(all);
    }
  }
}

function deleteJobChatSession(jobId, sessionId) {
  const all = loadAllJobChatSessions();
  if (!all[jobId]) return;
  const data = all[jobId];
  data.sessions = (data.sessions || []).filter(s => s.id !== sessionId);
  if (data.sessions.length === 0) {
    const fresh = {
      id: "session_" + Date.now(),
      title: "General Chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: []
    };
    data.sessions = [fresh];
    data.activeSessionId = fresh.id;
  } else if (data.activeSessionId === sessionId) {
    data.activeSessionId = data.sessions[0].id;
  }
  all[jobId] = data;
  saveAllJobChatSessions(all);
}

function appendJobChatMessage(jobId, sessionId, message) {
  const all = loadAllJobChatSessions();
  if (!all[jobId]) return;
  const session = (all[jobId].sessions || []).find(s => s.id === sessionId);
  if (!session) return;
  session.messages = session.messages || [];
  session.messages.push(message);
  session.updatedAt = Date.now();
  if (message.role === "user" && (/^(?:General Chat|Chat \d+|Chat Session \d+)$/i.test(session.title))) {
    const cleanPrompt = message.content.replace(/[#*`_]/g, "").trim();
    if (cleanPrompt) {
      session.title = cleanPrompt.length > 28 ? cleanPrompt.slice(0, 26) + "…" : cleanPrompt;
    }
  }
  saveAllJobChatSessions(all);
}

function clearJobChatSession(jobId, sessionId) {
  const all = loadAllJobChatSessions();
  if (!all[jobId]) return;
  const session = (all[jobId].sessions || []).find(s => s.id === sessionId);
  if (session) {
    session.messages = [];
    session.updatedAt = Date.now();
    saveAllJobChatSessions(all);
  }
}

function formatMarkdownToHtml(markdown) {
  if (!markdown) return "";
  let html = escapeHtml(markdown);

  // Code blocks: ```...```
  html = html.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (match, lang, code) => {
    return `<pre><code>${code.trim()}</code></pre>`;
  });

  // Inline code: `...`
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");

  // Headings
  html = html.replace(/^#### (.*?)$/gm, "<h4>$1</h4>");
  html = html.replace(/^### (.*?)$/gm, "<h3>$1</h3>");
  html = html.replace(/^## (.*?)$/gm, "<h3>$1</h3>");
  html = html.replace(/^# (.*?)$/gm, "<h3>$1</h3>");

  // Blockquotes
  html = html.replace(/^&gt; (.*?)$/gm, "<blockquote>$1</blockquote>");
  html = html.replace(/(<blockquote>.*?<\/blockquote>\s*)+/g, (match) => {
    const inner = match.replace(/<\/?blockquote>/g, "\n").trim();
    if (inner.includes("⚠️")) {
      return `<div class="chat-warning-callout" style="background: rgba(239, 68, 68, 0.12); border-left: 3px solid #ef4444; border-radius: 6px; padding: 10px 14px; margin: 8px 0; color: #fca5a5;">${inner.replace(/\n/g, "<br>")}</div>`;
    }
    return `<blockquote>${inner.replace(/\n/g, "<br>")}</blockquote>`;
  });

  // Action links
  html = html.replace(/\[⚡ Switch Model\]\(#switch-model\)/g, '<button class="btn-chat-switch-model" style="display:inline-flex; align-items:center; gap:4px; margin: 4px 0; padding: 3px 8px; background: rgba(56, 189, 248, 0.2); border: 1px solid rgba(56, 189, 248, 0.4); border-radius: 4px; color: #38bdf8; font-size: 11px; font-weight: 600; cursor: pointer;">⚡ Switch Model</button>');

  // Bold & Italics
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+)\*/g, "<em>$1</em>");

  // Bullet items: - ... or • ... or * ...
  html = html.replace(/^[•\-\*] (.*?)$/gm, "<li>$1</li>");
  html = html.replace(/(<li>.*?<\/li>\s*)+/g, "<ul>$&</ul>");

  // Paragraphs
  const blocks = html.split(/\n\s*\n/);
  html = blocks.map(b => {
    const trimmed = b.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("<h3") || trimmed.startsWith("<h4") || trimmed.startsWith("<ul") || trimmed.startsWith("<ol") || trimmed.startsWith("<pre") || trimmed.startsWith("<blockquote")) {
      return trimmed;
    }
    return `<p>${trimmed.replace(/\n/g, "<br>")}</p>`;
  }).join("\n");

  return html;
}

function getChatModelLabel() {
  if (!aiConfig) return "AI Model";
  const p = aiConfig.provider;
  if (p === "nvidia") {
    const raw = aiConfig.nvidiaModel || "nemotron-3.5-lightning";
    const shortName = raw.includes("/") ? raw.split("/")[1] : raw;
    return `NVIDIA: ${shortName}`;
  }
  if (p === "gemini") return `Gemini: ${aiConfig.geminiModel || "Flash"}`;
  if (p === "anthropic") return `Claude: ${aiConfig.anthropicModel || "Haiku"}`;
  if (p === "openai") return `OpenAI: ${aiConfig.openaiModel || "GPT-4o"}`;
  if (p === "openrouter") {
    const raw = aiConfig.openrouterModel || "Cloud";
    const shortName = raw.includes("/") ? raw.split("/")[1] : raw;
    return `OpenRouter: ${shortName}`;
  }
  if (p === "ollama") return `Ollama: ${aiConfig.ollamaModel || "Local"}`;
  return "Built-in (Offline)";
}

function renderJobChatTab() {
  if (!selectedJob) return;

  const jobId = selectedJob.id || `${selectedJob.company}_${selectedJob.title}`;
  const { active, data } = getActiveJobSession(jobId);
  const history = active?.messages || [];

  const fitScore = Number(selectedJob.analysis?.overallScore ?? selectedJob.fit_score ?? 0);
  const company = selectedJob.company || "Company";
  const role = selectedJob.title || selectedJob.role || "Role";

  studioContent.innerHTML = `
    <div class="job-chat-wrapper">
      <!-- Header with context, session switcher & actions -->
      <div class="job-chat-header">
        <div class="job-chat-header-title">
          <div>
            <h3>
              <span>🤖 Job AI Assistant</span>
              <span class="meta-pill" style="font-size: 11px; padding: 2px 8px; background: rgba(56, 189, 248, 0.15); border-color: rgba(56, 189, 248, 0.35); color: #38bdf8;">
                ${escapeHtml(company)} · ${escapeHtml(role)}
              </span>
              <button class="meta-pill" id="btnChatSwitchModel" style="font-size: 11px; padding: 2px 8px; cursor: pointer; background: rgba(52, 211, 153, 0.12); border-color: rgba(52, 211, 153, 0.3); color: #34d399; display: inline-flex; align-items: center; gap: 4px;" title="Click to view or change AI model in AI Settings">
                ⚡ ${escapeHtml(getChatModelLabel())} <span style="font-size: 9px; opacity: 0.7;">⚙️</span>
              </button>
            </h3>
            <div class="job-chat-header-sub" style="margin-top: 3px;">
              Grounded in candidate <b>${escapeHtml(activeProfile?.name || "Candidate")}</b> and the full job description · <b>${hasTailoredCvScore(selectedJob) ? `CV match ${selectedJob.tailored_score}%` : `Profile fit ${fitScore}%`}</b>
            </div>
          </div>
        </div>
        <div class="job-chat-session-bar">
          <div class="job-chat-session-select-wrapper">
            <span style="font-size: 11px; color: var(--text-tertiary); font-weight: 500;">Session:</span>
            <select id="selectJobChatSession" class="job-chat-session-select" title="Switch between saved chat threads for this role">
              ${(data.sessions || []).map(s => `
                <option value="${s.id}" ${s.id === data.activeSessionId ? "selected" : ""}>
                  ${escapeHtml(s.title || "Chat")} (${(s.messages || []).length})
                </option>
              `).join("")}
            </select>
          </div>
          <button class="btn-secondary" id="btnNewJobChatSession" style="font-size: 11px; padding: 4px 10px;" title="Start a fresh chat thread for this role">＋ New Chat</button>
          <button class="btn-secondary" id="btnClearJobChat" style="font-size: 11px; padding: 4px 8px;" title="Clear current session messages">🧹 Clear</button>
          ${(data.sessions || []).length > 1 ? `
            <button class="btn-secondary" id="btnDeleteJobChatSession" style="font-size: 11px; padding: 4px 8px; color: var(--danger-color, #ef4444);" title="Delete current chat session">🗑️</button>
          ` : ""}
        </div>
      </div>

      <!-- Quick Prompt Chips -->
      <div class="job-chat-chips-container">
        <span class="job-chat-chip-label">Quick Prompts:</span>
        <button class="job-chat-chip" data-prompt="Why do I want this job? Explain my authentic motivation, heart, and curiosity for this company's scale.">💡 Why I Want This Job (Heart & Motivation)</button>
        <button class="job-chat-chip" data-prompt="What are the top 3 interview questions likely to be asked for this position, and how should I answer them using the STAR method based on my experience?">🎯 Top Interview Questions & STAR Answers</button>
        <button class="job-chat-chip" data-prompt="Draft a personalized LinkedIn outreach note (under 75 words) to the hiring manager for this role.">✉️ Recruiter LinkedIn Outreach Note</button>
        <button class="job-chat-chip" data-prompt="Prepare my ready-to-paste answers for screening questions: right to work/visa, notice period, salary expectation, and hybrid willingness.">❓ Answers to Screening Questions</button>
        <button class="job-chat-chip" data-prompt="What are the potential skill gaps between my CV and this JD, and how can I confidently address them in the interview?">🔍 Address Skill Gaps with Confidence</button>
        <button class="job-chat-chip" data-prompt="What is a strong salary and compensation negotiation strategy for this role based on market rates and my target?">💰 Salary & Negotiation Strategy</button>
      </div>

      <!-- Messages Stream -->
      <div class="job-chat-messages" id="jobChatMessages">
        ${history.length === 0 ? `
          <div class="chat-msg chat-msg-assistant">
            <div class="chat-msg-header">
              <span class="chat-copilot-tag">🤖 Job AI Assistant · Ready</span>
              <span style="font-size: 11px; color: var(--text-tertiary);">Role Context Active</span>
            </div>
            <div class="chat-msg-content">
              <p>Hello! I am your dedicated <b>Job Application & Interview Co-Pilot</b> for <b>${escapeHtml(role)}</b> at <b>${escapeHtml(company)}</b>.</p>
              <p>I have analyzed the complete job description against candidate <b>${escapeHtml(activeProfile?.name || "Candidate")}</b>'s profile and tailored application documents. Ask me anything about this role—I can help you:</p>
              <ul>
                <li>Draft authentic answers explaining <b>why you want this job</b> and why you are the best fit</li>
                <li>Anticipate <b>interview questions</b> with STAR model answers tailored to your real projects</li>
                <li>Write punchy <b>LinkedIn recruiter messages</b> ready to copy and send</li>
                <li>Tackle tough <b>application questionnaire</b> fields (visa, notice, compensation)</li>
              </ul>
              <p><i>Click any of the quick prompts above or type your question below. Every response includes a <b>1-click "📋 Copy Response"</b> button so you can paste it anywhere!</i></p>
            </div>
          </div>
        ` : history.map((msg, idx) => {
          if (msg.role === "user") {
            return `
              <div class="chat-msg chat-msg-user">
                <div>${escapeHtml(msg.content)}</div>
              </div>
            `;
          } else {
            return `
              <div class="chat-msg chat-msg-assistant">
                <div class="chat-msg-header">
                  <span class="chat-copilot-tag">🤖 Job Copilot</span>
                  <button class="chat-copy-btn" data-chat-idx="${idx}">📋 Copy Response</button>
                </div>
                <div class="chat-msg-content">
                  ${formatMarkdownToHtml(msg.content)}
                </div>
              </div>
            `;
          }
        }).join("")}
      </div>

      <!-- Input Bar -->
      <div class="job-chat-input-bar">
        <textarea id="jobChatInput" class="job-chat-textarea" placeholder="Ask anything about this role (e.g. 'How should I explain my Docker experience for this role?', 'Make the outreach note more casual')..."></textarea>
        <button id="btnSendJobChat" class="job-chat-send-btn">
          <span>➤ Send</span>
        </button>
      </div>
    </div>
  `;

  // Attach event listeners
  const messagesCont = document.getElementById("jobChatMessages");
  if (messagesCont) {
    messagesCont.scrollTop = messagesCont.scrollHeight;
  }

  // Hook up copy buttons
  document.querySelectorAll(".chat-copy-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.getAttribute("data-chat-idx") || "-1", 10);
      if (idx >= 0 && history[idx]) {
        navigator.clipboard.writeText(history[idx].content);
        btn.textContent = "✓ Copied!";
        btn.classList.add("copied");
        showToast("✨ Response copied to clipboard!");
        setTimeout(() => {
          btn.textContent = "📋 Copy Response";
          btn.classList.remove("copied");
        }, 2000);
      }
    });
  });

  // Hook up chip buttons
  document.querySelectorAll(".job-chat-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const promptText = chip.getAttribute("data-prompt");
      if (promptText) {
        sendJobChatMessage(promptText);
      }
    });
  });

  // Hook up Session Selector
  document.getElementById("selectJobChatSession")?.addEventListener("change", (e) => {
    const targetSessionId = e.target.value;
    switchJobChatSession(jobId, targetSessionId);
    renderJobChatTab();
  });

  // Hook up New Session
  document.getElementById("btnNewJobChatSession")?.addEventListener("click", () => {
    createNewJobChatSession(jobId);
    renderJobChatTab();
    showToast("Started a new chat session.");
  });

  // Hook up Delete Session
  document.getElementById("btnDeleteJobChatSession")?.addEventListener("click", () => {
    deleteJobChatSession(jobId, active.id);
    renderJobChatTab();
    showToast("Chat session deleted.");
  });

  // Hook up Clear Chat in active session
  document.getElementById("btnClearJobChat")?.addEventListener("click", () => {
    clearJobChatSession(jobId, active.id);
    renderJobChatTab();
    showToast("Chat history cleared for this session.");
  });

  // Hook up Send
  const chatInput = document.getElementById("jobChatInput");
  const sendBtn = document.getElementById("btnSendJobChat");

  sendBtn?.addEventListener("click", () => {
    const text = chatInput?.value?.trim();
    if (text) {
      sendJobChatMessage(text);
    }
  });

  chatInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const text = chatInput.value?.trim();
      if (text) {
        sendJobChatMessage(text);
      }
    }
  });

  document.getElementById("btnChatSwitchModel")?.addEventListener("click", openAiModal);
  messagesCont?.querySelectorAll(".btn-chat-switch-model, [data-action='open-ai-modal']").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      openAiModal();
    });
  });
}

async function sendJobChatMessage(text) {
  if (!selectedJob || !text.trim()) return;

  const jobId = selectedJob.id || `${selectedJob.company}_${selectedJob.title}`;
  const { active } = getActiveJobSession(jobId);

  // Add user message to persistent storage
  appendJobChatMessage(jobId, active.id, { role: "user", content: text.trim(), time: Date.now() });

  // Clear input and re-render with loading state
  renderJobChatTab();

  const messagesCont = document.getElementById("jobChatMessages");
  const sendBtn = document.getElementById("btnSendJobChat");
  const chatInput = document.getElementById("jobChatInput");

  if (sendBtn) sendBtn.disabled = true;
  if (chatInput) chatInput.disabled = true;

  // Append temporary loading bubble
  const loadingDiv = document.createElement("div");
  loadingDiv.className = "chat-msg chat-msg-assistant";
  loadingDiv.id = "chatLoadingBubble";
  loadingDiv.innerHTML = `
    <div class="chat-msg-header">
      <span class="chat-copilot-tag">🤖 Job Copilot</span>
      <span style="font-size: 11px; color: var(--text-tertiary);">Analyzing role & candidate context...</span>
    </div>
    <div class="chat-msg-content">
      <div class="chat-loading-dots">
        <span class="chat-loading-dot"></span>
        <span class="chat-loading-dot"></span>
        <span class="chat-loading-dot"></span>
      </div>
    </div>
  `;
  messagesCont?.appendChild(loadingDiv);
  if (messagesCont) messagesCont.scrollTop = messagesCont.scrollHeight;

  try {
    // Filter clean history for context without broken error banners
    const cleanHistory = (active.messages || [])
      .slice(0, -1)
      .filter(m => !m.content.startsWith("> ⚠️") && !m.content.includes("Model Response Stalled") && !m.content.includes("Connection error occurred"))
      .slice(-8);

    const res = await fetch("/api/job-chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: selectedJob.id,
        message: text.trim(),
        history: cleanHistory,
        job: {
          company: selectedJob.company,
          title: selectedJob.title || selectedJob.role,
          location: selectedJob.location,
          salary: selectedJob.salary,
          full_jd: selectedJob.full_jd || selectedJob.summary || "",
          key_skills: selectedJob.key_skills || [],
          cv_file: selectedJob.cv_file || "",
          cover_file: selectedJob.cover_file || "",
          sponsorship_status: selectedJob.sponsorship_status,
          sponsor_verified: selectedJob.sponsor_verified,
          analysis: selectedJob.analysis
        }
      })
    });

    const data = await res.json();
    if (data.success && data.reply) {
      appendJobChatMessage(jobId, active.id, { role: "assistant", content: data.reply, time: Date.now() });
      if (data.aiError) {
        showToast(`⚠️ ${data.aiError.title}: Click model badge to switch.`, "warning");
      }
    } else {
      appendJobChatMessage(jobId, active.id, { role: "assistant", content: `⚠️ ${data.error || "Could not generate a response. Please try again."}`, time: Date.now() });
    }
  } catch (err) {
    console.error("Job chat error:", err);
    appendJobChatMessage(jobId, active.id, { role: "assistant", content: "⚠️ Connection error occurred while communicating with the assistant.", time: Date.now() });
  } finally {
    renderJobChatTab();
    setTimeout(() => {
      document.getElementById("jobChatInput")?.focus();
    }, 50);
  }
}

function updateTailorBtnLabel() {
  const txt = document.getElementById("btnTailorText");
  const deepText = document.getElementById("btnDeepTailorText");
  const spinner = document.getElementById("tailorSpinner");
  const wandSvg = document.getElementById("tailorWandSvg");
  if (spinner) spinner.style.display = "none";
  if (wandSvg) wandSvg.style.display = "inline-block";
  if (txt) txt.textContent = "Tailor Resume";
  if (deepText) deepText.textContent = "Deep Tailor";
}

let isTailoringActive = false;
let tailoringTarget = null;

function tailoringForSelection() {
  return isTailoringActive && tailoringTarget?.jobId === selectedJob?.id && tailoringTarget?.profileId === activeProfile?.id;
}
let tailoringStepTimers = [];
let tailoringStartedAt = 0;

function clearTailoringStepTimers() {
  tailoringStepTimers.forEach(t => clearTimeout(t));
  tailoringStepTimers = [];
}

function getTailoringProgressStep() {
  const elapsedMs = tailoringStartedAt ? Date.now() - tailoringStartedAt : 0;
  if (elapsedMs < 1200) return 1;
  if (elapsedMs < 2800) return 2;
  if (elapsedMs < 4800) return 3;
  return 4;
}

function renderTailoringProgressCard() {
  if (!tailoringForSelection()) return;
  const isDeep = tailoringTarget.deepTailor;
  const currentStep = getTailoringProgressStep();
  const stepClass = step => step < currentStep ? "completed" : (step === currentStep ? "active" : "");
  const stepMarker = step => step < currentStep ? "✓" : String(step);

  studioContent.innerHTML = `
    <div class="tailoring-loader-card">
      <div class="tailoring-pulse-icon">✨</div>
      <div class="tailoring-loader-title">${isDeep ? "Rewriting your CV" : "Tailoring your CV"}</div>
      <div class="tailoring-loader-subtitle"><b>${escapeHtml(selectedJob.title)}</b> at <b>${escapeHtml(selectedJob.company)}</b></div>
      <div class="apple-progress-bar">
        <div class="apple-progress-bar-fill"></div>
      </div>
      <div class="tailoring-steps-list">
        <div class="tailoring-step-item ${stepClass(1)}" id="tailorStep1">
          <span class="tailoring-step-bullet">${stepMarker(1)}</span>
          <span>Analyzing job description & ATS requirements</span>
        </div>
        <div class="tailoring-step-item ${stepClass(2)}" id="tailorStep2">
          <span class="tailoring-step-bullet">${stepMarker(2)}</span>
          <span>${isDeep ? "Applying your instructions" : "Finding relevant experience and skills"}</span>
        </div>
        <div class="tailoring-step-item ${stepClass(3)}" id="tailorStep3">
          <span class="tailoring-step-bullet">${stepMarker(3)}</span>
          <span>Drafting your CV and cover letter</span>
        </div>
        <div class="tailoring-step-item ${stepClass(4)}" id="tailorStep4">
          <span class="tailoring-step-bullet">${stepMarker(4)}</span>
          <span>Formatting the CV and checking job match</span>
        </div>
      </div>
    </div>
  `;

  const updateProgressCard = () => {
    if (!tailoringForSelection()) return;
    const step = getTailoringProgressStep();
    for (let index = 1; index <= 4; index++) {
      const item = document.getElementById(`tailorStep${index}`);
      if (!item) continue;
      item.className = `tailoring-step-item ${index < step ? "completed" : (index === step ? "active" : "")}`;
      const bullet = item.querySelector(".tailoring-step-bullet");
      if (bullet) bullet.textContent = index < step ? "✓" : String(index);
    }
  };

  clearTailoringStepTimers();
  const elapsedMs = tailoringStartedAt ? Date.now() - tailoringStartedAt : 0;
  [1200, 2800, 4800].forEach(threshold => {
    const remainingMs = threshold - elapsedMs;
    if (remainingMs > 0) {
      tailoringStepTimers.push(setTimeout(updateProgressCard, remainingMs));
    }
  });
}

async function tailorCurrentJob(force = true, isDeepTailor = false, bypassPolicy = false, conflictResolution = "", conflictPlan = "") {
  if (!selectedJob || isTailoringActive) return;

  const job = selectedJob;
  const profileId = activeProfile?.id;
  const sameSelection = () => selectedJob?.id === job.id && activeProfile?.id === profileId;
  tailoringTarget = { jobId: job.id, profileId, deepTailor: isDeepTailor };

  isTailoringActive = true;
  tailoringStartedAt = Date.now();
  clearTailoringStepTimers();

  const deepButton = document.getElementById("btnDeepTailor");
  const btnTailorText = document.getElementById(isDeepTailor ? "btnDeepTailorText" : "btnTailorText");
  const tailorSpinner = document.getElementById("tailorSpinner");
  const tailorWandSvg = document.getElementById("tailorWandSvg");
  const btnEmptyTailor = document.getElementById("btnEmptyTailor");
  const btnEmptyTailorText = document.getElementById("btnEmptyTailorText");

  btnTailor.disabled = true;
  if (deepButton) deepButton.disabled = true;
  if (btnEmptyTailor) {
    btnEmptyTailor.disabled = true;
    if (btnEmptyTailorText) btnEmptyTailorText.textContent = "Tailoring in progress...";
  }
  if (!isDeepTailor && tailorSpinner) tailorSpinner.style.display = "inline-block";
  if (!isDeepTailor && tailorWandSvg) tailorWandSvg.style.display = "none";
  if (btnTailorText) {
    btnTailorText.textContent = isDeepTailor ? "Deep Tailoring..." : "Tailoring...";
  }

  // Switch to CV tab visually without triggering async renderCVTab() fetch
  currentTab = "tab-cv";
  document.querySelectorAll(".tab-btn").forEach(t => {
    t.classList.toggle("active", t.dataset.tab === "tab-cv");
  });

  // Render Apple HIG Live Progress Card immediately (for both first generation and re-tailoring)
  renderTailoringProgressCard();

  try {
    const res = await fetch("/api/tailor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: job.id,
        profileId,
        company: job.company,
        role: job.title,
        location: job.location,
        fullJd: job.full_jd || job.summary || "",
        keySkills: job.key_skills || [],
        force: Boolean(force),
        deepTailor: isDeepTailor,
        bypassPolicy: Boolean(bypassPolicy),
        ...(conflictResolution ? { conflictResolution } : {}),
        ...(conflictPlan ? { conflictPlan } : {})
      })
    });

    const data = await res.json();
    if (data.success) {
      clearTailoringStepTimers();
      isTailoringActive = false;

      const updatedJob = {
        ...job,
        status: data.status || "drafted",
        cv_file: data.cvPath,
        cover_file: data.coverPath,
        cv_english_file: data.cvEnglishPath || "",
        cover_english_file: data.coverEnglishPath || "",
        resume_language: data.language,
        resume_language_name: data.languageName,
        fit_score: data.tailored_score ?? data.fit_score,
        baseline_score: data.baseline_score,
        base_cv_score: data.base_cv_score,
        tailored_score: data.tailored_score,
        ats_score_check: data.ats_score_check,
        cv_quality: data.cv_quality,
        cv_english_quality: data.cv_english_quality,
        is_deep_tailored: data.is_deep_tailored ?? isDeepTailor,
        tailor_report: data.tailorReport,
        analysis: data.analysis || job.analysis,
        baseline_analysis: data.baselineAnalysis || job.baseline_analysis,
      };
      const jobs = profileJobsCache[profileId] || (activeProfile?.id === profileId ? allJobs : []);
      const cachedJob = jobs.find(item => item.id === job.id) || job;
      Object.assign(cachedJob, { ...updatedJob, user_instructions: cachedJob.user_instructions });
      if (activeProfile?.id === profileId) renderJobs({ preserveScroll: true });
      if (sameSelection()) {
        activeTailoredData = { ...data, jobId: job.id, profileId };
        selectJob(cachedJob);
      }
      const scoreNote = Number.isFinite(data.base_cv_score) && Number.isFinite(data.tailored_score)
        ? ` (Base CV ${data.base_cv_score}% · Tailored CV ${data.tailored_score}%)`
        : ` (${updatedJob.fit_score}% Match)`;
      
      const r = data.tailorReport;
      let toastMsg = "";
      if (r?.engineNotice) {
        const addedMsg = r.skillsAdded && r.skillsAdded.length ? ` · Aligned ${r.skillsAdded.length} skills` : "";
        const desigMsg = r.designation ? ` (${r.designation})` : "";
        toastMsg = `${r.engineNotice}: ${job.company}${desigMsg}${scoreNote}${addedMsg}!`;
      } else {
        const deepTag = updatedJob.is_deep_tailored ? "Deep AI Matched " : "";
        toastMsg = `✨ ${deepTag}ATS CV & Cover Letter generated for ${job.company}${scoreNote}!`;
      }
      const unplaced = r?.unplacedExperienceKeywords || [];
      const review = r?.instructionChecks?.find(check => check.status === "needs_review");
      showToast(data.cv_quality?.status === "needs_review"
        ? "CV saved for review. Open CV quality to see the checks."
        : data.ats_score_check?.outcome === "kept_base"
        ? `The rewrite scored lower. Kept the base CV at ${data.base_cv_score}%.`
        : r?.deepRewriteStatus === "fallback" ? r.engineNotice : review ? `Review this instruction in the draft: ${review.instruction}.`
        : unplaced.length ? `${r?.declaredSkills?.length ? "Included your declared skills. " : ""}No existing work task supported: ${unplaced.join(", ")}.` : toastMsg);
    } else {
      clearTailoringStepTimers();
      isTailoringActive = false;
      const isConflictPopup = !conflictResolution && data.code === "instruction_conflict";
      const needsDecisionPopup = isConflictPopup || (!bypassPolicy && (data.code === "policy_bypass_required" || data.code === "ats_score_regression"));
      if (needsDecisionPopup && sameSelection() && typeof window.openPolicyDecisionModal === "function") {
        if (job.cv_file) {
          await renderCVTab();
        } else if (isConflictPopup) {
          studioContent.innerHTML = `
            <div class="tailoring-loader-card">
              <div class="tailoring-pulse-icon">⚖️</div>
              <div class="tailoring-loader-title">Combine or Choose Conflicting Instructions</div>
              <div class="tailoring-loader-subtitle">${escapeHtml(data.combinedSummary || data.error || "Choose the AI Combined Solution or pick one rule.")}</div>
              <div style="display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-top: 14px;">
                <button class="btn-secondary btn-action" onclick="tailorCurrentJob(true, ${isDeepTailor}, ${Boolean(bypassPolicy)}, 'keep_global')">
                  <span>Keep Global Rule</span>
                </button>
                <button class="btn-secondary btn-action" onclick="tailorCurrentJob(true, ${isDeepTailor}, ${Boolean(bypassPolicy)}, 'use_job')">
                  <span>Use Job-Specific Rule</span>
                </button>
                <button class="btn-primary btn-action" onclick="tailorCurrentJob(true, ${isDeepTailor}, ${Boolean(bypassPolicy)}, 'combine')">
                  <span>Use AI Combined Solution</span>
                </button>
              </div>
            </div>
          `;
        } else {
          studioContent.innerHTML = `
            <div class="tailoring-loader-card">
              <div class="tailoring-pulse-icon">⚠️</div>
              <div class="tailoring-loader-title">Confirmation Required</div>
              <div class="tailoring-loader-subtitle">${escapeHtml(data.error || "Please confirm whether to bypass the authoring policy.")}</div>
              <button class="btn-primary btn-action" onclick="tailorCurrentJob(true, ${isDeepTailor}, true)" style="margin-top: 14px;">
                <span>Apply &amp; Bypass Policy</span>
              </button>
            </div>
          `;
        }
        window.openPolicyDecisionModal({
          jobId: job.id,
          profileId,
          isDeepTailor,
          bypassPolicy: Boolean(bypassPolicy),
          conflictResolution: conflictResolution || "",
          conflictPlan: conflictPlan || "",
          code: data.code,
          title: data.title,
          message: data.error,
          plan: data.plan,
          combinedSummary: data.combinedSummary || "",
          conflicts: data.conflicts,
          reasons: data.reasons,
          atsNotice: data.atsNotice,
        });
      } else {
        showToast(data.error || "Failed to tailor application");
        if (sameSelection() && data.code === "ats_score_regression" && job.cv_file) {
          await renderCVTab();
        } else if (sameSelection()) studioContent.innerHTML = `
          <div class="tailoring-loader-card" style="border-color: rgba(239, 68, 68, 0.45);">
            <div class="tailoring-pulse-icon" style="background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.4); color: #ef4444;">⚠️</div>
            <div class="tailoring-loader-title">Tailoring Could Not Complete</div>
            <div class="tailoring-loader-subtitle">${escapeHtml(data.error || "An error occurred while generating the resume.")}</div>
            <button class="btn-primary btn-action" onclick="tailorCurrentJob(true, ${isDeepTailor})" style="margin-top: 14px;">
              <span>↺ Retry Tailoring</span>
            </button>
          </div>
        `;
      }
    }
  } catch (err) {
    console.error(err);
    clearTailoringStepTimers();
    isTailoringActive = false;
    showToast("Error during tailoring");
    if (sameSelection()) studioContent.innerHTML = `
      <div class="tailoring-loader-card" style="border-color: rgba(239, 68, 68, 0.45);">
        <div class="tailoring-pulse-icon" style="background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.4); color: #ef4444;">⚠️</div>
        <div class="tailoring-loader-title">Network or Engine Error</div>
        <div class="tailoring-loader-subtitle">Could not connect to the tailoring service. Please try again.</div>
        <button class="btn-primary btn-action" onclick="tailorCurrentJob(true, ${isDeepTailor})" style="margin-top: 14px;">
          <span>↺ Retry Tailoring</span>
        </button>
      </div>
    `;
  } finally {
    clearTailoringStepTimers();
    isTailoringActive = false;
    tailoringStartedAt = 0;
    tailoringTarget = null;
    if (btnEmptyTailor) btnEmptyTailor.disabled = false;
    btnTailor.disabled = false;
    if (deepButton) deepButton.disabled = false;
    updateTailorBtnLabel();
  }
}

async function downloadPDF(type, saveToDownloads = true) {
  if (!selectedJob) return;
  const filename = currentPdfFilename(type);
  const shortExportName = type === "cover"
    ? `${safePdfPart(activeProfile?.name, "candidate")}_coverletter.pdf`
    : `${safePdfPart(activeProfile?.name, "candidate")}_CV.pdf`;
  const profileId = activeProfile?.id;
  const jobId = selectedJob.id;
  const { path: docPath } = applicationDocument(type);
  if (!docPath) {
    showToast("Please tailor the application first.");
    return;
  }

  const editor = document.getElementById(`latexTextarea_${type}`);
  let codeToCompile = editor?.value?.trim() ? editor.value : "";
  const saveEditor = editor && window[`__saveLatexEditor_${type}`];
  let editorSaveFailed = false;

  showToast(saveToDownloads ? "Preparing document export…" : "Preparing PDF preview…");

  try {
    if (typeof saveEditor === "function") {
      editorSaveFailed = await saveEditor() === false;
    }
    if (!codeToCompile) {
      const docRes = await fetch(`/api/document?path=${encodeURIComponent(docPath)}&_t=${Date.now()}`, { cache: "no-store" });
      const docData = await docRes.json();
      if (!docRes.ok || !docData.content) {
        showToast("Could not read the LaTeX source file.");
        return;
      }
      codeToCompile = docData.content;
    }

    const compileRes = await fetch("/api/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ latexCode: codeToCompile, filename, kind: type, profileId, jobId })
    });
    const result = await compileRes.json();

    if (!compileRes.ok || !result.success || !result.repoPath) {
      const error = `PDF compilation failed. ${result.error || "Check the LaTeX source."}`;
      if (!saveToDownloads || editorSaveFailed) {
        showToast(editorSaveFailed ? `${error} The source edits are still unsaved.` : error);
        return;
      }

      const sourceName = shortExportName.replace(/\.pdf$/i, ".tex");
      try {
        const sourceRes = await fetch("/api/save-to-downloads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: docPath, filename: sourceName, open: false, overwrite: false })
        });
        const sourceData = await sourceRes.json();
        if (!sourceRes.ok || !sourceData.success) throw new Error(sourceData.error || "Could not save the source.");
        showToast(`${error} LaTeX source saved to Downloads as ${sourceData.filename || sourceName}.`);
      } catch (err) {
        showToast(`${error} Could not save the LaTeX source to Downloads. ${err.message || err}`);
      }
      return;
    }

    const checks = result.atsValidation?.instructionChecks;
    if (checks?.length && activeProfile?.id === profileId && selectedJob?.id === jobId && selectedJob.tailor_report) {
      selectedJob.tailor_report.pdfInstructionChecks = checks;
    }
    const validation = result.atsValidation;
    const validationMessage = validation?.status === "warning"
      ? ` ATS text check found warnings. ${(validation.warnings || []).join(" ")}`
      : validation?.status === "unavailable"
        ? " ATS text verification was unavailable."
        : validation?.status === "passed"
          ? ` PDF text${checks?.length ? ` and ${checks.length} instruction checks` : " extraction checks"} passed.`
          : "";

    let exportedFilename = "";
    if (saveToDownloads) {
      const exportName = shortExportName;
      const save = overwrite => fetch("/api/save-to-downloads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: result.repoPath, filename: exportName, open: false, overwrite })
      });
      try {
        let saveRes = await save(false);
        if (saveRes.status === 409) {
          if (!window.confirm(`Replace ${exportName} in Downloads?`)) {
            showToast("Download cancelled. The existing file was kept.");
            return;
          }
          saveRes = await save(true);
        }
        const saveData = await saveRes.json();
        if (!saveRes.ok || !saveData.success) throw new Error(saveData.error || "Could not copy the file.");
        exportedFilename = saveData.filename || exportName;
      } catch (err) {
        showToast(`PDF compiled, but could not be saved to Downloads. ${err.message || err}${validationMessage}`);
        return;
      }
    }

    const savedMessage = exportedFilename ? `PDF saved to Downloads as ${exportedFilename}.` : "";
    try {
      const openRes = await fetch("/api/open-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: result.repoPath })
      });
      const openData = await openRes.json();
      if (!openRes.ok || !openData.success) throw new Error(openData.error || "Could not open the PDF.");
      showToast(`${savedMessage || "PDF opened."}${validationMessage}`);
    } catch (err) {
      showToast(`${savedMessage || "PDF compiled."} Could not open it in the system viewer. ${err.message || err}${validationMessage}`);
    }
  } catch (err) {
    console.error("PDF export error:", err);
    showToast(`Document export failed. ${err.message || err}`);
  }
}

async function openInPreview(type) {
  // Compile the selected source each time so preview shows the current edition.
  await downloadPDF(type, false);
}

async function revealInFinder(type) {
  if (!selectedJob) return;
  const { path: docPath } = applicationDocument(type);
  if (!docPath) {
    showToast("Please tailor the application first.");
    return;
  }
  const filename = currentPdfFilename(type);
  const folder = type === "cover" ? "cover_letters" : "cv";
  const pdfPath = `${folder}/${filename}`;

  try {
    const res = await fetch("/api/reveal-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: pdfPath })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      const sourceRes = await fetch("/api/reveal-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: docPath })
      });
      if (!sourceRes.ok || !(await sourceRes.json()).success) throw new Error("Document file unavailable.");
    }
    showToast("Shown in the system file browser");
  } catch {
    showToast("Could not show the file in its folder");
  }
}

async function updatePostingStatus(job, status) {
  const profileId = activeProfile?.id;
  const res = await fetch("/api/status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jobId: job.id,
      profileId,
      company: job.company,
      role: job.title || job.role,
      status,
      url: job.url || ""
    })
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error || "Could not update the application status.");
  }

  const sameProfile = activeProfile?.id === profileId;
  const jobs = profileJobsCache[profileId] || (sameProfile ? allJobs : []);
  const cachedJob = jobs.find(item => item.id === job.id) || job;
  const statusFields = { status: data.status ?? status, ignored: (data.status ?? status) === "ignored" };
  Object.assign(cachedJob, statusFields);
  if (sameProfile) {
    if (selectedJob?.id === job.id) {
      Object.assign(selectedJob, statusFields);
      updateApplicationStatusControls(selectedJob);
    }
    renderJobs({ preserveScroll: true });
    updateBadgeCounts();
  }
}

async function markCurrentJobApplied() {
  const job = selectedJob;
  if (!job) return;

  const newStatus = job.status === "applied" ? "new" : "applied";
  try {
    await updatePostingStatus(job, newStatus);
    showToast(newStatus === "applied" ? "Job marked as applied." : "Job unmarked as applied.");
  } catch (err) {
    showToast(err.message || "Error updating application status");
  }
}

async function toggleCurrentJobIgnored(targetJob = null) {
  const job = targetJob || selectedJob;
  if (!job) return;

  const isCurrentlyIgnored = job.status === "ignored" || Boolean(job.ignored);
  const wasDrafted = Boolean(job.cv_file || job.cvFile);
  const newStatus = isCurrentlyIgnored ? (wasDrafted ? "drafted" : "new") : "ignored";

  try {
    await updatePostingStatus(job, newStatus);
    showToast(newStatus === "ignored" ? "Job moved to Ignored." : "Job restored to the feed.");
  } catch (err) {
    showToast(err.message || "Error updating ignore status");
  }
}

function copyOutreachMessage() {
  if (!selectedJob) return;
  const name = activeProfile?.name || "Candidate";
  const headline = activeProfile?.headline || "Platform Engineer";
  const loc = activeProfile?.location || "the UK";

  const msg = `Hi [Hiring Team / Recruiter],\n\nI saw ${selectedJob.company} is hiring for a ${selectedJob.title} in ${selectedJob.location} and wanted to reach out directly. I am a ${headline} based in ${loc}.\n\nI have submitted my application through the portal, and would welcome a brief conversation if you have time this week.\n\nBest regards,\n${name}`;
  navigator.clipboard.writeText(msg);
  showToast("Outreach message copied!");
}

function renderSponsorRegistryStatus(status = {}) {
  if (!sponsorRegistryStatus) return;
  const fetched = status.fetchedAt ? new Date(status.fetchedAt).toLocaleString() : "not downloaded yet";
  sponsorRegistryStatus.textContent = `${Number(status.count || 0).toLocaleString()} register rows · updated ${fetched}`;
}

function renderNewSponsorRegistryStatus(status = {}) {
  if (!newSponsorRegistryStatus) return;
  if (!status || !status.count) {
    newSponsorRegistryStatus.textContent = "Newly approved sponsors (30d): none loaded.";
    return;
  }
  const fetched = status.fetchedAt ? new Date(status.fetchedAt).toLocaleDateString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "just now";
  newSponsorRegistryStatus.textContent = `✨ ${Number(status.count || 0).toLocaleString()} newly approved UK sponsors (last 30 days) · updated ${fetched}`;
}

function renderSourceStatus(search) {
  if (!sourceRunStatus || !search) return;
  const reports = search.sources || [];
  const completed = search.completedAt ? new Date(search.completedAt).toLocaleString() : "just now";
  const totalFound = reports.reduce((sum, source) => sum + Number(source.found || 0), 0);
  sourceRunStatus.innerHTML = `
    <b>Last search · ${escapeHtml(completed)}</b>
    <div>${totalFound} returned · ${Number(search.addedCount || 0)} new · ${Number(search.enrichedCount || 0)} enriched · ${Number(search.filteredCount || 0)} sponsorship-filtered</div>
    ${reports.map(source => `
      <div class="source-report-row ${source.status}">
        <span>${escapeHtml(source.source)}</span>
        <span>${escapeHtml(source.status)} · ${Number(source.found || 0)} found · ${Number(source.added || 0)} new</span>
        ${(source.reason || source.guidance) ? `<span class="source-report-detail">${escapeHtml([source.reason, source.guidance].filter(Boolean).join(" "))}</span>` : ""}
      </div>`).join("")}
    ${search.sponsorRegistry?.error ? `<div class="source-report-row failed"><span>Sponsor register</span><span>cached/offline</span><span class="source-report-detail">${escapeHtml(search.sponsorRegistry.error)} Refresh the register from Sources when the internet connection is available.</span></div>` : ""}
  `;
}

async function fetchDiagnostics() {
  try {
    const res = await fetch("/api/diagnostics");
    const data = await res.json();
    const issues = data.runtime?.issues || [];
    if (runtimeIssues) {
      runtimeIssues.style.display = issues.length ? "block" : "none";
      runtimeIssues.innerHTML = issues.length
        ? `<b>Installation needs attention</b>${issues.map(issue => `<div>${escapeHtml(issue.message)} ${escapeHtml(issue.guidance)}</div>`).join("")}`
        : "";
    }
    if (data.lastSearch) renderSourceStatus(data.lastSearch);
    if (data.sponsorRegistry) renderSponsorRegistryStatus(data.sponsorRegistry);
    if (data.newSponsors) renderNewSponsorRegistryStatus(data.newSponsors);
  } catch {
    if (runtimeIssues) {
      runtimeIssues.style.display = "block";
      runtimeIssues.textContent = "Diagnostics could not be loaded. Reload the app; if this continues, restart it and check the local server log.";
    }
  }
}

async function fetchSearchConfig() {
  try {
    const res = await fetch("/api/search/config");
    const data = await res.json();
    searchConfig = data.config;
    const sources = searchConfig.sources || {};
    document.getElementById("sourceLinkedin").checked = Boolean(sources.linkedin);
    document.getElementById("sourceFreehire").checked = Boolean(sources.freehire);
    const sourceJobspyEl = document.getElementById("sourceJobspy");
    if (sourceJobspyEl) sourceJobspyEl.checked = Boolean(sources.jobspy);
    document.getElementById("sourceCvLibrary").checked = Boolean(sources.cvLibrary);
    document.getElementById("sourceReed").checked = Boolean(sources.reed);
    document.getElementById("sourceGoogleJobs").checked = Boolean(sources.googleJobs);
    document.getElementById("sourceAdzuna").checked = Boolean(sources.adzuna);
    document.getElementById("sourceJobicy").checked = Boolean(sources.jobicy);
    document.getElementById("sourceArbeitnow").checked = Boolean(sources.arbeitnow);
    document.getElementById("sourceRemotive").checked = Boolean(sources.remotive);
    document.getElementById("sourceGreenhouse").checked = Boolean(sources.greenhouse ?? true);
    document.getElementById("sourceLever").checked = Boolean(sources.lever ?? true);
    document.getElementById("sourceAshby").checked = Boolean(sources.ashby ?? true);
    document.getElementById("customAtsCompanies").value = searchConfig.customAtsCompanies || "";
    document.getElementById("sponsorshipMode").value = searchConfig.sponsorshipMode || "all";

    const updateKeyIndicator = (statusId, inputId, isConfigured, name) => {
      const statusEl = document.getElementById(statusId);
      const inputEl = document.getElementById(inputId);
      if (statusEl) {
        statusEl.textContent = isConfigured ? "✓ Saved" : "Optional";
        statusEl.className = "source-key-status " + (isConfigured ? "saved" : "missing");
      }
      if (inputEl) {
        inputEl.placeholder = isConfigured ? "✓ Configured · leave blank to keep" : `Enter ${name}`;
      }
    };

    updateKeyIndicator("cvLibraryKeyStatus", "cvLibraryApiKey", Boolean(searchConfig.hasCvLibraryKey), "CV-Library API key");
    updateKeyIndicator("reedKeyStatus", "reedApiKey", Boolean(searchConfig.hasReedKey), "Reed API key");
    updateKeyIndicator("serpKeyStatus", "serpApiKey", Boolean(searchConfig.hasSerpApiKey), "SerpAPI key");
    updateKeyIndicator("adzunaIdStatus", "adzunaAppId", Boolean(searchConfig.hasAdzunaCredentials), "Adzuna App ID");
    updateKeyIndicator("adzunaKeyStatus", "adzunaAppKey", Boolean(searchConfig.hasAdzunaCredentials), "Adzuna App Key");

    renderSponsorRegistryStatus(data.sponsorRegistry);
    renderNewSponsorRegistryStatus(data.newSponsors);
  } catch {
    searchConfig = { sponsorshipMode: "all", sources: { linkedin: true, freehire: true, jobicy: true, arbeitnow: false, remotive: true } };
  }
}

async function refreshNewSponsors() {
  if (!btnRefreshNewSponsors) return;
  btnRefreshNewSponsors.disabled = true;
  btnRefreshNewSponsors.textContent = "Refreshing 30d sponsors...";
  try {
    const res = await fetch("/api/sponsors/refresh-new", { method: "POST" });
    const data = await res.json();
    renderNewSponsorRegistryStatus(data.status || data);
    showToast(data.success ? `✨ Loaded ${Number(data.count || 0).toLocaleString()} newly approved UK sponsors from last 30 days` : (data.error || "New sponsor refresh failed"));
    if (data.success) await fetchJobs();
  } catch (err) {
    showToast("Failed to refresh new sponsors");
  } finally {
    btnRefreshNewSponsors.disabled = false;
    btnRefreshNewSponsors.textContent = "✨ Refresh New Sponsors (30d)";
  }
}

async function saveSearchConfig() {
  const payload = {
    sources: {
      linkedin: true,
      freehire: true,
      jobspy: Boolean(document.getElementById("sourceJobspy")?.checked),
      cvLibrary: document.getElementById("sourceCvLibrary").checked,
      reed: document.getElementById("sourceReed").checked,
      googleJobs: document.getElementById("sourceGoogleJobs").checked,
      adzuna: document.getElementById("sourceAdzuna").checked,
      jobicy: document.getElementById("sourceJobicy").checked,
      arbeitnow: document.getElementById("sourceArbeitnow").checked,
      remotive: document.getElementById("sourceRemotive").checked,
      greenhouse: document.getElementById("sourceGreenhouse").checked,
      lever: document.getElementById("sourceLever").checked,
      ashby: document.getElementById("sourceAshby").checked,
    },
    customAtsCompanies: document.getElementById("customAtsCompanies").value,
    sponsorshipMode: document.getElementById("sponsorshipMode").value,
    cvLibraryApiKey: document.getElementById("cvLibraryApiKey").value,
    reedApiKey: document.getElementById("reedApiKey").value,
    serpApiKey: document.getElementById("serpApiKey").value,
    adzunaAppId: document.getElementById("adzunaAppId").value,
    adzunaAppKey: document.getElementById("adzunaAppKey").value,
  };
  const res = await fetch("/api/search/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const data = await res.json();
  if (!data.success) return showToast(data.error || "Could not save search settings");
  searchConfig = data.config;
  ["cvLibraryApiKey", "reedApiKey", "serpApiKey", "adzunaAppId", "adzunaAppKey"].forEach(id => document.getElementById(id).value = "");
  await fetchSearchConfig();
  searchConfigModal.style.display = "none";
  showToast("Search sources saved");
}

async function refreshSponsorRegister() {
  btnRefreshSponsors.disabled = true;
  try {
    const res = await fetch("/api/sponsors/refresh", { method: "POST" });
    const data = await res.json();
    renderSponsorRegistryStatus(data);
    showToast(data.success ? `Verified ${Number(data.count || 0).toLocaleString()} sponsor rows` : (data.error || "Register refresh failed"));
    if (data.success) await fetchJobs();
  } finally {
    btnRefreshSponsors.disabled = false;
  }
}

async function openScheduleModal() {
  if (activeProfile) {
    scheduleCandidateSubtitle.textContent = `${activeProfile.name || "Candidate"} · ${activeProfile.headline || "Profile Track"}`;
  } else {
    scheduleCandidateSubtitle.textContent = "Candidate Profile";
  }

  // Populate optimistic UI immediately so modal opens with 0ms lag
  if (activeProfile?.schedule) {
    const s = activeProfile.schedule;
    const isEn = Boolean(s.enabled);
    schedEnabledToggle.checked = isEn;
    scheduleOptionsContainer.style.opacity = isEn ? "1" : "0.5";
    scheduleOptionsContainer.style.pointerEvents = isEn ? "auto" : "none";
    const m = s.mode || "interval";
    const r = document.querySelector(`input[name="schedMode"][value="${m}"]`);
    if (r) r.checked = true;
    if (m === "daily") {
      schedIntervalSection.style.display = "none";
      schedDailySection.style.display = "block";
    } else {
      schedIntervalSection.style.display = "block";
      schedDailySection.style.display = "none";
    }
    schedIntervalSelect.value = String(s.intervalHours || 4);
    schedDailyTimeInput.value = s.dailyTime || "08:00";
    schedStatusBadge.textContent = isEn ? "Active" : "Paused";
    schedStatusBadge.className = isEn ? "schedule-status-pill" : "schedule-status-pill paused";
  }

  // Reset unchecked apply to all
  schedApplyToAll.checked = false;

  // Open modal instantly
  scheduleModal.style.display = "flex";

  try {
    const profileId = activeProfile ? activeProfile.id : "";
    const res = await fetch(`/api/schedule?profileId=${encodeURIComponent(profileId)}`);
    const data = await res.json();
    const sched = data.activeProfileSchedule || activeProfile?.schedule;

    const isEnabled = Boolean(sched?.enabled);
    schedEnabledToggle.checked = isEnabled;
    scheduleOptionsContainer.style.opacity = isEnabled ? "1" : "0.5";
    scheduleOptionsContainer.style.pointerEvents = isEnabled ? "auto" : "none";

    const mode = sched?.mode || "interval";
    const radio = document.querySelector(`input[name="schedMode"][value="${mode}"]`);
    if (radio) radio.checked = true;

    if (mode === "daily") {
      schedIntervalSection.style.display = "none";
      schedDailySection.style.display = "block";
    } else {
      schedIntervalSection.style.display = "block";
      schedDailySection.style.display = "none";
    }

    schedIntervalSelect.value = String(sched?.intervalHours || 4);
    schedDailyTimeInput.value = sched?.dailyTime || "08:00";

    // Status card
    if (sched?.isRunningNow) {
      schedStatusBadge.textContent = "Searching Now...";
      schedStatusBadge.className = "schedule-status-pill running";
    } else if (isEnabled) {
      schedStatusBadge.textContent = "Active";
      schedStatusBadge.className = "schedule-status-pill";
    } else {
      schedStatusBadge.textContent = "Paused";
      schedStatusBadge.className = "schedule-status-pill paused";
    }

    schedCountdownText.textContent = isEnabled
      ? (sched?.countdown ? `Next run: ${sched.countdown}` : "Next run: calculating...")
      : "Schedule paused";

    if (sched?.lastRunAt) {
      const dt = new Date(sched.lastRunAt);
      schedLastRunText.textContent = dt.toLocaleString(undefined, {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
      });
    } else {
      schedLastRunText.textContent = "Never run yet";
    }

    if (sched?.lastRunResult) {
      schedResultRow.style.display = "flex";
      const resMsg = sched.lastRunResult.status === "error"
        ? `Error: ${sched.lastRunResult.message || "Scrape failed"}`
        : `${sched.lastRunResult.foundCount} jobs found (${sched.lastRunResult.addedCount} newly added)`;
      schedLastResultText.textContent = resMsg;
      schedLastResultText.style.color = sched.lastRunResult.status === "error" ? "var(--apple-red)" : "var(--apple-green)";
    } else {
      schedResultRow.style.display = "none";
    }
  } catch (err) {
    console.error("Failed to load schedule status:", err);
  }
}

let activeSaveScheduleAbortController = null;
let activeTestRunScheduleAbortController = null;

function closeScheduleModal() {
  if (activeSaveScheduleAbortController) {
    try { activeSaveScheduleAbortController.abort(); } catch {}
    activeSaveScheduleAbortController = null;
  }
  if (activeTestRunScheduleAbortController) {
    try { activeTestRunScheduleAbortController.abort(); } catch {}
    activeTestRunScheduleAbortController = null;
  }
  btnSaveSchedule.disabled = false;
  btnSaveSchedule.textContent = "💾 Save Schedule";
  testRunSpinner.style.display = "none";
  testRunLabel.textContent = "⚡ Run Scraper Now (Test)";
  btnTestRunSchedule.disabled = false;
  scheduleModal.style.display = "none";
}

async function saveSchedule() {
  const enabled = schedEnabledToggle.checked;
  const modeRadio = document.querySelector('input[name="schedMode"]:checked');
  const mode = modeRadio ? modeRadio.value : "interval";
  const intervalHours = Number(schedIntervalSelect.value) || 4;
  const dailyTime = schedDailyTimeInput.value || "08:00";
  const applyToAll = schedApplyToAll.checked;

  btnSaveSchedule.disabled = true;
  btnSaveSchedule.textContent = "Saving...";

  if (activeSaveScheduleAbortController) {
    try { activeSaveScheduleAbortController.abort(); } catch {}
  }
  activeSaveScheduleAbortController = new AbortController();
  const timeoutId = setTimeout(() => {
    if (activeSaveScheduleAbortController) activeSaveScheduleAbortController.abort();
  }, 10000);

  try {
    const res = await fetch("/api/schedule", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profileId: activeProfile ? activeProfile.id : undefined,
        enabled,
        mode,
        intervalHours,
        dailyTime,
        applyToAll
      }),
      signal: activeSaveScheduleAbortController.signal
    });
    clearTimeout(timeoutId);
    activeSaveScheduleAbortController = null;
    const data = await res.json();
    if (!data.success) {
      showToast(data.error || "Failed to save schedule");
      return;
    }

    if (activeProfile) {
      activeProfile.schedule = data.schedule;
    }

    applyScheduleUI(data.schedule);
    await checkBackgroundSync();

    scheduleModal.style.display = "none";
    showToast(applyToAll
      ? "⏰ Automated schedule saved and synchronized across ALL profiles!"
      : "⏰ Automated schedule saved for current candidate profile!"
    );
  } catch (err) {
    clearTimeout(timeoutId);
    activeSaveScheduleAbortController = null;
    if (err && err.name === "AbortError") {
      showToast("Schedule save timed out or was cancelled");
    } else {
      showToast("Failed to communicate with scheduler service");
    }
  } finally {
    btnSaveSchedule.disabled = false;
    btnSaveSchedule.textContent = "💾 Save Schedule";
  }
}

async function runScheduleTestNow() {
  testRunSpinner.style.display = "inline-block";
  testRunLabel.textContent = "Searching Live...";
  btnTestRunSchedule.disabled = true;

  if (activeTestRunScheduleAbortController) {
    try { activeTestRunScheduleAbortController.abort(); } catch {}
  }
  activeTestRunScheduleAbortController = new AbortController();
  const timeoutId = setTimeout(() => {
    if (activeTestRunScheduleAbortController) activeTestRunScheduleAbortController.abort();
  }, 35000);

  try {
    const res = await fetch("/api/schedule/run-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profileId: activeProfile ? activeProfile.id : undefined
      }),
      signal: activeTestRunScheduleAbortController.signal
    });
    clearTimeout(timeoutId);
    activeTestRunScheduleAbortController = null;
    const data = await res.json();
    if (data.success) {
      showToast(`⚡ Search complete: ${data.foundCount} roles found (${data.addedCount} newly added)`);
      await fetchJobs();
      await checkBackgroundSync();
      await fetchDiagnostics();
      // Re-populate modal status
      schedLastRunText.textContent = "Just now";
      schedResultRow.style.display = "flex";
      schedLastResultText.textContent = `${data.foundCount} jobs found (${data.addedCount} newly added)`;
      schedLastResultText.style.color = "var(--apple-green)";
      schedCountdownText.textContent = "Next run updated";
    } else {
      showToast(`Search test failed: ${data.error || "Unknown error"}`);
    }
  } catch (err) {
    clearTimeout(timeoutId);
    activeTestRunScheduleAbortController = null;
    if (err && err.name === "AbortError") {
      showToast("Live search test timed out or was cancelled");
    } else {
      showToast("Test search network request failed");
    }
  } finally {
    testRunSpinner.style.display = "none";
    testRunLabel.textContent = "⚡ Run Scraper Now (Test)";
    btnTestRunSchedule.disabled = false;
  }
}

let lastKnownProfileId = null;
let lastKnownSearchCompletedAt = null;
let lastKnownJobsCount = 0;
let isSyncing = false;
let autoSyncInterval = null;

function formatClientCountdown(nextRunIso) {
  if (!nextRunIso) return null;
  const next = new Date(nextRunIso).getTime();
  if (isNaN(next)) return null;
  const diffMs = next - Date.now();
  if (diffMs <= 0) return "Due now";
  const diffMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(diffMinutes / 60);
  const mins = diffMinutes % 60;
  if (hours > 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `in ${days}d ${remHours}h`;
  }
  if (hours > 0) {
    return mins > 0 ? `in ${hours}h ${mins}m` : `in ${hours}h`;
  }
  return `in ${Math.max(1, mins)}m`;
}

function applyScheduleUI(schedule) {
  const btnScheduleDot = document.getElementById("btnScheduleDot");
  const btnScheduleText = document.getElementById("btnScheduleText");
  if (!btnScheduleText) return;

  if (schedule && schedule.enabled) {
    if (btnScheduleDot) btnScheduleDot.style.display = "inline-block";
    if (schedule.isRunningNow) {
      btnScheduleText.textContent = "⏳ Scraping...";
    } else {
      const countdown = schedule.countdown || formatClientCountdown(schedule.nextRunAt);
      btnScheduleText.textContent = countdown ? `⏰ ${countdown}` : "⏰ Scheduled";
    }
  } else {
    if (btnScheduleDot) btnScheduleDot.style.display = "none";
    btnScheduleText.textContent = "⏰ Schedule";
  }
}

async function checkBackgroundSync() {
  if (isSyncing) return;
  try {
    const res = await fetch("/api/search/status");
    if (!res.ok) return;
    const data = await res.json();

    const activeId = data.activeProfileId || (activeProfile ? activeProfile.id : null);
    const schedule = data.scheduleStatus;

    // 1. Update Schedule button UI & Countdown
    applyScheduleUI(schedule);

    // 2. Check if active profile changed externally
    if (activeId && lastKnownProfileId && activeId !== lastKnownProfileId) {
      lastKnownProfileId = activeId;
      lastKnownSearchCompletedAt = data.lastSearch?.completedAt || schedule?.lastRunAt || null;
      lastKnownJobsCount = data.relevantJobsCount !== undefined ? data.relevantJobsCount : (data.totalJobsCount || 0);
      updateFeedSyncStatus(data);
      return;
    }

    if (activeId) lastKnownProfileId = activeId;

    // 3. Check if a new background scrape completed or job count changed
    const searchCompletedAt = data.lastSearch?.completedAt || schedule?.lastRunAt || null;
    const currentJobsCount = data.relevantJobsCount !== undefined ? data.relevantJobsCount : (data.totalJobsCount || 0);

    // Initialize baseline on first run
    if (!lastKnownSearchCompletedAt && searchCompletedAt) {
      lastKnownSearchCompletedAt = searchCompletedAt;
      lastKnownJobsCount = currentJobsCount;
      updateFeedSyncStatus(data);
      return;
    }

    const hasNewSearch = searchCompletedAt && lastKnownSearchCompletedAt && new Date(searchCompletedAt).getTime() > new Date(lastKnownSearchCompletedAt).getTime();
    const hasJobCountDiff = currentJobsCount > 0 && lastKnownJobsCount > 0 && currentJobsCount !== lastKnownJobsCount;

    if (hasNewSearch || hasJobCountDiff) {
      isSyncing = true;
      lastKnownSearchCompletedAt = searchCompletedAt;
      const prevCount = lastKnownJobsCount;
      lastKnownJobsCount = currentJobsCount;

      // Silently refresh jobs without disrupting active view
      await fetchJobs(true);
      await fetchDiagnostics();

      const newCount = currentJobsCount - prevCount;
      const addedMsg = data.lastSearch?.addedCount || (newCount > 0 ? newCount : 0);
      if (addedMsg > 0) {
        showToast(`✨ Auto-sync: ${addedMsg} newly discovered opportunities added to feed!`);
      }
      isSyncing = false;
    }

    updateFeedSyncStatus(data);
  } catch (err) {
    // Network or server starting, fail silently
  }
}

function formatSyncTimestamp(isoString) {
  if (!isoString) return "";
  try {
    const dt = new Date(isoString);
    if (isNaN(dt.getTime())) return "";
    const now = new Date();
    const diffMs = now.getTime() - dt.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;

    const isToday = dt.getDate() === now.getDate() &&
                    dt.getMonth() === now.getMonth() &&
                    dt.getFullYear() === now.getFullYear();

    const timeStr = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (isToday) {
      return `Today at ${timeStr}`;
    }

    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "";
  }
}

function updateFeedSyncStatus(syncData) {
  const syncStatusEl = document.getElementById("feedSyncStatus");
  if (!syncStatusEl) return;

  const lastTime = syncData.lastSearch?.completedAt || syncData.scheduleStatus?.lastRunAt;
  const lastResult = syncData.scheduleStatus?.lastRunResult;

  if (lastTime) {
    const formatted = formatSyncTimestamp(lastTime);
    const addedCount = syncData.lastSearch?.addedCount !== undefined
      ? syncData.lastSearch.addedCount
      : (lastResult?.addedCount || 0);
    const addedPart = addedCount > 0 ? ` (${addedCount} new)` : "";
    syncStatusEl.innerHTML = `<span class="sync-dot"></span><span class="sync-status-text">Auto-sync active · Last scrape: ${escapeHtml(formatted)}${escapeHtml(addedPart)}</span>`;
  } else {
    syncStatusEl.innerHTML = `<span class="sync-dot"></span><span class="sync-status-text">Auto-sync active · Checking every 30s</span>`;
  }
}

function initAutoSync() {
  checkBackgroundSync();
  if (autoSyncInterval) clearInterval(autoSyncInterval);
  autoSyncInterval = setInterval(checkBackgroundSync, 30000); // Live poll every 30s

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkBackgroundSync();
    }
  });

  window.addEventListener("focus", () => {
    checkBackgroundSync();
  });
}

async function triggerScrape(request = {}) {
  scrapeSpinner.style.display = "inline-block";
  scrapeLabel.textContent = "Searching Live...";
  btnScrape.disabled = true;

  try {
    const res = await fetch("/api/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...request, sponsorshipMode: request.sponsorshipMode || searchConfig?.sponsorshipMode || "all" }),
    });
    const data = await res.json();
    if (data.success) {
      renderSourceStatus(data);
      const totalFound = (data.sources || []).reduce((sum, source) => sum + Number(source.found || 0), 0);
      const failedSources = (data.sources || []).filter(source => source.status === "failed").map(source => source.source);
      const outcome = data.addedCount > 0
        ? `${data.addedCount} new jobs added from ${totalFound} returned`
        : totalFound > 0
          ? `${totalFound} jobs returned; 0 were new (already saved or filtered)`
          : "No jobs were returned";
      showToast(`${outcome}${failedSources.length ? ` · Failed: ${failedSources.join(", ")}. Open Sources for fixes.` : ""}`);
      if (data.sponsorshipMode === "licensed") currentFilter = "sponsor_verified";
      if (data.sponsorshipMode === "explicit") currentFilter = "sponsorship_explicit";
      await fetchJobs();
      await fetchDiagnostics();
      await checkBackgroundSync();
    } else {
      showToast(data.error || "Search failed. Open Sources for diagnostics.");
    }
  } catch (err) {
    showToast(`Search could not reach the local server: ${err.message || err}. Restart the app.`);
  } finally {
    scrapeSpinner.style.display = "none";
    scrapeLabel.textContent = "⚡ Run Daily Scrape";
    btnScrape.disabled = false;
  }
}

function showToast(message) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = "toast";
  const status = document.createElement("span");
  status.className = "toast-status";
  status.setAttribute("aria-hidden", "true");
  const copy = document.createElement("span");
  copy.textContent = String(message || "Done");
  toast.append(status, copy);
  container.appendChild(toast);

  // Emil Kowalski Sonner Principle: Enter animation with requestAnimationFrame
  requestAnimationFrame(() => {
    toast.classList.add("toast-visible");
  });

  let dismissTimeout = null;
  const scheduleDismiss = (delay = 3200) => {
    if (dismissTimeout) clearTimeout(dismissTimeout);
    dismissTimeout = setTimeout(() => {
      toast.classList.remove("toast-visible");
      toast.classList.add("toast-leaving");
      setTimeout(() => toast.remove(), 180);
    }, delay);
  };

  // Sonner Principle: Pause toast timers when hovering over them
  toast.addEventListener("mouseenter", () => {
    if (dismissTimeout) clearTimeout(dismissTimeout);
  });
  toast.addEventListener("mouseleave", () => {
    scheduleDismiss(1600);
  });

  scheduleDismiss(3200);
}

function escapeHtml(text) {
  if (!text) return "";
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return text.toString().replace(/[&<>"']/g, m => map[m]);
}

function cleanCandidateHeadline(role, fallback = "Professional Candidate") {
  if (!role) return fallback;

  // Purge headcounts, reference numbers, salary, clickbait, locations
  let clean = role
    .replace(/^\s*\d+\s*[xX]\s+/g, "")
    .replace(/\b\d+\s*[xX]\b/g, "")
    .replace(/^\s*(?:two|three|four|five|multiple|several)\s+(?:x\s+)?/gi, "")
    .replace(/\b\d+\s+(?:positions?|vacanc(?:y|ies)|openings?|roles?|headcount)\b/gi, "")
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s*\[[^\]]*\]/g, "")
    .replace(/\b(?:Ref(?:erence)?|ID|Req(?:uisition)?|Job\s*ID)[:\s#]*[A-Z0-9_-]+/gi, "")
    .replace(/[£$€]\s*\d+[\d,]*(?:\s*k|\s*K)?(?:\s*-\s*[£$€]?\s*\d+[\d,]*(?:\s*k|\s*K)?)?/g, "")
    .replace(/\b\d+k\b/gi, "")
    .replace(/\b(?:up to|circ?a)\s+[£$€]?\s*\d+/gi, "")
    .replace(/\b(?:per annum|per year|p\.a\.|per day|p\.d\.|per hour|p\.h\.|plus bonus|plus package)\b/gi, "")
    .replace(/\b(?:no experience (?:needed|required)|training (?:provided|given)|immediate start|urgent(?:ly)?(?: required)?|apply now|hot job|career change|we are hiring|hiring now|wanted|seeking|needed)\b/gi, "")
    .replace(/\b(?:outside IR35|inside IR35|perm(?:anent)?|contract(?:or)?|temp(?:orary)?)\b/gi, "");

  const segments = clean.split(/\s*[\u2013\u2014|::]\s*|\s+-\s+|\s*\/\/\s*/);
  let chosen = segments[0]?.trim() || "";
  for (const seg of segments) {
    const s = seg.trim();
    if (/engineer|developer|architect|consultant|specialist|analyst|manager|lead|administrator|sre|qa|tester|scientist|practitioner/i.test(s)) {
      chosen = s;
      break;
    }
  }

  // Strip headcount from chosen segment again
  chosen = chosen
    .replace(/^\s*\d+\s*[xX]\s+/g, "")
    .replace(/\b\d+\s*[xX]\b/g, "")
    .replace(/^\s*(?:two|three|four|five|multiple|several)\s+(?:x\s+)?/gi, "");

  // Convert plural role nouns to singular
  chosen = chosen
    .replace(/\bEngineers\b/g, "Engineer")
    .replace(/\bDevelopers\b/g, "Developer")
    .replace(/\bArchitects\b/g, "Architect")
    .replace(/\bConsultants\b/g, "Consultant")
    .replace(/\bSpecialists\b/g, "Specialist")
    .replace(/\bAnalysts\b/g, "Analyst")
    .replace(/\bAdministrators\b/g, "Administrator")
    .replace(/\bManagers\b/g, "Manager")
    .replace(/\bScientists\b/g, "Scientist")
    .replace(/\bDesigners\b/g, "Designer")
    .replace(/\bTesters\b/g, "Tester")
    .replace(/\bProgrammers\b/g, "Programmer")
    .replace(/\bTechnicians\b/g, "Technician")
    .replace(/\bPractitioners\b/g, "Practitioner")
    .replace(/\bOfficers\b/g, "Officer")
    .replace(/\bengineers\b/g, "engineer")
    .replace(/\bdevelopers\b/g, "developer")
    .replace(/\barchitects\b/g, "architect");

  // Seniority protection: strip trainee/junior if candidate is experienced
  const expCount = (activeProfile?.experience || []).length;
  if (expCount >= 2) {
    chosen = chosen.replace(/\b(?:trainee|junior|graduate|entry[- ]level|associate|apprentice)\s+/gi, "").trim();
  }

  const lower = chosen.toLowerCase();

  // DevOps & Cloud Infrastructure
  if (lower.includes("devops") && lower.includes("lead")) return "Lead DevOps Engineer";
  if (lower.includes("platform") && lower.includes("lead")) return "Lead Platform Engineer";
  if (lower.includes("platform") && lower.includes("senior")) return "Senior Platform Engineer";
  if (lower.includes("devops") && lower.includes("senior")) return "Senior DevOps Engineer";
  if (lower.includes("devops")) return "DevOps Engineer";
  if (lower.includes("platform")) return "Platform Engineer";
  if (lower.includes("sre") || lower.includes("site reliability")) return "Site Reliability Engineer";
  if (lower.includes("cloud")) return "Cloud Infrastructure Engineer";

  // Microsoft Dynamics 365 & Power Platform
  if (lower.includes("dynamics") && lower.includes("senior")) return "Senior Dynamics 365 Developer";
  if (lower.includes("dynamics") || lower.includes("d365")) return "Dynamics 365 Developer";
  if (lower.includes("power platform") || lower.includes("power apps")) return "Power Platform Developer";

  // QA & Test Automation
  if ((lower.includes("qa") || lower.includes("test")) && lower.includes("lead")) return "Lead QA Automation Engineer";
  if ((lower.includes("qa") || lower.includes("test")) && lower.includes("senior")) return "Senior QA Automation Engineer";
  if (lower.includes("sdet")) return "SDET / Software Test Engineer";
  if (lower.includes("qa") || lower.includes("test")) return "QA Automation Engineer";

  // Full Stack & Web Engineering
  if (lower.includes("full stack") || lower.includes("fullstack")) return lower.includes("senior") ? "Senior Full Stack Engineer" : "Full Stack Engineer";
  if (lower.includes("frontend") || lower.includes("front end")) return lower.includes("senior") ? "Senior Frontend Engineer" : "Frontend Engineer";
  if (lower.includes("backend") || lower.includes("back end")) return lower.includes("senior") ? "Senior Backend Engineer" : "Backend Engineer";

  // Data Engineering & AI/ML
  if (lower.includes("data engineer")) return lower.includes("senior") ? "Senior Data Engineer" : "Data Engineer";
  if (lower.includes("data scientist")) return lower.includes("senior") ? "Senior Data Scientist" : "Data Scientist";

  return chosen || fallback;
}
