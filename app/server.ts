import { serve } from "bun";
import { readFileSync, writeFileSync, renameSync, existsSync, statSync, mkdtempSync, rmSync, mkdirSync, copyFileSync, cpSync, accessSync, constants } from "fs";
import { join, resolve, relative, basename, dirname, isAbsolute } from "path";
import { tmpdir, homedir } from "os";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { ProfilesManager, CandidateProfile, type ProfileScheduleConfig } from "./profiles_manager";
import { AIService } from "./ai_service";
import { analyzeApplication, clearAnalysisCache, type ApplicationAnalysis, type JobInput } from "./application_engine";
import type { AtsKeyword } from "./ats_keywords";
import { CvScoreRegression, generateScoreCheckedCv, makeCvComparison, type CvScoreCheck } from "./cv_scoring";
import { resumeQualityHash, type ResumeQualityReport } from "./resume_quality";
import { ATS_FONT_BLOCK, createLatexBackbone, upgradeLegacyAtsBackbone, LANGUAGE_PACKS, detectLanguageDeterministically, cleanJobTitle, type SupportedLanguage } from "./resume_engine";
import { validateATSResumeText, type ATSValidationResult } from "./resume_pdf_validation";
import { detectPolicyBypassReasons, resumeOmissions, type InstructionConflictResolution } from "./resume_instructions";
import { extractPdfText as extractPdfTextBundled } from "./pdf_text_extractor";
import { MAX_REFERENCE_FILE_SIZE, readProfileReference, resolveProfileReferences } from "./profile_references";
import { parseResumeDeterministically } from "./resume_parser";
import { taxonomyStore } from "./taxonomy";
import { SchedulerService, computeNextRun, type ScrapeExecutionResult } from "./scheduler_service";
import { SponsorRegistry, assessSponsorship, matchesSponsorshipMode, type SponsorshipMode } from "./sponsorship";
import { NewSponsorsRegistry } from "./new_sponsors";
import { SearchConfigManager } from "./search_config";
import {
  detectCandidateCountry, detectJobCountry, type CandidateCountryInfo,
  searchAdzuna, searchArbeitnow, searchCvLibrary, searchGoogleJobs,
  searchJobicy, searchReed, searchRemotive,
  searchGreenhouse, searchLever, searchAshby, searchJobSpy,
  parseJobDateAndTimestamp, getSourceAvailabilityMetadata,
  type SourceJob, type SourceReport,
} from "./job_sources";
import { confirmedExpiryReason, expiryDateBeforePostedDate, isMateriallyDifferentListing, repairInvalidExpiryMetadata, repostRecordId } from "./job_lifecycle";
import { isContractRole } from "./job_classification";

const PORT = Number(process.env.PORT || process.env.AI_JOB_SEARCH_PORT || 3333);
const APP_ROOT = process.env.AI_JOB_SEARCH_APP_ROOT || process.cwd();
const ROOT_DIR = process.env.AI_JOB_SEARCH_ROOT || process.env.AI_JOB_SEARCH_DATA_ROOT || process.cwd();
const APP_PROTOCOL_VERSION = "2026-10-27.2";
const INSTANCE_TOKEN = process.env.AI_JOB_SEARCH_INSTANCE_TOKEN || "development";
const BUN_EXECUTABLE = process.execPath;
const SEEN_JOBS_FILE = join(ROOT_DIR, "job_scraper", "seen_jobs.json");
const JOB_INSTRUCTIONS_FILE = join(ROOT_DIR, "data", "job_instructions.json");
const TRACKER_FILE = join(ROOT_DIR, "job_search_tracker.csv");
const LAST_SEARCH_STATUS_FILE = join(ROOT_DIR, "data", "last_search_status.json");

const profilesManager = new ProfilesManager(ROOT_DIR);
const aiService = new AIService();
const activeAvailabilityChecks = new Set<string>();
const sponsorRegistry = new SponsorRegistry(ROOT_DIR);
const newSponsorsRegistry = new NewSponsorsRegistry(ROOT_DIR);
// Background refresh new sponsors if cache is empty or stale (>24h)
newSponsorsRegistry.refresh(false).catch(err => console.error("[NewSponsorsRegistry] Auto-refresh error:", err));
const searchConfigManager = new SearchConfigManager(ROOT_DIR);

function profileForClient(profile: CandidateProfile) {
  return {
    ...profile,
    referenceDocuments: profile.referenceDocuments?.map(({ id, fileName }) => ({ id, fileName })),
  };
}

function profilesForClient() {
  const data = profilesManager.getAll();
  return { ...data, profiles: data.profiles.map(profileForClient) };
}

mkdirSync(join(ROOT_DIR, "job_scraper"), { recursive: true });
mkdirSync(join(ROOT_DIR, "cv"), { recursive: true });
mkdirSync(join(ROOT_DIR, "cover_letters"), { recursive: true });
mkdirSync(join(ROOT_DIR, "data"), { recursive: true });

function initializeBundledTectonicResources() {
  if (process.env.TECTONIC_CACHE_DIR) return;

  const cacheRoot = join(ROOT_DIR, ".cache", "TectonicProject.Tectonic");
  const cacheBundles = join(cacheRoot, "bundles");
  const bundledBundles = join(APP_ROOT, "runtime", "tectonic-cache", "bundles");
  const bundledVersionFile = join(APP_ROOT, "runtime", "tectonic-cache", "version.txt");
  const installedVersionFile = join(cacheRoot, "app-bundled-resources.txt");
  let bundledVersion = "";
  let installedVersion = "";
  try { bundledVersion = readFileSync(bundledVersionFile, "utf-8").trim(); } catch {}
  try { installedVersion = readFileSync(installedVersionFile, "utf-8").trim(); } catch {}

  if (
    existsSync(bundledBundles) &&
    bundledVersion &&
    (!existsSync(cacheBundles) || bundledVersion !== installedVersion)
  ) {
    mkdirSync(dirname(cacheBundles), { recursive: true });
    cpSync(bundledBundles, cacheBundles, { recursive: true });
    writeFileSync(installedVersionFile, bundledVersion + "\n");
  }

  process.env.TECTONIC_CACHE_DIR = cacheRoot;
}

initializeBundledTectonicResources();

function getRuntimeDiagnostics() {
  const linkedinPath = join(APP_ROOT, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
  const freehirePath = join(APP_ROOT, ".agents", "skills", "freehire-search", "cli", "src", "cli.ts");
  let dataWritable = true;
  try { accessSync(ROOT_DIR, constants.W_OK); } catch { dataWritable = false; }
  const issues: Array<{ code: string; message: string; guidance: string }> = [];
  if (!existsSync(linkedinPath)) issues.push({ code: "LINKEDIN_FILES_MISSING", message: "The built-in LinkedIn scraper files are missing.", guidance: "Reinstall the latest app package. Your candidate data is stored separately and will be preserved." });
  if (!existsSync(freehirePath)) issues.push({ code: "ATS_FILES_MISSING", message: "The built-in Direct ATS scraper files are missing.", guidance: "Reinstall the latest app package. Your candidate data is stored separately and will be preserved." });
  if (!dataWritable) issues.push({ code: "DATA_NOT_WRITABLE", message: "The app cannot write to its data folder.", guidance: `Grant write permission to ${ROOT_DIR} or choose a writable AI_JOB_SEARCH_ROOT.` });
  const profileWarning = profilesManager.getLoadWarning();
  if (profileWarning) issues.push({ code: "PROFILE_DATA_RECOVERED", message: profileWarning, guidance: "Open the recovery copy to repair or re-import the profile. The app has created a new empty profile so it can still start." });
  return {
    healthy: issues.length === 0,
    protocolVersion: APP_PROTOCOL_VERSION,
    instanceToken: INSTANCE_TOKEN,
    platform: process.platform,
    runtime: `Bun ${Bun.version}`,
    appRoot: APP_ROOT,
    dataRoot: ROOT_DIR,
    sources: { linkedin: existsSync(linkedinPath), directAts: existsSync(freehirePath) },
    issues,
  };
}

function readLastSearchStatus(): any | null {
  try { return existsSync(LAST_SEARCH_STATUS_FILE) ? JSON.parse(readFileSync(LAST_SEARCH_STATUS_FILE, "utf-8")) : null; } catch { return null; }
}

export function isAllowedWorkspacePath(path: string): boolean {
  const candidate = resolve(ROOT_DIR, path);
  const allowed = ["cv", "cover_letters", "documents", "templates"].map(folder => resolve(ROOT_DIR, folder));
  return allowed.some(folder => {
    const child = relative(folder, candidate);
    return child === "" || (!child.startsWith("..") && !isAbsolute(child));
  });
}

function safeSlug(value: string): string {
  return (value || "item").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "item";
}

function profileArtifactSlug(profile: CandidateProfile): string {
  const displaySlug = safeSlug(profile.name || profile.id || "candidate").replace(/-/g, "_");
  const identity = profile.id || profile.name || "candidate";
  return `${displaySlug}_${profileArtifactIdentity(profile)}`;
}

function profileArtifactIdentity(profile: CandidateProfile): string {
  const identity = profile.id || profile.name || "candidate";
  const identityHash = createHash("sha256").update(identity).digest("hex").slice(0, 10);
  return `profile_${identityHash}`;
}

function pathContainsToken(path: string, token: string): boolean {
  const normalizedPath = `_${path.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}_`;
  const normalizedToken = token.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return Boolean(normalizedToken && normalizedPath.includes(`_${normalizedToken}_`));
}

function profileEvidenceText(profile: CandidateProfile): string {
  return [
    profile.sourceResume?.text || "",
    profile.summary || "",
    Object.values(profile.skills || {}).flat().join(" "),
    ...(profile.experience || []).flatMap(item => [item.role, item.company, ...(item.bullets || [])]),
    ...(profile.projects || []).flatMap(item => [item.name, item.tools, ...(item.bullets || [])]),
  ].join("\n").toLowerCase();
}

function makeResumeConcise(latex: string): string {
  let bulletCount = 0;
  return latex.split("\n").filter(line => {
    if (line.includes("\\resumeSubheading") || line.includes("\\resumeProjectHeading")) bulletCount = 0;
    if (line.includes("\\resumeItem{")) {
      bulletCount += 1;
      return bulletCount <= 2;
    }
    return true;
  }).join("\n");
}

function removeGroundedTerm(latex: string, term: string): string {
  const needle = term.toLowerCase();
  return latex.split("\n").filter(line => {
    if (!line.toLowerCase().includes(needle)) return true;
    return !(line.includes("\\resumeItem{") || (!line.startsWith("\\") && line.trim().length > 0));
  }).join("\n");
}

function openSystemPath(filePath: string, reveal = false) {
  if (process.platform === "darwin") return spawnSync("open", reveal ? ["-R", filePath] : [filePath]);
  if (process.platform === "win32") return spawnSync("explorer.exe", reveal ? [`/select,${filePath}`] : [filePath]);
  return spawnSync("xdg-open", [reveal ? dirname(filePath) : filePath]);
}

async function readResumeRequest(req: Request): Promise<{ text: string; fileName: string; mediaType: string; previewOnly: boolean; targetProfileId?: string }> {
  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    const pastedText = String(form.get("resumeText") || "").trim();
    const previewOnly = String(form.get("previewOnly") || "false") === "true";
    const targetProfileId = String(form.get("targetProfileId") || "").trim() || undefined;
    if (file instanceof File && file.size > 0) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      return {
        text: isPdf ? await extractPdfTextBundled(bytes) : new TextDecoder("utf-8", { fatal: false }).decode(bytes),
        fileName: file.name,
        mediaType: file.type || "text/plain",
        previewOnly,
        targetProfileId,
      };
    }
    return { text: pastedText, fileName: "pasted-resume.txt", mediaType: "text/plain", previewOnly, targetProfileId };
  }
  const body = await req.json() as any;
  return {
    text: String(body.resumeText || body.text || ""),
    fileName: String(body.fileName || "pasted-resume.txt"),
    mediaType: String(body.mediaType || "text/plain"),
    previewOnly: Boolean(body.previewOnly),
    targetProfileId: body.targetProfileId ? String(body.targetProfileId).trim() : undefined,
  };
}

// Distance matrix from Hartlepool (approx road miles)
function getDistanceFromHartlepool(locationStr: string): { miles: number; tag: string; isRemote: boolean } {
  const loc = (locationStr || "").toLowerCase();
  if (loc.includes("remote")) return { miles: 0, tag: "Remote (UK)", isRemote: true };
  if (loc.includes("hartlepool")) return { miles: 0, tag: "Hartlepool (Local)", isRemote: false };
  if (loc.includes("middlesbrough") || loc.includes("stockton") || loc.includes("teesside")) return { miles: 12, tag: "Teesside (~12 mi)", isRemote: false };
  if (loc.includes("durham")) return { miles: 22, tag: "Durham (~22 mi)", isRemote: false };
  if (loc.includes("sunderland")) return { miles: 25, tag: "Sunderland (~25 mi)", isRemote: false };
  if (loc.includes("newcastle") || loc.includes("tyne")) return { miles: 35, tag: "Newcastle (~35 mi)", isRemote: false };
  if (loc.includes("darlington")) return { miles: 28, tag: "Darlington (~28 mi)", isRemote: false };
  if (loc.includes("york")) return { miles: 55, tag: "York (~55 mi)", isRemote: false };
  if (loc.includes("leeds")) return { miles: 70, tag: "Leeds (~70 mi)", isRemote: false };
  if (loc.includes("manchester")) return { miles: 110, tag: "Manchester (~110 mi - Hybrid)", isRemote: false };
  if (loc.includes("edinburgh")) return { miles: 145, tag: "Edinburgh (~145 mi - Hybrid)", isRemote: false };
  if (loc.includes("birmingham")) return { miles: 170, tag: "Birmingham (~170 mi - Hybrid)", isRemote: false };
  if (loc.includes("glasgow")) return { miles: 175, tag: "Glasgow (~175 mi - Hybrid)", isRemote: false };
  if (loc.includes("cambridge")) return { miles: 200, tag: "Cambridge (~200 mi - Hybrid)", isRemote: false };
  if (loc.includes("london")) return { miles: 250, tag: "London (~250 mi - Hybrid)", isRemote: false };
  if (loc.includes("bristol")) return { miles: 260, tag: "Bristol (~260 mi - Hybrid)", isRemote: false };
  return { miles: 50, tag: locationStr || "United Kingdom", isRemote: false };
}

const sponsorCheckCache = new Map<string, any>();
const MAX_SPONSOR_CACHE = 5000;

function clearSponsorCheckCache() {
  sponsorCheckCache.clear();
}

function checkSponsor(company: string, description = "") {
  const normComp = (company || "").toLowerCase().trim();
  const descPrefix = (description || "").slice(0, 150).toLowerCase();
  const cacheKey = `${normComp}::${descPrefix}`;
  const cached = sponsorCheckCache.get(cacheKey);
  if (cached) return cached;

  const assessment = assessSponsorship(sponsorRegistry, company, description);
  const newSponsor = newSponsorsRegistry.find(company);

  let badge = assessment.employer.verified ? "Licensed employer" : "Not verified";
  let label = assessment.employer.verified
    ? [assessment.employer.rating, assessment.employer.route].filter(Boolean).join(" · ")
    : "Not found on cached GOV.UK register";

  if (newSponsor) {
    badge = `✨ New Sponsor (${newSponsor.formattedDate.replace(" 2026", "")})`;
    label = `✨ Newly Approved Sponsor (${newSponsor.formattedDate}) · ${newSponsor.organisation}`;
  }

  const result = {
    verified: assessment.employer.verified || Boolean(newSponsor),
    isNewSponsor: Boolean(newSponsor),
    newSponsorDetails: newSponsor || null,
    label,
    badge,
    assessment,
  };
  if (sponsorCheckCache.size >= MAX_SPONSOR_CACHE) sponsorCheckCache.clear();
  sponsorCheckCache.set(cacheKey, result);
  return result;
}

interface DiscoveredJob {
  id: string;
  title: string;
  company: string;
  url: string;
  location: string;
  postedDate?: string;
  postedAt?: string;
  expiresAt?: string;
  sourceIsActive?: boolean;
  isContract?: boolean;
  description?: string;
  summary?: string;
  skills?: string[];
  salary?: string;
  portal: string;
  source: string;
}

export function isJobRelevantToProfile(item: any, profile: CandidateProfile, id?: string): boolean {
  if (!item || !profile) return false;

  const isImported = Boolean(
    item.is_imported ||
    item.imported ||
    item.portal === "external-url" ||
    (item.source && /import|external-url/i.test(item.source)) ||
    (typeof id === "string" && (id.startsWith("ext_") || id.startsWith("imported_"))) ||
    (typeof item.id === "string" && (item.id.startsWith("ext_") || item.id.startsWith("imported_")))
  );

  // 1. Strict profileId isolation: If job was explicitly tagged with a candidate's profileId
  if (item.profileId) {
    if (item.profileId === profile.id) return true;
    if (Array.isArray(item.imported_by_profiles) && item.imported_by_profiles.includes(profile.id)) return true;
    if (item.tailored_by_profile?.[profile.id]) return true;
    return false;
  }

  // 2. If job has imported_by_profiles list, check if candidate is in it
  if (Array.isArray(item.imported_by_profiles) && item.imported_by_profiles.length > 0) {
    if (item.imported_by_profiles.includes(profile.id)) return true;
    return false;
  }

  // 3. Candidate tailored materials isolation: if CV or cover file belongs to another candidate
  const allProfiles = profilesManager.getAllProfiles();
  if (item.cv_file) {
    if (isProfileOwnerOfFile(item.cv_file, profile, allProfiles)) return true;
    const belongsToOther = allProfiles.some(p => p.id !== profile.id && isProfileOwnerOfFile(item.cv_file, p, allProfiles));
    if (belongsToOther) return false;
  }
  if (item.cover_file) {
    if (isProfileOwnerOfFile(item.cover_file, profile, allProfiles)) return true;
    const belongsToOther = allProfiles.some(p => p.id !== profile.id && isProfileOwnerOfFile(item.cover_file, p, allProfiles));
    if (belongsToOther) return false;
  }
  if (item.tailored_by_profile && typeof item.tailored_by_profile === "object") {
    if (item.tailored_by_profile[profile.id]) return true;
  }

  // If this is an unowned imported job, allow it through for the candidate without automated keyword gates
  if (isImported) {
    return true;
  }

  // Geographic / Country Filter:
  // Isolate cross-country non-remote jobs unless candidate explicitly targeted that country/city
  const candidateCountry = detectCandidateCountry(profile.location, profile.targetLocations, profile.postcode, profile.country);
  const targetLocationsCombined = (profile.targetLocations || []).join(" ").toLowerCase();
  const jobCountry = detectJobCountry(item);

  if (!jobCountry.isRemote) {
    if (candidateCountry.isUk) {
      // Candidate is in UK: reject any non-remote job located outside the UK (India, Canada, US, Germany, etc.)
      // unless candidate explicitly included that country or city in targetLocations
      if (!jobCountry.isUk) {
        const countryTerm = (jobCountry.countryName || "").toLowerCase();
        const targeted = countryTerm && countryTerm !== "unknown" && targetLocationsCombined.includes(countryTerm);
        if (!targeted) {
          return false;
        }
      }
    } else {
      // Candidate is outside UK (e.g. Germany, India, US):
      // Reject jobs located in other countries unless candidate explicitly targeted that country
      if (jobCountry.countryName !== "Unknown" && jobCountry.countryName !== candidateCountry.countryName) {
        const countryTerm = (jobCountry.countryName || "").toLowerCase();
        const targeted = countryTerm && targetLocationsCombined.includes(countryTerm);
        if (!targeted) {
          return false;
        }
      }
    }
  } else {
    // If job is remote, check if it specifies another country's restriction
    const jobLoc = (item.location || "").toLowerCase();
    if (!candidateCountry.isUk && /uk\s*only|united kingdom only|must reside in the uk/i.test(jobLoc)) {
      return false;
    }
    if (candidateCountry.isUk && /germany only|eu only|must reside in the eu|us only|india only/i.test(jobLoc)) {
      return false;
    }
  }

  const title = (item.title || "").toLowerCase();
  const summary = (item.summary || "").toLowerCase();
  const fullJd = (item.full_jd || "").toLowerCase();
  const skillsText = (item.key_skills || []).join(" ").toLowerCase();
  const text = `${title} ${summary} ${fullJd} ${skillsText}`;

  // Analyze candidate's target domain from headline, target roles, and profile skills
  const profileHeadline = (profile.headline || "").toLowerCase();
  const targetRoles = (profile.targetRoles || []).map(r => r.toLowerCase().trim()).filter(Boolean);
  const profileRolesText = `${profileHeadline} ${targetRoles.join(" ")}`;

  // Domain flags for candidate
  const isCandidateDynamics = /dynamics|power\s*platform|dataverse|power\s*apps|power\s*automate|d365|\bcrm\b/.test(profileRolesText);
  const isCandidateDevops = /devops|platform\s*engineer|sre|site\s*reliability|infrastructure|kubernetes|terraform|cloud\s*engineer/.test(profileRolesText);
  const isCandidateQA = /\bqa\b|quality\s*assurance|tester|test\s*engineer|automation\s*engineer|sdet/.test(profileRolesText);

  // 1. Strict Domain Segregation: DYNAMICS / POWER PLATFORM / CRM
  if (isCandidateDynamics && !isCandidateDevops && !isCandidateQA) {
    // Negative filter: Disallow pure DevOps, SRE, Platform, QA, Infrastructure, or generic Hardware roles
    const isDevopsOrInfra = /platform\s*engineer|sre\b|site\s*reliability|kubernetes|terraform|devops|cloud\s*engineer|infrastructure\s*engineer/.test(title);
    const hasDynamicsInTitle = /dynamics|d365|power\s*platform|power\s*apps|powerapps|power\s*automate|dataverse|\bcrm\b/i.test(title);
    if (isDevopsOrInfra && !hasDynamicsInTitle) {
      return false;
    }
    if (/\bqa\b|tester\b|test\s*automation|sdet\b/.test(title) && !hasDynamicsInTitle) {
      return false;
    }

    // Positive filter: Must have Dynamics / Power Platform / Dataverse / CRM in title, or strong match in JD with relevant title
    if (hasDynamicsInTitle) return true;

    // If title has developer / consultant / analyst, check if JD is heavily Dynamics 365 or Power Platform
    const isDevTitle = /developer|consultant|specialist|architect|engineer|analyst/.test(title);
    const hasStrongDynamicsJd = /dynamics\s*365|dynamics\s*crm|power\s*platform|dataverse/.test(text);
    return isDevTitle && hasStrongDynamicsJd;
  }

  // 2. Strict Domain Segregation: DEVOPS / PLATFORM / SRE / CLOUD INFRASTRUCTURE
  if (isCandidateDevops && !isCandidateDynamics && !isCandidateQA) {
    // Negative filter: Disallow Dynamics, CRM, Power Apps, QA, Salesforce
    if (/dynamics\s*365|dynamics\s*crm|power\s*platform|power\s*apps|power\s*automate|d365|\bsalesforce\b/.test(title)) {
      return false;
    }
    if (/\bqa\b|tester\b|test\s*automation|sdet\b/.test(title)) {
      return false;
    }

    // Positive filter: Must match DevOps, Platform, Cloud, Infrastructure, SRE
    const hasDevopsInTitle = /devops|platform\s*engineer|sre\b|site\s*reliability|cloud\s*engineer|infrastructure|kubernetes|systems\s*engineer|reliability\s*engineer/.test(title);
    if (hasDevopsInTitle) return true;

    // Or title has engineer/developer and key skills are kubernetes/terraform/aws/docker/devops
    const isTechRole = /engineer|architect|lead|specialist/.test(title);
    const hasDevopsSkills = (item.key_skills || []).some((k: string) => /kubernetes|terraform|aws|docker|ci\/cd|devops/i.test(k));
    return isTechRole && hasDevopsSkills;
  }

  // 3. Strict Domain Segregation: QA / TEST AUTOMATION
  if (isCandidateQA && !isCandidateDevops && !isCandidateDynamics) {
    if (/devops|platform\s*engineer|sre\b|dynamics\s*365|dynamics\s*crm|power\s*platform/.test(title)) {
      return false;
    }
    return /\bqa\b|quality\s*assurance|tester\b|test\s*engineer|automation\s*engineer|sdet\b|software\s*testing/i.test(title);
  }

  // 4. Universal target roles matching for other disciplines (e.g. Frontend, Data/ML, Mobile, Security, Product, etc.)
  if (targetRoles.length > 0 || profileHeadline) {
    // Cross-domain negative guards: do not leak pure DevOps, Dynamics, or QA to other disciplines
    if (!isCandidateDevops && /kubernetes|terraform|platform\s*engineer|sre\b|site\s*reliability|cloud\s*infrastructure/.test(title)) {
      return false;
    }
    if (!isCandidateDynamics && /dynamics\s*365|dynamics\s*crm|power\s*platform|power\s*apps|power\s*automate|dataverse|\bd365\b/.test(title)) {
      return false;
    }
    if (!isCandidateQA && /\bqa\b|tester\b|test\s*automation|sdet\b/.test(title)) {
      return false;
    }

    const GENERIC_ROLE_WORDS = new Set([
      "senior", "junior", "lead", "principal", "staff", "head", "director", "manager",
      "engineer", "developer", "consultant", "specialist", "analyst", "architect",
      "officer", "associate", "intern", "graduate", "executive", "expert", "professional",
      "with", "from", "into", "your", "full", "time", "part"
    ]);

    const rolesToMatch = [...targetRoles];
    if (profileHeadline) rolesToMatch.push(profileHeadline);

    return rolesToMatch.some(role => {
      const cleanRole = role.toLowerCase().trim();
      if (!cleanRole) return false;
      if (title.includes(cleanRole)) return true;

      const allWords = cleanRole.replace(/[^a-z0-9]/g, " ").trim().split(/\s+/).filter(w => w.length > 2);
      const domainWords = allWords.filter(w => !GENERIC_ROLE_WORDS.has(w));

      if (domainWords.length > 0) {
        // At least one non-generic domain keyword must be found in the job title
        const hasDomainWord = domainWords.some(dw => title.includes(dw));
        if (!hasDomainWord) return false;

        const matchCount = allWords.filter(w => title.includes(w)).length;
        return matchCount >= Math.min(2, allWords.length);
      }

      return title.includes(cleanRole);
    });
  }

  return false;
}

