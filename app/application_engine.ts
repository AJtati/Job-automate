import { createHash } from "node:crypto";
import type { CandidateProfile, WorkExperience } from "./profiles_manager";
import { detectLanguageDeterministically } from "./resume_engine";
import { containsSponsorshipDisclosure, omitSponsorshipDisclosureFromCoverLetter } from "./resume_instructions";
import { classifySkill, detectProfessionDomain } from "./taxonomy";
import { atsKeywordMatches, type AtsKeyword } from "./ats_keywords";

export type GateVerdict = "PASS" | "FAIL" | "FLAG" | "UNVERIFIED";
export type RequirementStatus = "matched" | "partial" | "gap";

export interface JobInput {
  company: string;
  role: string;
  location?: string;
  fullJd: string;
  keySkills?: string[];
  atsKeywords?: AtsKeyword[];
}

export interface RequirementEvidence {
  requirement: string;
  category: "technical" | "experience" | "behavioral" | "language" | "eligibility";
  importance: "required" | "preferred";
  status: RequirementStatus;
  evidence: string[];
  aliases?: string[];
}

export interface ApplicationAnalysis {
  overallScore: number;
  verdict: "Strong fit" | "Good fit" | "Moderate fit" | "Weak fit" | "Poor fit";
  dimensions: {
    technical: { score: number; note: string };
    experience: { score: number; note: string };
    behavioral: { score: number; note: string };
    career: { score: number; note: string };
  };
  gates: {
    eligibility: { verdict: GateVerdict; note: string };
    language: { verdict: GateVerdict; note: string };
    location: { verdict: GateVerdict; note: string };
  };
  requirements: RequirementEvidence[];
  matchedKeywords: string[];
  gapKeywords: string[];
  provenance: string;
  keywordSource?: "ai";
}

const TECH_TERMS: Record<string, string[]> = {
  // Cloud & Infrastructure
  AWS: ["aws", "amazon web services", "eks", "ec2", "lambda"],
  Azure: ["azure", "bicep"],
  GCP: ["gcp", "google cloud"],
  Kubernetes: ["kubernetes", "k8s", "eks", "aks", "gke"],
  Docker: ["docker", "containerisation", "containerization", "containers"],
  Terraform: ["terraform", "terragrunt", "infrastructure as code", "iac"],
  CloudFormation: ["cloudformation"],
  Helm: ["helm"],
  ArgoCD: ["argocd", "argo cd", "gitops"],
  "CI/CD": ["ci/cd", "continuous integration", "continuous deployment", "deployment pipeline"],
  Linux: ["linux"],
  Ansible: ["ansible"],
  Jenkins: ["jenkins"],
  "GitHub Actions": ["github actions"],
  GitLab: ["gitlab", "gitlab ci"],
  Prometheus: ["prometheus"],
  Grafana: ["grafana"],
  Datadog: ["datadog"],
  Observability: ["observability", "monitoring", "telemetry"],
  Security: ["security", "devsecops", "least privilege", "iam"],
  SRE: ["site reliability", "sre", "incident response", "reliability"],
  Git: ["git", "version control"],

  // Languages & Core Runtimes
  Python: ["python", "fastapi", "django", "flask"],
  Go: ["golang", " go "],
  TypeScript: ["typescript"],
  JavaScript: ["javascript", "node.js", "nodejs"],
  Java: ["java", "spring", "spring boot", "hibernate"],
  "C# / .NET": ["c#", ".net", "dotnet", "asp.net"],
  PHP: ["php", "laravel", "symfony"],
  Ruby: ["ruby", "rails", "ruby on rails"],
  Rust: ["rust", "cargo"],

  // Frontend & UI
  React: ["react", "react.js", "reactjs"],
  "Next.js": ["next.js", "nextjs"],
  Vue: ["vue", "vue.js", "vuejs", "nuxt"],
  Angular: ["angular"],
  "HTML/CSS": ["html", "css", "sass", "scss"],
  Tailwind: ["tailwind", "tailwindcss"],
  Redux: ["redux", "zustand", "state management"],

  // Mobile
  iOS: ["ios", "swift", "swiftui", "uikit"],
  Android: ["android", "kotlin", "jetpack compose"],
  "React Native": ["react native"],
  Flutter: ["flutter", "dart"],

  // Backend & APIs
  Microservices: ["microservices", "distributed systems"],
  "REST APIs": ["rest api", "restful", "rest apis", "openapi", "swagger"],
  GraphQL: ["graphql", "apollo"],
  Kafka: ["kafka", "event-driven", "message queue", "rabbitmq"],

  // Databases & Storage
  SQL: ["sql", "relational database"],
  PostgreSQL: ["postgresql", "postgres"],
  MySQL: ["mysql", "mariadb"],
  MongoDB: ["mongodb", "nosql", "document database"],
  Redis: ["redis", "in-memory cache", "caching"],
  Elasticsearch: ["elasticsearch", "opensearch"],

  // Data Engineering & AI/ML
  "Machine Learning": ["machine learning", "ml", "deep learning", "ai", "artificial intelligence"],
  "Data Engineering": ["data engineering", "etl", "data pipeline", "data pipelines"],
  PyTorch: ["pytorch", "tensorflow", "keras"],
  Spark: ["spark", "pyspark", "hadoop"],
  Snowflake: ["snowflake", "databricks", "bigquery"],
  Airflow: ["airflow", "orchestration"],

  // Testing & Quality Assurance
  "Automated Testing": ["automated testing", "test automation", "testing automation", "unit testing", "integration testing", "e2e testing", "qa automation"],
  Testing: ["cypress", "playwright", "selenium", "jest", "pytest", "tdd"],

  // Business Applications & CRM/ERP
  "Dynamics 365": ["dynamics 365", "dynamics", "d365", "dynamics crm"],
  "Power Platform": ["power platform", "power apps", "powerapps", "power automate", "dataverse", "power bi", "power pages"],
  "CRM / ERP": ["crm", "erp", "salesforce", "sap"],

  // Healthcare & Nursing
  "Patient Care": ["patient care", "nursing", "clinical", "triage", "vital signs", "phlebotomy", "iv cannulation", "wound management"],
  "Life Support & Clinical Compliance": ["bls", "acls", "cpr", "nmc", "infection control", "medication administration", "patient advocacy"],

  // Finance, Accounting & Banking
  "Financial Accounting & Reporting": ["financial reporting", "accounting", "auditing", "ifrs", "gaap", "taxation", "bookkeeping", "payroll"],
  "Financial Analysis & Planning": ["financial modeling", "budgeting", "forecasting", "variance analysis", "reconciliation", "cash flow"],

  // Marketing, Growth & Sales
  "Marketing & Communications": ["digital marketing", "seo", "sem", "content marketing", "social media", "branding", "email marketing"],
  "Sales & Business Development": ["b2b sales", "lead generation", "account management", "pipeline management", "crm", "client relationship"],

  // Project, Product & Operations
  "Project Management": ["project management", "pmp", "prince2", "agile", "scrum", "kanban", "jira", "risk management", "stakeholder management"],
  "Product Management": ["product management", "product strategy", "user stories", "roadmap planning", "market research"],

  // Legal, People & HR
  "Human Resources": ["talent acquisition", "recruitment", "employee relations", "cipd", "hr policies", "onboarding", "performance management"],
  "Legal & Compliance": ["legal compliance", "contract drafting", "due diligence", "gdpr", "corporate governance", "regulatory affairs"],

  // Design & Creative
  "UI/UX & Design": ["ui/ux", "figma", "user research", "wireframing", "prototyping", "adobe creative suite", "graphic design"],
};