function ingestDiscoveredJob(
  seen: Record<string, any>,
  job: DiscoveredJob,
  profile: CandidateProfile,
  sponsorshipMode: SponsorshipMode,
): "added" | "enriched" | "filtered" | "unchanged" {
  const description = String(job.description || "").trim();
  const isContract = Boolean(job.isContract || isContractRole({ title: job.title, description, summary: job.summary }));
  const sponsorship = assessSponsorship(sponsorRegistry, job.company, description);
  if (!matchesSponsorshipMode(sponsorship, sponsorshipMode)) return "filtered";

  const dedupKey = getJobDedupKey(job);
  const sameRoleKeys = Object.keys(seen).filter(key => getJobDedupKey(seen[key]) === dedupKey);
  const incomingUrl = postingUrl(job.url);
  const activeMatch = sameRoleKeys.find(key => seen[key]?.availability_status !== "expired" &&
    (!incomingUrl || !seen[key].url || postingUrl(seen[key].url) === incomingUrl));
  let existingKey: string | undefined = seen[job.id] ? job.id : activeMatch || sameRoleKeys.find(key => seen[key]?.availability_status === "expired");
  let recordId = job.id;
  let relistedFrom: string | undefined;
  const incomingPostedDate = job.postedDate || job.postedAt;
  const safeExpiresAt = job.expiresAt && !expiryDateBeforePostedDate(job.expiresAt, incomingPostedDate)
    ? job.expiresAt
    : undefined;
  let expiryReason = confirmedExpiryReason({ sourceIsActive: job.sourceIsActive, expiresAt: safeExpiresAt, postedDate: incomingPostedDate });

  if (existingKey && seen[existingKey]?.availability_status === "expired") {
    const sameSourceListing = existingKey === job.id;
    const changedListing = sameSourceListing && isMateriallyDifferentListing(
      seen[existingKey],
      { postedDate: job.postedDate, description },
    );
    if (sameSourceListing && changedListing) {
      relistedFrom = existingKey;
      recordId = repostRecordId(job.id, job.postedDate, description);
      existingKey = seen[recordId] ? recordId : undefined;
    } else if (sameSourceListing) {
      if (!job.expiresAt && job.sourceIsActive !== true) {
        expiryReason = expiryReason || confirmedExpiryReason({ expiresAt: seen[existingKey].expires_at, postedDate: incomingPostedDate || seen[existingKey].posted_date });
      }
      if (!expiryReason) {
        seen[existingKey].availability_status = "active";
        seen[existingKey].reopened_at = new Date().toISOString();
        delete seen[existingKey].availability_reason;
        delete seen[existingKey].availability_closed_at;
      }
    } else if (!sameSourceListing) {
      relistedFrom = existingKey;
      existingKey = undefined;
    }
  }

  if (existingKey) {
    const existing = seen[existingKey];
    if (job.source === "manual" && !existing.profileId) {
      existing.profileId = profile.id;
    }
    if (isContract) existing.is_contract = true;
    if (expiryReason) {
      existing.availability_status = "expired";
      existing.availability_reason = expiryReason;
      existing.availability_closed_at = new Date().toISOString();
    } else if (existing.availability_status !== "expired") {
      existing.availability_status = "active";
    }
    if (safeExpiresAt) existing.expires_at = safeExpiresAt;
    if (description && (!existing.full_jd || existing.full_jd.length < description.length)) {
      existing.full_jd = description;
      if (job.skills?.length) existing.key_skills = job.skills.slice(0, 8);
      return "enriched";
    }
    return "unchanged";
  }

  const analysis = description.length >= 80
    ? analyzeApplication(profile, { company: job.company, role: job.title, location: job.location, fullJd: description, keySkills: job.skills || [] })
    : null;
  const now = new Date();
  const dateInfo = parseJobDateAndTimestamp(job.postedDate || job.postedAt);
  if (relistedFrom && seen[relistedFrom]) {
    seen[relistedFrom].relisted_to = recordId;
    seen[relistedFrom].relisted_at = now.toISOString();
  }
  seen[recordId] = {
    ...(job.source === "manual" ? { profileId: profile.id } : {}),
    title: job.title,
    company: job.company,
    url: job.url,
    location: job.location,
    posted_date: dateInfo.date,
    posted_at: job.postedAt || dateInfo.timestamp || null,
    first_seen: now.toISOString().slice(0, 10),
    first_seen_at: now.toISOString(),
    fit: analysis?.verdict === "strong" ? "high" : analysis?.verdict === "possible" ? "medium" : "unscored",
    fit_score: analysis?.overallScore || 0,
    summary: job.summary || description.slice(0, 280),
    full_jd: description,
    key_skills: (job.skills || []).slice(0, 8),
    salary: job.salary || "Not advertised",
    status: "new",
    ...(isContract ? { is_contract: true } : {}),
    availability_status: expiryReason ? "expired" : "active",
    ...(expiryReason ? { availability_reason: expiryReason, availability_closed_at: now.toISOString() } : {}),
    ...(safeExpiresAt && !expiryDateBeforePostedDate(safeExpiresAt, dateInfo.date) ? { expires_at: safeExpiresAt } : {}),
    ...(relistedFrom ? { relisted_from: relistedFrom, relisted_at: now.toISOString() } : {}),
    portal: job.portal,
    source: job.source,
  };
  return "added";
}

function getHigherStatus(statusA?: string, statusB?: string): string {
  const a = (statusA || "").toLowerCase();
  const b = (statusB || "").toLowerCase();
  if (a === "ignored" || b === "ignored") {
    if (a === "ignored" && b === "ignored") return "ignored";
    if (a === "ignored" && (!b || b === "new")) return "ignored";
    if (b === "ignored" && (!a || a === "new")) return "ignored";
  }
  const rank: Record<string, number> = {
    offered: 5,
    interview: 4,
    applied: 3,
    drafted: 2,
    rejected: 2,
    archived: 2,
    new: 1,
    ignored: 0
  };
  const rA = rank[a] || 0;
  const rB = rank[b] || 0;
  return rA >= rB ? (statusA || statusB || "new") : (statusB || statusA || "new");
}

export function isProfileOwnerOfFile(
  filePath: string,
  activeProfile: CandidateProfile,
  allProfiles: CandidateProfile[] = []
): boolean {
  if (!filePath || typeof filePath !== "string") return false;
  const cleanPath = filePath.toLowerCase().replace(/\\/g, "/");

  // 1. If active candidate's tracker explicitly points to this file, it's definitely theirs
  if (activeProfile.tracker) {
    for (const item of Object.values(activeProfile.tracker)) {
      if (item && (item.cvFile === filePath || item.coverFile === filePath)) {
        return true;
      }
    }
  }

  // New generated files carry a display name plus a stable profile fingerprint.
  // Match this exact token before falling back to legacy name-based filenames.
  const activeArtifactToken = profileArtifactIdentity(activeProfile);
  if (pathContainsToken(cleanPath, activeArtifactToken)) return true;
  const otherArtifactOwnsFile = allProfiles.some(profile =>
    profile.id !== activeProfile.id && pathContainsToken(cleanPath, profileArtifactIdentity(profile))
  );
  if (otherArtifactOwnsFile) return false;

  // 2. Candidate tokens from active profile
  const activeName = (activeProfile.name || "").toLowerCase().trim();
  const activeSlug = activeName.replace(/[^a-z0-9]/g, "_");
  const activeId = (activeProfile.id || "").toLowerCase().replace(/[^a-z0-9]/g, "_");
  const activeFirst = activeName.split(/\s+/)[0];

  // 3. Check if file path matches another candidate's identity
  const otherProfiles = allProfiles.filter(p => p.id !== activeProfile.id);
  for (const other of otherProfiles) {
    const otherName = (other.name || "").toLowerCase().trim();
    if (!otherName) continue;
    const otherSlug = otherName.replace(/[^a-z0-9]/g, "_");
    const otherFirst = otherName.split(/\s+/)[0];
    const otherId = (other.id || "").toLowerCase().replace(/[^a-z0-9]/g, "_");

    const otherMatches = (otherSlug && cleanPath.includes(otherSlug)) ||
                         (otherId && cleanPath.includes(otherId)) ||
                         (otherFirst && otherFirst.length >= 4 && cleanPath.includes(`_${otherFirst}_`));
    const activeMatches = (activeSlug && cleanPath.includes(activeSlug)) ||
                          (activeId && cleanPath.includes(activeId)) ||
                          (activeFirst && activeFirst.length >= 4 && cleanPath.includes(`_${activeFirst}_`));

    if (otherMatches && !activeMatches) {
      return false; // Path strictly belongs to another candidate
    }
  }

  // 4. If path explicitly matches active candidate tokens:
  if ((activeSlug && cleanPath.includes(activeSlug)) ||
      (activeId && cleanPath.includes(activeId)) ||
      (activeFirst && activeFirst.length >= 4 && cleanPath.includes(`_${activeFirst}_`))) {
    return true;
  }

  return false;
}

function readTracker(activeProfile?: CandidateProfile): Record<string, any> {
  const map: Record<string, any> = {};

  // 1. Seed from activeProfile.tracker if available
  if (activeProfile?.tracker) {
    for (const [key, record] of Object.entries(activeProfile.tracker)) {
      map[key] = { ...record };
    }
  }

  // 2. Read TRACKER_FILE (job_search_tracker.csv)
  if (existsSync(TRACKER_FILE)) {
    const content = readFileSync(TRACKER_FILE, "utf-8");
    const lines = content.split("\n").filter(l => l.trim().length > 0);
    if (lines.length > 1) {
      const candidateId = activeProfile?.id || "";
      const candidateNameNorm = (activeProfile?.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");

      for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvLine(lines[i]);
        if (cols.length >= 4) {
          const company = cols[1]?.trim() || "";
          const role = cols[3]?.trim() || "";
          const status = cols[6]?.trim() || "new";
          const cvFile = cols[10]?.trim() || "";
          const coverFile = cols[11]?.trim() || "";
          const fitRating = cols[8]?.trim() || "92";
          const sourceUrl = cols[12]?.trim() || "";
          const recordedProfile = cols[9]?.match(/\[(profile_[a-f0-9]{10})\]/)?.[1];
          if (activeProfile && recordedProfile && recordedProfile !== profileArtifactIdentity(activeProfile)) continue;

          // Scope check: do not assign rows containing another candidate's name or CV file
          if (activeProfile && !recordedProfile) {
            const cvNorm = cvFile.toLowerCase().replace(/[^a-z0-9]/g, "");
            const coverNorm = coverFile.toLowerCase().replace(/[^a-z0-9]/g, "");
            const candidateSlugNorm = candidateId.toLowerCase().replace(/[^a-z0-9]/g, "");

            const isSelf = !cvFile || (candidateSlugNorm && (cvNorm.includes(candidateSlugNorm) || coverNorm.includes(candidateSlugNorm))) ||
                           (candidateNameNorm && (cvNorm.includes(candidateNameNorm) || coverNorm.includes(candidateNameNorm)));

            if (cvFile && !isSelf) {
              const otherProfiles = profilesManager.getAll().profiles.filter(p => p.id !== candidateId);
              const isOther = otherProfiles.some(p => {
                const otherSlug = p.id.toLowerCase().replace(/[^a-z0-9]/g, "");
                const otherName = (p.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
                const otherFirst = (p.name || "").split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9]/g, "");
                return (otherSlug && (cvNorm.includes(otherSlug) || coverNorm.includes(otherSlug))) ||
                       (otherName && (cvNorm.includes(otherName) || coverNorm.includes(otherName))) ||
                       (otherFirst && otherFirst.length >= 3 && (cvNorm.includes(otherFirst) || coverNorm.includes(otherFirst)));
              });
              if (isOther) {
                continue;
              }
            }
          }

          const dedupKey = getJobDedupKey({ company, title: role, url: sourceUrl });
          const simpleKey = `${company}_${role}`.toLowerCase();
          const normCompany = company.toLowerCase().replace(/[^a-z0-9]/g, "");
          const normRole = role.toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9]/g, "");
          const normKey = `norm_${normCompany}_${normRole}`;

          // Preserve highest status and non-empty documents across tracker entries
          const existing = map[dedupKey] || map[simpleKey] || map[normKey] || {};
          const mergedStatus = getHigherStatus(existing.status, status);
          const mergedCv = existing.cvFile || cvFile || "";
          const mergedCover = existing.coverFile || coverFile || "";

          const record = { company, role, status: mergedStatus, cvFile: mergedCv, coverFile: mergedCover, fitRating, sourceUrl };
          map[dedupKey] = record;
          map[simpleKey] = record;
          map[normKey] = record;
        }
      }
    }
  }

  // 3. Ensure candidate profile tracker real-time entries take precedence (especially applied/interview/offered)
  if (activeProfile?.tracker) {
    for (const [key, record] of Object.entries(activeProfile.tracker)) {
      if (record && record.status) {
        if (!map[key]) {
          map[key] = { ...record };
        } else {
          map[key] = {
            ...map[key],
            ...record,
            status: getHigherStatus(map[key].status, record.status),
            cvFile: record.cvFile || map[key].cvFile || "",
            coverFile: record.coverFile || map[key].coverFile || ""
          };
        }
      }
    }
  }

  return map;
}

function parseCsvLine(text: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      inQuotes = !inQuotes;
    } else if (c === ',' && !inQuotes) {
      result.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  result.push(cur);
  return result;
}

function readSeenJobs(): Record<string, any> {
  if (!existsSync(SEEN_JOBS_FILE)) return {};
  try {
    const raw = JSON.parse(readFileSync(SEEN_JOBS_FILE, "utf-8"));
    return raw.seen || {};
  } catch {
    return {};
  }
}

function saveSeenJobs(data: Record<string, any>) {
  writeFileSync(SEEN_JOBS_FILE, JSON.stringify({ seen: data }, null, 2));
}

function readJobInstructions(): Record<string, string> {
  return existsSync(JOB_INSTRUCTIONS_FILE) ? JSON.parse(readFileSync(JOB_INSTRUCTIONS_FILE, "utf-8")) : {};
}

function instructionKey(profileId: string, jobId: string): string {
  return JSON.stringify([profileId, jobId]);
}

type AtsKeywordReview = { key: string; keywords: AtsKeyword[] };

function atsReviewKey(profile: CandidateProfile, target: JobInput): string {
  return createHash("sha256").update(JSON.stringify([
    profile.id, profile.profileVersion || 1, target.role.trim(), target.fullJd.trim(), target.keySkills || [],
  ])).digest("hex");
}

function currentAtsReview(profile: CandidateProfile, target: JobInput, saved?: AtsKeywordReview): AtsKeywordReview | undefined {
  return saved?.keywords?.length && saved.key === atsReviewKey(profile, target) ? saved : undefined;
}

type FeedScore = {
  revision: string;
  fit_score: number;
  baseline_score: number;
  base_cv_score: number | null;
  tailored_score: number | null;
  fit_verdict: ApplicationAnalysis["verdict"];
  key_skills: string[];
};

const feedScoreCaches = new Map<string, { path: string; entries: Map<string, FeedScore>; dirty: boolean }>();

function feedScoreCache(profileId: string) {
  const current = feedScoreCaches.get(profileId);
  if (current) return current;
  const file = createHash("sha256").update(profileId).digest("hex");
  const path = join(ROOT_DIR, "data", "feed-scores", `${file}.json`);
  let entries = new Map<string, FeedScore>();
  try {
    entries = new Map(JSON.parse(readFileSync(path, "utf-8")));
  } catch {
    // Scores can be rebuilt from the job and profile records.
  }
  const cache = { path, entries, dirty: false };
  feedScoreCaches.set(profileId, cache);
  return cache;
}