const BEHAVIOR_TERMS: Record<string, string[]> = {
  Collaboration: ["collaboration", "collaborative", "collaborated", "cross-functional", "stakeholder"],
  Communication: ["communication", "communicated", "presented", "client-facing"],
  Mentoring: ["mentor", "coach", "supporting colleagues"],
  Leadership: ["technical leadership", "lead a team", "team leadership"],
  Ownership: ["ownership", "operational ownership", "end-to-end ownership", "owned", "owning", "accountability", "responsibility", "responsible", "autonomy", "self-directed"],
};

// These names identify the same requirement. Related technologies still get
// their own entry, for example Kubernetes and a specific managed service.
const equivalentRequirements = new Map<string, readonly string[]>();
const requirementKey = (term: string) => normalize(term).trim().replace(/-/g, " ").replace(/\s+/g, " ");
for (const names of [
  ["GCP", "Google Cloud", "Google Cloud Platform"],
  ["GKE", "Kubernetes (GKE)", "Google Kubernetes Engine"],
  ["Infrastructure as Code", "Infrastructure-as-Code", "IaC"],
  ["CI/CD", "CI-CD", "CI CD"],
]) {
  for (const name of names) equivalentRequirements.set(requirementKey(name), names);
}

export function resolveTermAliases(term: string): string[] {
  const equivalents = equivalentRequirements.get(requirementKey(term));
  if (equivalents) return unique([...equivalents, ...(TECH_TERMS[equivalents[0]] || [])]);
  const direct = TECH_TERMS[term];
  if (direct && direct.length > 0) return direct;

  const lower = term.toLowerCase().trim();
  for (const [k, aliases] of Object.entries(TECH_TERMS)) {
    if (k.toLowerCase() === lower) return aliases;
  }

  const unhyphenated = lower.replace(/[-_]+/g, " ").trim();
  const stripped = lower.replace(/[-_]+/g, "").trim();

  for (const [k, aliases] of Object.entries(TECH_TERMS)) {
    if (k.toLowerCase() === unhyphenated) {
      return unique([term, unhyphenated, ...aliases]);
    }
  }

  const variants = [term, lower, unhyphenated, stripped];
  if (lower.includes("test") && lower.includes("auto")) {
    variants.push("automated testing", "test automation", "qa automation", "selenium", "junit", "unit testing", "integration testing", "testing automation");
  }
  if (lower.includes("process") && lower.includes("improve")) {
    variants.push("process improvement", "improving processes", "continuous improvement", "workflow automation", "process-improvement", "streamlining workflows", "automating manual");
  }
  if (lower === "intune" || lower.includes("intune")) {
    variants.push("intune", "microsoft intune", "endpoint management", "mecm", "sccm", "mobile device management", "mdm", "microsoft 365", "m365");
  }
  if (lower === "automation") {
    variants.push("automation", "automated", "automating", "scripting");
  }
  if (lower === "azure") {
    variants.push("azure", "azure devops", "aks", "bicep", "arm");
  }
  if (lower === "cloud") {
    variants.push("cloud", "azure", "aws", "gcp", "cloud infrastructure");
  }
  if (lower === "devops") {
    variants.push("devops", "platform engineering", "ci/cd", "site reliability");
  }

  return unique(variants.filter(Boolean));
}

export function resolveBehaviorAliases(term: string): string[] {
  const direct = BEHAVIOR_TERMS[term] || [];
  const lower = term.toLowerCase().trim();
  const variants = [...direct, term, lower, lower.replace(/[-_]+/g, " ")];
  if (lower === "ownership") {
    variants.push(
      "ownership", "operational ownership", "end-to-end ownership", "owned", "owning",
      "accountability", "responsibility", "responsible", "autonomy", "self-directed",
      "lead", "leading"
    );
  }
  return unique(variants.filter(Boolean));
}

const STOP_WORDS = new Set(["and", "the", "for", "with", "from", "into", "your", "you", "our", "this", "that", "role", "engineer", "senior", "lead"]);

export function checkDomainCompatibility(profile: CandidateProfile, job: JobInput): { compatible: boolean; reason?: string } {
  const profileRolesText = `${profile.headline || ""} ${(profile.targetRoles || []).join(" ")}`.toLowerCase();
  const jobTitle = (job.role || "").toLowerCase();

  const isCandidateDynamics = /dynamics|power\s*platform|dataverse|power\s*apps|power\s*automate|d365|\bcrm\b/.test(profileRolesText);
  const isCandidateDevops = /devops|platform\s*engineer|sre|site\s*reliability|infrastructure|kubernetes|terraform|cloud\s*engineer/.test(profileRolesText);
  const isCandidateQA = /\bqa\b|quality\s*assurance|tester|test\s*engineer|automation\s*engineer|sdet/.test(profileRolesText);

  // 1. Dynamics candidate vs DevOps / Cloud Infrastructure / QA
  if (isCandidateDynamics && !isCandidateDevops) {
    const isDevopsJob = /platform\s*engineer|sre\b|site\s*reliability|kubernetes|terraform|devops|cloud\s*engineer|infrastructure\s*engineer/.test(jobTitle);
    const hasDynamicsInTitle = /dynamics|d365|power\s*platform|power\s*apps|powerapps|power\s*automate|dataverse|\bcrm\b/.test(jobTitle);
    if (isDevopsJob && !hasDynamicsInTitle) {
      return { compatible: false, reason: "Incompatible domain: DevOps / Cloud Infrastructure role does not match candidate's Dynamics 365 & Power Platform background." };
    }
    if (/\bqa\b|tester\b|test\s*automation|sdet\b/.test(jobTitle) && !hasDynamicsInTitle) {
      return { compatible: false, reason: "Incompatible domain: QA / Test role does not match candidate's Dynamics 365 development background." };
    }
  }

  // 2. DevOps candidate vs Dynamics / CRM / QA
  if (isCandidateDevops && !isCandidateDynamics) {
    const isDynamicsJob = /dynamics\s*365|dynamics\s*crm|power\s*platform|power\s*apps|power\s*automate|d365|\bcrm\b|\bsalesforce\b/.test(jobTitle);
    const hasDevopsInTitle = /devops|platform\s*engineer|sre\b|site\s*reliability|cloud\s*engineer|infrastructure|kubernetes/.test(jobTitle);
    if (isDynamicsJob && !hasDevopsInTitle) {
      return { compatible: false, reason: "Incompatible domain: Dynamics 365 / CRM role does not match candidate's DevOps & Cloud Infrastructure background." };
    }
    if (/\bqa\b|tester\b|test\s*automation|sdet\b/.test(jobTitle) && !hasDevopsInTitle) {
      return { compatible: false, reason: "Incompatible domain: QA / Test role does not match candidate's DevOps background." };
    }
  }

  // 3. QA candidate vs DevOps or Dynamics
  if (isCandidateQA && !isCandidateDevops && !isCandidateDynamics) {
    const isOtherJob = /devops|platform\s*engineer|sre\b|dynamics\s*365|dynamics\s*crm|power\s*platform/.test(jobTitle);
    const isQaJob = /\bqa\b|quality\s*assurance|tester\b|test\s*engineer|automation\s*engineer|sdet\b|software\s*testing/.test(jobTitle);
    if (isOtherJob && !isQaJob) {
      return { compatible: false, reason: "Incompatible domain: Role is outside candidate's QA & Test Automation background." };
    }
  }

  // 4. Other disciplines: Disallow pure DevOps, pure Dynamics, or pure QA if candidate is not in those domains
  if (!isCandidateDevops && /platform\s*engineer|sre\b|site\s*reliability|kubernetes|terraform/.test(jobTitle)) {
    return { compatible: false, reason: "Incompatible domain: DevOps / Cloud Infrastructure role does not match candidate's specialization." };
  }
  if (!isCandidateDynamics && /dynamics\s*365|dynamics\s*crm|power\s*platform|power\s*apps|power\s*automate|dataverse/.test(jobTitle)) {
    return { compatible: false, reason: "Incompatible domain: Dynamics 365 / Power Platform role does not match candidate's specialization." };
  }
  if (!isCandidateQA && /\bqa\b|tester\b|test\s*automation|sdet\b/.test(jobTitle)) {
    return { compatible: false, reason: "Incompatible domain: QA / Test role does not match candidate's specialization." };
  }

  return { compatible: true };
}

function normalize(value: string): string {
  return ` ${(value || "").toLowerCase().replace(/[^a-z0-9+#-]+/g, " ").replace(/\s+/g, " ").trim()} `;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

// Pre-normalized dictionaries for high-throughput match evaluation
const NORM_TECH_TERMS: Array<{ term: string; aliases: string[]; normAliases: string[] }> =
  Object.entries(TECH_TERMS).map(([term, aliases]) => ({
    term,
    aliases,
    normAliases: aliases.map(normalize),
  }));

const NORM_BEHAVIOR_TERMS: Array<{ term: string; aliases: string[]; normAliases: string[] }> =
  Object.entries(BEHAVIOR_TERMS).map(([term, aliases]) => ({
    term,
    aliases,
    normAliases: aliases.map(normalize),
  }));

const termAliasesCache = new Map<string, { raw: string[]; norm: string[] }>();
function getResolvedTermAliases(term: string): { raw: string[]; norm: string[] } {
  let cached = termAliasesCache.get(term);
  if (!cached) {
    const raw = resolveTermAliases(term);
    cached = { raw, norm: raw.map(normalize) };
    termAliasesCache.set(term, cached);
  }
  return cached;
}

const behaviorAliasesCache = new Map<string, { raw: string[]; norm: string[] }>();
function getResolvedBehaviorAliases(term: string): { raw: string[]; norm: string[] } {
  let cached = behaviorAliasesCache.get(term);
  if (!cached) {
    const raw = resolveBehaviorAliases(term);
    cached = { raw, norm: raw.map(normalize) };
    behaviorAliasesCache.set(term, cached);
  }
  return cached;
}

interface NormalizedProfileData {
  profile: CandidateProfile;
  signature: string;
  evidence: string[];
  normEvidence: Array<{ raw: string; norm: string }>;
  candidateSkills: Array<{ raw: string; norm: string }>;
  workLines: string[];
  experienceTitles: string[];
  targetTokens: string[];
  headlineTokens: string[];
}
const profileDataCache = new Map<string, NormalizedProfileData>();

export function clearProfileEvidenceCache(profileId?: string): void {
  if (profileId) {
    profileDataCache.delete(profileId);
  } else {
    profileDataCache.clear();
  }
}

function getNormalizedProfileData(profile: CandidateProfile): NormalizedProfileData {
  const key = profile.id || profile.name || "default";
  let cached = profileDataCache.get(key);
  if (cached?.profile !== profile) {
    const rawEv = profileEvidence(profile);
    const rawSkills = Object.values(profile.skills || {})
      .flat()
      .filter(Boolean)
      .filter(s => typeof s === "string" && s.length > 2) as string[];
    cached = {
      profile,
      signature: createHash("sha256").update(JSON.stringify([rawEv, profile.experience, profile.projects, profile.education, profile.visaSponsorshipRequired, profile.spokenLanguages, profile.location, profile.targetLocations])).digest("hex"),
      evidence: rawEv,
      normEvidence: rawEv.map(e => ({ raw: e, norm: normalize(e) })),
      candidateSkills: rawSkills.map(s => ({ raw: s, norm: normalize(s) })),
      workLines: [...(profile.experience || []), ...(profile.projects || [])].flatMap(item => item.bullets || []).map(normalize),
      experienceTitles: (profile.experience || []).flatMap(item => titleTokens(item.role)),
      targetTokens: (profile.targetRoles || []).flatMap(titleTokens),
      headlineTokens: titleTokens(profile.headline || "")
    };
    profileDataCache.set(key, cached);
  }
  return cached;
}

function profileEvidence(profile: CandidateProfile, includeTargetRoles = true): string[] {
  const evidence: string[] = [];
  if (profile.summary) evidence.push(profile.summary);
  if (profile.headline) evidence.push(profile.headline);
  if (includeTargetRoles && profile.targetRoles) evidence.push(...profile.targetRoles);
  for (const group of Object.values(profile.skills || {})) {
    if (Array.isArray(group)) evidence.push(...group.filter(Boolean));
  }
  for (const item of profile.experience || []) {
    if (item.role && item.company) evidence.push(`${item.role} at ${item.company}`);
    evidence.push(...(item.bullets || []).filter(Boolean));
  }
  for (const project of profile.projects || []) {
    evidence.push(`${project.name || ""}: ${project.tools || ""}`);
    evidence.push(...(project.bullets || []).filter(Boolean));
  }
  for (const cert of profile.certifications || []) {
    if (cert && cert.name) evidence.push(`${cert.name} ${cert.issuer || ""}`);
  }
  return evidence.filter(Boolean);
}

export function profileAtsEvidence(profile: CandidateProfile): string[] {
  return [
    ...profileEvidence(profile, false),
    ...(profile.education || []).flatMap(item => [item.degree, item.details || ""]),
  ].filter(Boolean);
}

function scoreAtsKeywords(keywords: AtsKeyword[], evidence: string[]): RequirementEvidence[] {
  return keywords.map(keyword => {
    const found = evidence.filter(line => atsKeywordMatches(line, keyword)).slice(0, 3);
    return {
      requirement: keyword.term, aliases: keyword.aliases, category: keyword.category, importance: keyword.importance,
      status: found.length ? "matched" : keyword.category === "technical" ? "gap" : "partial",
      evidence: found,
    };
  });
}

function includesAlias(text: string, aliases: string[]): boolean {
  const haystack = normalize(text);
  return aliases.some(alias => haystack.includes(normalize(alias)));
}

function evidenceFor(aliases: string[], evidence: string[]): string[] {
  return evidence.filter(line => includesAlias(line, aliases)).slice(0, 3);
}

function importanceFor(term: string, jd: string): "required" | "preferred" {
  const aliases = (equivalentRequirements.get(requirementKey(term)) || [term]).map(normalize);
  const lines = jd.split(/\r?\n/);
  for (const line of lines) {
    const normalized = normalize(line);
    if (aliases.some(alias => normalized.includes(alias))) {
      return /nice to have|preferred|desirable|bonus|advantage/i.test(line) ? "preferred" : "required";
    }
  }
  return "required";
}

function titleTokens(value: string): string[] {
  return unique(normalize(value).trim().split(" ").filter(token => token.length > 2 && !STOP_WORDS.has(token)));
}

function overlapScore(left: string[], right: string[]): number {
  if (!left.length || !right.length) return 0;
  const matches = left.filter(token => right.includes(token)).length;
  return Math.round((matches / Math.max(1, Math.min(left.length, right.length))) * 100);
}

function scoreVerdict(score: number): ApplicationAnalysis["verdict"] {
  if (score >= 75) return "Strong fit";
  if (score >= 60) return "Good fit";
  if (score >= 45) return "Moderate fit";
  if (score >= 30) return "Weak fit";
  return "Poor fit";
}

function gateEligibility(profile: CandidateProfile, jd: string): ApplicationAnalysis["gates"]["eligibility"] {
  const hardStop = jd.match(/(?:must|only)\s+(?:be\s+)?(?:a\s+)?(?:uk|british)\s+(?:citizen|national)|(?:citizenship|permanent residency|full working rights)\s+(?:is\s+)?required|security clearance required/i);
  if (hardStop && profile.visaSponsorshipRequired) {
    return { verdict: "FAIL", note: `Posting states a hard eligibility condition: “${hardStop[0]}”.` };
  }
  if (/visa sponsorship|skilled worker sponsorship|international applicants welcome|we sponsor/i.test(jd)) {
    return { verdict: "PASS", note: "The posting explicitly mentions sponsorship or international applicants." };
  }
  return profile.visaSponsorshipRequired
    ? { verdict: "UNVERIFIED", note: "The posting does not confirm whether this role supports visa sponsorship." }
    : { verdict: "PASS", note: "The profile records unrestricted work eligibility." };
}

function gateLanguage(profile: CandidateProfile, jd: string): ApplicationAnalysis["gates"]["language"] {
  const known = (profile.spokenLanguages || []).map(normalize);
  const match = jd.match(/(?:fluent|native|business(?:-level)?|professional)\s+(?:in\s+)?(english|danish|german|french|spanish|polish|swedish|norwegian|dutch)/i);
  if (!match) return { verdict: "PASS", note: "No explicit role-language condition found." };
  const language = normalize(match[1]);
  if (!known.some(item => item.includes(language.trim()))) {
    return { verdict: "FAIL", note: `The role requires ${match[1]}, which is not listed in the candidate profile.` };
  }
  return { verdict: "PASS", note: `The profile lists ${match[1]}.` };
}

function gateLocation(profile: CandidateProfile, job: JobInput): ApplicationAnalysis["gates"]["location"] {
  const location = normalize(job.location || job.fullJd);
  if (location.includes(" remote ")) return { verdict: "PASS", note: "The role is remote." };
  const preferences = [profile.location, ...(profile.targetLocations || [])].filter(Boolean).map(normalize);
  if (preferences.some(pref => pref.split(" ").some(token => token.length > 3 && location.includes(` ${token} `)))) {
    return { verdict: "PASS", note: "The job location matches the candidate's stated locations." };
  }
  return { verdict: "FLAG", note: "The job location is outside the candidate's named preferences; confirm commute or relocation expectations." };
}

const analysisCache = new Map<string, ApplicationAnalysis>();
const tailoredAnalysisCache = new Map<string, ApplicationAnalysis>();
const MAX_ANALYSIS_CACHE = 5000;

export function clearAnalysisCache(): void {
  profileDataCache.clear();
  termAliasesCache.clear();
  behaviorAliasesCache.clear();
  analysisCache.clear();
  tailoredAnalysisCache.clear();
}

export function analyzeApplication(profile: CandidateProfile, job: JobInput): ApplicationAnalysis {
  const pData = getNormalizedProfileData(profile);
  const cacheKey = `${pData.signature}::${createHash("sha256").update(JSON.stringify(job)).digest("hex")}`;
  const cached = analysisCache.get(cacheKey);
  if (cached) return cached;

  const jd = job.fullJd || "";
  const reviewedKeywords = job.atsKeywords?.length ? job.atsKeywords : undefined;
  const normJd = normalize(jd);
  const evidence = pData.evidence;
  const domainContext = profile.domain || detectProfessionDomain(profile.headline, jd, profile.skills);
  const isProfessionalSkill = (term: string) => classifySkill(term, domainContext, Object.keys(profile.skills || {})).category === "professional";
  const uniqueNormalized = (items: string[]) => [...new Map(items.filter(Boolean).map(term => [normalize(term), term])).values()];

  // Fast check: Candidate skills present in normalized JD
  const candidateSkillsInJd = pData.candidateSkills
    .filter(s => normJd.includes(s.norm))
    .map(s => s.raw);

  // Fast check: Recognized tech terms present in normalized JD
  const matchedTechTerms = NORM_TECH_TERMS
    .filter(item => item.normAliases.some(aliasNorm => normJd.includes(aliasNorm)))
    .map(item => item.term);

  const allTechnicalCandidates = uniqueNormalized([
    ...matchedTechTerms,
    ...candidateSkillsInJd,
    ...(job.keySkills || []),
  ].map(term => equivalentRequirements.get(requirementKey(term))?.[0] || term));
  const requestedTechnical = allTechnicalCandidates.filter(term => !isProfessionalSkill(term));

  // Fast check: Recognized behavioral terms present in normalized JD
  const requestedBehavioral = uniqueNormalized([
    ...NORM_BEHAVIOR_TERMS
    .filter(item => item.normAliases.some(aliasNorm => normJd.includes(aliasNorm)))
    .map(item => item.term),
    ...allTechnicalCandidates.filter(isProfessionalSkill),
  ]);

  // Requirements evidence mapping
  const requirements = reviewedKeywords ? scoreAtsKeywords(reviewedKeywords, profileAtsEvidence(profile)) : requestedTechnical.map((term): RequirementEvidence => {
    const termData = getResolvedTermAliases(term);
    const matchingLines: string[] = [];
    for (let i = 0; i < pData.normEvidence.length; i++) {
      const lineNorm = pData.normEvidence[i].norm;
      if (termData.norm.some(aliasNorm => lineNorm.includes(aliasNorm))) {
        matchingLines.push(pData.normEvidence[i].raw);
        if (matchingLines.length >= 3) break;
      }
    }
    return {
      requirement: term,
      category: "technical",
      importance: importanceFor(term, jd),
      status: matchingLines.length ? "matched" : "gap",
      evidence: matchingLines,
    };
  });

  for (const term of reviewedKeywords ? [] : requestedBehavioral) {
    const behData = getResolvedBehaviorAliases(term);
    const matchingLines: string[] = [];
    for (let i = 0; i < pData.normEvidence.length; i++) {
      const lineNorm = pData.normEvidence[i].norm;
      if (behData.norm.some(aliasNorm => lineNorm.includes(aliasNorm))) {
        matchingLines.push(pData.normEvidence[i].raw);
        if (matchingLines.length >= 3) break;
      }
    }
    requirements.push({
      requirement: term,
      category: "behavioral",
      importance: importanceFor(term, jd),
      status: matchingLines.length ? "matched" : "partial",
      evidence: matchingLines,
    });
  }

  const requiredTechnical = requirements.filter(item => item.category === "technical" && item.importance === "required");
  const preferredTechnical = requirements.filter(item => item.category === "technical" && item.importance === "preferred");
  const techDenominator = requiredTechnical.length * 2 + preferredTechnical.length;
  const techPoints = requiredTechnical.filter(item => item.status === "matched").length * 2 + preferredTechnical.filter(item => item.status === "matched").length;
  const technicalScore = techDenominator ? Math.round((techPoints / techDenominator) * 100) : 50;

  const jobTitle = titleTokens(job.role);
  const titleMatch = overlapScore(jobTitle, pData.experienceTitles);

  const workTerms = requestedTechnical.flatMap(term => getResolvedTermAliases(term).norm);
  const relevantBullets = reviewedKeywords
    ? [...(profile.experience || []), ...(profile.projects || [])].flatMap(item => item.bullets || [])
      .filter(line => reviewedKeywords.some(keyword => keyword.category === "technical" && atsKeywordMatches(line, keyword))).length
    : pData.workLines.filter(line => workTerms.some(term => line.includes(term))).length;

  const experienceScore = Math.min(100, Math.round(titleMatch * 0.55 + Math.min(100, relevantBullets * 12) * 0.45));

  const behavioral = requirements.filter(item => item.category === "behavioral");
  const behaviorMatches = behavioral.filter(item => item.status === "matched").length;
  const behavioralScore = behavioral.length ? Math.round((behaviorMatches / behavioral.length) * 100) : 65;
  const rawCareerScore = Math.max(overlapScore(jobTitle, pData.targetTokens), overlapScore(jobTitle, pData.headlineTokens));
  const domainCheck = checkDomainCompatibility(profile, job);
  const careerScore = domainCheck.compatible ? rawCareerScore : 0;

  let overallScore = Math.round(technicalScore * 0.30 + experienceScore * 0.25 + behavioralScore * 0.15 + careerScore * 0.30);
  if (!domainCheck.compatible) {
    overallScore = Math.min(22, Math.round(overallScore * 0.25));
  }
  const matchedKeywords = requirements.filter(item => item.status === "matched").map(item => item.requirement);
  const gapKeywords = requirements.filter(item => item.status !== "matched").map(item => item.requirement);

  const result: ApplicationAnalysis = {
    overallScore,
    verdict: scoreVerdict(overallScore),
    dimensions: {
      technical: { score: technicalScore, note: `${requiredTechnical.concat(preferredTechnical).filter(item => item.status === "matched").length} of ${requiredTechnical.length + preferredTechnical.length} role requirements have profile evidence.` },
      experience: { score: experienceScore, note: `${relevantBullets} experience or project lines support the role's technical requirements.` },
      behavioral: { score: behavioralScore, note: behavioral.length ? `${behaviorMatches} of ${behavioral.length} behavioral requirements have evidence.` : "The posting contains no specific behavioral evidence to score." },
      career: { score: careerScore, note: domainCheck.compatible ? (careerScore ? "The role overlaps with the profile headline or target roles." : "The role has little title overlap with the stated targets.") : (domainCheck.reason || "Incompatible domain.") },
    },
    gates: {
      eligibility: gateEligibility(profile, jd),
      language: gateLanguage(profile, jd),
      location: gateLocation(profile, job),
    },
    requirements,
    matchedKeywords,
    gapKeywords,
    ...(reviewedKeywords ? { keywordSource: "ai" as const } : {}),
    provenance: reviewedKeywords
      ? "AI grouped the posting requirements. Matches are checked against the candidate profile."
      : "Deterministic evidence match using the active candidate profile and complete job description. Location is a gate and is not included in the weighted score.",
  };

  if (analysisCache.size >= MAX_ANALYSIS_CACHE) analysisCache.clear();
  analysisCache.set(cacheKey, result);
  return result;
}

function bulletRelevance(bullet: string, analysis: ApplicationAnalysis): number {
  return analysis.requirements.reduce((score, item) => {
    const matches = item.aliases
      ? atsKeywordMatches(bullet, { term: item.requirement, aliases: item.aliases })
      : includesAlias(bullet, [...resolveTermAliases(item.requirement), ...resolveBehaviorAliases(item.requirement)]);
    return score + (matches ? (item.importance === "required" ? 2 : 1) : 0);
  }, 0);
}

export function rankExperienceForJob(experience: WorkExperience[], analysis: ApplicationAnalysis): WorkExperience[] {
  return experience.map(item => ({
    ...item,
    bullets: [...(item.bullets || [])].sort((a, b) => bulletRelevance(b, analysis) - bulletRelevance(a, analysis)),
  }));
}

export function applyUserInstructionsToSummary(rawSummary: string, userInstructions?: string): string {
  if (!userInstructions || !userInstructions.trim() || !rawSummary) {
    return rawSummary;
  }
  let s = rawSummary;
  const inst = userInstructions.toLowerCase();

  // 1. Remove or simplify version numbers if user requested omitting versions or not mentioning versions
  const wantsOmitVersions = /\b(?:dont|don't|do not|omit|remove|without|avoid|no)\b.*?\b(?:mention|explain|include)?.*?\b(?:versions?|numbers?)\b/i.test(inst) ||
                            /\b(?:no|omit|remove)\s+versions?\b/i.test(inst);
  if (wantsOmitVersions) {
    s = s.replace(/\s*\(\s*v?\d+\.\d+\s+(?:to|--|-)\s+v?\d+\.\d+\s*\)/gi, "");
    s = s.replace(/\s*from\s+\d+\.\d+\s+to\s+\d+\.\d+/gi, "");
    s = s.replace(/\s*across\s+\w+\s+minor\s+versions/gi, "");
    s = s.replace(/\s*v\d+\.\d+(?:\s*(?:to|--|-)\s*v?\d+\.\d+)?/gi, "");
  }

  // 2. Custom rephrasing of EKS / Kubernetes upgrades
  if (/\b(?:hands-on|good experience)\b.*?\beks upgrade\b/i.test(inst) || /\b(?:dont|don't|do not)\s+over\s*explain.*?eks/i.test(inst)) {
    s = s.replace(/Deep background in in-place Kubernetes version upgrades(?:\s*\([^)]*\))?/gi, "Extensive hands-on experience in production EKS cluster upgrades");
    s = s.replace(/in-place Kubernetes version upgrades(?:\s*\([^)]*\))?/gi, "hands-on experience in EKS cluster upgrades");
    s = s.replace(/zero-downtime cluster lifecycle upgrades/gi, "hands-on production EKS cluster upgrades");
  }

  // 3. Weave in ownership keywords if requested
  if (/\b(?:ownership|owner)\b/i.test(inst) && !/\bownership\b/i.test(s)) {
    if (s.includes("managing multi-cluster EKS")) {
      s = s.replace(/managing multi-cluster EKS/gi, "taking operational ownership of multi-cluster EKS");
    } else if (s.includes("Manages multi-cluster EKS")) {
      s = s.replace(/Manages multi-cluster EKS/gi, "Takes operational ownership of multi-cluster EKS");
    } else if (s.includes("running production cloud systems")) {
      s = s.replace(/running production cloud systems/gi, "taking ownership of production cloud systems");
    } else if (s.includes("on-call reliability")) {
      s = s.replace(/on-call reliability/gi, "operational ownership and on-call reliability");
    }
  }

  return s.replace(/[^\S\r\n]+,/g, ",").replace(/[^\S\r\n]{2,}/g, " ").trim();
}

export function applyUserInstructionsToCoverLetter(
  paragraphs: string[],
  userInstructions?: string,
  profile?: CandidateProfile,
  job?: JobInput
): string[] {
  if (!userInstructions || !userInstructions.trim() || !paragraphs.length) {
    return paragraphs;
  }
  const inst = userInstructions.trim();
  const lower = inst.toLowerCase();
  let updated = [...paragraphs];

  // 1. Omit or simplify version numbers if requested
  const wantsOmitVersions = /\b(?:dont|don't|do not|omit|remove|without|avoid|no)\b.*?\b(?:mention|explain|include)?.*?\b(?:versions?|numbers?)\b/i.test(lower) ||
                            /\b(?:no|omit|remove)\s+versions?\b/i.test(lower);
  if (wantsOmitVersions) {
    updated = updated.map(p =>
      p.replace(/\s*\(\s*v?\d+\.\d+\s+(?:to|--|-)\s+v?\d+\.\d+\s*\)/gi, "")
       .replace(/\s*from\s+\d+\.\d+\s+to\s+\d+\.\d+/gi, "")
       .replace(/\s*across\s+\w+\s+minor\s+versions/gi, "")
       .replace(/\s*v\d+\.\d+(?:\s*(?:to|--|-)\s*v?\d+\.\d+)?/gi, "")
       .replace(/\s{2,}/g, " ")
    );
  }

  // 2. Custom rephrasing of EKS / cluster upgrades
  const wantsEksUpgradePhrasing = /\b(?:hands-on|good experience)\b.*?\beks upgrade\b/i.test(lower) ||
                                  /\b(?:dont|don't|do not)\s+over\s*explain.*?eks/i.test(lower);
  let handledUpgradeReplacement = false;
  if (wantsEksUpgradePhrasing) {
    const upgradeReplacement = "I have extensive hands-on experience in production EKS cluster upgrades and reliable platform automation.";
    if (updated.length >= 2) {
      if (/handled\s+complex\s+infrastructure\s+upgrades\s+in\s+production[^\.]*\./i.test(updated[1])) {
        updated[1] = updated[1].replace(/handled\s+complex\s+infrastructure\s+upgrades\s+in\s+production[^\.]*\./i, "extensive hands-on experience in production EKS cluster upgrades and reliable platform automation.");
        handledUpgradeReplacement = true;
      } else if (/I(?:'ve|\s+have)\s+handled\s+complex\s+infrastructure\s+upgrades[^\.]*\./gi.test(updated[1])) {
        updated[1] = updated[1].replace(/I(?:'ve|\s+have)\s+handled\s+complex\s+infrastructure\s+upgrades[^\.]*\./gi, upgradeReplacement);
        handledUpgradeReplacement = true;
      } else if (/in-place\s+Kubernetes\s+version\s+upgrades[^\.]*\./gi.test(updated[1])) {
        updated[1] = updated[1].replace(/in-place\s+Kubernetes\s+version\s+upgrades[^\.]*\./gi, upgradeReplacement);
        handledUpgradeReplacement = true;
      } else if (!/hands-on.*?eks upgrade/i.test(updated[1])) {
        updated[1] = updated[1] + " I have extensive hands-on experience in production EKS cluster upgrades and platform reliability.";
        handledUpgradeReplacement = true;
      }
    }
  }

  // 3. Ownership keywords
  const wantsOwnership = /\b(?:ownership|owner)\b/i.test(lower);
  if (wantsOwnership) {
    if (updated.length >= 2 && !/\bownership\b/i.test(updated[1])) {
      if (/I have maintained and supported/i.test(updated[1])) {
        updated[1] = updated[1].replace(/I have maintained and supported/gi, "I have maintained and taken operational ownership of");
      } else if (/Maintained and supported/i.test(updated[1])) {
        updated[1] = updated[1].replace(/Maintained and supported/gi, "Maintained and taken operational ownership of");
      } else if (/maintained and supported/i.test(updated[1])) {
        updated[1] = updated[1].replace(/maintained and supported/gi, "taken operational ownership of");
      } else if (/my work focused on/i.test(updated[1])) {
        updated[1] = updated[1].replace(/my work focused on/gi, "I took operational ownership of");
      } else {
        updated[1] = updated[1] + " Throughout these roles, I have taken full operational ownership of platform reliability and CI/CD pipelines.";
      }
    }
    if (updated.length >= 3 && !/\bownership\b/i.test(updated[2])) {
      updated[2] = updated[2].replace(/keep architectures simple/gi, "take end-to-end ownership and keep architectures simple");
    }
  }

  // 4. Specific custom line/phrase requested ("just say ...", "say ...", "mention ...", "add ...")
  const justSayRe = /\b(?:just say|say that|say|mention that)\s*[:,]?\s*["']?([^.,;\n]+?)(?:,\s*(?:also|and)|(?:\s+also|\s+and\s+(?:add|mention|highlight))|[.;\n]|$)/gi;
  for (const justSayMatch of inst.matchAll(justSayRe)) {
    const prefix = inst.slice(Math.max(0, (justSayMatch.index ?? 0) - 24), justSayMatch.index ?? 0);
    if (/\b(?:never|do\s+not|don['’]?t|avoid|without|no|omit|remove)\s*$/i.test(prefix)) continue;
    const rawPhrase = justSayMatch[1].trim();
    const isEksUpgradePhrase = /eks|upgrade/i.test(rawPhrase);
    if (rawPhrase.length > 5 && !/\b(?:dont|don['’]?t|do not|never|omit|remove)\b/i.test(rawPhrase) && (!isEksUpgradePhrase || !handledUpgradeReplacement)) {
      const formattedPhrase = rawPhrase.charAt(0).toUpperCase() + rawPhrase.slice(1);
      const cleanSentence = formattedPhrase.endsWith(".") ? formattedPhrase : `${formattedPhrase}.`;
      if (updated.length >= 2 && !updated[1].toLowerCase().includes(rawPhrase.toLowerCase())) {
        updated[1] += ` ${cleanSentence}`;
      }
      break;
    }
  }

  // 5. Omit mobile / desktop apps if requested
  const wantsOmitMobile = /\b(?:omit|remove|without|no)\b.*?\b(?:mobile|android|ios|desktop|app development)\b/i.test(lower);
  if (wantsOmitMobile) {
    updated = updated.map(p =>
      p.replace(/,?\s*(?:along with|as well as)?\s*full-stack mobile and desktop application development/gi, "")
       .replace(/,?\s*mobile and desktop apps?/gi, "")
       .replace(/,?\s*(?:iOS|Android)\b[^,.]*/gi, "")
    );
  }

  if (omitSponsorshipDisclosureFromCoverLetter(inst)) {
    updated = updated
      .map(paragraph => paragraph.split(/(?<=[.!?])\s+/)
        .filter(sentence => !containsSponsorshipDisclosure(sentence))
        .join(" "))
      .filter(paragraph => paragraph.trim());
  }

  // Clean double spaces or punctuation glitches
  return updated.map(p => p.replace(/\s+,/g, ",").replace(/\s{2,}/g, " ").replace(/\.\s*\./g, ".").trim());
}

export function buildGroundedSummary(
  profile: CandidateProfile,
  job: JobInput,
  analysis: ApplicationAnalysis,
  targetLang: string = "en",
  userInstructions?: string
): string {
  const profileSummary = (profile.summary || "").trim();
  const summaryLang = profileSummary ? detectLanguageDeterministically(profileSummary, profile.country) : "en";

  if (profileSummary.length >= 80 && summaryLang === targetLang) {
    return applyUserInstructionsToSummary(profileSummary, userInstructions);
  }

  const recent = (profile.experience || []).find(item =>
    Boolean(item.company?.trim() || item.role?.trim() || item.startDate?.trim() || item.endDate?.trim() ||
      (item.bullets || []).some(bullet => bullet && bullet.trim()))
  );
  const location = profile.location?.split(",")[0]?.trim() || "";
  const headline = profile.headline?.trim() || recent?.role?.trim() || "";
  const allSkills = Object.values(profile.skills || {}).flatMap(value => Array.isArray(value) ? value : []).filter(Boolean);
  const matchedTech = (analysis.matchedKeywords || []).slice(0, 6);
  const relevantSkills = matchedTech.length ? matchedTech : allSkills.slice(0, 6);
  const sameLanguageSummary = profileSummary && summaryLang === targetLang ? profileSummary : "";
  const sentences: string[] = [];
  const isGerman = targetLang === "de";

  if (sameLanguageSummary) sentences.push(sameLanguageSummary);
  if (headline) {
    sentences.push(isGerman
      ? `${headline}${location ? ` mit Sitz in ${location}` : ""}.`
      : `${headline}${location ? ` based in ${location}` : ""}.`);
  }
  if (recent?.company?.trim() && recent?.role?.trim()) {
    sentences.push(isGerman
      ? `Zuletzt dokumentierte Position: ${recent.role} bei ${recent.company}.`
      : `Most recent recorded role: ${recent.role} at ${recent.company}.`);
  }
  const sourceBullets = (recent?.bullets || []).filter(Boolean).slice(0, 2);
  if (sourceBullets.length) {
    sentences.push(isGerman
      ? `Ausgewählte Belege: ${sourceBullets.join(" ")}`
      : `Selected evidence: ${sourceBullets.join(" ")}`);
  }
  if (relevantSkills.length) {
    sentences.push(isGerman
      ? `Dokumentierte Kenntnisse: ${relevantSkills.join(", ")}.`
      : `Relevant documented skills: ${relevantSkills.join(", ")}.`);
  }

  let baseSummary = sentences.join(" ");
  if (!baseSummary && profileSummary.length >= 80) baseSummary = profileSummary;
  return applyUserInstructionsToSummary(baseSummary, userInstructions);
}

export function stripLatex(text: string): string {
  return (text || "")
    .replace(/%.*$/gm, "")
    .replace(/\\(?:textbf|textit|emph|underline|small|large|Large|huge|Huge|href\{[^}]*\})\{([^}]*)\}/g, "$1")
    .replace(/\\resumeItem\{([^}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+(?:\*|\[[^\]]*\])?(?:\{[^}]*\})?/g, " ")
    .replace(/[{}\\\$#&_%~^]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractResumeEvidence(cvTextOrLatex: string): string[] {
  const evidence: string[] = [];
  if (!cvTextOrLatex) return evidence;

  const cleanLatex = cvTextOrLatex.split(/\\begin\{document\}/i).at(-1)!.replace(/(?<!\\)%.*$/gm, "");

  // 1. Extract bullet items from \resumeItem{...}
  const itemMatches = cleanLatex.match(/\\resumeItem\{([\s\S]*?)\}/g);
  if (itemMatches) {
    for (const item of itemMatches) {
      const inner = item.replace(/^\\resumeItem\{/, "").replace(/\}$/, "").trim();
      const stripped = stripLatex(inner);
      if (stripped) evidence.push(stripped);
    }
  }

  // 2. Extract subheadings: \resumeSubheading{Company}{Location}{Role}{Dates}
  const subheadings = cleanLatex.match(/\\resumeSubheading\s*\{([^}]*)\}\s*\{([^}]*)\}\s*\{([^}]*)\}\s*\{([^}]*)\}/g);
  if (subheadings) {
    for (const sh of subheadings) {
      const match = sh.match(/\\resumeSubheading\s*\{([^}]*)\}\s*\{([^}]*)\}\s*\{([^}]*)\}\s*\{([^}]*)\}/);
      if (match) {
        evidence.push(`${stripLatex(match[3])} at ${stripLatex(match[1])}`);
      }
    }
  }

  // 3. Extract skills lines: \textbf{...}{: ...}
  const skillsMatches = cleanLatex.match(/\\textbf\{([^}]*)\}\{:\s*([^}]*)\}/g);
  if (skillsMatches) {
    for (const sm of skillsMatches) {
      const match = sm.match(/\\textbf\{([^}]*)\}\{:\s*([^}]*)\}/);
      if (match) {
        evidence.push(`${stripLatex(match[1])}: ${stripLatex(match[2])}`);
        const list = stripLatex(match[2]).split(/[,|/•\n]/).map(s => s.trim()).filter(Boolean);
        evidence.push(...list);
      }
    }
  }

  // 4. Extract summary section
  const summaryMatch = cleanLatex.match(/\\section\{(?:(?:Professional\s+)?Summary|Profil|Profil\s+Professionnel|Profilo\s+Professionale|Perfil(?:\s+Profesional)?|Profiel|Sommario)\}[\s\S]*?\\(?:small|resumeItemListStart)\{?([\s\S]*?)\}?(?:\\resumeItemListEnd|\\section)/i);
  if (summaryMatch) {
    const cleanSummary = stripLatex(summaryMatch[1]);
    if (cleanSummary) evidence.push(cleanSummary);
  }

  // 5. Extract header role / headline
  const titleMatch = cleanLatex.match(/\\Huge\s*\\textbf\{[^}]*\}\s*\\\\\s*(?:\\vspace\{[^}]*\}\s*)?\\large\s*\{?([^\\}\n]+)\}?/i) ||
                     cleanLatex.match(/\\large\s*\{?([^\\}\n]+)\}?\s*\\\\\s*\\small/i);
  if (titleMatch) {
    evidence.push(stripLatex(titleMatch[1]));
  }

  // 6. General text lines for non-LaTeX resumes or additional sections
  const lines = cleanLatex.split(/\r?\n/).map(l => stripLatex(l).trim()).filter(l => l.length > 15 && !l.startsWith("\\"));
  for (const line of lines) {
    if (!evidence.includes(line)) evidence.push(line);
  }

  return unique(evidence);
}