function saveFeedScores(cache: ReturnType<typeof feedScoreCache>) {
  if (!cache.dirty) return;
  try {
    mkdirSync(dirname(cache.path), { recursive: true });
    const temp = `${cache.path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify([...cache.entries]));
    renameSync(temp, cache.path);
    cache.dirty = false;
  } catch (error) {
    console.warn("Could not save job feed scores:", error);
  }
}

function cvQualityOptions(service: AIService, finish: (content: string) => string = content => content) {
  return {
    context: () => service.getResumeQualityContext(),
    report: () => service.getLastTailorReport(),
    repair: async (feedback: string, content: string) => {
      const repaired = await service.repairTailoredCV(feedback, content);
      return repaired ? finish(repaired) : undefined;
    },
  };
}

async function getAtsReview(service: AIService, profile: CandidateProfile, target: JobInput, saved?: AtsKeywordReview): Promise<AtsKeywordReview | undefined> {
  const cached = currentAtsReview(profile, target, saved);
  if (cached) return cached;
  const keywords = await service.reviewAtsKeywords(profile, target);
  return keywords.length ? { key: atsReviewKey(profile, target), keywords } : undefined;
}

function applicationLanguage(profile: CandidateProfile, description: string): SupportedLanguage {
  const preferred = profile.preferredLanguage as SupportedLanguage;
  const source = profile.sourceResume?.text;
  const isUk = /united kingdom|\buk\b|\bgb\b|england|scotland|wales/i.test(
    [profile.country, profile.location, profile.postcode].join(" ")
  );
  if (preferred === "de" && isUk && source && detectLanguageDeterministically(source, profile.country) === "en") return "en";
  if (preferred && Object.hasOwn(LANGUAGE_PACKS, preferred)) return preferred;
  return detectLanguageDeterministically(source || description, profile.country);
}

function applicationPaths(profile: CandidateProfile, company: string, role: string, jobId: string, language: SupportedLanguage, englishEdition = false) {
  const cleanCompany = (company || "Company").replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
  const roleSlug = (role || "Role").replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
  const cleanRole = jobId ? roleSlug + "_" + createHash("sha256").update(jobId).digest("hex").slice(0, 12) : roleSlug;
  const suffix = englishEdition ? "_en" : language === "en" ? "" : "_" + language;
  const stem = profileArtifactSlug(profile) + "_" + cleanCompany + "_" + cleanRole + suffix;
  return { cvPath: "cv/main_" + stem + ".tex", coverPath: "cover_letters/cover_" + stem + ".tex", cleanCompany, cleanRole };
}

function draftStatus(job: any, profile: CandidateProfile, jobId: string): string {
  const status = job?.tailored_by_profile?.[profile.id]?.status || profile.tracker?.[jobId]?.status ||
    ((!job?.profileId || job.profileId === profile.id) ? job?.status : undefined);
  return status && status !== "new" ? status : "drafted";
}

function applicationEditions(job: any, profileId: string, cvPath = "", coverPath = "") {
  const saved = job?.tailored_by_profile?.[profileId] || {};
  const language: SupportedLanguage = saved.resume_language && Object.hasOwn(LANGUAGE_PACKS, saved.resume_language)
    ? saved.resume_language
    : cvPath.match(/_(de|es|fr|it|nl)\.tex$/)?.[1] as SupportedLanguage ||
      coverPath.match(/_(de|es|fr|it|nl)\.tex$/)?.[1] as SupportedLanguage || "en";
  const englishPath = (stored: string | undefined, native: string) => {
    const candidate = stored || native.replace(/_(?:de|es|fr|it|nl)\.tex$/, "_en.tex");
    return language !== "en" && candidate && candidate !== native && existsSync(join(ROOT_DIR, candidate)) ? candidate : "";
  };
  return {
    resume_language: language,
    cv_english_file: englishPath(saved.cv_english_file, cvPath),
    cover_english_file: englishPath(saved.cover_english_file, coverPath),
  };
}

function saveJobInstructions(profileId: string, jobId: string, instructions: string) {
  const saved = readJobInstructions();
  saved[instructionKey(profileId, jobId)] = instructions;
  const tempPath = `${JOB_INSTRUCTIONS_FILE}.${process.pid}.tmp.json`;
  writeFileSync(tempPath, JSON.stringify(saved, null, 2), { mode: 0o600 });
  renameSync(tempPath, JOB_INSTRUCTIONS_FILE);
}

function postingUrl(raw = ""): string {
  if (!raw.trim()) return "";
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^(?:www|uk)\./, "");
    const id = host === "linkedin.com" && url.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/)?.[1];
    if (id) return `linkedin.com/jobs/view/${id}`;
    const params = url.searchParams;
    for (const key of [...params.keys()]) if (/^(?:utm_|trk|trackingId|refId)/i.test(key)) params.delete(key);
    params.sort();
    return `${host}${url.pathname.replace(/\/$/, "")}${url.search}`;
  } catch {
    return raw.trim();
  }
}

async function runCliAsync(cmd: string[], timeoutMs: number = 15000): Promise<{ status: number; stdout: string; stderr: string }> {
  try {
    const proc = Bun.spawn(cmd, {
      cwd: APP_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });

    let timer: any;
    const timeoutPromise = new Promise<{ status: number; stdout: string; stderr: string }>((_, reject) => {
      timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        reject(new Error("Process timed out"));
      }, timeoutMs);
    });

    const execPromise = (async () => {
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      const status = await proc.exited;
      clearTimeout(timer);
      return { status, stdout, stderr };
    })();

    return await Promise.race([execPromise, timeoutPromise]);
  } catch (err: any) {
    return { status: 1, stdout: "", stderr: err.message };
  }
}

async function refreshJobAvailability(seen: Record<string, any>, linkedinCliPath?: string): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  repairInvalidExpiryMetadata(seen);

  // A stated deadline is authoritative and can be evaluated locally without network work.
  for (const item of Object.values(seen)) {
    if (!item || item.availability_status === "expired") continue;
    const reason = confirmedExpiryReason({ expiresAt: item.expires_at, postedDate: item.posted_date }, now);
    if (reason) {
      item.availability_status = "expired";
      item.availability_reason = reason;
      item.availability_closed_at = nowIso;
    }
  }

  if (!linkedinCliPath || !existsSync(linkedinCliPath)) return;

  const freshnessWindowMs = 7 * 24 * 60 * 60 * 1000;
  const candidates = Object.entries(seen)
    .filter(([id, item]: [string, any]) => {
      if (!item || item.availability_status === "expired") return false;
      if (activeAvailabilityChecks.has(id)) return false;
      if (item.portal !== "linkedin-search" && !id.startsWith("li_")) return false;
      const url = String(item.url || "");
      if (!/linkedin\.com\/jobs\/view\/\d{6,}/i.test(url)) return false;
      const attemptedAt = Date.parse(item.availability_check_attempted_at || "");
      return !Number.isFinite(attemptedAt) || now.getTime() - attemptedAt >= freshnessWindowMs;
    })
    .sort(([, a]: [string, any], [, b]: [string, any]) => {
      const attemptA = Date.parse(a.availability_check_attempted_at || "") || 0;
      const attemptB = Date.parse(b.availability_check_attempted_at || "") || 0;
      if (attemptA !== attemptB) return attemptA - attemptB;
      return String(a.posted_date || "").localeCompare(String(b.posted_date || ""));
    })
    .slice(0, 1);

  await Promise.all(candidates.map(async ([id, item]: [string, any]) => {
    const expectedId = String(item.url).match(/\/jobs\/view\/(\d{6,})/i)?.[1];
    if (!expectedId || activeAvailabilityChecks.has(id)) return;
    activeAvailabilityChecks.add(id);
    item.availability_check_attempted_at = nowIso;
    try {
      const result = await runCliAsync([BUN_EXECUTABLE, "run", linkedinCliPath, "detail", item.url, "--format", "json"], 5000);
      if (result.status !== 0 || !result.stdout) return;
      const detail = JSON.parse(result.stdout);
      if (String(detail.id || "") !== expectedId || typeof detail.isActive !== "boolean") return;
      item.availability_checked_at = nowIso;
      if (detail.isActive === false) {
        item.availability_status = "expired";
        item.availability_reason = "LinkedIn confirms this job is no longer accepting applications";
        item.availability_closed_at = nowIso;
      }
    } catch (error: any) {
      console.warn(`Could not check availability for ${id}:`, error.message || error);
    } finally {
      activeAvailabilityChecks.delete(id);
    }
  }));
}

export function cleanHtmlDescription(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/li>/gi, "\n")
    .replace(/<li>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractCompanyFromUrl(urlStr: string): string {
  if (!urlStr) return "";
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const path = u.pathname;

    // 1. Path-based ATS: greenhouse, lever, ashby, smartrecruiters, rippling, workable
    if (host.includes("greenhouse.io")) {
      const forParam = u.searchParams.get("for") || u.searchParams.get("b");
      if (forParam) {
        return forParam.replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
      }
      const match = path.match(/^\/(?:embed\/job_board\/|v1\/boards\/)?([^/]+)/);
      if (match && match[1] && !["jobs", "careers", "posting", "postings", "search", "embed", "v1"].includes(match[1].toLowerCase())) {
        return match[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
      }
    }

    if (host.includes("lever.co") || host.includes("ashbyhq.com") || host.includes("smartrecruiters.com") || host.includes("rippling.com") || (host.includes("workable.com") && path.startsWith("/"))) {
      const match = path.match(/^\/(?:jobs\/|careers\/|ats\/)?([^/]+)/);
      if (match && match[1] && !["jobs", "careers", "posting", "postings", "search", "j", "apply"].includes(match[1].toLowerCase())) {
        return match[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
      }
    }

    // 2. Subdomain-based ATS: workable, bamboohr, pinpointhq, breezy, personio, workday, teamtailor
    const workdayMatch = host.match(/^([a-z0-9_-]+)\.(?:[a-z0-9_-]+\.)?myworkdayjobs\.com/i);
    if (workdayMatch && workdayMatch[1] && !["jobs", "careers", "apply", "wd1", "wd2", "wd3", "wd4", "wd5"].includes(workdayMatch[1].toLowerCase())) {
      return workdayMatch[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    }

    const submatch = host.match(/^([a-z0-9_-]+)\.(?:workable|bamboohr|pinpointhq|breezy\.hr|jobs\.personio|teamtailor)\./i);
    if (submatch && submatch[1] && !["jobs", "careers", "apply", "app"].includes(submatch[1].toLowerCase())) {
      return submatch[1].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    }

    // 3. Regular domain: e.g. genio.com, genio.co.uk, acme.io
    const domainParts = host.replace(/^www\./, "").split(".");
    if (domainParts.length >= 2 && !["com", "co", "org", "net", "io", "ai", "uk", "de", "nl", "fr", "jobs"].includes(domainParts[0])) {
      return domainParts[0].replace(/[-_]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    }
  } catch {}
  return "";
}

export function extractJobMetadataFromHtml(html: string, targetUrl: string): {
  title: string;
  company: string;
  location: string;
  salary: string;
  fullJd: string;
} {
  let title = "";
  let company = "";
  let location = "";
  let salary = "";
  let description = "";

  // 1. JSON-LD Schema (High priority: used by Greenhouse, Lever, Ashby, Workable, Indeed, LinkedIn)
  const jsonLdMatches = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const m of jsonLdMatches) {
    try {
      const rawJson = m[1].trim();
      const parsed = JSON.parse(rawJson);
      const items = Array.isArray(parsed) ? parsed : (parsed["@graph"] || [parsed]);
      for (const item of items) {
        if (item["@type"] === "JobPosting" || (Array.isArray(item["@type"]) && item["@type"].includes("JobPosting"))) {
          if (item.title && !title) title = item.title;
          const org = item.hiringOrganization;
          if (org && !company) {
            company = typeof org === "string" ? org : (org.name || org.legalName || "");
          }
          if (item.jobLocation && !location) {
            const addr = item.jobLocation.address;
            if (typeof addr === "string") {
              location = addr;
            } else if (addr) {
              location = [addr.addressLocality, addr.addressRegion, addr.addressCountry].filter(Boolean).join(", ");
            }
          }
          if (item.jobLocationType === "TELECOMMUTE" || item.applicantLocationRequirements) {
            location = location ? `Remote (${location})` : "Remote";
          }
          if (item.baseSalary?.value?.value) {
            salary = String(item.baseSalary.value.value);
          } else if (item.baseSalary?.value?.minValue && item.baseSalary?.value?.maxValue) {
            salary = `${item.baseSalary.value.minValue} - ${item.baseSalary.value.maxValue}`;
          }
          if (item.description && !description) description = cleanHtmlDescription(item.description);
          break;
        }
      }
    } catch {}
  }

  // 2. OpenGraph & Meta Tags
  if (!company) {
    const siteNameMatch = html.match(/<meta[^>]*property=["'](?:og:site_name|site_name)["'][^>]*content=["']([^"']+)["']/i) ||
                          html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["'](?:og:site_name|site_name)["']/i);
    if (siteNameMatch && siteNameMatch[1]) {
      const sn = siteNameMatch[1].trim();
      if (!/greenhouse|lever|ashby|workable|workday|careers|jobs/i.test(sn)) {
        company = sn;
      }
    }
  }
  if (!company) {
    const authorMatch = html.match(/<meta[^>]*name=["'](?:author|company|publisher)["'][^>]*content=["']([^"']+)["']/i) ||
                        html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["'](?:author|company|publisher)["']/i);
    if (authorMatch && authorMatch[1]) {
      const aut = authorMatch[1].trim();
      if (!/greenhouse|lever|ashby|workable|workday|careers|jobs/i.test(aut)) {
        company = aut;
      }
    }
  }

  // 3. Page Title Parsing (<title>...</title>)
  const titleTagMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleTagMatch && titleTagMatch[1]) {
    const rawTitle = titleTagMatch[1]
      .replace(/&amp;/g, "&")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .trim();

    // Check "Job Application for <Role> at <Company>" or "Apply for <Role> at <Company>"
    const appForAt = rawTitle.match(/^(?:Job Application for|Apply for)\s+(.+?)\s+at\s+([^-|–—·]+)/i);
    if (appForAt) {
      if (!title) title = appForAt[1].trim();
      if (!company) company = appForAt[2].trim();
    } else {
      const atMatch = rawTitle.match(/^(.+?)\s+at\s+([^-|–—·]+)$/i);
      if (atMatch) {
        if (!title) title = atMatch[1].trim();
        if (!company) company = atMatch[2].trim();
      } else {
        const parts = rawTitle.split(/\s*[-|–—·]\s*/);
        if (parts.length >= 2) {
          const isP0Role = /engineer|developer|manager|lead|architect|consultant|specialist|officer|analyst|tester|sre|qa/i.test(parts[0]);
          const isP1Role = /engineer|developer|manager|lead|architect|consultant|specialist|officer|analyst|tester|sre|qa/i.test(parts[1]);
          if (isP0Role && !isP1Role) {
            if (!title) title = parts[0].trim();
            if (!company) company = parts[1].replace(/careers|jobs|recruitment|at /i, "").trim();
          } else if (isP1Role && !isP0Role) {
            if (!title) title = parts[1].trim();
            if (!company) company = parts[0].replace(/careers|jobs|recruitment|at /i, "").trim();
          } else {
            if (!title) title = parts[0].trim();
            if (!company) company = parts[1].replace(/careers|jobs|recruitment|at /i, "").trim();
          }
        } else {
          if (!title) title = rawTitle;
        }
      }
    }
  }

  // Clean title from "Job Application for "
  if (title) {
    title = title.replace(/^(?:Job Application for|Apply for)\s+/i, "");
    if (company && title.toLowerCase().includes(` at ${company.toLowerCase()}`)) {
      title = title.replace(new RegExp(`\\s+at\\s+${company}`, "i"), "").trim();
    }
    title = cleanJobTitle(title) || title;
  }

  // 4. URL fallback for Company if still generic
  if (!company || /^(?:Hiring Company|Company|Employer|Job Vacancy)$/i.test(company)) {
    const urlComp = extractCompanyFromUrl(targetUrl);
    if (urlComp) company = urlComp;
  }

  return {
    title: title || "Job Vacancy",
    company: company || "Hiring Company",
    location: location || "Remote / United Kingdom",
    salary,
    fullJd: description
  };
}

export function sanitizeJobMetadata(job: any): any {
  if (!job) return job;
  let title = (job.title || job.role || "").trim();
  let company = (job.company || "").trim();
  const url = job.url || "";

  const isGenericCompany = !company || /^(?:Hiring Company|Company|Employer|Job Vacancy)$/i.test(company);

  if (isGenericCompany && title) {
    const appForAt = title.match(/^(?:Job Application for|Apply for)\s+(.+?)\s+at\s+([^-|–—·]+)/i);
    if (appForAt) {
      title = appForAt[1].trim();
      company = appForAt[2].trim();
    } else {
      const atMatch = title.match(/^(.+?)\s+at\s+([^-|–—·]+)$/i);
      if (atMatch) {
        title = atMatch[1].trim();
        company = atMatch[2].trim();
      } else {
        const parts = title.split(/\s*[-|–—·]\s*/);
        if (parts.length >= 2) {
          const isP0Role = /engineer|developer|manager|lead|architect|consultant|specialist|officer|analyst|tester|sre|qa/i.test(parts[0]);
          const isP1Role = /engineer|developer|manager|lead|architect|consultant|specialist|officer|analyst|tester|sre|qa/i.test(parts[1]);
          if (isP0Role && !isP1Role) {
            title = parts[0].trim();
            company = parts[1].replace(/careers|jobs|recruitment|at /i, "").trim();
          } else if (isP1Role && !isP0Role) {
            title = parts[1].trim();
            company = parts[0].replace(/careers|jobs|recruitment|at /i, "").trim();
          }
        }
      }
    }
  }

  if ((!company || /^(?:Hiring Company|Company|Employer|Job Vacancy)$/i.test(company)) && url) {
    const urlComp = extractCompanyFromUrl(url);
    if (urlComp) company = urlComp;
  }

  if (title) {
    title = title.replace(/^(?:Job Application for|Apply for)\s+/i, "");
    if (company && title.toLowerCase().includes(` at ${company.toLowerCase()}`)) {
      title = title.replace(new RegExp(`\\s+at\\s+${company}`, "i"), "").trim();
    } else {
      const genericAt = title.match(/\s+at\s+([^–—|-]+)$/i);
      if (genericAt && genericAt[1]) {
        if (!company || /^(?:Hiring Company|Company|Employer|Job Vacancy)$/i.test(company)) {
          company = genericAt[1].trim();
        }
        title = title.slice(0, genericAt.index).trim();
      }
    }
    title = cleanJobTitle(title) || title;
  }

  job.title = title || job.title;
  job.role = title || job.role || job.title;
  job.company = company || job.company;
  return job;
}

async function fetchJobDescription(job: { id?: string; url?: string; portal?: string; title?: string }): Promise<string | null> {
  const url = job.url || "";
  const portal = job.portal || "";

  // 1. LinkedIn detail
  if (portal === "linkedin-search" || url.includes("linkedin.com")) {
    const liCliPath = join(APP_ROOT, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
    if (existsSync(liCliPath) && url) {
      try {
        const res = await runCliAsync([BUN_EXECUTABLE, "run", liCliPath, "detail", url, "--format", "json"], 10000);
        if (res.status === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          if (parsed.description && parsed.description.length > 50) {
            return parsed.description;
          }
        }
      } catch (e) {
        console.warn("Failed to fetch LinkedIn detail for:", url, e);
      }
    }
  }

  // 2. Freehire detail
  if (portal === "freehire-ats" || url.includes("freehire.me") || job.id?.startsWith("fh_")) {
    const freehireCliPath = join(APP_ROOT, ".agents", "skills", "freehire-search", "cli", "src", "cli.ts");
    if (existsSync(freehireCliPath)) {
      const slug = (url.includes("freehire.me/jobs/") ? url.split("/jobs/")[1]?.split("?")[0] : "") ||
                   (job.id ? job.id.replace(/^fh_/, "") : "");
      if (slug) {
        try {
          const res = await runCliAsync([BUN_EXECUTABLE, "run", freehireCliPath, "detail", slug, "--format", "json"], 10000);
          if (res.status === 0 && res.stdout) {
            const parsed = JSON.parse(res.stdout);
            if (parsed.description && parsed.description.length > 500 && !parsed.description.endsWith("…") && !parsed.description.endsWith("...")) {
              return parsed.description;
            }
          }
        } catch (e) {
          console.warn("Failed to fetch Freehire detail for:", slug, e);
        }
      }
    }
  }

  // 3. Reed detail (Full job description from official API or web page)
  if (portal === "reed" || url.includes("reed.co.uk")) {
    const reedJobIdMatch = url.match(/reed\.co\.uk\/jobs\/[^/]+\/(\d+)/i) ||
                           url.match(/\/(\d{6,10})/i) ||
                           (job.id ? job.id.match(/^reed_(\d+)/) : null);
    const reedJobId = reedJobIdMatch ? reedJobIdMatch[1] : null;
    const config = searchConfigManager.get();

    // 3a. Use official Reed Job Details API if API key is configured
    if (config.reedApiKey && reedJobId) {
      try {
        const auth = Buffer.from(`${config.reedApiKey}:`).toString("base64");
        const resp = await fetch(`https://www.reed.co.uk/api/1.0/jobs/${reedJobId}`, {
          headers: { Authorization: `Basic ${auth}` },
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const data = (await resp.json()) as any;
          const desc = data?.jobDescription;
          if (desc && desc.length > 50) {
            return cleanHtmlDescription(desc);
          }
        }
      } catch (e) {
        console.warn("Reed API detail fetch error:", e);
      }
    }

    // 3b. Fallback to Reed web page __NEXT_DATA__ extraction
    const targetUrl = url || (reedJobId ? `https://www.reed.co.uk/jobs/${reedJobId}` : "");
    if (targetUrl) {
      try {
        const resp = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
          },
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const html = await resp.text();
          const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/);
          if (nextDataMatch) {
            const data = JSON.parse(nextDataMatch[1]);
            const desc = data?.props?.pageProps?.consolidatedJobDetails?.jobDetails?.description;
            if (desc && desc.length > 50) {
              return cleanHtmlDescription(desc);
            }
          }
        }
      } catch (e) {
        console.warn("Reed web detail fetch error:", e);
      }
    }
  }

  // 4. Schema.org JobPosting JSON-LD & Direct Web Extraction (for any direct ATS or job URL)
  if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
    try {
      const resp = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        },
        redirect: "follow",
        signal: AbortSignal.timeout(10000)
      });
      if (resp.ok) {
        const html = await resp.text();
        const jsonLdRegex = /<script\s+[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
        let m: RegExpExecArray | null;
        while ((m = jsonLdRegex.exec(html)) !== null) {
          try {
            const parsed = JSON.parse(m[1]);
            const candidate = Array.isArray(parsed) ? parsed.find(x => x["@type"] === "JobPosting") :
                             (parsed["@type"] === "JobPosting" ? parsed :
                             (parsed["@graph"] ? parsed["@graph"].find((x: any) => x["@type"] === "JobPosting") : null));
            if (candidate && candidate.description && candidate.description.length > 80) {
              return cleanHtmlDescription(candidate.description);
            }
          } catch {
            // Ignore parse errors from non-standard JSON-LD
          }
        }

        // Interstitial redirection detection (WhatJobs, Appcast, tracking redirects)
        const redirectMatch = html.match(/window\.location\.replace\(\s*["']([^"']+)["']\s*\)/i) ||
                              html.match(/<meta[^>]*http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"']+)["']/i);
        if (redirectMatch && redirectMatch[1]) {
          const targetRedirectUrl = redirectMatch[1];
          try {
            const redirectResp = await fetch(targetRedirectUrl, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
              },
              redirect: "follow",
              signal: AbortSignal.timeout(10000)
            });
            if (redirectResp.ok) {
              const redirectHtml = await redirectResp.text();
              const redirectClean = cleanHtmlDescription(redirectHtml);
              if (redirectClean && redirectClean.length > 200 && !/window\.location|WhatJobs Jobs Search|__CF\$cv\$params/i.test(redirectClean)) {
                return redirectClean;
              }
            }
          } catch {}
          return null;
        }

        const cleanText = cleanHtmlDescription(html);
        const isRedirectOrChallenge = /window\.location|__CF\$cv\$params|If you are not automatically redirected|click here/i.test(cleanText) ||
                                     /WhatJobs Jobs Search/i.test(cleanText);
        if (cleanText && cleanText.length > 300 && !isRedirectOrChallenge) {
          return cleanText;
        }
      }
    } catch (e) {
      console.warn("Direct web JD fetch error for:", url, e);
    }
  }

  return null;
}

// Scrape and structure any job posting from a direct URL (LinkedIn, Freehire, Reed, Greenhouse, Lever, direct web)
async function scrapeJobFromUrl(targetUrl: string, targetProfileId?: string): Promise<any> {
  const seen = readSeenJobs();
  const jobId = `ext_${Date.now()}`;
  let title = "Job Vacancy";
  let company = "Hiring Company";
  let location = "Remote / United Kingdom";
  let salary = "Competitive";
  let fullJd = "";
  let keySkills: string[] = [];

  // 1. If it's a LinkedIn URL, invoke LinkedIn CLI detail fetcher
  if (targetUrl.includes("linkedin.com")) {
    const liCliPath = join(APP_ROOT, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
    if (existsSync(liCliPath)) {
      try {
        const res = await runCliAsync([BUN_EXECUTABLE, "run", liCliPath, "detail", targetUrl, "--format", "json"], 12000);
        if (res.status === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout);
          if (parsed.title) title = parsed.title;
          if (parsed.company) company = parsed.company;
          if (parsed.location) location = parsed.location;
          if (parsed.description) fullJd = parsed.description;
          if (parsed.key_skills) keySkills = parsed.key_skills;
        }
      } catch (e) {
        console.warn("LinkedIn CLI detail error:", e);
      }
    }
  }

  // 2. If it's a Reed URL, fetch via official Reed API or __NEXT_DATA__
  if (targetUrl.includes("reed.co.uk")) {
    const reedJobIdMatch = targetUrl.match(/reed\.co\.uk\/jobs\/[^/]+\/(\d+)/i) || targetUrl.match(/\/(\d{6,10})/i);
    const reedJobId = reedJobIdMatch ? reedJobIdMatch[1] : null;
    const config = searchConfigManager.get();

    if (config.reedApiKey && reedJobId) {
      try {
        const auth = Buffer.from(`${config.reedApiKey}:`).toString("base64");
        const resp = await fetch(`https://www.reed.co.uk/api/1.0/jobs/${reedJobId}`, {
          headers: { Authorization: `Basic ${auth}` },
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const data = (await resp.json()) as any;
          if (data.jobTitle) title = data.jobTitle;
          if (data.employerName) company = data.employerName;
          if (data.locationName) location = data.locationName;
          if (data.salary) salary = data.salary;
          if (data.jobDescription) fullJd = cleanHtmlDescription(data.jobDescription);
        }
      } catch (e) {
        console.warn("Reed API scrape error:", e);
      }
    }

    if (!fullJd) {
      try {
        const resp = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
          },
          signal: AbortSignal.timeout(10000)
        });
        if (resp.ok) {
          const html = await resp.text();
          const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/);
          if (nextDataMatch) {
            const data = JSON.parse(nextDataMatch[1]);
            const cjd = data?.props?.pageProps?.consolidatedJobDetails;
            const jd = cjd?.jobDetails;
            const ga = cjd?.gaTags;
            if (ga?.jobTitle) title = ga.jobTitle;
            if (ga?.jobRecruiterName) company = ga.jobRecruiterName;
            if (ga?.jobLocation) location = ga.jobLocation;
            if (jd?.jobSalary?.displaySalary) salary = jd.jobSalary.displaySalary;
            if (jd?.description) fullJd = cleanHtmlDescription(jd.description);
          }
        }
      } catch (e) {
        console.warn("Reed web scrape error:", e);
      }
    }
  }

  // 3. Generic HTTP fetch for any web page (Greenhouse, Lever, Workable, direct website)
  if (!fullJd || fullJd.length < 50 || company === "Hiring Company") {
    try {
      const res = await fetch(targetUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        },
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const html = await res.text();
        const extracted = extractJobMetadataFromHtml(html, targetUrl);
        if (extracted.title && (title === "Job Vacancy" || title.startsWith("Job Application for") || title.includes(" at "))) {
          title = extracted.title;
        }
        if (extracted.company && (company === "Hiring Company" || company === "Company")) {
          company = extracted.company;
        }
        if (extracted.location && location === "Remote / United Kingdom") {
          location = extracted.location;
        }
        if (extracted.salary && salary === "Competitive") {
          salary = extracted.salary;
        }
        if (extracted.fullJd && (!fullJd || fullJd.length < 100)) {
          fullJd = extracted.fullJd;
        } else if (!fullJd) {
          const cleanText = html
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
            .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          if (cleanText.length > 100) {
            fullJd = cleanText.slice(0, 6000);
          }
        }
      }
    } catch (e) {
      console.warn("Generic web fetch error for URL:", targetUrl, e);
    }
  }

  // Ensure title and company are fully normalized and sanitized
  const sanitized = sanitizeJobMetadata({ title, company, location, salary, url: targetUrl });
  title = sanitized.title;
  company = sanitized.company;

  const activeProfile = targetProfileId
    ? (profilesManager.getProfile(targetProfileId) || profilesManager.getActiveProfile())
    : profilesManager.getActiveProfile();
  const analysis = fullJd.length >= 80
    ? analyzeApplication(activeProfile, { company, role: title, location, fullJd, keySkills })
    : null;
  const sponsor = checkSponsor(company, fullJd);

  const newJob = {
    id: jobId,
    company: company || "Company",
    title: title || "Platform Engineer",
    role: title || "Platform Engineer",
    location: location || "Remote / UK",
    status: "new",
    url: targetUrl,
    full_jd: fullJd,
    key_skills: keySkills,
    date_scraped: new Date().toISOString(),
    source: "Instant URL Import",
    portal: "external-url",
    profileId: activeProfile.id,
    imported_by_profiles: [activeProfile.id],
    is_imported: true,
    imported: true,
    sponsor_verified: sponsor.verified,
    is_new_sponsor: sponsor.isNewSponsor,
    new_sponsor_date: sponsor.newSponsorDetails?.date || null,
    new_sponsor_formatted: sponsor.newSponsorDetails?.formattedDate || null,
    new_sponsor_org: sponsor.newSponsorDetails?.organisation || null,
    sponsor_badge: sponsor.badge,
    sponsor_label: sponsor.label,
    sponsorship_status: sponsor.assessment.vacancyStatus,
    sponsorship_evidence: sponsor.assessment.vacancyEvidence,
    sponsorship_employer: sponsor.isNewSponsor ? (sponsor.newSponsorDetails?.organisation || sponsor.assessment.employer.organisation || "") : (sponsor.assessment.employer.organisation || ""),
    fit_score: analysis?.overallScore || 0
  };

  seen[jobId] = newJob;
  saveSeenJobs(seen);
  return newJob;
}

// Initial verified seed postings
const INITIAL_SEED_JOBS = [
  {
    id: "opencast_devops_sr",
    title: "Devops - Senior Consultant",
    company: "Opencast Software Europe Limited",
    location: "Newcastle Upon Tyne, England, United Kingdom",
    salary: "£61,000 - £85,000",
    url: "https://www.linkedin.com/jobs/view/4472952380",
    posted_date: "2026-10-24",
    fit_score: 95,
    summary: "Build and scale high-impact platform systems with AWS EKS, Terraform, CI/CD, and GitOps for UK government & healthcare clients. B-Corp certified.",
    key_skills: ["AWS", "Kubernetes", "EKS", "Terraform", "CI/CD", "Consulting", "GitOps", "Python"],
    cv_file: "",
    cover_file: "",
    status: "new",
    full_jd: `Devops - Senior Consultant\nOpencast | B Corp™ · Newcastle Upon Tyne, England, United Kingdom\nSalary: £61,000 - £85,000\n\nReady to automate, innovate and make a real impact? We’re a growing tech consultancy that creates user-centred solutions with purpose for our clients in government, healthcare and purpose-driven businesses.\n\nKey Responsibilities:\n- Outage response, triaging issues, balancing stakeholder concerns.\n- Designing, developing, and implementing continuous deployment solutions.\n- Collaborating with clients to understand ways of working; learning new tools.\n- Mentoring other developers.\n- Contributing within Opencast communities.\n- Adhering to information security and quality policies.`
  },
  {
    id: "scott_logic_platform_lead",
    title: "Platform Engineer (Senior/Lead)",
    company: "Scott Logic",
    location: "Newcastle Upon Tyne, England, United Kingdom",
    salary: "£65,000 - £85,000",
    url: "https://uk.linkedin.com/jobs/view/platform-engineer-senior-lead-at-scott-logic-4457398385",
    posted_date: "2026-10-22",
    fit_score: 96,
    summary: "Lead client-facing cloud platforms and DevOps practices. Modern IaC (Terraform, CloudFormation), AWS cloud engineering, Kubernetes, and Python automation. Newcastle Helix HQ.",
    key_skills: ["Terraform", "AWS", "CI/CD", "Python", "Kubernetes", "CloudFormation", "Architecture", "Mentorship"],
    cv_file: "",
    cover_file: "",
    status: "new",
    full_jd: `Platform Engineer (Senior/Lead)\nScott Logic · Newcastle Upon Tyne, England, United Kingdom (The Lumen, Newcastle Helix)\n\nAt Scott Logic, we have a reputation for world-class software delivery. We are trusted by some of the world’s leading organisations to build reliable, high-performance, business-critical solutions – and expert advice.\n\nOur Platform Engineers design, build and manage cloud infrastructure and delivery platforms to support modern DevOps practices: CI/CD processes, deployment pipelines, building robust platform infrastructure, and migrating complex systems from on-premises to cloud providers.\n\nWhat are we looking for?\n- Modern Infrastructure as Code tools: Terraform, CloudFormation, Bicep.\n- Familiarity with major cloud platforms, particularly AWS or Azure.\n- Good CI/CD and deployment automation experience.\n- Python or other scripting languages for DevOps tasks.\n- Problem-solving, communication skills, and collaborative approach.\n- Good practices around security, reliability, observability, cost efficiency, performance, and governance.\n- For lead roles: good technical leadership experience, understanding what makes a team successful, and supporting colleagues.\n- Experience with containerisation, Kubernetes, or data platforms (nice-to-have).`
  },
  {
    id: "version1_aws_sr",
    title: "Senior AWS Engineer",
    company: "Version 1",
    location: "Newcastle Upon Tyne, England, United Kingdom",
    salary: "£60,000 - £75,000",
    url: "https://uk.linkedin.com/jobs/view/senior-aws-engineer-at-version-1-4474822459",
    posted_date: "2026-10-08",
    fit_score: 91,
    summary: "Enterprise AWS cloud migrations, IaC infrastructure with Terraform, automated pipeline creation, container orchestration, and multi-account governance.",
    key_skills: ["AWS", "Terraform", "Docker", "DevOps", "Python", "Linux"],
    cv_file: "",
    cover_file: "",
    status: "new"
  },
  {
    id: "balyasny_platform_accel",
    title: "Senior Software Engineer, Platform Engineering",
    company: "Balyasny Asset Management L.P.",
    location: "Remote / London Area, United Kingdom",
    salary: "£90,000 - £120,000",
    url: "https://uk.linkedin.com/jobs/view/4478479759",
    posted_date: "2026-10-14",
    fit_score: 94,
    summary: "Developer acceleration, modern containerized platforms, Kubernetes orchestration, telemetry, CI/CD tooling, and internal developer platforms (IDP).",
    key_skills: ["Kubernetes", "AWS", "Developer Experience", "CI/CD", "Go/Python", "Terraform"],
    cv_file: "",
    cover_file: "",
    status: "new"
  },
  {
    id: "robinhood_custody_platform",
    title: "Senior Platform / Custody Services Engineer",
    company: "Robinhood",
    location: "Remote (United Kingdom)",
    salary: "£95,000 - £130,000",
    url: "https://uk.linkedin.com/jobs/view/4448423549",
    posted_date: "2026-10-09",
    fit_score: 92,
    summary: "High-throughput financial cloud infrastructure, fault-tolerant distributed systems, AWS EKS, Kafka streaming pipelines, and microservices security.",
    key_skills: ["AWS", "Kubernetes", "Kafka", "High Availability", "Terraform", "SRE"],
    cv_file: "",
    cover_file: "",
    status: "new"
  }
];

// Helper to seed initial jobs if empty
function getJobDedupKey(job: { url?: string; company?: string; title?: string }): string {
  // 1. Normalized company + role deduplication:
  // When both company and title exist, matching by company + title prevents duplicate postings
  // across multiple job boards (Indeed, Glassdoor, LinkedIn, Google Jobs, and direct careers).
  const normCompany = (job.company || "").toLowerCase()
    .replace(/\b(europe limited|limited|ltd|b corp™|b corp|l\.p\.|lp|inc|llc|uk & ireland|plc)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
  const normTitle = (job.title || "").toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/[^a-z0-9]/g, "");
  if (normCompany && normTitle) {
    return `ct_${normCompany}_${normTitle}`;
  }

  const url = (job.url || "").trim();
  // Indeed jk ID (e.g. jk=d82bc175fd28e64f)
  const jkMatch = url.match(/[?&]jk=([a-f0-9]+)/i);
  if (jkMatch) return `indeed_${jkMatch[1].toLowerCase()}`;

  // Extract 6+ digit portal job ID (e.g. LinkedIn 4472952380, Glassdoor 1010314493102)
  const idMatch = url.match(/(\d{6,})/);
  if (idMatch) return `job_id_${idMatch[1]}`;
  
  // Normalized URL without query parameters or subdomains
  const normUrl = url.split("?")[0].replace(/^https?:\/\/(www\.|uk\.)?/, "").replace(/\/$/, "");
  if (normUrl) return `url_${normUrl}`;

  return `fallback_${Math.random()}`;
}

function initializeSeed() {
  const seen = readSeenJobs();
  let changed = false;
  for (const job of INITIAL_SEED_JOBS) {
    const seedDedupKey = getJobDedupKey(job);
    const existingKey = Object.keys(seen).find(k => getJobDedupKey(seen[k]) === seedDedupKey);

    if (!existingKey) {
      seen[job.id] = {
        title: job.title,
        company: job.company,
        url: job.url,
        location: job.location,
        salary: job.salary,
        posted_date: job.posted_date,
        first_seen: "2026-10-25",
        fit: "high",
        fit_score: job.fit_score,
        summary: job.summary,
        key_skills: job.key_skills,
        status: job.status,
        cv_file: job.cv_file,
        cover_file: job.cover_file,
        full_jd: (job as any).full_jd || "",
        portal: "linkedin-search",
        source: "cli"
      };
      changed = true;
    } else if ((job as any).full_jd && !seen[existingKey].full_jd) {
      seen[existingKey].full_jd = (job as any).full_jd;
      if (!seen[existingKey].cv_file) seen[existingKey].cv_file = job.cv_file;
      if (!seen[existingKey].cover_file) seen[existingKey].cover_file = job.cover_file;
      changed = true;
    }
  }
  if (changed) {
    saveSeenJobs(seen);
  }
}

initializeSeed();

export interface ScrapeOutcome {
  success: boolean;
  addedCount: number;
  enrichedCount: number;
  filteredCount: number;
  foundCount: number;
  sponsorshipMode: SponsorshipMode;
  sponsorRegistry?: any;
  sources: SourceReport[];
  query: string | null;
  location: string | null;
  completedAt: string;
  error?: string;
}