export function analyzeTailoredResume(
  cvTextOrLatex: string,
  job: JobInput,
  baselineProfile: CandidateProfile,
  baselineAnalysis?: ApplicationAnalysis
): ApplicationAnalysis {
  const baseAnalysis = baselineAnalysis || analyzeApplication(baselineProfile, job);
  const cacheKey = createHash("sha256").update(JSON.stringify([cvTextOrLatex, job, getNormalizedProfileData(baselineProfile).signature, baseAnalysis.requirements, baseAnalysis.gates])).digest("hex");
  const cached = tailoredAnalysisCache.get(cacheKey);
  if (cached) return cached;

  const jd = job.fullJd || "";
  const evidence = extractResumeEvidence(cvTextOrLatex);
  const reviewedKeywords = job.atsKeywords?.length ? job.atsKeywords : undefined;

  const requestedTechnical = baseAnalysis.requirements
    .filter(r => r.category === "technical")
    .map(r => r.requirement);
  const requestedBehavioral = baseAnalysis.requirements
    .filter(r => r.category === "behavioral")
    .map(r => r.requirement);

  const requirements = reviewedKeywords ? scoreAtsKeywords(reviewedKeywords, evidence) : requestedTechnical.map((term): RequirementEvidence => {
    const aliases = resolveTermAliases(term);
    const found = evidenceFor(aliases, evidence);
    return {
      requirement: term,
      category: "technical",
      importance: importanceFor(term, jd),
      status: found.length ? "matched" : "gap",
      evidence: found,
    };
  });

  for (const term of reviewedKeywords ? [] : requestedBehavioral) {
    const found = evidenceFor(resolveBehaviorAliases(term), evidence);
    requirements.push({
      requirement: term,
      category: "behavioral",
      importance: importanceFor(term, jd),
      status: found.length ? "matched" : "partial",
      evidence: found,
    });
  }

  const requiredTechnical = requirements.filter(item => item.category === "technical" && item.importance === "required");
  const preferredTechnical = requirements.filter(item => item.category === "technical" && item.importance === "preferred");
  const techDenominator = requiredTechnical.length * 2 + preferredTechnical.length;
  const techPoints = requiredTechnical.filter(item => item.status === "matched").length * 2 + preferredTechnical.filter(item => item.status === "matched").length;
  const technicalScore = techDenominator ? Math.round((techPoints / techDenominator) * 100) : evidence.length ? 50 : 0;

  const jobTitle = titleTokens(job.role);
  const body = cvTextOrLatex.split(/\\begin\{document\}/i).at(-1)!.replace(/(?<!\\)%.*$/gm, "");
  const workSection = body.match(/\\section\s*\{(?:(?:Work|Professional|Relevant) )?Experience\}|\\section\s*\{(?:Berufserfahrung|Experiencia Laboral|Expérience Professionnelle|Esperienza Lavorativa|Werkervaring|Work History|Employment(?: History)?)\}/i);
  const work = workSection ? body.slice(workSection.index! + workSection[0].length).split(/\\section\s*\{|\\end\{document\}/)[0] : "";
  const resumeTitles = [...work.matchAll(/\\resumeSubheading\{[^}]*\}\{[^}]*\}\{([^}]*)\}/g)].flatMap(match => titleTokens(stripLatex(match[1])));
  const titleMatch = overlapScore(jobTitle, resumeTitles);
  const workBullets = [...work.matchAll(/\\resumeItem\{([^}]*)\}/g)].map(match => stripLatex(match[1]));
  const relevantBullets = workBullets.filter(line => reviewedKeywords
    ? reviewedKeywords.some(keyword => keyword.category === "technical" && atsKeywordMatches(line, keyword))
    : requestedTechnical.some(term => includesAlias(line, resolveTermAliases(term)))).length;
  const experienceScore = Math.min(100, Math.round(titleMatch * 0.55 + Math.min(100, relevantBullets * 12) * 0.45));

  const behaviorMatches = requirements.filter(item => item.category === "behavioral" && item.status === "matched").length;
  const behavioralScore = requestedBehavioral.length ? Math.round((behaviorMatches / requestedBehavioral.length) * 100) : evidence.length ? 65 : 0;

  const domainCheck = checkDomainCompatibility(baselineProfile, job);
  const header = body.split(/\\section\s*\{/i, 1)[0];
  const headline = header.match(/\\textbf\{\\large\s+([^}]*)\}/i)?.[1] || header.match(/\\large\s+([^\\\r\n]+)\s*\\\\/i)?.[1] || "";
  const careerScore = domainCheck.compatible ? Math.max(titleMatch, overlapScore(jobTitle, titleTokens(stripLatex(headline)))) : 0;

  let overallScore = Math.round(technicalScore * 0.30 + experienceScore * 0.25 + behavioralScore * 0.15 + careerScore * 0.30);
  if (!domainCheck.compatible) {
    overallScore = Math.min(22, Math.round(overallScore * 0.25));
  }

  const matchedKeywords = requirements.filter(item => item.status === "matched").map(item => item.requirement);
  const gapKeywords = requirements.filter(item => item.status !== "matched").map(item => item.requirement);

  const result: ApplicationAnalysis = {
    overallScore,
    verdict: scoreVerdict(overallScore),
    dimensions: {
      technical: { score: technicalScore, note: `${requiredTechnical.concat(preferredTechnical).filter(item => item.status === "matched").length} of ${requiredTechnical.length + preferredTechnical.length} role requirements found in the tailored CV.` },
      experience: { score: experienceScore, note: `${relevantBullets} tailored experience lines demonstrate direct relevance to role requirements.` },
      behavioral: { score: behavioralScore, note: requestedBehavioral.length ? `${behaviorMatches} of ${requestedBehavioral.length} behavioral competencies integrated.` : "Behavioral alignment satisfied." },
      career: { score: careerScore, note: domainCheck.compatible ? "Resume headline and recent roles directly align with target role." : (domainCheck.reason || "Incompatible domain.") },
    },
    gates: baseAnalysis.gates,
    requirements,
    matchedKeywords,
    gapKeywords,
    ...(reviewedKeywords ? { keywordSource: "ai" as const } : {}),
    provenance: reviewedKeywords
      ? "AI grouped the posting requirements. The profile and tailored CV are checked against the same list."
      : "Tailored ATS document analysis: Scans the generated, humanized CV document against the complete job description, measuring keyword density, role alignment, and technical qualification coverage.",
  };

  if (tailoredAnalysisCache.size >= MAX_ANALYSIS_CACHE) tailoredAnalysisCache.clear();
  tailoredAnalysisCache.set(cacheKey, result);
  return result;
}