export async function runScrapeForProfile(
  profile: CandidateProfile,
  options?: { query?: string; location?: string; minSalary?: number; sponsorshipMode?: SponsorshipMode }
): Promise<ScrapeOutcome> {
  const config = searchConfigManager.get();
  const sponsorshipMode = ["all", "licensed", "explicit"].includes(options?.sponsorshipMode || "")
    ? options!.sponsorshipMode!
    : config.sponsorshipMode;
  const registry = await sponsorRegistry.refresh(false);
  const targetRoles = options?.query
    ? [options.query]
    : (profile?.targetRoles && profile.targetRoles.length > 0)
    ? profile.targetRoles.slice(0, 4)
    : [profile?.headline || "Software Engineer"];

  const countryInfo = detectCandidateCountry(profile?.location, options?.location ? [options.location] : profile?.targetLocations, profile?.postcode, profile?.country);
  const defaultFallbackLoc = profile?.location || countryInfo.countryName;
  const targetLocations = options?.location
    ? [options.location]
    : (profile?.targetLocations && profile.targetLocations.length > 0)
    ? profile.targetLocations.slice(0, 3)
    : [defaultFallbackLoc];

  const primaryLoc = targetLocations[0] || defaultFallbackLoc;

  // Dynamically build search queries from active candidate's target roles and actual locations
  const liQueries: Array<{ q: string; l: string }> = [];
  for (const role of targetRoles) {
    liQueries.push({ q: role, l: primaryLoc });
    for (const loc of targetLocations.slice(1)) {
      if (loc.toLowerCase() !== primaryLoc.toLowerCase() && loc.toLowerCase() !== "remote") {
        liQueries.push({ q: role, l: loc });
      }
    }
  }
  if (targetRoles.length > 0) {
    liQueries.push({ q: targetRoles[0], l: `Remote, ${countryInfo.countryName}` });
  }

  let addedCount = 0;
  let enrichedCount = 0;
  let filteredCount = 0;
  let totalFoundCount = 0;
  const seen = readSeenJobs();
  const activeSkills = Object.values(profile?.skills || {})
    .flat()
    .filter(Boolean)
    .slice(0, 6) as string[];
  const reports: SourceReport[] = [];
  const countResult = (result: ReturnType<typeof ingestDiscoveredJob>) => {
    if (result === "added") addedCount++;
    else if (result === "enriched") enrichedCount++;
    else if (result === "filtered") filteredCount++;
  };
  const counters = () => ({ addedCount, enrichedCount, filteredCount });
  const withCounts = (report: SourceReport, before: ReturnType<typeof counters>): SourceReport => ({
    ...report,
    added: addedCount - before.addedCount,
    enriched: enrichedCount - before.enrichedCount,
    filtered: filteredCount - before.filteredCount,
  });

  if (config.sources.linkedin) {
    const before = counters();
    const liCliPath = join(APP_ROOT, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts");
    let found = 0;
    let successfulQueries = 0;
    let lastError = "";
    if (existsSync(liCliPath)) {
      for (const query of liQueries.slice(0, 4)) {
        const res = await runCliAsync([BUN_EXECUTABLE, "run", liCliPath, "search", "-q", query.q, "-l", query.l, "--jobage", "7", "--limit", "8"]);
        if (res.status !== 0 || !res.stdout) {
          lastError = res.stderr || "Search process failed";
          continue;
        }
        try {
          const data = JSON.parse(res.stdout);
          successfulQueries++;
          for (const item of Array.isArray(data.results) ? data.results : []) {
            found++;
            totalFoundCount++;
            countResult(ingestDiscoveredJob(seen, {
              id: `li_${item.id}`, title: item.title, company: item.company, url: item.url,
              location: item.location || "United Kingdom",
              postedDate: item.date,
              postedAt: item.posted_at || item.postedAt || (item.date && item.date.includes("T") ? item.date : undefined),
              description: item.snippet || item.summary || "",
              skills: activeSkills, portal: "linkedin-search", source: "cli",
            }, profile, sponsorshipMode));
          }
        } catch (error: any) { lastError = `Unreadable scraper response: ${error.message}`; }
      }
    } else {
      lastError = "Built-in LinkedIn scraper files are missing from this installation.";
    }
    reports.push(withCounts({ source: "LinkedIn", status: successfulQueries ? "ok" : "failed", found, reason: successfulQueries ? undefined : (lastError || "Search returned no readable response"), guidance: successfulQueries ? undefined : "Reinstall the latest app package, then retry. If the files are present, check the internet connection and wait before retrying to avoid rate limits." }, before));
  } else reports.push({ source: "LinkedIn", status: "skipped", found: 0, reason: "Disabled" });

  if (config.sources.freehire) {
    const before = counters();
    const freehireCliPath = join(APP_ROOT, ".agents", "skills", "freehire-search", "cli", "src", "cli.ts");
    let found = 0;
    let successfulQueries = 0;
    let lastError = "";
    if (existsSync(freehireCliPath)) {
      const freehireArgsList: Array<string[]> = [];
      for (const role of targetRoles.slice(0, 3)) {
        freehireArgsList.push(["search", "-q", role, "--country", countryInfo.freehireCode, "--jobage", "7", "--limit", "15"]);
      }

      const candidateSkillsFaceted = activeSkills
        .map(s => s.toLowerCase().split(/[\s(/,]/)[0])
        .filter(s => s && s.length > 2 && s.length < 15)
        .slice(0, 4);

      if (candidateSkillsFaceted.length > 0) {
        freehireArgsList.push(["search", "--skill", candidateSkillsFaceted.join(","), "--country", countryInfo.freehireCode, "--jobage", "7", "--limit", "15"]);
      }

      for (const args of freehireArgsList.slice(0, 4)) {
        const res = await runCliAsync([BUN_EXECUTABLE, "run", freehireCliPath, ...args]);

        if (res.status === 0 && res.stdout) {
          try {
            const data = JSON.parse(res.stdout);
            successfulQueries++;
            const items = data.results || data.jobs || [];
            if (Array.isArray(items)) {
              for (const job of items) {
                found++;
                totalFoundCount++;
                const cleanSlug = (job.slug || job.id || "").replace(/[^a-zA-Z0-9_-]/g, "_");
                const compName = job.company || job.company_name || "Tech Company";
                countResult(ingestDiscoveredJob(seen, {
                  id: `fh_${cleanSlug}`, title: job.title, company: compName, url: job.url,
                  location: job.location || (job.work_mode === "remote" ? `Remote (${countryInfo.countryName})` : countryInfo.countryName),
                  postedDate: job.date || job.posted_at?.split("T")[0],
                  postedAt: job.posted_at || (job.date && job.date.includes("T") ? job.date : undefined),
                  ...getSourceAvailabilityMetadata(job),
                  isContract: isContractRole({ ...job, title: job.title, description: job.description || job.summary }),
                  description: job.description || "",
                  summary: job.summary || "", skills: job.skills || [],
                  salary: job.salary_min ? `£${job.salary_min.toLocaleString()} - £${(job.salary_max || job.salary_min).toLocaleString()}` : undefined,
                  portal: "freehire-ats", source: "cli",
                }, profile, sponsorshipMode));
              }
            }
          } catch (err) {
            console.error("Error parsing Freehire result:", err);
            lastError = `Unreadable scraper response: ${String(err)}`;
          }
        } else lastError = res.stderr || "Search process failed";
      }
    } else lastError = "Built-in Direct ATS scraper files are missing from this installation.";
    reports.push(withCounts({ source: "Direct ATS", status: successfulQueries ? "ok" : "failed", found, reason: successfulQueries ? undefined : (lastError || "Search returned no readable response"), guidance: successfulQueries ? undefined : "Reinstall the latest app package, then retry. If the files are present, check the internet connection." }, before));
  } else reports.push({ source: "Direct ATS", status: "skipped", found: 0, reason: "Disabled" });

  const apiLocation = targetLocations.find(location => location.toLowerCase() !== "remote") || primaryLoc;
  const apiSources: Array<{ enabled: boolean; name: string; keyReady: boolean; search: (query: string, location: string) => Promise<SourceJob[]> }> = [
    { enabled: config.sources.cvLibrary, name: "CV-Library", keyReady: Boolean(config.cvLibraryApiKey), search: (q, l) => searchCvLibrary(config, q, l) },
    { enabled: config.sources.reed, name: "Reed", keyReady: Boolean(config.reedApiKey), search: (q, l) => searchReed(config, q, l) },
    { enabled: config.sources.googleJobs, name: "Google Jobs", keyReady: Boolean(config.serpApiKey), search: (q, l) => searchGoogleJobs(config, q, l) },
    { enabled: config.sources.adzuna, name: "Adzuna", keyReady: Boolean(config.adzunaAppId && config.adzunaAppKey), search: (q, l) => searchAdzuna(config, q, l) },
    { enabled: config.sources.jobicy, name: "Jobicy", keyReady: true, search: (q, l) => searchJobicy(config, q, l) },
    { enabled: config.sources.arbeitnow, name: "Arbeitnow", keyReady: true, search: (q, l) => searchArbeitnow(config, q, l) },
    { enabled: config.sources.remotive, name: "Remotive", keyReady: true, search: (q, l) => searchRemotive(config, q, l) },
    { enabled: config.sources.greenhouse, name: "Greenhouse ATS", keyReady: true, search: (q, l) => searchGreenhouse(config, q, l) },
    { enabled: config.sources.lever, name: "Lever ATS", keyReady: true, search: (q, l) => searchLever(config, q, l) },
    { enabled: config.sources.ashby, name: "Ashby ATS", keyReady: true, search: (q, l) => searchAshby(config, q, l) },
    { enabled: Boolean(config.sources.jobspy), name: "JobSpy (Indeed, Glassdoor, Google)", keyReady: true, search: (q, l) => searchJobSpy(config, q, l, countryInfo.freehireCode) },
  ];
  for (const provider of apiSources) {
    const before = counters();
    if (!provider.enabled) {
      reports.push({ source: provider.name, status: "skipped", found: 0, reason: "Disabled" });
      continue;
    }
    if (!provider.keyReady) {
      reports.push({ source: provider.name, status: "skipped", found: 0, reason: "API key not configured", guidance: `Open Sources, enter the ${provider.name} credentials, save, and retry.` });
      continue;
    }
    try {
      const jobs = (await Promise.all(targetRoles.slice(0, 2).map(role => provider.search(role, apiLocation)))).flat();
      for (const job of jobs) {
        totalFoundCount++;
        countResult(ingestDiscoveredJob(seen, {
          id: `${job.portal}_${job.externalId}`, title: job.title, company: job.company, url: job.url,
          location: job.location, postedDate: job.postedDate, postedAt: job.postedAt, description: job.description,
          expiresAt: job.expiresAt, sourceIsActive: job.sourceIsActive, isContract: job.isContract,
          salary: job.salary, portal: job.portal, source: job.sourceLabel || "api",
        }, profile, sponsorshipMode));
      }
      reports.push(withCounts({ source: provider.name, status: "ok", found: jobs.length }, before));
    } catch (error: any) {
      reports.push(withCounts({ source: provider.name, status: "failed", found: 0, reason: error.message, guidance: "Check the internet connection and provider availability, or disable this supplemental source temporarily." }, before));
    }
  }

  const linkedinCliPath = config.sources.linkedin
    ? join(APP_ROOT, ".agents", "skills", "linkedin-search", "cli", "src", "cli.ts")
    : undefined;
  await refreshJobAvailability(seen, linkedinCliPath);
  saveSeenJobs(seen);
  const searchStatus: ScrapeOutcome = {
    success: true, addedCount, enrichedCount, filteredCount,
    foundCount: totalFoundCount,
    sponsorshipMode,
    sponsorRegistry: registry, sources: reports,
    query: options?.query || null, location: options?.location || null,
    completedAt: new Date().toISOString(),
  };
  try {
    writeFileSync(LAST_SEARCH_STATUS_FILE, JSON.stringify(searchStatus, null, 2), "utf-8");
  } catch (e) {
    console.error("Could not write LAST_SEARCH_STATUS_FILE:", e);
  }
  return searchStatus;
}

const schedulerService = new SchedulerService(profilesManager, async (profile) => {
  const result = await runScrapeForProfile(profile);
  return {
    foundCount: result.foundCount,
    addedCount: result.addedCount,
    error: result.success ? undefined : (result.error || "Failed"),
  };
});
schedulerService.start();

// Start Bun HTTP server
serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req, server) {
    const url = new URL(req.url);

    if (url.pathname === "/api/health" && req.method === "GET") {
      const diagnostics = getRuntimeDiagnostics();
      return Response.json({ status: diagnostics.healthy ? "ok" : "degraded", ...diagnostics });
    }

    if (url.pathname === "/api/diagnostics" && req.method === "GET") {
      return Response.json({ runtime: getRuntimeDiagnostics(), lastSearch: readLastSearchStatus(), sponsorRegistry: sponsorRegistry.status(), newSponsors: newSponsorsRegistry.status() });
    }

    if (url.pathname === "/api/search/status" && req.method === "GET") {
      const lastSearch = readLastSearchStatus();
      const activeProfile = profilesManager.getActiveProfile();
      const scheduleStatus = schedulerService.getStatus(activeProfile.id);
      const seen = readSeenJobs();
      const relevantJobsCount = Object.values(seen).filter((item: any) => isJobRelevantToProfile(item, activeProfile)).length;
      const totalJobsCount = Object.keys(seen).length;

      return Response.json({
        activeProfileId: activeProfile.id,
        lastSearch,
        relevantJobsCount,
        totalJobsCount,
        scheduleStatus: scheduleStatus.activeProfileSchedule,
        serverTime: new Date().toISOString(),
      });
    }

    // API: GET /api/jobs
    if (url.pathname === "/api/jobs" && req.method === "GET") {
      const seen = readSeenJobs();
      const instructions = readJobInstructions();
      const jobId = url.searchParams.get("jobId");
      const compact = !jobId && url.searchParams.get("view") === "feed";
      const refreshScores = compact && url.searchParams.get("score") === "1";
      if (refreshScores) server.timeout(req, 0);
      const targetProfileId = url.searchParams.get("profileId");
      const activeProfile = targetProfileId
        ? (profilesManager.getProfile(targetProfileId) || profilesManager.getActiveProfile())
        : profilesManager.getActiveProfile();
      const allProfiles = profilesManager.getAllProfiles();
      const tracker = readTracker(activeProfile);
      const scoreCache = compact ? feedScoreCache(activeProfile.id) : undefined;
      const profileRevision = compact || jobId
        ? createHash("sha256").update(JSON.stringify([
          APP_PROTOCOL_VERSION, 1, activeProfile.id, activeProfile.profileVersion, activeProfile.domain,
          activeProfile.visaSponsorshipRequired, activeProfile.spokenLanguages, activeProfile.location,
          activeProfile.targetLocations, activeProfile.targetRoles, activeProfile.preferredLanguage,
        ])).digest("hex") : "";

      let seenMutated = repairInvalidExpiryMetadata(seen);
      const seenEntries = Object.entries(seen);
      const postingUrlsByRole = new Map<string, Set<string>>();
      for (const [id, item] of seenEntries) {
        if (item.availability_status === "expired") continue;
        const key = getJobDedupKey(item);
        const urls = postingUrlsByRole.get(key) || new Set<string>();
        urls.add(postingUrl(item.url) || id);
        postingUrlsByRole.set(key, urls);
      }
      const selected = jobId && Object.hasOwn(seen, jobId) ? seen[jobId] : undefined;
      const selectedPosting = selected && selected.availability_status !== "expired" ? postingUrl(selected.url) : "";
      const candidates = (jobId ? seenEntries.filter(([id, item]) => id === jobId ||
        (selectedPosting && item.availability_status !== "expired" && postingUrl(item.url) === selectedPosting)) : seenEntries)
        .filter(([id, item]: [string, any]) => isJobRelevantToProfile(item, activeProfile, id));
      const buildJob = ([id, item]: [string, any], index: number) => {
          const origCompany = item.company;
          const origTitle = item.title;
          sanitizeJobMetadata(item);
          if (item.company !== origCompany || item.title !== origTitle) {
            seen[id] = item;
            seenMutated = true;
          }

          const dist = profilesManager.calculateDistance(item.location || "", activeProfile);
          const fullJd = item.full_jd || item.summary || "";
          const isContract = item.is_contract === true || isContractRole({
            title: item.title,
            description: item.full_jd,
            summary: item.summary,
            employment_type: item.employment_type,
            job_type: item.job_type,
          });
          if (isContract && item.is_contract !== true) {
            item.is_contract = true;
            seen[id] = item;
            seenMutated = true;
          }
          const sponsor = checkSponsor(item.company || "", fullJd);
          
          // Check if tracker has an entry via id, url, dedupKey, simpleKey, or normKey
          const itemDedupKey = getJobDedupKey(item);
          const simpleKey = `${item.company}_${item.title}`.toLowerCase();
          const normComp = (item.company || "").toLowerCase().replace(/[^a-z0-9]/g, "");
          const normRole = (item.title || "").toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9]/g, "");
          const normKey = `norm_${normComp}_${normRole}`;
          const profileTailored = item.tailored_by_profile?.[activeProfile.id];
          const distinctListing = item.relisted_from || (postingUrlsByRole.get(itemDedupKey)?.size || 0) > 1;
          const tracked = distinctListing
            ? tracker[id]
            : tracker[id] || (item.url ? tracker[item.url] : undefined) || tracker[itemDedupKey] || tracker[simpleKey] || tracker[normKey];

          // Status hierarchy scoped to the active candidate
          const trackedStatus = tracked?.status;
          const itemStatus = profileTailored?.status || ((item.profileId && item.profileId !== activeProfile.id) ? undefined : item.status);
          const status = profileTailored?.status ?? activeProfile.tracker?.[id]?.status ?? getHigherStatus(trackedStatus, itemStatus);

          // Strictly scope candidate files to the active profile to prevent cross-candidate leakage
          const trackedCv = (tracked && tracked.cvFile && isProfileOwnerOfFile(tracked.cvFile, activeProfile, allProfiles)) ? tracked.cvFile : "";
          const itemCv = (item.profileId === activeProfile.id && item.cv_file && isProfileOwnerOfFile(item.cv_file, activeProfile, allProfiles))
            ? item.cv_file
            : (!item.profileId && item.cv_file && isProfileOwnerOfFile(item.cv_file, activeProfile, allProfiles))
              ? item.cv_file
              : "";
          let cvFile = trackedCv || itemCv || "";

          const trackedCover = (tracked && tracked.coverFile && isProfileOwnerOfFile(tracked.coverFile, activeProfile, allProfiles)) ? tracked.coverFile : "";
          const itemCover = (item.profileId === activeProfile.id && item.cover_file && isProfileOwnerOfFile(item.cover_file, activeProfile, allProfiles))
            ? item.cover_file
            : (!item.profileId && item.cover_file && isProfileOwnerOfFile(item.cover_file, activeProfile, allProfiles))
              ? item.cover_file
              : "";
          let coverFile = trackedCover || itemCover || "";

          if (profileTailored) {
            if (!cvFile && profileTailored.cv_file && isProfileOwnerOfFile(profileTailored.cv_file, activeProfile, allProfiles)) {
              cvFile = profileTailored.cv_file;
            }
            if (!coverFile && profileTailored.cover_file && isProfileOwnerOfFile(profileTailored.cover_file, activeProfile, allProfiles)) {
              coverFile = profileTailored.cover_file;
            }
          }

          const target = {
            company: item.company || "",
            role: item.title || "",
            location: item.location || "",
            fullJd,
            keySkills: item.key_skills || item.keySkills || [],
          };
          const review = currentAtsReview(activeProfile, target, profileTailored?.ats_keyword_review);
          const baselineJob = review ? { ...target, atsKeywords: review.keywords } : target;
          const editions = applicationEditions(item, activeProfile.id, cvFile, coverFile);
          const cvPath = cvFile ? join(ROOT_DIR, cvFile) : "";
          const cvStat = cvPath && profileRevision ? statSync(cvPath, { throwIfNoEntry: false }) : undefined;
          const revision = profileRevision ? createHash("sha256").update(JSON.stringify([
            profileRevision, baselineJob, editions.resume_language, cvFile, cvStat ? [cvStat.mtimeMs, cvStat.size] : null,
          ])).digest("hex") : "";
          const cached = scoreCache?.entries.get(id);
          const knownScore = cached?.revision === revision ? cached : undefined;
          const analysis = !compact || (refreshScores && !knownScore) ? analyzeApplication(activeProfile, baselineJob) : undefined;
          const baselineScore = analysis?.overallScore ?? knownScore?.baseline_score ?? null;
          let baseCvScore: number | null = knownScore?.base_cv_score ?? null;
          let tailoredScore: number | null = knownScore?.tailored_score ?? null;
          let effectiveAnalysis = analysis;

          if (analysis && cvPath && (profileRevision ? cvStat : existsSync(cvPath))) {
            try {
              const cvText = readFileSync(cvPath, "utf-8");
              const comparison = makeCvComparison(activeProfile, baselineJob, editions.resume_language, analysis);
              const tailoredAnalysis = comparison.score(cvText);
              baseCvScore = comparison.base.analysis.overallScore;
              tailoredScore = tailoredAnalysis.overallScore;
              effectiveAnalysis = tailoredAnalysis;
            } catch (err) {
              console.warn("Error calculating tailored ATS score for", cvFile, err);
            }
          }
          const fitScore = tailoredScore ?? baselineScore;
          const fitVerdict = effectiveAnalysis?.verdict ?? knownScore?.fit_verdict;
          const keySkills = item.key_skills || item.keySkills || knownScore?.key_skills ||
            analysis?.requirements.filter(r => r.category === "technical").map(r => r.requirement) || [];
          if (scoreCache && analysis && fitVerdict) {
            scoreCache.entries.set(id, {
              revision, fit_score: fitScore!, baseline_score: baselineScore!, base_cv_score: baseCvScore,
              tailored_score: tailoredScore, fit_verdict: fitVerdict, key_skills: keySkills,
            });
            scoreCache.dirty = true;
          }

          const isImported = Boolean(
            item.is_imported ||
            item.imported ||
            item.portal === "external-url" ||
            (item.source && /import|external-url/i.test(item.source)) ||
            id.startsWith("ext_") ||
            id.startsWith("imported_")
          );

          const isHybrid = !dist.isRemote && (
            /hybrid/i.test(dist.tag || "") ||
            /hybrid/i.test(item.location || "") ||
            /hybrid/i.test(item.title || "") ||
            /\b(?:hybrid\s+work|hybrid\s+model|hybrid\s+working|flexible\s+hybrid|days?\s+(?:a|per)\s+week\s+(?:in|at)\s+(?:the\s+)?office|days?\s+(?:in|at)\s+the\s+office|hybrid\s+role|hybrid\s+basis|hybrid\s+contract|\d+\s+days?\s+(?:remote|office))\b/i.test(fullJd)
          );

          const requiresSc = Boolean(
            /\b(?:active\s+sc|must\s+hold\s+sc|sc\s+cleared|sc\s+clearance|security\s+cleared|dv\s+cleared|dv\s+clearance|security\s+check\s+clearance|mod\s+clearance|must\s+be\s+sc|hold\s+active\s+sc|obtain\s+sc\s+clearance|requires?\s+sc\s+clearance|eligib(?:le|ility)\s+for\s+sc|sc\s+status|bpss\s+and\s+sc)\b/i.test(item.title || "") ||
            /\b(?:active\s+sc|must\s+hold\s+sc|sc\s+cleared|sc\s+clearance|security\s+cleared|dv\s+cleared|dv\s+clearance|security\s+check\s+clearance|mod\s+clearance|must\s+be\s+sc|hold\s+active\s+sc|obtain\s+sc\s+clearance|requires?\s+sc\s+clearance)\b/i.test(fullJd)
          );

        return {
          id,
          title: item.title,
          company: item.company,
          location: item.location,
          distance_miles: dist.miles,
          commute_tag: dist.tag,
          is_remote: dist.isRemote,
          is_hybrid: isHybrid,
          requires_sc: requiresSc,
          salary: item.salary || "Competitive Market Rate",
          url: item.url,
          posted_date: item.posted_date || item.first_seen,
          posted_at: item.posted_at || (item.posted_date && item.posted_date.includes("T") ? item.posted_date : null),
          first_seen: item.first_seen,
          first_seen_at: item.first_seen_at || null,
          seen_order: index,
          fit_score: fitScore,
          baseline_score: baselineScore,
          base_cv_score: baseCvScore,
          tailored_score: tailoredScore,
          fit_verdict: fitVerdict,
          analysis: compact ? undefined : effectiveAnalysis,
          baseline_analysis: compact ? undefined : analysis,
          summary: compact ? (item.summary || fullJd).slice(0, 260) : item.summary || fullJd.slice(0, 260),
          full_jd: compact ? undefined : fullJd,
          key_skills: keySkills,
          details_pending: compact,
          details_revision: revision,
          sponsor_verified: sponsor.verified,
          is_new_sponsor: sponsor.isNewSponsor,
          new_sponsor_date: sponsor.newSponsorDetails?.date || null,
          new_sponsor_formatted: sponsor.newSponsorDetails?.formattedDate || null,
          new_sponsor_org: sponsor.newSponsorDetails?.organisation || null,
          sponsor_badge: sponsor.badge,
          sponsor_label: sponsor.label,
          sponsorship_status: sponsor.assessment.vacancyStatus,
          sponsorship_evidence: sponsor.assessment.vacancyEvidence,
          sponsorship_employer: sponsor.isNewSponsor ? (sponsor.newSponsorDetails?.organisation || sponsor.assessment.employer.organisation || "") : (sponsor.assessment.employer.organisation || ""),
          sponsorship_source: sponsor.assessment.employer.source,
          status,
          is_contract: isContract,
          availability_status: item.availability_status || "active",
          availability_reason: item.availability_reason || null,
          availability_closed_at: item.availability_closed_at || null,
          availability_checked_at: item.availability_checked_at || null,
          expires_at: item.expires_at || null,
          relisted_from: item.relisted_from || null,
          relisted_to: item.relisted_to || null,
          ignored: status === "ignored",
          cv_file: cvFile,
          cover_file: coverFile,
          ...editions,
          user_instructions: instructions[instructionKey(activeProfile.id, id)] ?? profileTailored?.user_instructions ?? (!item.profileId || item.profileId === activeProfile.id ? item.user_instructions || "" : ""),
          is_deep_tailored: profileTailored?.is_deep_tailored ?? (item.profileId === activeProfile.id ? item.is_deep_tailored : undefined),
          tailor_report: compact ? undefined : profileTailored?.tailor_report ?? (item.profileId === activeProfile.id ? item.tailor_report : undefined),
          ats_score_check: profileTailored?.ats_score_check,
          cv_quality: compact ? undefined : profileTailored?.cv_quality,
          cv_english_quality: compact ? undefined : profileTailored?.cv_english_quality,
          portal: item.portal || (isImported ? "external-url" : "linkedin-search"),
          is_imported: isImported,
          imported: isImported,
          profileId: item.profileId || (isImported ? activeProfile.id : undefined),
          imported_by_profiles: item.imported_by_profiles || (isImported ? [item.profileId || activeProfile.id] : undefined),
          source: item.source || (isImported ? "Instant URL Import" : undefined)
        };
      };
      const jobsList: ReturnType<typeof buildJob>[] = [];
      let yieldAt = performance.now() + 16;
      for (const [index, candidate] of candidates.entries()) {
        if (refreshScores && performance.now() >= yieldAt) {
          await Bun.sleep(0);
          if (req.signal.aborted) return new Response(null, { status: 204 });
          yieldAt = performance.now() + 16;
        }
        jobsList.push(buildJob(candidate, index));
      }
      if (scoreCache && refreshScores) saveFeedScores(scoreCache);

      // Keep different posting URLs separate even when the company and title match.
      const uniqueJobsMap = new Map<string, any>();
      for (const job of jobsList) {
        const dedupKey = job.availability_status === "expired" ? `expired_${job.id}` : (postingUrl(job.url) || job.id);
        const existing = uniqueJobsMap.get(dedupKey);
        if (!existing) {
          uniqueJobsMap.set(dedupKey, job);
        } else {
          // Never downgrade status: "applied" always wins over "drafted" and "new"
          const mergedStatus = getHigherStatus(existing.status, job.status);
          const mergedCvFile = existing.cv_file || job.cv_file || "";
          const cvOwner = existing.cv_file ? existing : job;
          const mergedCoverFile = existing.cover_file || job.cover_file || "";
          const mergedFullJd = (existing.full_jd && existing.full_jd.length >= (job.full_jd || "").length) ? existing.full_jd : (job.full_jd || "");
          const isImported = Boolean(existing.is_imported || job.is_imported || existing.imported || job.imported || existing.id?.startsWith("ext_") || job.id?.startsWith("ext_"));
          const mergedImportedBy = Array.from(new Set([...(existing.imported_by_profiles || []), ...(job.imported_by_profiles || [])]));

          uniqueJobsMap.set(dedupKey, {
            ...existing,
            ...job,
            ...(mergedCvFile ? {
              fit_score: cvOwner.fit_score,
              baseline_score: cvOwner.baseline_score,
              base_cv_score: cvOwner.base_cv_score,
              tailored_score: cvOwner.tailored_score,
              fit_verdict: cvOwner.fit_verdict,
              analysis: cvOwner.analysis,
              baseline_analysis: cvOwner.baseline_analysis,
              ats_score_check: cvOwner.ats_score_check,
              cv_quality: cvOwner.cv_quality,
              cv_english_quality: cvOwner.cv_english_quality,
              tailor_report: cvOwner.tailor_report,
              details_revision: cvOwner.details_revision,
            } : {}),
            id: (existing.id?.startsWith("ext_") ? existing.id : job.id?.startsWith("ext_") ? job.id : (existing.id || job.id)),
            user_instructions: existing.id?.startsWith("ext_") || !job.id?.startsWith("ext_") ? existing.user_instructions : job.user_instructions,
            profileId: existing.profileId || job.profileId,
            imported_by_profiles: mergedImportedBy.length ? mergedImportedBy : undefined,
            is_imported: isImported,
            imported: isImported,
            source: existing.source || job.source || (isImported ? "Instant URL Import" : undefined),
            status: mergedStatus,
            cv_file: mergedCvFile,
            cover_file: mergedCoverFile,
            full_jd: compact ? undefined : mergedCvFile ? cvOwner.full_jd : mergedFullJd,
            is_hybrid: Boolean(existing.is_hybrid || job.is_hybrid),
            requires_sc: Boolean(existing.requires_sc || job.requires_sc)
          });
        }
      }
      const uniqueJobsList = Array.from(uniqueJobsMap.values());

      // Sort: applied first, then drafted, then by newest posted_date first, then fit_score
      uniqueJobsList.sort((a, b) => {
        const statusRank = (s: string) => s === "applied" ? 3 : s === "drafted" ? 2 : 1;
        const rankDiff = statusRank(b.status) - statusRank(a.status);
        if (rankDiff !== 0) return rankDiff;

        // Recency: Newest postings from today / yesterday first
        const dateA = a.posted_date || "2026-01-01";
        const dateB = b.posted_date || "2026-01-01";
        if (dateB !== dateA) {
          return dateB.localeCompare(dateA);
        }

        return (b.fit_score || 0) - (a.fit_score || 0);
      });

      if (seenMutated && !compact && !jobId) {
        try {
          saveSeenJobs(seen);
        } catch (e) {
          console.warn("Failed to persist self-healed jobs in GET /api/jobs:", e);
        }
      }

      return new Response(JSON.stringify({
        jobs: refreshScores ? uniqueJobsList.map(({ id, details_revision, fit_score, baseline_score, base_cv_score, tailored_score, fit_verdict, key_skills }) => ({
          id, details_revision, fit_score, baseline_score, base_cv_score, tailored_score, fit_verdict, key_skills,
        })) : uniqueJobsList,
        total: uniqueJobsList.length,
        scoring_pending: compact && uniqueJobsList.some(job => job.fit_score === null),
        activeProfile: {
          id: activeProfile.id,
          name: activeProfile.name,
          headline: activeProfile.headline,
          location: activeProfile.location,
          postcode: activeProfile.postcode,
          country: activeProfile.country,
          visaSponsorshipRequired: activeProfile.visaSponsorshipRequired,
          excludeSecurityClearance: Boolean(activeProfile.excludeSecurityClearance),
          targetLocations: activeProfile.targetLocations,
          preferredRadiusMiles: activeProfile.preferredRadiusMiles
        }
      }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // API: GET /api/profiles (List all candidate profiles)
    if (url.pathname === "/api/profiles" && req.method === "GET") {
      return new Response(JSON.stringify(profilesForClient()), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // API: POST /api/profiles/active (Switch active profile)
    if (url.pathname === "/api/profiles/active" && req.method === "POST") {
      try {
        const body = await req.json();
        const active = profilesManager.setActiveProfile(body.id);
        const scheduleStatus = schedulerService.getStatus(active.id);
        const seen = readSeenJobs();
        const relevantJobsCount = Object.values(seen).filter((item: any) => isJobRelevantToProfile(item, active)).length;
        const lastSearch = readLastSearchStatus();

        return new Response(JSON.stringify({
          success: true,
          activeProfile: profileForClient(active),
          activeProfileId: active.id,
          scheduleStatus: scheduleStatus.activeProfileSchedule,
          relevantJobsCount,
          lastSearch,
          serverTime: new Date().toISOString()
        }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 400 });
      }
    }

    // API: POST /api/profiles (Create or update candidate profile)
    if (url.pathname === "/api/profiles" && req.method === "POST") {
      try {
        const body = await req.json();
        if (body.referenceDocuments !== undefined) {
          body.referenceDocuments = resolveProfileReferences(body.referenceDocuments,
            profilesManager.getProfile(body.id)?.referenceDocuments);
        }
        const saved = profilesManager.saveProfile(body);
        clearAnalysisCache();
        return new Response(JSON.stringify({ success: true, profile: profileForClient(saved) }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 400 });
      }
    }

    // API: DELETE /api/profiles (Delete a candidate profile)
    if (url.pathname === "/api/profiles" && req.method === "DELETE") {
      try {
        const body = await req.json();
        const ok = profilesManager.deleteProfile(body.id);
        return new Response(JSON.stringify({ success: ok, all: profilesForClient() }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 400 });
      }
    }

    // Read the file locally. The profile form saves the extracted text with the other edits.
    if (url.pathname === "/api/profiles/reference-document" && req.method === "POST") {
      try {
        if (Number(req.headers.get("content-length")) > MAX_REFERENCE_FILE_SIZE + 65536) {
          return Response.json({ success: false, error: "Choose a file of 10 MB or less." }, { status: 413 });
        }
        const file = (await req.formData()).get("file");
        if (!(file instanceof File)) return Response.json({ success: false, error: "Choose a document to add." }, { status: 400 });
        return Response.json({ success: true, document: await readProfileReference(file) });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The document could not be read.";
        return Response.json({ success: false, error: message }, { status: 400 });
      }
    }

    // API: GET /api/taxonomy/knowledge (Inspect current local taxonomy domains & learned skills)
    if (url.pathname === "/api/taxonomy/knowledge" && req.method === "GET") {
      return new Response(JSON.stringify({
        success: true,
        filePath: taxonomyStore.getFilePath(),
        domains: taxonomyStore.getAllDomains(),
        learnedSkills: taxonomyStore.getAllLearnedSkills()
      }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // API: POST /api/taxonomy/learn (Explicitly update and teach skills to the local taxonomy engine)
    if (url.pathname === "/api/taxonomy/learn" && req.method === "POST") {
      try {
        const body = await req.json();
        if (Array.isArray(body.skills)) {
          taxonomyStore.recordLearnedSkills(body.skills);
        } else if (body.skill && body.category) {
          taxonomyStore.recordLearnedSkill(body.skill, body.category, body.domain);
        }
        return new Response(JSON.stringify({ success: true, message: "Taxonomy engine updated locally." }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 400 });
      }
    }

    // API: POST /api/profiles/import-resume (Parse and optionally persist a resume)
    if ((url.pathname === "/api/profiles/import-resume" || url.pathname === "/api/profiles/parse-resume") && req.method === "POST") {
      try {
        const incoming = await readResumeRequest(req);
        const resumeText = incoming.text;
        if (!resumeText || resumeText.trim().length < 50) {
          return new Response(JSON.stringify({ success: false, error: "The resume did not contain enough readable text." }), { status: 400, headers: { "Content-Type": "application/json" } });
        }

        const deterministic = parseResumeDeterministically(resumeText);
        const parsed = await aiService.parseResumeText(resumeText);
        const allProfilesList = profilesManager.getAll().profiles;

        // Check if an existing profile should be updated:
        // Only update an existing profile if targetProfileId was explicitly specified (Update Mode)
        let resolvedProfileId: string | undefined = undefined;
        let existingRecord: CandidateProfile | undefined = undefined;

        if (incoming.targetProfileId) {
          const matchTarget = allProfilesList.find(p => p.id === incoming.targetProfileId);
          if (matchTarget) {
            resolvedProfileId = matchTarget.id;
            existingRecord = matchTarget;
          }
        }

        // Generate unique clean slug if creating a new profile (supports multiple profiles per person)
        let finalId: string;
        if (resolvedProfileId) {
          finalId = resolvedProfileId;
        } else {
          const candidateName = parsed.name || deterministic.profile.name || "candidate";
          const candidateHeadline = (parsed.headline || deterministic.profile.headline || "").toLowerCase();
          const baseSlug = candidateName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "candidate";

          // If a profile for this candidate already exists, differentiate with their role/discipline
          if (allProfilesList.some(p => p.id === baseSlug)) {
            const roleWord = candidateHeadline.match(/dynamics|devops|qa|tester|frontend|backend|cloud|sre|platform|data|security|mobile|nurse|accountant|analyst/)?.[0];
            const candidateRoleSlug = roleWord ? `${baseSlug}-${roleWord}` : "";
            if (candidateRoleSlug && !allProfilesList.some(p => p.id === candidateRoleSlug)) {
              finalId = candidateRoleSlug;
            } else {
              let counter = 2;
              finalId = `${baseSlug}-${counter}`;
              while (allProfilesList.some(p => p.id === finalId)) {
                finalId = `${baseSlug}-${++counter}`;
              }
            }
          } else {
            finalId = baseSlug;
          }
        }

        const newProfile: CandidateProfile = {
          id: finalId,
          name: parsed.name || deterministic.profile.name || existingRecord?.name || "Candidate",
          headline: parsed.headline || deterministic.profile.headline || existingRecord?.headline || "Software Professional",
          summary: parsed.summary || deterministic.profile.summary || existingRecord?.summary || "",
          email: parsed.email || deterministic.profile.email || existingRecord?.email || "",
          phone: parsed.phone || deterministic.profile.phone || existingRecord?.phone || "",
          location: parsed.location || deterministic.profile.location || existingRecord?.location || "",
          postcode: parsed.postcode || deterministic.profile.postcode || existingRecord?.postcode || "",
          linkedin: parsed.linkedin || deterministic.profile.linkedin || existingRecord?.linkedin || "",
          github: parsed.github || deterministic.profile.github || existingRecord?.github || "",
          portfolio: parsed.portfolio || deterministic.profile.portfolio || existingRecord?.portfolio || "",
          visaSponsorshipRequired: (typeof parsed.visaSponsorshipRequired === "boolean")
            ? parsed.visaSponsorshipRequired
            : ((typeof deterministic.profile.visaSponsorshipRequired === "boolean")
              ? deterministic.profile.visaSponsorshipRequired
              : (existingRecord?.visaSponsorshipRequired ?? false)),
          targetRoles: (parsed.targetRoles?.filter(Boolean)?.length)
            ? parsed.targetRoles.filter(Boolean)
            : (deterministic.profile.targetRoles?.length ? deterministic.profile.targetRoles : (existingRecord?.targetRoles?.length ? existingRecord.targetRoles : [parsed.headline || deterministic.profile.headline || "Professional"].filter(Boolean))),
          targetLocations: (parsed.targetLocations?.filter(Boolean)?.length)
            ? parsed.targetLocations.filter(Boolean)
            : (deterministic.profile.targetLocations?.length ? deterministic.profile.targetLocations : (existingRecord?.targetLocations?.length ? existingRecord.targetLocations : ["Remote", parsed.location || deterministic.profile.location].filter(Boolean))),
          preferredRadiusMiles: parsed.preferredRadiusMiles || deterministic.profile.preferredRadiusMiles || existingRecord?.preferredRadiusMiles || 50,
          minSalary: (typeof parsed.minSalary === "number") ? parsed.minSalary : (existingRecord?.minSalary !== undefined ? existingRecord.minSalary : 0),
          domain: parsed.domain || deterministic.profile.domain || existingRecord?.domain,
          totalExperienceYears: parsed.totalExperienceYears ?? deterministic.profile.totalExperienceYears ?? existingRecord?.totalExperienceYears,
          skills: (parsed.skills && Object.keys(parsed.skills).length > 0)
            ? parsed.skills
            : (deterministic.profile.skills || existingRecord?.skills || {}),
          keywords: (parsed as any).keywords || deterministic.profile.keywords || [],
          experience: (parsed.experience && parsed.experience.length > 0)
            ? (parsed.experience as any)
            : (deterministic.profile.experience?.length ? (deterministic.profile.experience as any) : (existingRecord?.experience || [])),
          projects: (parsed.projects && parsed.projects.length > 0)
            ? (parsed.projects as any)
            : (deterministic.profile.projects?.length ? (deterministic.profile.projects as any) : (existingRecord?.projects || [])),
          education: (parsed.education && parsed.education.length > 0)
            ? (parsed.education as any)
            : (deterministic.profile.education?.length ? (deterministic.profile.education as any) : (existingRecord?.education || [])),
          certifications: (parsed.certifications && parsed.certifications.length > 0)
            ? (parsed.certifications as any)
            : (deterministic.profile.certifications?.length ? (deterministic.profile.certifications as any) : (existingRecord?.certifications || [])),
          spokenLanguages: parsed.spokenLanguages || deterministic.profile.spokenLanguages || existingRecord?.spokenLanguages || ["English"],
          latexBackbone: existingRecord?.latexBackbone || createLatexBackbone(),
          profileVersion: (existingRecord?.profileVersion || 0) + 1,
          sourceResume: {
            fileName: incoming.fileName,
            mediaType: incoming.mediaType,
            importedAt: new Date().toISOString(),
            sha256: createHash("sha256").update(resumeText).digest("hex"),
            text: resumeText,
            ...(incoming.fileName.toLowerCase().endsWith(".tex") ? { originalLatex: resumeText } : {}),
          },
          tracker: existingRecord?.tracker || {},
          scenarioHistory: [
            ...(existingRecord?.scenarioHistory || []),
            `Imported from ${incoming.fileName}`
          ]
        };

        const warnings = [...deterministic.warnings];
        if (!newProfile.name) warnings.push("Name is required before this profile can be saved.");
        if (!newProfile.experience.length) warnings.push("No work-experience entries were confirmed.");
        const response = { success: true, profile: newProfile, warnings: [...new Set(warnings)], confidence: deterministic.confidence };
        if (url.pathname === "/api/profiles/parse-resume" || incoming.previewOnly) {
          return new Response(JSON.stringify(response), { headers: { "Content-Type": "application/json" } });
        }
        if (!newProfile.name) {
          return new Response(JSON.stringify({ success: false, error: "Review the parsed resume and add the candidate name before saving.", ...response }), { status: 422, headers: { "Content-Type": "application/json" } });
        }

        const saved = profilesManager.saveProfile(newProfile);
        profilesManager.setActiveProfile(saved.id);

        return new Response(JSON.stringify({ ...response, profile: profileForClient(saved) }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/ai/scenario (Execute natural language scenario command)
    if (url.pathname === "/api/ai/scenario" && req.method === "POST") {
      try {
        const body = await req.json();
        const { prompt, jobId, profileId, currentTab } = body;
        if (!prompt || !prompt.trim()) {
          return new Response(JSON.stringify({ success: false, error: "Missing prompt" }), { status: 400 });
        }

        const activeProfile = profileId ? profilesManager.getProfile(profileId) : profilesManager.getActiveProfile();
        if (!activeProfile) return Response.json({ success: false, error: "Candidate profile not found." }, { status: 404 });
        const outcome = await aiService.processScenario(prompt, activeProfile, { jobId, currentTab });

        if (outcome.action === "unsupported") {
          return new Response(JSON.stringify({ success: false, error: outcome.explanation }), { status: 422, headers: { "Content-Type": "application/json" } });
        }

        if (outcome.action === "edit_application") {
          if (!jobId) {
            return new Response(JSON.stringify({ success: false, error: "Open a job before asking Scenario AI to edit its application." }), { status: 422, headers: { "Content-Type": "application/json" } });
          }
          const snapshot = readSeenJobs();
          const job = typeof jobId === "string" && Object.hasOwn(snapshot, jobId) ? snapshot[jobId] : undefined;
          if (!job) {
            return new Response(JSON.stringify({ success: false, error: "The open job is no longer in the saved feed. Refresh and select it again." }), { status: 404, headers: { "Content-Type": "application/json" } });
          }
          const edit = outcome.documentEdit!;
          const term = edit.term?.trim();
          if (edit.mode === "emphasize" && (!term || !profileEvidenceText(activeProfile).includes(term.toLowerCase()))) {
            return new Response(JSON.stringify({ success: false, error: `The profile does not contain evidence for “${term || "that term"}”. Add verified evidence before emphasizing it.` }), { status: 422, headers: { "Content-Type": "application/json" } });
          }
          const fullJd = String(job.full_jd || job.summary || "").trim();
          if (fullJd.length < 80) {
            return new Response(JSON.stringify({ success: false, error: "Add the complete job description before editing this application." }), { status: 422, headers: { "Content-Type": "application/json" } });
          }
          const company = job.company || "Company";
          const role = job.title || job.role || "Role";
          const location = job.location || "";
          const keySkills = [...(job.key_skills || [])];
          if (edit.mode === "emphasize" && term) keySkills.unshift(term);
          const savedProfileDocuments = job.tailored_by_profile?.[activeProfile.id] || {};
          const allProfiles = profilesManager.getAllProfiles();
          const ownsLegacy = job.profileId === activeProfile.id;
          const existingPath = (...options: Array<string | undefined>) => options.find(path => path &&
            isAllowedWorkspacePath(path) && isProfileOwnerOfFile(path, activeProfile, allProfiles) && existsSync(join(ROOT_DIR, path))) || "";
          const savedCv = existingPath(savedProfileDocuments.cv_file, ownsLegacy ? job.cv_file : undefined);
          const savedCover = existingPath(savedProfileDocuments.cover_file, ownsLegacy ? job.cover_file : undefined);
          const editions = applicationEditions(job, activeProfile.id, savedCv, savedCover);
          const language = savedCv || savedCover ? editions.resume_language : applicationLanguage(activeProfile, fullJd);
          const paths = applicationPaths(activeProfile, company, role, jobId, language);
          const editCv = edit.kind !== "cover";
          const editCover = edit.kind !== "cv";
          const cvPath = editCv ? paths.cvPath : savedCv;
          const coverPath = editCover ? paths.coverPath : savedCover;
          const english = language === "en" ? null : applicationPaths(activeProfile, company, role, jobId, language, true);
          const cvEnglishPath = english && editCv ? english.cvPath : editions.cv_english_file;
          const coverEnglishPath = english && editCover ? english.coverPath : editions.cover_english_file;

          server.timeout(req, 0);
          const editService = new AIService(aiService.getConfig());
          const key = instructionKey(activeProfile.id, jobId);
          const persistedInstructions = readJobInstructions()[key];
          const savedInstructions = persistedInstructions ?? savedProfileDocuments.user_instructions ?? (ownsLegacy ? job.user_instructions : undefined);
          const cvInstructions = [savedInstructions, prompt].filter(Boolean).join("\n");
          const scoringTarget = { company, role, location, keySkills: job.key_skills || job.keySkills || [], fullJd };
          const review = editCv
            ? await getAtsReview(editService, activeProfile, scoringTarget, savedProfileDocuments.ats_keyword_review)
            : currentAtsReview(activeProfile, scoringTarget, savedProfileDocuments.ats_keyword_review);
          const target = { company, role, location, keySkills, fullJd, ...(review ? { atsKeywords: review.keywords } : {}) };
          const scoringJob = review ? { ...scoringTarget, atsKeywords: review.keywords } : scoringTarget;
          const comparison = makeCvComparison(activeProfile, scoringJob, language);
          const read = (path: string) => path ? readFileSync(join(ROOT_DIR, path), "utf-8") : "";
          const finishCvEdit = (content: string) => {
            if (edit.mode === "concise") return makeResumeConcise(content);
            if (edit.mode === "remove" && term && !resumeOmissions(prompt).length) return removeGroundedTerm(content, term);
            return content;
          };
          const generateCv = (lang: SupportedLanguage, previousPath: string) =>
            generateScoreCheckedCv(lang === language ? comparison : makeCvComparison(activeProfile, scoringJob, lang, comparison.profileAnalysis),
              async feedback => finishCvEdit(await editService.generateTailoredCV(activeProfile, target, lang, true, cvInstructions, feedback)),
              {
                previousContent: savedProfileDocuments.profile_version === activeProfile.profileVersion ? read(previousPath) : undefined,
                retry: editService.getConfig().provider !== "builtin",
                allowBaseFallback: false,
                quality: cvQualityOptions(editService, finishCvEdit),
              });
          const generateCover = async (lang: SupportedLanguage, cvTex?: string) => {
            const content = await editService.generateTailoredCoverLetter(activeProfile, target, lang, true, prompt, false, cvTex);
            return edit.mode === "remove" && term ? removeGroundedTerm(content, term) : content;
          };
          const draft = editCv ? await generateCv(language, savedCv) : undefined;
          const cvContent = draft?.content ?? read(cvPath);
          const cvScoreCheck = editCv ? draft?.scoreCheck : savedProfileDocuments.ats_score_check;
          const report = editCv ? draft?.tailorReport : savedProfileDocuments.tailor_report;
          const coverContent = editCover ? await generateCover(language, cvContent) : read(coverPath);
          const englishDraft = english && editCv ? await generateCv("en", existingPath(editions.cv_english_file)) : undefined;
          const cvEnglishContent = englishDraft?.content || "";
          const coverEnglishContent = english && editCover ? await generateCover("en", cvEnglishContent || read(editions.cv_english_file)) : "";

          const seen = readSeenJobs();
          const latestJob = seen[jobId];
          const recentProfile = profilesManager.getProfile(activeProfile.id);
          const latestDocuments = latestJob?.tailored_by_profile?.[activeProfile.id] || {};
          if (!latestJob || !recentProfile || recentProfile.profileVersion !== activeProfile.profileVersion ||
              latestJob.full_jd !== job.full_jd || latestJob.summary !== job.summary ||
              latestDocuments.updatedAt !== savedProfileDocuments.updatedAt || readJobInstructions()[key] !== persistedInstructions) {
            return Response.json({ success: false, error: "This application changed while editing. Run the instruction again." }, { status: 409 });
          }
          if (editCv) {
            writeFileSync(join(ROOT_DIR, cvPath), cvContent, "utf-8");
            if (cvEnglishPath) writeFileSync(join(ROOT_DIR, cvEnglishPath), cvEnglishContent, "utf-8");
            saveJobInstructions(activeProfile.id, jobId, cvInstructions);
          }
          if (editCover) {
            writeFileSync(join(ROOT_DIR, coverPath), coverContent, "utf-8");
            if (coverEnglishPath) writeFileSync(join(ROOT_DIR, coverEnglishPath), coverEnglishContent, "utf-8");
          }
          const status = draftStatus(latestJob, recentProfile, jobId);
          const baselineAnalysis = comparison.profileAnalysis;
          const baseCvScore = cvContent ? comparison.base.analysis.overallScore : null;
          const tailoredAnalysis = draft?.analysis ?? (cvContent ? comparison.score(cvContent) : baselineAnalysis);
          const profileEdit = {
            ...latestDocuments,
            ...(editCv ? {
              applied_instructions: cvInstructions, user_instructions: cvInstructions,
              applied_global_instructions: activeProfile.globalResumeInstructions || "",
              profile_version: activeProfile.profileVersion || 1, is_deep_tailored: true, tailor_report: report,
              ats_keyword_review: review,
              cv_quality: draft?.quality, cv_english_quality: englishDraft?.quality,
            } : {}),
            cv_file: cvPath,
            cover_file: coverPath,
            cv_english_file: cvEnglishPath,
            cover_english_file: coverEnglishPath,
            resume_language: language,
            status,
            analysis: tailoredAnalysis,
            baseline_analysis: baselineAnalysis,
            fit_score: tailoredAnalysis.overallScore,
            baseline_score: baselineAnalysis.overallScore,
            base_cv_score: baseCvScore,
            tailored_score: cvContent ? tailoredAnalysis.overallScore : null,
            ats_score_check: cvScoreCheck,
            updatedAt: new Date().toISOString()
          };
          seen[jobId] = {
            ...latestJob,
            tailored_by_profile: {
              ...latestJob.tailored_by_profile,
              [activeProfile.id]: profileEdit
            },
            ...(latestJob.profileId === activeProfile.id ? {
              profileId: activeProfile.id,
              cv_file: cvPath,
              cover_file: coverPath,
              status,
              analysis: tailoredAnalysis,
              baseline_analysis: baselineAnalysis,
              fit_score: tailoredAnalysis.overallScore,
              baseline_score: baselineAnalysis.overallScore,
              tailored_score: cvContent ? tailoredAnalysis.overallScore : null
            } : {})
          };
          saveSeenJobs(seen);
          profilesManager.updateActiveProfileTracker(jobId, { status, cvFile: cvPath, coverFile: coverPath, fitRating: String(tailoredAnalysis.overallScore), notes: "Scenario edit: " + prompt }, activeProfile.id);
          return new Response(JSON.stringify({
            success: true,
            action: "edit_application",
            explanation: `Updated the open ${edit.kind === "cv" ? "resume" : edit.kind === "cover" ? "cover letter" : "application documents"}.`,
            jobId,
            profileId: activeProfile.id,
            cvPath,
            coverPath,
            cvEnglishPath,
            coverEnglishPath,
            language,
            languageName: LANGUAGE_PACKS[language].name,
            hasDualLanguage: Boolean(cvEnglishPath || coverEnglishPath),
            ...(editCv ? {
              user_instructions: cvInstructions, tailorReport: report, is_deep_tailored: true,
              cv_quality: draft?.quality, cv_english_quality: englishDraft?.quality,
            } : {}),
            cvContent,
            coverContent,
            analysis: tailoredAnalysis,
            baselineAnalysis,
            fit_score: tailoredAnalysis.overallScore,
            baseline_score: baselineAnalysis.overallScore,
            base_cv_score: baseCvScore,
            tailored_score: cvContent ? tailoredAnalysis.overallScore : null,
            ats_score_check: cvScoreCheck,
            status
          }), { headers: { "Content-Type": "application/json" } });
        }

        // Apply profile updates if any (e.g. removing/adding certs, changing location)
        if (Object.keys(outcome.profileUpdates).length > 0) {
          const updated = {
            ...activeProfile,
            ...outcome.profileUpdates,
            scenarioHistory: [...(activeProfile.scenarioHistory || []), prompt]
          };
          profilesManager.saveProfile(updated);
        }

        // If outcome is a direct URL scrape request
        if (outcome.action === "scrape_and_tailor" && outcome.jobUrl) {
          const newJob = await scrapeJobFromUrl(outcome.jobUrl);
          const currentProfile = profilesManager.getActiveProfile();
          const initialAnalysis = analyzeApplication(currentProfile, {
            company: newJob.company,
            role: newJob.title,
            location: newJob.location,
            keySkills: newJob.key_skills,
            fullJd: newJob.full_jd
          });
          newJob.analysis = initialAnalysis;
          newJob.fit_score = initialAnalysis.overallScore;
          const seen = readSeenJobs();
          seen[newJob.id] = newJob;
          saveSeenJobs(seen);

          return new Response(JSON.stringify({
            success: true,
            action: "scrape_and_tailor",
            job: newJob,
            jobId: newJob.id,
            explanation: `Imported "${newJob.title} at ${newJob.company}" from the URL. Preparing the application.`,
            profileUpdates: outcome.profileUpdates,
            activeProfile: profileForClient(profilesManager.getActiveProfile())
          }), {
            headers: { "Content-Type": "application/json" }
          });
        }

        return new Response(JSON.stringify({
          success: true,
          explanation: outcome.explanation,
          profileUpdates: outcome.profileUpdates,
          feedFilters: outcome.feedFilters,
          action: outcome.action || "update_profile",
          activeProfile: profileForClient(profilesManager.getActiveProfile())
        }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        if (err instanceof CvScoreRegression) return Response.json({ success: false, error: err.message, code: "ats_score_regression" }, { status: 409 });
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: GET /api/ai/config (Get AI settings and status)
    if (url.pathname === "/api/ai/config" && req.method === "GET") {
      const config = aiService.getPublicConfig();
      const health = await aiService.checkHealth();
      const models = await aiService.getAvailableModels();
      return new Response(JSON.stringify({ config, health, models }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // API: POST /api/ai/config (Update AI settings)
    if (url.pathname === "/api/ai/config" && req.method === "POST") {
      try {
        const body = await req.json();
        aiService.saveConfig(body);
        const health = await aiService.checkHealth();
        return new Response(JSON.stringify({ success: true, config: aiService.getPublicConfig(), health }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/ai/recommend (Smart Recommend Best & Cheap Model)
    if (url.pathname === "/api/ai/recommend" && req.method === "POST") {
      try {
        const body = await req.json();
        const { provider = "ollama", apiKey, baseUrl } = body;
        const recommendation = await aiService.getRecommendedModel(provider, apiKey, baseUrl);
        let cloudModels: string[] = [];
        if (provider === "openai" || provider === "anthropic" || provider === "gemini" || provider === "openrouter" || provider === "nvidia") {
          cloudModels = await aiService.fetchCloudModels(provider, apiKey, baseUrl);
        }
        return new Response(JSON.stringify({ success: true, ...recommendation, cloudModels }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/ai/models (Live query verified available models for a provider)
    if (url.pathname === "/api/ai/models" && req.method === "POST") {
      try {
        const body = await req.json();
        const { provider = "anthropic", apiKey, host, baseUrl } = body;
        const result = await aiService.getAvailableModelsForProvider(provider, apiKey, host, baseUrl);
        return new Response(JSON.stringify(result), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: search-source configuration. API keys are write-only and never returned.
    if (url.pathname === "/api/search/config" && req.method === "GET") {
      return Response.json({
        config: searchConfigManager.getPublic(),
        sponsorRegistry: sponsorRegistry.status(),
        newSponsors: newSponsorsRegistry.status(),
        providers: {
          linkedin: "Public LinkedIn search",
          freehire: "Direct company ATS boards",
          cvLibrary: "CV-Library official API (partner key required)",
          reed: "Reed API (key required)",
          googleJobs: "Google Jobs via SerpAPI (third-party key required)",
          adzuna: "Adzuna official API (free credentials required)",
          jobicy: "Jobicy public API",
          arbeitnow: "Arbeitnow public API",
          remotive: "Remotive public API (24-hour delayed remote jobs)",
        },
      });
    }

    if (url.pathname === "/api/search/config" && req.method === "POST") {
      try {
        const body = await req.json() as any;
        const mode = body.sponsorshipMode;
        if (mode && !["all", "licensed", "explicit"].includes(mode)) {
          return Response.json({ success: false, error: "Invalid sponsorship mode" }, { status: 400 });
        }
        const allowedSources = searchConfigManager.get().sources;
        const sources = body.sources && typeof body.sources === "object"
          ? Object.fromEntries(Object.keys(allowedSources).map(key => [key, Boolean(body.sources[key])]))
          : undefined;
        searchConfigManager.save({
          ...(mode ? { sponsorshipMode: mode } : {}),
          ...(sources ? { sources: sources as any } : {}),
          ...(typeof body.cvLibraryApiKey === "string" ? { cvLibraryApiKey: body.cvLibraryApiKey.trim() } : {}),
          ...(typeof body.reedApiKey === "string" ? { reedApiKey: body.reedApiKey.trim() } : {}),
          ...(typeof body.serpApiKey === "string" ? { serpApiKey: body.serpApiKey.trim() } : {}),
          ...(typeof body.adzunaAppId === "string" ? { adzunaAppId: body.adzunaAppId.trim() } : {}),
          ...(typeof body.adzunaAppKey === "string" ? { adzunaAppKey: body.adzunaAppKey.trim() } : {}),
          ...(typeof body.customAtsCompanies === "string" ? { customAtsCompanies: body.customAtsCompanies.trim() } : {}),
        });
        return Response.json({
          success: true,
          config: searchConfigManager.getPublic(),
          sponsorRegistry: sponsorRegistry.status(),
          newSponsors: newSponsorsRegistry.status()
        });
      } catch (err: any) {
        return Response.json({ success: false, error: err.message }, { status: 400 });
      }
    }

    if (url.pathname === "/api/sponsors/refresh" && req.method === "POST") {
      const result = await sponsorRegistry.refresh(true);
      clearSponsorCheckCache();
      return Response.json({ success: !result.error, ...result }, { status: result.error && !result.count ? 502 : 200 });
    }

    if (url.pathname === "/api/sponsors/refresh-new" && req.method === "POST") {
      const result = await newSponsorsRegistry.refresh(true);
      clearSponsorCheckCache();
      return Response.json({ success: !result.error, ...result, status: newSponsorsRegistry.status() }, { status: result.error && !result.count ? 502 : 200 });
    }

    // API: POST /api/scrape (Trigger Automated Live Search)
    if (url.pathname === "/api/scrape" && req.method === "POST") {
      try {
        console.log("Starting automated live search across priority locations...");
        const scrapeRequest = await req.json().catch(() => ({})) as { query?: string; location?: string; minSalary?: number; sponsorshipMode?: SponsorshipMode };
        const activeProfile = profilesManager.getActiveProfile();
        const searchStatus = await runScrapeForProfile(activeProfile, scrapeRequest);
        return new Response(JSON.stringify(searchStatus), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: GET /api/schedule (Fetch active profile schedule and all candidate schedules)
    if (url.pathname === "/api/schedule" && req.method === "GET") {
      const targetProfileId = url.searchParams.get("profileId") || profilesManager.getActiveProfile().id;
      const status = schedulerService.getStatus(targetProfileId);
      return Response.json(status);
    }

    // API: POST /api/schedule (Update schedule for candidate profile or sync to all)
    if (url.pathname === "/api/schedule" && req.method === "POST") {
      try {
        const body = await req.json();
        const targetProfileId = body.profileId || profilesManager.getActiveProfile().id;
        const targetProfile = profilesManager.getProfile(targetProfileId) || profilesManager.getActiveProfile();
        const enabled = Boolean(body.enabled);
        const mode = body.mode === "daily" ? "daily" : "interval";
        const intervalHours = Math.max(1, Math.min(168, Number(body.intervalHours) || 4));
        const dailyTime = (body.dailyTime || "08:00").trim();

        const scheduleConfig: ProfileScheduleConfig = {
          enabled,
          mode,
          intervalHours,
          dailyTime,
          lastRunAt: targetProfile.schedule?.lastRunAt,
          nextRunAt: computeNextRun({
            enabled,
            mode,
            intervalHours,
            dailyTime,
            lastRunAt: targetProfile.schedule?.lastRunAt,
          }) || undefined,
          lastRunResult: targetProfile.schedule?.lastRunResult,
        };

        if (body.applyToAll) {
          profilesManager.applyScheduleToAll(scheduleConfig);
        } else {
          profilesManager.updateProfileSchedule(targetProfile.id, scheduleConfig);
        }

        return Response.json({ success: true, schedule: scheduleConfig });
      } catch (err: any) {
        return Response.json({ success: false, error: err.message }, { status: 400 });
      }
    }

    // API: POST /api/schedule/run-now (Immediately test-run scraping for target profile)
    if (url.pathname === "/api/schedule/run-now" && req.method === "POST") {
      try {
        const body = await req.json().catch(() => ({}));
        const targetProfileId = body.profileId || profilesManager.getActiveProfile().id;
        const result = await schedulerService.executeForProfile(targetProfileId);
        return Response.json({ success: !result.error, ...result });
      } catch (err: any) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    // API: POST /api/job-chat (In-Posting AI Assistant Chat & Copilot)
    if (url.pathname === "/api/job-chat" && req.method === "POST") {
      try {
        const body = await req.json();
        const { jobId, message, history, profileId, job: incomingJob } = body;
        if (!message || typeof message !== "string") {
          return Response.json({ success: false, error: "A message prompt is required." }, { status: 400 });
        }
        const activeProfile = profileId ? (profilesManager.getProfile(profileId) || profilesManager.getActiveProfile()) : profilesManager.getActiveProfile();
        const seen = readSeenJobs();
        const storedJob = (jobId && seen[jobId]) ? seen[jobId] : (incomingJob || {});

        const rawCompany = incomingJob?.company || storedJob.company || "";
        const rawRole = incomingJob?.title || incomingJob?.role || storedJob.title || storedJob.role || "";
        const rawUrl = incomingJob?.url || storedJob.url || "";
        const sanitizedMeta = sanitizeJobMetadata({
          title: rawRole,
          company: rawCompany,
          url: rawUrl,
          location: incomingJob?.location || storedJob.location || ""
        });
        const company = sanitizedMeta.company || "Company";
        const role = sanitizedMeta.title || "Role";
        const location = sanitizedMeta.location || incomingJob?.location || storedJob.location || "";
        const fullJd = incomingJob?.full_jd || incomingJob?.fullJd || storedJob.full_jd || storedJob.summary || "";
        const salary = incomingJob?.salary || storedJob.salary || "";
        const keySkills = incomingJob?.key_skills || storedJob.key_skills || storedJob.keySkills || [];

        if (jobId && seen[jobId]) {
          if (seen[jobId].company !== company || seen[jobId].title !== role) {
            seen[jobId].company = company;
            seen[jobId].title = role;
            seen[jobId].role = role;
            try { saveSeenJobs(seen); } catch {}
          }
        }

        const candidateSlug = profileArtifactSlug(activeProfile);
        const legacyCandidateSlug = (activeProfile.name || "candidate").toLowerCase().replace(/[^a-zA-Z0-9]/g, "_");
        const cleanCompany = (company || "Company").replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();
        const cleanRole = (role || "Role").replace(/[^a-zA-Z0-9]/g, "_").toLowerCase();

        const allProfiles = profilesManager.getAllProfiles();
        const tracker = activeProfile.tracker || {};
        const itemDedupKey = getJobDedupKey(storedJob);
        const simpleKey = `${company}_${role}`.toLowerCase();
        const tracked = tracker[jobId] || (storedJob.url ? tracker[storedJob.url] : undefined) || tracker[itemDedupKey] || tracker[simpleKey];

        const trackedCv = (tracked && tracked.cvFile && isProfileOwnerOfFile(tracked.cvFile, activeProfile, allProfiles)) ? tracked.cvFile : "";
        const incomingCv = (incomingJob?.profileId === activeProfile.id && incomingJob?.cv_file && isProfileOwnerOfFile(incomingJob.cv_file, activeProfile, allProfiles))
          ? incomingJob.cv_file
          : (incomingJob?.cv_file && isProfileOwnerOfFile(incomingJob.cv_file, activeProfile, allProfiles))
            ? incomingJob.cv_file
            : "";
        const storedProfileDocs = storedJob.tailored_by_profile?.[activeProfile.id] || {};
        const profileSavedCv = storedProfileDocs.cv_file && isProfileOwnerOfFile(storedProfileDocs.cv_file, activeProfile, allProfiles)
          ? storedProfileDocs.cv_file
          : "";
        const storedCv = (storedJob?.profileId === activeProfile.id && storedJob?.cv_file && isProfileOwnerOfFile(storedJob.cv_file, activeProfile, allProfiles))
          ? storedJob.cv_file
          : "";
        const cvPath = trackedCv || incomingCv || profileSavedCv || storedCv || "";

        const trackedCover = (tracked && tracked.coverFile && isProfileOwnerOfFile(tracked.coverFile, activeProfile, allProfiles)) ? tracked.coverFile : "";
        const incomingCover = (incomingJob?.profileId === activeProfile.id && incomingJob?.cover_file && isProfileOwnerOfFile(incomingJob.cover_file, activeProfile, allProfiles))
          ? incomingJob.cover_file
          : (incomingJob?.cover_file && isProfileOwnerOfFile(incomingJob.cover_file, activeProfile, allProfiles))
            ? incomingJob.cover_file
            : "";
        const profileSavedCover = storedProfileDocs.cover_file && isProfileOwnerOfFile(storedProfileDocs.cover_file, activeProfile, allProfiles)
          ? storedProfileDocs.cover_file
          : "";
        const storedCover = (storedJob?.profileId === activeProfile.id && storedJob?.cover_file && isProfileOwnerOfFile(storedJob.cover_file, activeProfile, allProfiles))
          ? storedJob.cover_file
          : "";
        const coverPath = trackedCover || incomingCover || profileSavedCover || storedCover || "";

        let tailoredCvContent = "";
        let tailoredCoverContent = "";

        const candidateCvPaths = [
          cvPath,
          `cv/main_${candidateSlug}_${cleanCompany}_${cleanRole}.tex`,
          `cv/main_${candidateSlug}_${cleanCompany}_${cleanRole}_en.tex`,
          `cv/main_${legacyCandidateSlug}_${cleanCompany}_${cleanRole}.tex`,
          `cv/main_${legacyCandidateSlug}_${cleanCompany}_${cleanRole}_en.tex`
        ].filter(Boolean) as string[];

        for (const p of candidateCvPaths) {
          if (!isProfileOwnerOfFile(p, activeProfile, allProfiles)) continue;
          const full = isAbsolute(p) ? p : join(ROOT_DIR, p);
          if (existsSync(full)) {
            try {
              tailoredCvContent = readFileSync(full, "utf-8");
              break;
            } catch {}
          }
        }

        const candidateCoverPaths = [
          coverPath,
          `cover_letters/cover_${candidateSlug}_${cleanCompany}_${cleanRole}.tex`,
          `cover_letters/cover_${candidateSlug}_${cleanCompany}_${cleanRole}_en.tex`,
          `cover_letters/cover_${legacyCandidateSlug}_${cleanCompany}_${cleanRole}.tex`,
          `cover_letters/cover_${legacyCandidateSlug}_${cleanCompany}_${cleanRole}_en.tex`
        ].filter(Boolean) as string[];

        for (const p of candidateCoverPaths) {
          if (!isProfileOwnerOfFile(p, activeProfile, allProfiles)) continue;
          const full = isAbsolute(p) ? p : join(ROOT_DIR, p);
          if (existsSync(full)) {
            try {
              tailoredCoverContent = readFileSync(full, "utf-8");
              break;
            } catch {}
          }
        }

        const jobForChat = {
          ...storedJob,
          ...incomingJob,
          company,
          role,
          location,
          fullJd,
          keySkills,
          salary,
          cv_file: tailoredCvContent ? (cvPath || candidateCvPaths[0]) : "",
          cover_file: tailoredCoverContent ? (coverPath || candidateCoverPaths[0]) : "",
          tailoredCvContent,
          tailoredCoverContent,
        };

        const reply = await aiService.generateJobChatResponse(activeProfile, jobForChat, message, history || []);
        const aiError = aiService.getLastGenerationError();
        return Response.json({ success: true, reply, aiError });
      } catch (err: any) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    if (url.pathname === "/api/jobs/instructions" && req.method === "POST") {
      try {
        const { jobId, profileId, instructions } = await req.json();
        if (typeof jobId !== "string" || typeof profileId !== "string" || typeof instructions !== "string") {
          return Response.json({ success: false, error: "Missing job, candidate, or instructions." }, { status: 400 });
        }
        const seen = readSeenJobs();
        if (!Object.hasOwn(seen, jobId) || !profilesManager.getProfile(profileId)) {
          return Response.json({ success: false, error: "The job or candidate could not be found." }, { status: 404 });
        }
        const saved = instructions.trim();
        saveJobInstructions(profileId, jobId, saved);
        return Response.json({ success: true, user_instructions: saved });
      } catch (err: any) {
        return Response.json({ success: false, error: err.message }, { status: 500 });
      }
    }

    // API: POST /api/tailor (Curate Tailored CV & Cover Letter for a Role)
    if (url.pathname === "/api/tailor" && req.method === "POST") {
      try {
        server.timeout(req, 0);
        const body = await req.json();
        const { jobId, force, deepTailor, userInstructions, bypassPolicy, conflictResolution, conflictPlan } = body;
        const isBypassPolicy = Boolean(bypassPolicy);
        const resolvedConflict: InstructionConflictResolution | undefined =
          conflictResolution === "combine" || conflictResolution === "keep_global" || conflictResolution === "use_job"
            ? conflictResolution
            : undefined;
        const resolvedConflictPlan = typeof conflictPlan === "string" ? conflictPlan.trim().slice(0, 800) : "";
        const cleanInstructions = typeof userInstructions === "string" ? userInstructions.trim() : "";
        const activeProfile = body.profileId ? profilesManager.getProfile(body.profileId) : profilesManager.getActiveProfile();
        if (!activeProfile) return Response.json({ success: false, error: "Candidate profile not found." }, { status: 404 });
        const tailorService = new AIService(aiService.getConfig());
        const hasExp = (activeProfile.experience || []).some(e => e.bullets && e.bullets.length > 0);
        const hasText = activeProfile.sourceResume?.text && activeProfile.sourceResume.text.trim().length > 100;
        const hasSkills = Object.values(activeProfile.skills || {}).some(v => Array.isArray(v) && v.length > 0);

        if (!hasExp && !hasText && !hasSkills && (!activeProfile.name || activeProfile.name.trim().length === 0)) {
          return new Response(JSON.stringify({
            success: false,
            error: "Your candidate profile is currently empty. Please upload your CV/resume or set up your profile details first before tailoring."
          }), { status: 400, headers: { "Content-Type": "application/json" } });
        }

        const seen = readSeenJobs();
        const storedJob = seen[jobId] || {};
        const storedProfileTailoring = storedJob.tailored_by_profile?.[activeProfile.id] || {};
        const ownsLegacyJobFields = !storedJob.profileId || storedJob.profileId === activeProfile.id;
        const hasExplicitInstructions = typeof userInstructions === "string";
        const globalResumeInstructions = activeProfile.globalResumeInstructions?.trim() || "";
        const isDeepTailor = typeof deepTailor === "boolean" ? deepTailor : Boolean(hasExplicitInstructions || activeProfile.enableDeepTailor);
        const previousDeepTailor = storedProfileTailoring.is_deep_tailored ?? (ownsLegacyJobFields ? storedJob.is_deep_tailored : undefined);
        const deepTailorChanged = previousDeepTailor !== undefined && previousDeepTailor !== isDeepTailor;
        const previousInstructions = storedProfileTailoring.user_instructions ?? (ownsLegacyJobFields ? storedJob.user_instructions : undefined) ?? "";
        const previousGlobalInstructions = storedProfileTailoring.applied_global_instructions ?? "";
        const globalInstructionsChanged = previousGlobalInstructions !== globalResumeInstructions;
        const profileContentChanged = storedProfileTailoring.profile_version !== (activeProfile.profileVersion || 1);
        if (hasExplicitInstructions && Object.hasOwn(seen, jobId)) saveJobInstructions(activeProfile.id, jobId, cleanInstructions);
        const persistedInstructions = readJobInstructions()[instructionKey(activeProfile.id, jobId)];
        const effectiveInstructions = hasExplicitInstructions ? cleanInstructions : (persistedInstructions ?? previousInstructions);
        const appliedInstructions = isDeepTailor ? effectiveInstructions : "";
        const instructionsChanged = globalInstructionsChanged || profileContentChanged || appliedInstructions !== (storedProfileTailoring.applied_instructions ?? (previousDeepTailor ? previousInstructions : ""));

        const incomingJob = body.job || {};
        const rawCompany = body.company || incomingJob.company || storedJob.company || "";
        const rawRole = body.role || incomingJob.role || incomingJob.title || storedJob.role || storedJob.title || "";
        const rawUrl = body.url || incomingJob.url || storedJob.url || "";
        const sanitizedMeta = sanitizeJobMetadata({
          title: rawRole,
          company: rawCompany,
          url: rawUrl,
          location: body.location || incomingJob.location || storedJob.location || "United Kingdom"
        });
        const company = sanitizedMeta.company || "Company";
        const role = sanitizedMeta.title || "Platform Engineer";
        const location = sanitizedMeta.location || "United Kingdom";
        const keySkills = (body.keySkills && body.keySkills.length) ? body.keySkills : (incomingJob.keySkills || incomingJob.key_skills || storedJob.key_skills || storedJob.keySkills || []);

        if (jobId && seen[jobId]) {
          if (seen[jobId].company !== company || seen[jobId].title !== role) {
            seen[jobId].company = company;
            seen[jobId].title = role;
            seen[jobId].role = role;
            try { saveSeenJobs(seen); } catch {}
          }
        }

        let fullJd = String(body.fullJd || body.full_jd || incomingJob.fullJd || incomingJob.full_jd || storedJob.full_jd || storedJob.summary || "").trim();
        if (fullJd.length < 150) {
          const fetchedJd = await fetchJobDescription(storedJob);
          if (fetchedJd && fetchedJd.length > 50) {
            fullJd = fetchedJd;
            const latest = readSeenJobs();
            if (latest[jobId] && latest[jobId].full_jd === storedJob.full_jd) {
              latest[jobId].full_jd = fullJd;
              saveSeenJobs(latest);
            }
          }
        }
        if (fullJd.length < 80) {
          return new Response(JSON.stringify({ success: false, error: "Add the complete job description before tailoring. A title and skill list are not enough for a trustworthy ATS analysis." }), { status: 422, headers: { "Content-Type": "application/json" } });
        }
        const target = { company, role, location, keySkills, fullJd };
        const jobSignature = createHash("sha256").update(JSON.stringify(target)).digest("hex");
        const needsRegeneration = force || deepTailorChanged || instructionsChanged || jobSignature !== storedProfileTailoring.job_signature;
        const analysis = analyzeApplication(activeProfile, target);
        if (!force && (analysis.gates.eligibility.verdict === "FAIL" || analysis.gates.language.verdict === "FAIL")) {
          return new Response(JSON.stringify({ success: false, error: "This role fails a mandatory eligibility or language gate.", analysis }), { status: 409, headers: { "Content-Type": "application/json" } });
        }
        // Run conflict detection before policy-bypass checks so resolved conflict choices carry into follow-up confirmations.
        if (isDeepTailor && globalResumeInstructions && appliedInstructions.trim() && !resolvedConflict) {
          const conflictAnalysis = await tailorService.analyzeInstructionConflicts(globalResumeInstructions, appliedInstructions);
          if (conflictAnalysis.conflicts.length > 0) {
            return Response.json({
              success: false,
              code: "instruction_conflict",
              title: "Combine or Choose Conflicting Instructions",
              error: "Your global and job-specific instructions overlap or conflict. Use the AI Combined Solution to follow both together, or pick one side.",
              plan: conflictAnalysis.plan,
              combinedSummary: conflictAnalysis.combinedSummary || "",
              conflicts: conflictAnalysis.conflicts,
              atsNotice: "Your choice applies consistently to both your tailored CV and cover letter while keeping ATS formatting intact.",
            }, { status: 409 });
          }
        }
        const policyReasons = isDeepTailor ? detectPolicyBypassReasons(appliedInstructions) : [];
        if (policyReasons.length && !isBypassPolicy) {
          return Response.json({
            success: false,
            code: "policy_bypass_required",
            title: "Authoring Policy Confirmation",
            error: "Your custom instructions ask to rewrite or replace recorded experience or technologies beyond your profile facts.",
            reasons: policyReasons,
            atsNotice: "If you choose Apply & Bypass Policy, PDF styling, ATS-friendly single-column layout, and text parsing checks remain enforced.",
          }, { status: 409 });
        }
        const scoringTarget = Object.hasOwn(seen, jobId) ? {
          ...target, keySkills: storedJob.key_skills || storedJob.keySkills || [],
        } : target;
        const review = await getAtsReview(tailorService, activeProfile, scoringTarget, storedProfileTailoring.ats_keyword_review);
        const resumeTarget = review ? { ...target, atsKeywords: review.keywords } : target;
        const scoringJob = review ? { ...scoringTarget, atsKeywords: review.keywords } : scoringTarget;
        
        const detectedLang = applicationLanguage(activeProfile, fullJd);
        const isNonEnglish = detectedLang !== "en";
        const langPack = LANGUAGE_PACKS[detectedLang];
        const { cvPath, coverPath, cleanCompany, cleanRole } = applicationPaths(activeProfile, company, role, jobId, detectedLang);

        const cvFullPath = join(ROOT_DIR, cvPath);
        const coverFullPath = join(ROOT_DIR, coverPath);
        const comparison = makeCvComparison(activeProfile, scoringJob, detectedLang);
        const scoreOptions = {
          retry: tailorService.getConfig().provider !== "builtin",
          allowBaseFallback: !appliedInstructions.trim(),
          bypassScoreGuard: isBypassPolicy,
          quality: cvQualityOptions(tailorService),
        };

        let cvContent = "";
        let coverContent = "";
        let cvScoreCheck: CvScoreCheck | undefined;
        let cvQuality: ResumeQualityReport | undefined = storedProfileTailoring.cv_quality;
        let cvEnglishQuality: ResumeQualityReport | undefined = storedProfileTailoring.cv_english_quality;
        let primaryTailorReport = storedProfileTailoring.tailor_report;
        const writes: Array<[string, string]> = [];

        // Regenerate if force requested, user instructions provided, file doesn't exist, deep alignment changed, or file is a legacy basic stub / wrong language
        const hasUnchangedSansBackbone = Boolean(activeProfile.latexBackbone &&
          upgradeLegacyAtsBackbone(activeProfile.latexBackbone) !== activeProfile.latexBackbone);
        const savedCv = existsSync(cvFullPath) ? readFileSync(cvFullPath, "utf-8") : "";
        const isCvStale = !savedCv || needsRegeneration || (() => {
          const content = savedCv;
          if (comparison.score(content).overallScore < comparison.base.analysis.overallScore) return true;
          if (content.split("\n").length < 100) return true;
          if (detectedLang === "de" && !/\\section\{Profil\}/i.test(content)) return true;
          if ((hasUnchangedSansBackbone || !activeProfile.latexBackbone) && /\\setmainfont\{(?:Arial|Liberation Sans)\}|\\renewcommand\{\\familydefault\}\{\\sfdefault\}/i.test(content)) return true;
          return false;
        })();
        if (isCvStale) {
          const draft = await generateScoreCheckedCv(comparison,
            feedback => tailorService.generateTailoredCV(activeProfile, resumeTarget, detectedLang, isDeepTailor, appliedInstructions, feedback, isBypassPolicy, resolvedConflict, resolvedConflictPlan),
            { ...scoreOptions, previousContent: profileContentChanged ? undefined : savedCv });
          cvContent = draft.content;
          cvScoreCheck = draft.scoreCheck;
          cvQuality = draft.quality;
          primaryTailorReport = draft.tailorReport;
          writes.push([cvFullPath, cvContent]);
        } else {
          cvContent = savedCv;
          cvScoreCheck = storedProfileTailoring.ats_score_check;
        }

        const isCoverStale = !existsSync(coverFullPath) || needsRegeneration || (() => {
          const content = readFileSync(coverFullPath, "utf-8");
          if (content.split("\n").length < 20) return true;
          if (detectedLang === "de" && /Dear Hiring/i.test(content)) return true;
          if (/proven track record|proven ability|solid track record|deep practical experience|dedication to building scalable|superficial patches|technical craftsmanship with active empathy|CI\/CD:\s*DevOps|not as boxes to tick|operate without heroics|systems serve the people|whether that means|—|\\vspace\{12pt\}|12pt/i.test(content)) return true;
          if (/\\setmainfont|Calibri/i.test(content)) return true;
          if (!/\\hrule/i.test(content)) return true;
          return false;
        })();
        if (isCoverStale) {
          coverContent = await tailorService.generateTailoredCoverLetter(activeProfile, { company, role, location, keySkills, fullJd }, detectedLang, isDeepTailor, appliedInstructions, isBypassPolicy, cvContent, resolvedConflict, resolvedConflictPlan);
          writes.push([coverFullPath, coverContent]);
        } else {
          coverContent = readFileSync(coverFullPath, "utf-8");
        }

        // Dual-Language Support: If the resume/job is non-English, also generate/provide the English version!
        let cvEnglishPath = "";
        let cvEnglishContent = "";
        let coverEnglishPath = "";
        let coverEnglishContent = "";

        if (isNonEnglish) {
          const english = applicationPaths(activeProfile, company, role, jobId, detectedLang, true);
          cvEnglishPath = english.cvPath;
          coverEnglishPath = english.coverPath;
          const cvEnFull = join(ROOT_DIR, cvEnglishPath);
          const coverEnFull = join(ROOT_DIR, coverEnglishPath);

          const englishComparison = makeCvComparison(activeProfile, scoringJob, "en", comparison.profileAnalysis);
          const savedEnglishCv = existsSync(cvEnFull) ? readFileSync(cvEnFull, "utf-8") : "";
          const isCvEnStale = !savedEnglishCv || needsRegeneration || (() => {
            const content = savedEnglishCv;
            if (englishComparison.score(content).overallScore < englishComparison.base.analysis.overallScore) return true;
            if (content.split("\n").length < 100) return true;
            if (/\\resumeItem\{(?:Automatisierung|Konzeption|Entwicklung|Implementierung|Zusammenarbeit|Vorbereitung|Mitarbeit|Durchf\u00fchrung|Anwendung|Master Thesis)/i.test(content)) return true;
            if (/\\resumeSubheading\{[^}]*\}\{[^}]*\}\{[^}]*(?:Ingenieurin|Mitarbeiterin|Praktikant|Wissenschaftliche)/i.test(content)) return true;
            return false;
          })();

          if (isCvEnStale) {
            const draft = await generateScoreCheckedCv(englishComparison,
              feedback => tailorService.generateTailoredCV(activeProfile, resumeTarget, "en", isDeepTailor, appliedInstructions, feedback, isBypassPolicy, resolvedConflict, resolvedConflictPlan),
              { ...scoreOptions, previousContent: profileContentChanged ? undefined : savedEnglishCv });
            cvEnglishContent = draft.content;
            cvEnglishQuality = draft.quality;
            writes.push([cvEnFull, cvEnglishContent]);
          } else {
            cvEnglishContent = savedEnglishCv;
          }

          const isCoverEnStale = !existsSync(coverEnFull) || needsRegeneration || (() => {
            const content = readFileSync(coverEnFull, "utf-8");
            if (content.split("\n").length < 20) return true;
            if (/Sehr geehrte|Mit freundlichen|hiermit bewerbe/i.test(content)) return true;
            if (/proven track record|proven ability|solid track record|deep practical experience|dedication to building scalable|superficial patches|technical craftsmanship with active empathy|CI\/CD:\s*DevOps|not as boxes to tick|operate without heroics|systems serve the people|whether that means|—|\\vspace\{12pt\}|12pt/i.test(content)) return true;
            return false;
          })();

          if (isCoverEnStale) {
            coverEnglishContent = await tailorService.generateTailoredCoverLetter(activeProfile, { company, role, location, keySkills, fullJd }, "en", isDeepTailor, appliedInstructions, isBypassPolicy, cvEnglishContent, resolvedConflict, resolvedConflictPlan);
            writes.push([coverEnFull, coverEnglishContent]);
          } else {
            coverEnglishContent = readFileSync(coverEnFull, "utf-8");
          }
        }

        const tailorReport = primaryTailorReport;
        const baselineAnalysis = comparison.profileAnalysis;
        const baseCvScore = comparison.base.analysis.overallScore;
        const tailoredAnalysis = comparison.score(cvContent);

        // Update Tracker with tailored fit rating
        const latestSeen = readSeenJobs();
        const recentProfile = profilesManager.getProfile(activeProfile.id);
        if (!recentProfile || recentProfile.profileVersion !== activeProfile.profileVersion ||
            readJobInstructions()[instructionKey(activeProfile.id, jobId)] !== persistedInstructions ||
            latestSeen[jobId]?.tailored_by_profile?.[activeProfile.id]?.updatedAt !== storedProfileTailoring.updatedAt ||
            (Object.hasOwn(seen, jobId) && !Object.hasOwn(latestSeen, jobId))) {
          return Response.json({ success: false, error: "This application changed while generating. Tailor again to use the latest details." }, { status: 409 });
        }
        const preservedStatus = draftStatus(latestSeen[jobId], recentProfile, jobId);
        for (const [path, content] of writes) writeFileSync(path, content, "utf-8");

        updateTracker(company, role, preservedStatus, cvPath, coverPath, tailoredAnalysis.overallScore, latestSeen[jobId]?.url || "", recentProfile, jobId, Boolean(jobId));

        // Update seen_jobs with candidate-isolated tailored analysis and dual scores
        if (latestSeen[jobId]) {
          if (!latestSeen[jobId].tailored_by_profile) {
            latestSeen[jobId].tailored_by_profile = {};
          }
          latestSeen[jobId].tailored_by_profile[activeProfile.id] = {
            cv_file: cvPath,
            cover_file: coverPath,
            cv_english_file: cvEnglishPath,
            cover_english_file: coverEnglishPath,
            resume_language: detectedLang,
            job_signature: jobSignature,
            tailored_score: tailoredAnalysis.overallScore,
            baseline_score: baselineAnalysis.overallScore,
            base_cv_score: baseCvScore,
            ats_score_check: cvScoreCheck,
            cv_quality: cvQuality,
            cv_english_quality: isNonEnglish ? cvEnglishQuality : undefined,
            is_deep_tailored: isDeepTailor,
            policy_bypassed: isBypassPolicy,
            user_instructions: effectiveInstructions,
            applied_instructions: appliedInstructions,
            applied_global_instructions: globalResumeInstructions,
            profile_version: activeProfile.profileVersion || 1,
            status: preservedStatus,
            analysis: tailoredAnalysis,
            tailor_report: tailorReport,
            ats_keyword_review: review,
            updatedAt: new Date().toISOString()
          };

          // Only overwrite top-level legacy fields if this job is mapped to the active candidate
          if (latestSeen[jobId].profileId === activeProfile.id) {
            latestSeen[jobId].status = preservedStatus;
            latestSeen[jobId].cv_file = cvPath;
            latestSeen[jobId].cover_file = coverPath;
            latestSeen[jobId].fit_score = tailoredAnalysis.overallScore;
            latestSeen[jobId].baseline_score = baselineAnalysis.overallScore;
            latestSeen[jobId].tailored_score = tailoredAnalysis.overallScore;
            latestSeen[jobId].is_deep_tailored = isDeepTailor;
            latestSeen[jobId].user_instructions = effectiveInstructions;
            latestSeen[jobId].analysis = tailoredAnalysis;
            latestSeen[jobId].baseline_analysis = baselineAnalysis;
            latestSeen[jobId].tailor_report = tailorReport;
          }
          saveSeenJobs(latestSeen);
        }

        return new Response(JSON.stringify({
          success: true,
          jobId,
          profileId: activeProfile.id,
          cvPath,
          coverPath,
          cvFile: cvPath,
          coverFile: coverPath,
          cvContent,
          coverContent,
          user_instructions: effectiveInstructions,
          language: detectedLang,
          languageName: langPack.name,
          hasDualLanguage: isNonEnglish,
          cvEnglishPath,
          cvEnglishContent,
          coverEnglishPath,
          coverEnglishContent,
          candidate: activeProfile.name,
          analysis: tailoredAnalysis,
          baselineAnalysis: baselineAnalysis,
          fit_score: tailoredAnalysis.overallScore,
          baseline_score: baselineAnalysis.overallScore,
          base_cv_score: baseCvScore,
          tailored_score: tailoredAnalysis.overallScore,
          ats_score_check: cvScoreCheck,
          cv_quality: cvQuality,
          cv_english_quality: isNonEnglish ? cvEnglishQuality : undefined,
          is_deep_tailored: isDeepTailor,
          policy_bypassed: isBypassPolicy,
          tailorReport,
          status: preservedStatus,
          message: isNonEnglish
            ? `Tailored CV & Cover Letter drafted in ${langPack.name} (plus English edition) for ${company}`
            : `CV & Cover Letter saved for ${company} (${baseCvScore}% Base CV ➔ ${tailoredAnalysis.overallScore}% Tailored CV)`
        }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        if (err instanceof CvScoreRegression) {
          return Response.json({
            success: false,
            error: err.message,
            code: "ats_score_regression",
            title: "ATS Score Guard Notice",
            atsNotice: "You can keep your existing CV or choose Apply & Bypass Policy to save this rewrite anyway while preserving PDF styling, ATS layout, and text parsing.",
          }, { status: 409 });
        }
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/status (Mark as Applied / Status Update)
    if (url.pathname === "/api/status" && req.method === "POST") {
      try {
        const body = await req.json();
        const { jobId, profileId, status } = body;
        const activeProfile = profileId ? profilesManager.getProfile(profileId) : profilesManager.getActiveProfile();
        if (!activeProfile) return Response.json({ success: false, error: "Candidate profile not found." }, { status: 404 });
        if (!["new", "drafted", "applied", "interview", "offered", "rejected", "archived", "ignored"].includes(status)) {
          return Response.json({ success: false, error: "Invalid application status." }, { status: 400 });
        }

        const seen = readSeenJobs();
        const sourceJob = typeof jobId === "string" && Object.hasOwn(seen, jobId) ? seen[jobId] : undefined;
        if (!sourceJob) return Response.json({ success: false, error: "Job posting not found." }, { status: 404 });

        const company = sourceJob.company || "Company";
        const role = sourceJob.title || sourceJob.role || "Role";
        const statusAnalysis = analyzeApplication(activeProfile, {
          company, role,
          location: sourceJob.location || "",
          fullJd: sourceJob.full_jd || sourceJob.summary || "",
          keySkills: sourceJob.key_skills || [],
        });
        const saved = sourceJob.tailored_by_profile?.[activeProfile.id] || {};
        const tracked = activeProfile.tracker?.[jobId];
        const ownsLegacy = !sourceJob.profileId || sourceJob.profileId === activeProfile.id;
        const allProfiles = profilesManager.getAllProfiles();
        const ownedFile = (path: string | undefined) => path && isProfileOwnerOfFile(path, activeProfile, allProfiles) ? path : "";
        const cv = ownedFile(saved.cv_file || tracked?.cvFile) || (ownsLegacy ? ownedFile(sourceJob.cv_file) : "");
        const cover = ownedFile(saved.cover_file || tracked?.coverFile) || (ownsLegacy ? ownedFile(sourceJob.cover_file) : "");
        updateTracker(company, role, status, cv, cover, statusAnalysis.overallScore, sourceJob.url || "", activeProfile, jobId, true);

        sourceJob.tailored_by_profile = {
          ...sourceJob.tailored_by_profile,
          [activeProfile.id]: { ...saved, status, ...(cv ? { cv_file: cv } : {}), ...(cover ? { cover_file: cover } : {}) },
        };
        if (sourceJob.profileId === activeProfile.id) {
          sourceJob.status = status;
        }
        saveSeenJobs(seen);

        return new Response(JSON.stringify({ success: true, status }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/jobs/update-jd (Update full job posting text)
    if (url.pathname === "/api/jobs/update-jd" && req.method === "POST") {
      try {
        const body = await req.json();
        const { jobId, fullJd } = body;
        if (!jobId || !fullJd) {
          return new Response(JSON.stringify({ success: false, error: "Missing jobId or fullJd" }), { status: 400 });
        }
        const seen = readSeenJobs();
        if (seen[jobId]) {
          seen[jobId].full_jd = fullJd;
          saveSeenJobs(seen);
          return new Response(JSON.stringify({ success: true, message: "Job description updated" }), {
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ success: false, error: "Job ID not found" }), { status: 404 });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/jobs/save-custom (Create new manual job or edit existing job metadata)
    if (url.pathname === "/api/jobs/save-custom" && req.method === "POST") {
      try {
        const body = await req.json();
        const activeProfile = profilesManager.getActiveProfile();
        const seen = readSeenJobs();

        let jobId = body.jobId || body.id;
        const isNew = !jobId || !seen[jobId];
        if (isNew) {
          jobId = `manual_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        }

        const existing = seen[jobId] || {};

        // No fields are mandatory - safe defaults if blank
        const title = (body.title !== undefined ? String(body.title).trim() : (existing.title || "Untitled Role")) || (existing.title || "Untitled Role");
        const company = (body.company !== undefined ? String(body.company).trim() : (existing.company || "Direct Employer")) || (existing.company || "Direct Employer");
        const location = (body.location !== undefined ? String(body.location).trim() : (existing.location || activeProfile.location || "Remote")) || (existing.location || "Remote");
        const salary = (body.salary !== undefined ? String(body.salary).trim() : (existing.salary || "Not advertised")) || (existing.salary || "Not advertised");
        const jobUrl = body.url !== undefined ? String(body.url).trim() : (existing.url || "");
        const fullJd = body.full_jd !== undefined ? String(body.full_jd).trim() : (existing.full_jd || "");

        // Compute ATS match against active profile
        const analysis = analyzeApplication(activeProfile, {
          company,
          role: title,
          location,
          fullJd
        });

        // Compute distance and commute tag
        const dist = profilesManager.calculateDistance(location, activeProfile);
        const distanceMiles = dist.miles;
        const commuteTag = dist.tag || (dist.isRemote ? "Remote" : "Local");

        const jobRecord = {
          ...existing,
          id: jobId,
          title,
          role: title,
          company,
          location,
          salary,
          url: jobUrl,
          full_jd: fullJd,
          description: fullJd,
          portal: existing.portal || "manual",
          source: existing.source || "Manual",
          sourceLabel: existing.sourceLabel || "Manual Job",
          discovered_at: existing.discovered_at || new Date().toISOString(),
          postedDate: existing.postedDate || new Date().toISOString().split("T")[0],
          profileId: existing.profileId || activeProfile.id,
          is_imported: existing.is_imported ?? true,
          imported: existing.imported ?? true,
          distance_miles: distanceMiles,
          commute_tag: commuteTag,
          fit_score: analysis.overallScore,
          baseline_score: analysis.overallScore,
          analysis,
          tailored_by_profile: {
            ...(existing.tailored_by_profile || {}),
            [activeProfile.id]: {
              analysis,
              tailored_score: analysis.overallScore,
              updatedAt: new Date().toISOString()
            }
          }
        };

        seen[jobId] = jobRecord;
        saveSeenJobs(seen);

        return new Response(JSON.stringify({ success: true, job: jobRecord }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/jobs/hydrate-jd (Fetch complete description from portal on demand)
    if (url.pathname === "/api/jobs/hydrate-jd" && req.method === "POST") {
      try {
        const body = await req.json();
        const { jobId } = body;
        if (!jobId) {
          return new Response(JSON.stringify({ success: false, error: "Missing jobId" }), { status: 400 });
        }
        const seen = readSeenJobs();
        const stored = seen[jobId];
        if (!stored) {
          return new Response(JSON.stringify({ success: false, error: "Job ID not found" }), { status: 404 });
        }

        const isTruncatedSnippet = !stored.full_jd ||
          stored.full_jd.length < 500 ||
          stored.full_jd.endsWith("...") ||
          stored.full_jd.endsWith("…") ||
          (stored.portal === "reed" && stored.full_jd.length < 800);

        if (stored.full_jd && stored.full_jd.length >= 500 && !isTruncatedSnippet && !body.force) {
          const activeProfile = profilesManager.getActiveProfile();
          const analysis = analyzeApplication(activeProfile, {
            company: stored.company || "",
            role: stored.title || "",
            location: stored.location || "",
            fullJd: stored.full_jd,
            keySkills: stored.key_skills || []
          });
          return new Response(JSON.stringify({ success: true, fullJd: stored.full_jd, alreadyHydrated: true, analysis }), {
            headers: { "Content-Type": "application/json" }
          });
        }

        const fetched = await fetchJobDescription(stored);
        if (fetched && fetched.length > 50) {
          stored.full_jd = fetched;
          seen[jobId] = stored;
          saveSeenJobs(seen);
          const activeProfile = profilesManager.getActiveProfile();
          const analysis = analyzeApplication(activeProfile, {
            company: stored.company || "",
            role: stored.title || "",
            location: stored.location || "",
            fullJd: fetched,
            keySkills: stored.key_skills || []
          });
          return new Response(JSON.stringify({ success: true, fullJd: fetched, analysis }), {
            headers: { "Content-Type": "application/json" }
          });
        }

        return new Response(JSON.stringify({ success: false, error: "Unable to retrieve description from posting portal." }), { status: 404 });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/jobs/import-url (Direct import of any job link from web)
    if (url.pathname === "/api/jobs/import-url" && req.method === "POST") {
      try {
        const body = await req.json();
        const { url: jobUrl, profileId: reqProfileId } = body;
        if (!jobUrl || typeof jobUrl !== "string" || !jobUrl.trim().startsWith("http")) {
          return new Response(JSON.stringify({ success: false, error: "Please enter a valid job URL starting with http:// or https://" }), { status: 400 });
        }
        const currentProfile = reqProfileId
          ? (profilesManager.getProfile(reqProfileId) || profilesManager.getActiveProfile())
          : profilesManager.getActiveProfile();
        const newJob = await scrapeJobFromUrl(jobUrl.trim(), currentProfile.id);
        const initialAnalysis = analyzeApplication(currentProfile, {
          company: newJob.company,
          role: newJob.title,
          location: newJob.location,
          keySkills: newJob.key_skills,
          fullJd: newJob.full_jd
        });
        newJob.analysis = initialAnalysis;
        newJob.fit_score = initialAnalysis.overallScore;
        newJob.is_imported = true;
        newJob.imported = true;
        newJob.profileId = currentProfile.id;
        newJob.imported_by_profiles = [currentProfile.id];
        newJob.tailored_by_profile = {
          [currentProfile.id]: {
            analysis: initialAnalysis,
            tailored_score: initialAnalysis.overallScore,
            updatedAt: new Date().toISOString()
          }
        };
        const seen = readSeenJobs();

        // Check if an existing entry for this URL / job already exists to avoid duplicate entries
        const targetUrl = postingUrl(newJob.url || jobUrl);
        const existingKey = Object.keys(seen).find(key => postingUrl(seen[key].url) === targetUrl);

        let jobToReturn: any;
        if (existingKey) {
          const existing = seen[existingKey];
          existing.is_imported = true;
          existing.imported = true;
          sanitizeJobMetadata(existing);
          if (newJob.company && newJob.company !== "Hiring Company" && (existing.company === "Hiring Company" || !existing.company)) {
            existing.company = newJob.company;
          }
          if (newJob.title && !newJob.title.startsWith("Job Application for") && (existing.title.startsWith("Job Application for") || !existing.title)) {
            existing.title = newJob.title;
            existing.role = newJob.title;
          }
          sanitizeJobMetadata(existing);
          if (!existing.profileId) {
            existing.profileId = currentProfile.id;
          }
          if (!Array.isArray(existing.imported_by_profiles)) {
            existing.imported_by_profiles = existing.profileId ? [existing.profileId] : [];
          }
          if (!existing.imported_by_profiles.includes(currentProfile.id)) {
            existing.imported_by_profiles.push(currentProfile.id);
          }
          if (!existing.tailored_by_profile) existing.tailored_by_profile = {};
          existing.tailored_by_profile[currentProfile.id] = {
            analysis: initialAnalysis,
            tailored_score: initialAnalysis.overallScore,
            updatedAt: new Date().toISOString()
          };
          if (newJob.full_jd && (!existing.full_jd || existing.full_jd.length < newJob.full_jd.length)) {
            existing.full_jd = newJob.full_jd;
          }
          if (newJob.location && (!existing.location || existing.location === "Remote")) {
            existing.location = newJob.location;
          }
          if (newJob.salary && (!existing.salary || existing.salary === "Not advertised")) {
            existing.salary = newJob.salary;
          }
          if (newJob.key_skills && newJob.key_skills.length) {
            existing.key_skills = Array.from(new Set([...(existing.key_skills || []), ...newJob.key_skills]));
          }
          existing.analysis = existing.analysis || initialAnalysis;
          existing.fit_score = existing.fit_score || initialAnalysis.overallScore;
          seen[existingKey] = existing;
          saveSeenJobs(seen);
          jobToReturn = existing;
        } else {
          seen[newJob.id] = newJob;
          saveSeenJobs(seen);
          jobToReturn = newJob;
        }

        return new Response(JSON.stringify({
          success: true,
          job: jobToReturn,
          jobId: jobToReturn.id,
          explanation: `Successfully imported "${jobToReturn.title} at ${jobToReturn.company}".`
        }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message || "Failed to import job from URL" }), { status: 500 });
      }
    }

    // API: GET /api/document
    if (url.pathname === "/api/document" && req.method === "GET") {
      const docPath = url.searchParams.get("path");
      if (!docPath) return new Response(JSON.stringify({ error: "Missing path" }), { status: 400 });
      if (!isAllowedWorkspacePath(docPath)) return new Response(JSON.stringify({ error: "Path is outside allowed document folders" }), { status: 403 });
      const fullPath = resolve(ROOT_DIR, docPath);
      if (existsSync(fullPath) && !fullPath.toLowerCase().endsWith(".pdf")) {
        const content = readFileSync(fullPath, "utf-8");
        const documentHash = url.searchParams.has("qualityHash") ? resumeQualityHash(content) : undefined;
        return new Response(JSON.stringify({ content, path: docPath, documentHash }), {
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ error: "File not found" }), { status: 404 });
    }

    // API: POST /api/document (save edited raw LaTeX document)
    if (url.pathname === "/api/document" && req.method === "POST") {
      try {
        const body = await req.json();
        const { path: docPath, content } = body;
        if (!docPath || typeof content !== "string") {
          return new Response(JSON.stringify({ error: "Missing path or content" }), { status: 400 });
        }
        if (!isAllowedWorkspacePath(docPath)) {
          return new Response(JSON.stringify({ error: "Path is outside allowed document folders" }), { status: 403 });
        }
        const fullPath = resolve(ROOT_DIR, docPath);
        if (fullPath.toLowerCase().endsWith(".pdf")) {
          return new Response(JSON.stringify({ error: "Cannot write directly to PDF file" }), { status: 400 });
        }
        mkdirSync(dirname(fullPath), { recursive: true });
        writeFileSync(fullPath, content, "utf-8");
        return new Response(JSON.stringify({ success: true, path: docPath }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message || "Failed to save document" }), { status: 500 });
      }
    }

    if (url.pathname === "/api/pdf" && req.method === "GET") {
      const docPath = url.searchParams.get("path");
      const isDownload = url.searchParams.get("download") === "1";
      if (!docPath || !isAllowedWorkspacePath(docPath) || !docPath.toLowerCase().endsWith(".pdf")) {
        return new Response(JSON.stringify({ error: "Invalid PDF path" }), { status: 403, headers: { "Content-Type": "application/json" } });
      }
      const fullPath = resolve(ROOT_DIR, docPath);
      if (!existsSync(fullPath)) return new Response(JSON.stringify({ error: "File not found" }), { status: 404 });
      return new Response(readFileSync(fullPath), {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `${isDownload ? "attachment" : "inline"}; filename="${basename(fullPath)}"`,
        },
      });
    }

    // API: POST /api/open-file (Open file in the system default viewer)
    if (url.pathname === "/api/open-file" && req.method === "POST") {
      try {
        const body = await req.json();
        const docPath = body.path;
        if (!docPath || !isAllowedWorkspacePath(docPath)) {
          return new Response(JSON.stringify({ success: false, error: "Invalid path" }), { status: 403 });
        }
        const fullPath = resolve(ROOT_DIR, docPath);
        if (existsSync(fullPath)) {
          openSystemPath(fullPath);
          return new Response(JSON.stringify({ success: true, message: "File opened in system viewer" }), {
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ success: false, error: "File not found" }), { status: 404 });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/reveal-file (Reveal file in the system file browser)
    if (url.pathname === "/api/reveal-file" && req.method === "POST") {
      try {
        const body = await req.json();
        const docPath = body.path;
        if (!docPath || !isAllowedWorkspacePath(docPath)) {
          return new Response(JSON.stringify({ success: false, error: "Invalid path" }), { status: 403 });
        }
        const fullPath = resolve(ROOT_DIR, docPath);
        if (existsSync(fullPath)) {
          openSystemPath(fullPath, true);
          return new Response(JSON.stringify({ success: true, message: "File shown in system file browser" }), {
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ success: false, error: "File not found" }), { status: 404 });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: POST /api/save-to-downloads (Copy compiled file directly to user's ~/Downloads directory)
    if (url.pathname === "/api/save-to-downloads" && req.method === "POST") {
      try {
        const body = await req.json();
        const docPath = body.path;
        if (!docPath || !isAllowedWorkspacePath(docPath)) {
          return new Response(JSON.stringify({ success: false, error: "Invalid path" }), { status: 403 });
        }
        const fullSourcePath = resolve(ROOT_DIR, docPath);
        if (!existsSync(fullSourcePath)) {
          return new Response(JSON.stringify({ success: false, error: "Source file not found" }), { status: 404 });
        }
        const targetFilename = body.filename || basename(fullSourcePath);
        if (typeof targetFilename !== "string" || targetFilename !== basename(targetFilename) || /[\\/]/.test(targetFilename)) {
          return Response.json({ success: false, error: "Invalid filename." }, { status: 400 });
        }
        const downloadsDir = join(homedir(), "Downloads");
        if (!existsSync(downloadsDir)) {
          mkdirSync(downloadsDir, { recursive: true });
        }
        const targetPath = join(downloadsDir, targetFilename);
        try {
          copyFileSync(fullSourcePath, targetPath, body.overwrite === false ? constants.COPYFILE_EXCL : 0);
        } catch (error: any) {
          if (error.code === "EEXIST") return Response.json({ success: false, error: "A file with this name already exists." }, { status: 409 });
          throw error;
        }

        // Optionally open the file or reveal it in the system file browser.
        if (body.open) {
          openSystemPath(targetPath);
        } else {
          openSystemPath(targetPath, true);
        }

        return new Response(JSON.stringify({
          success: true,
          targetPath,
          filename: targetFilename,
          message: `Saved to Downloads: ${targetFilename}`
        }), {
          headers: { "Content-Type": "application/json" }
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
      }
    }

    // API: GET /api/stats
    if (url.pathname === "/api/stats" && req.method === "GET") {
      const seen = readSeenJobs();
      const activeProfile = profilesManager.getActiveProfile();
      const tracker = readTracker(activeProfile);
      const all = Object.values(seen).filter((j: any) => isJobRelevantToProfile(j, activeProfile));
      const stats = {
        total_discovered: all.length,
        near_hartlepool: all.filter((j: any) => profilesManager.calculateDistance(j.location || "", activeProfile).miles <= (activeProfile.preferredRadiusMiles || 70) && !profilesManager.calculateDistance(j.location || "", activeProfile).isRemote).length,
        remote_uk: all.filter((j: any) => profilesManager.calculateDistance(j.location || "", activeProfile).isRemote).length,
        sponsors_verified: all.filter((j: any) => checkSponsor(j.company || "", j.full_jd || j.summary || "").verified).length,
        sponsorship_explicit: all.filter((j: any) => {
          const sponsor = checkSponsor(j.company || "", j.full_jd || j.summary || "");
          return sponsor.verified && sponsor.assessment.vacancyStatus === "offered";
        }).length,
        drafted: all.filter((j: any) => {
          const key = getJobDedupKey(j);
          const t = tracker[key] || tracker[`${j.company}_${j.title}`.toLowerCase()];
          return j.tailored_by_profile?.[activeProfile.id]?.status === "drafted" || (t && t.status === "drafted") || (j.profileId === activeProfile.id && j.status === "drafted");
        }).length,
        applied: Object.values(tracker).filter((t: any) => t.status === "applied").length,
        activeCandidate: activeProfile.name
      };
      return new Response(JSON.stringify(stats), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // API: POST /api/compile (local-only LaTeX compiler supporting Tectonic, LuaLaTeX, XeLaTeX, PDFLaTeX)
    if (url.pathname === "/api/compile" && req.method === "POST") {
      try {
        const body = await req.json();
        const { latexCode, filename = "document.pdf", kind = "cv", profileId, jobId } = body;
        const pdfProfile = profileId ? profilesManager.getProfile(profileId) : profilesManager.getActiveProfile();
        if (!pdfProfile) return Response.json({ success: false, error: "Candidate profile not found." }, { status: 404 });
        
        if (!latexCode || typeof latexCode !== "string") {
          return new Response(JSON.stringify({ error: "Missing latexCode" }), { status: 400 });
        }

        // Compiler discovery: Prefer bundled standalone tectonic, then homebrew/system tectonic, then lualatex/xelatex/pdflatex
        const tectonicExecutable = process.platform === "win32" ? "tectonic.exe" : "tectonic";
        const candidates = [
          { name: "tectonic", paths: [
              join(APP_ROOT, "bin", tectonicExecutable),
              join(dirname(BUN_EXECUTABLE), tectonicExecutable),
              join(APP_ROOT, "Contents", "Resources", "bin", tectonicExecutable),
              "/opt/homebrew/bin/tectonic",
              "/usr/local/bin/tectonic",
              "tectonic"
            ], isTectonic: true },
          { name: kind === "cover" ? "xelatex" : "lualatex", paths: [`/Library/TeX/texbin/${kind === "cover" ? "xelatex" : "lualatex"}`], isTectonic: false },
          { name: "xelatex", paths: ["/Library/TeX/texbin/xelatex", "/usr/local/bin/xelatex", "xelatex"], isTectonic: false },
          { name: "lualatex", paths: ["/Library/TeX/texbin/lualatex", "/usr/local/bin/lualatex", "lualatex"], isTectonic: false },
          { name: "pdflatex", paths: ["/Library/TeX/texbin/pdflatex", "/usr/local/bin/pdflatex", "pdflatex"], isTectonic: false },
        ];

        let compiler: { name: string; path: string; isTectonic: boolean } | null = null;
        for (const cand of candidates) {
          for (const p of cand.paths) {
            try {
              const chk = spawnSync(p, ["--version"], { encoding: "utf-8" });
              if (!chk.error && chk.status === 0) {
                compiler = { name: cand.name, path: p, isTectonic: cand.isTectonic };
                break;
              }
            } catch {}
          }
          if (compiler) break;
        }

        if (!compiler) {
          return new Response(JSON.stringify({
            error: "No LaTeX compiler found on system. Install tectonic via 'brew install tectonic' or TeX Live.",
            engine: "none",
          }), { status: 503, headers: { "Content-Type": "application/json" } });
        }

        const workDir = mkdtempSync(join(tmpdir(), "ai-job-search-tex-"));
        try {
          const texPath = join(workDir, "document.tex");
          let cleanLatex = latexCode;
          if (compiler.isTectonic && !cleanLatex.includes("\\ifx\\pdfgentounicode")) {
            cleanLatex = cleanLatex
              .replace(/\\input\{glyphtounicode\}/g, "\\ifx\\pdfgentounicode\\undefined\\else\\input{glyphtounicode}\\fi")
              .replace(/\\pdfgentounicode=1/g, "\\ifx\\pdfgentounicode\\undefined\\else\\pdfgentounicode=1\\fi");
          }
          // Tectonic uses XeTeX, but its bundled build should use the template's
          // portable PDFTeX font fallback instead of leaving fontspec commands behind.
          if (compiler.isTectonic && kind !== "cover") {
            const conditionalFontBlock = /\\usepackage\{iftex\}\s*\\ifXeTeX[\s\S]*?\\else\s*\\ifLuaTeX[\s\S]*?\\else([\s\S]*?)\\fi\s*\\fi/;
            const fontBlock = cleanLatex.match(conditionalFontBlock);
            if (fontBlock) {
              const fallback = fontBlock[1].replace(/\\usepackage\{helvet\}/gi, "\\usepackage[scaled=0.92]{helvet}");
              cleanLatex = cleanLatex.replace(conditionalFontBlock, fallback);
            }
          }
          if (!cleanLatex.includes(ATS_FONT_BLOCK) && (cleanLatex.includes("\\setmainfont") || cleanLatex.includes("fontspec"))) {
            cleanLatex = cleanLatex
              .replace(/\\usepackage\{fontspec\}\s*\\setmainfont\{[^}]+\}(?:\[[^\]]*\])?/gi, "\\usepackage[scaled=0.92]{helvet}\\renewcommand{\\familydefault}{\\sfdefault}")
              .replace(/\\setmainfont\{[^}]+\}(?:\[[^\]]*\])?/gi, "")
              .replace(/\\usepackage\{fontspec\}/gi, "\\usepackage[scaled=0.92]{helvet}\\renewcommand{\\familydefault}{\\sfdefault}");
          }
          writeFileSync(texPath, cleanLatex, "utf-8");

          const cmdArgs = compiler.isTectonic
            ? ["--outdir", workDir, texPath]
            : ["-interaction=nonstopmode", "-halt-on-error", "-output-directory", workDir, texPath];

          const result = spawnSync(compiler.path, cmdArgs, {
            cwd: ROOT_DIR,
            encoding: "utf-8",
            timeout: 120000,
          });

          const pdfPath = join(workDir, "document.pdf");
          if (result.status !== 0 || !existsSync(pdfPath)) {
            return new Response(JSON.stringify({
              error: "LaTeX compilation failed.",
              engine: compiler.name,
              details: `${result.stdout || ""}\n${result.stderr || ""}`.slice(-12000),
            }), { status: 422, headers: { "Content-Type": "application/json" } });
          }

          let atsValidation: ATSValidationResult = { status: "not_applicable", warnings: [] };
          if (kind !== "cover") {
            try {
              const extractedText = await extractPdfTextBundled(new Uint8Array(readFileSync(pdfPath)));
              const tailoring = typeof jobId === "string" ? readSeenJobs()[jobId]?.tailored_by_profile?.[pdfProfile.id] : undefined;
              const instructions = [tailoring?.applied_global_instructions, tailoring?.applied_instructions ?? (tailoring?.is_deep_tailored ? tailoring.user_instructions : undefined),
                ...(tailoring?.tailor_report?.interpretedInstructions || [])].filter(Boolean).join("\n");
              atsValidation = validateATSResumeText(extractedText, latexCode, pdfProfile, instructions, tailoring?.tailor_report?.instructionChecks);
            } catch (error: any) {
              atsValidation = {
                status: "unavailable",
                warnings: [`PDF compiled, but text extraction could not run: ${error.message || error}`],
              };
            }
          }

          const folder = kind === "cover" ? "cover_letters" : "cv";
          const safeName = basename(filename).replace(/[^a-zA-Z0-9._-]/g, "-").replace(/\.tex$/i, ".pdf");
          const repoFilePath = join(ROOT_DIR, folder, safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`);
          writeFileSync(repoFilePath, readFileSync(pdfPath));
          const repoRelative = relative(ROOT_DIR, repoFilePath).split("\\").join("/");
          return new Response(JSON.stringify({
            success: true,
            filename: basename(repoFilePath),
            repoPath: repoRelative,
            downloadUrl: `/api/pdf?download=1&path=${encodeURIComponent(repoRelative)}`,
            engine: compiler.name,
            atsValidation,
            message: kind === "cover"
              ? "PDF compiled successfully."
              : atsValidation.status === "passed"
                ? "PDF compiled and text extraction checks passed."
                : atsValidation.status === "warning"
                  ? `PDF compiled with text extraction warnings: ${atsValidation.warnings.join(" ")}`
                  : "PDF compiled, but ATS text verification was unavailable.",
          }), { headers: { "Content-Type": "application/json" } });
        } finally {
          rmSync(workDir, { recursive: true, force: true });
        }
      } catch (err: any) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500 });
      }
    }

    // Serve Static UI Assets from app/public
    const publicDir = resolve(APP_ROOT, "app", "public");
    const requestedAsset = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const filePath = resolve(publicDir, requestedAsset);
    const assetRelative = relative(publicDir, filePath);
    if (!assetRelative.startsWith("..") && !isAbsolute(assetRelative) && existsSync(filePath)) {
      const ext = filePath.split(".").pop();
      const contentType = ext === "css" ? "text/css" : ext === "js" ? "application/javascript" : ext === "svg" ? "image/svg+xml" : "text/html";
      return new Response(readFileSync(filePath), {
        headers: { "Content-Type": contentType }
      });
    }

    return new Response("Not Found", { status: 404 });
  }
});

console.log(`AI Job Search Studio is running at http://127.0.0.1:${PORT}`);

function updateTracker(
  company: string,
  role: string,
  status: string,
  cvFile = "",
  coverFile = "",
  fit = 0,
  sourceUrl = "",
  profile?: CandidateProfile,
  jobId?: string,
  listingScoped: boolean = false
) {
  const activeProfile = profile || profilesManager.getActiveProfile();
  const dedupKey = getJobDedupKey({ company, title: role, url: sourceUrl });
  const simpleKey = `${company}_${role}`.toLowerCase();
  const normComp = (company || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const normRole = (role || "").toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9]/g, "");
  const normKey = `norm_${normComp}_${normRole}`;

  // Save on candidate profile tracker
  if (!activeProfile.tracker) activeProfile.tracker = {};
  
  const existing = listingScoped
    ? (jobId ? activeProfile.tracker[jobId] : undefined) || {}
    : activeProfile.tracker[dedupKey] ||
      activeProfile.tracker[simpleKey] ||
      (jobId ? activeProfile.tracker[jobId] : undefined) || {};
                   
  const finalCv = cvFile || existing.cvFile || "";
  const finalCover = coverFile || existing.coverFile || "";
  const finalFit = fit ? fit.toString() : (existing.fitRating || "90");

  const record = {
    ...existing,
    status,
    cvFile: finalCv,
    coverFile: finalCover,
    fitRating: finalFit,
    updatedAt: new Date().toISOString()
  };

  if (listingScoped) {
    if (jobId) activeProfile.tracker[jobId] = record;
  } else {
    activeProfile.tracker[dedupKey] = record;
    activeProfile.tracker[simpleKey] = record;
    activeProfile.tracker[normKey] = record;
    if (jobId) activeProfile.tracker[jobId] = record;
  }

  // Also update any matching ct_ keys in tracker
  if (!listingScoped && normComp) {
    for (const [k, v] of Object.entries(activeProfile.tracker)) {
      if (k.startsWith("ct_") && k.toLowerCase().includes(normComp)) {
        activeProfile.tracker[k] = { ...v, status, cvFile: finalCv || v.cvFile, coverFile: finalCover || v.coverFile, updatedAt: new Date().toISOString() };
      }
    }
  }

  profilesManager.saveProfile(activeProfile);
  if (listingScoped && !sourceUrl) return;

  const today = new Date().toISOString().split("T")[0];
  if (!existsSync(TRACKER_FILE)) {
    writeFileSync(TRACKER_FILE, "date,company,sector,role,role_type,channel,status,contact_person,fit_rating,notes,cv_file,cover_letter_file,source,deadline\n");
  }
  const content = readFileSync(TRACKER_FILE, "utf-8");
  const lines = content.split("\n");
  let found = false;

  const candidateSlug = activeProfile.id.replace(/[^a-z0-9]/gi, "_").toLowerCase();
  const candidateNamePart = (activeProfile.name || "").split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9]/g, "") || "";
  const otherProfiles = profilesManager.getAll().profiles.filter(p => p.id !== activeProfile.id);

  const newLines = lines.map(line => {
    if (!line.trim()) return line;
    const cols = parseCsvLine(line);
    const normTrackComp = (cols[1] || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const targetComp = (company || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const normTrackRole = (cols[3] || "").toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9]/g, "");
    const targetRole = (role || "").toLowerCase().replace(/[–—]/g, "-").replace(/[^a-z0-9]/g, "");
    const lineCv = (cols[10] || "").toLowerCase().replace(/[^a-z0-9]/g, "");

    const belongsToOther = otherProfiles.some(p => {
      const otherSlug = p.id.replace(/[^a-z0-9]/gi, "_").toLowerCase();
      const otherName = (p.name || "").split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9]/g, "");
      return (otherSlug && lineCv.includes(otherSlug)) || (otherName && otherName.length >= 3 && lineCv.includes(otherName));
    });

    const recordedProfile = cols[9]?.match(/\[(profile_[a-f0-9]{10})\]/)?.[1];
    const matchesCandidate = recordedProfile ? recordedProfile === profileArtifactIdentity(activeProfile)
      : listingScoped ? Boolean(lineCv && isProfileOwnerOfFile(cols[10], activeProfile, [activeProfile, ...otherProfiles]))
      : !belongsToOther || lineCv.includes(candidateSlug) || (candidateNamePart && lineCv.includes(candidateNamePart));

    const matchesListing = !listingScoped || postingUrl(cols[12] || "") === postingUrl(sourceUrl);
    if (cols.length >= 4 && normTrackComp === targetComp && normTrackRole === targetRole && matchesCandidate && matchesListing) {
      found = true;
      cols[6] = status;
      if (fit) cols[8] = fit.toString();
      if (!recordedProfile) cols[9] = ((cols[9] || "") + " [" + profileArtifactIdentity(activeProfile) + "]").trim();
      if (finalCv) cols[10] = finalCv;
      if (finalCover) cols[11] = finalCover;
      if (sourceUrl && !cols[12]) cols[12] = sourceUrl;
      return cols.map(c => (c || "").includes(",") ? `"${c}"` : (c || "")).join(",");
    }
    return line;
  });

  if (!found) {
    const safeComp = company || "Company";
    const safeRole = role || "Role";
    const row = [
      today,
      safeComp.includes(",") ? `"${safeComp}"` : safeComp,
      "Technology & Cloud Engineering",
      safeRole.includes(",") ? `"${safeRole}"` : safeRole,
      "Permanent / Hybrid",
      "portal",
      status || "drafted",
      "",
      (fit || 0).toString(),
      "Candidate: " + activeProfile.name.replace(/[\r\n,]/g, " ") + ". [" + profileArtifactIdentity(activeProfile) + "] Created by AI Job Search Studio.",
      finalCv || "",
      finalCover || "",
      sourceUrl ? (sourceUrl.includes(",") ? `"${sourceUrl}"` : sourceUrl) : "",
      ""
    ].join(",");
    newLines.push(row);
  }

  writeFileSync(TRACKER_FILE, newLines.filter(l => l.trim().length > 0).join("\n") + "\n");
}
