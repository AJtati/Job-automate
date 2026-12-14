import type { CertificationItem, WorkExperience } from "./profiles_manager";
import { formatTechnologyName, isBehavioralSkill } from "./taxonomy";

export const CERTIFICATION_HEADINGS = ["Certifications", "Zertifizierungen", "Certificaciones", "Certificazioni", "Certificeringen"];

export type ResumeOmission = { section: "skills" | "certifications" | "summary" | "experience" | "resume"; term: string };

function normalizeResumeInstructionText(instructions: string): string {
  return instructions.replace(/\bcerificat(e|ion)(s?)\b/gi, (_match, ending: string, plural: string) => `certificat${ending.toLowerCase()}${plural.toLowerCase()}`);
}

const SPONSORSHIP_DISCLOSURE_TERMS = /\b(?:visa|visum|visto|sponsor\w*|patrocin\w*|parrain\w*|work\s+authori[sz]ation|right\s+to\s+work|skilled\s+worker|permiso\s+de\s+trabajo|autorizaci[oó]n\s+(?:para\s+)?trabajar|droit\s+au\s+travail|autorisation\s+de\s+travail|arbeitserlaubnis|arbeitsgenehmigung|aufenthaltsgenehmigung|permesso\s+di\s+soggiorno|werkvergunning|recht\s+om\s+te\s+werken)\b/i;

export function containsSponsorshipDisclosure(text = ""): boolean {
  return SPONSORSHIP_DISCLOSURE_TERMS.test(text);
}

export function omitSponsorshipDisclosureFromCoverLetter(instructions = ""): boolean {
  let omit = false;
  for (const clause of instructions.split(/[\r\n;.!?]+/)) {
    const refersToStatus = containsSponsorshipDisclosure(clause);
    const refersToLetter = /\b(?:cover(?:ing)?\s+letter|application\s+letter)\b/i.test(clause);
    if (!refersToStatus || !refersToLetter) continue;
    // Check negation first so combined phrasing like "keep location clear while omitting sponsorship" still omits sponsorship.
    const asksToOmit = /\b(?:remove|removing|delete|deleting|omit|omitting|drop|dropping|hide|hiding|exclude|excluding|avoid|avoiding|leave\s+out|take\s+out|never\s+(?:mention|include|say)|don['’]?t\s+(?:mention|include|say)|do\s+not\s+(?:mention|include|say)|without|no)\b/i.test(clause);
    const asksToInclude = /\b(?:include|mention|add|state|disclose)\b/i.test(clause);
    if (asksToOmit) omit = true;
    else if (asksToInclude) omit = false;
  }
  return omit;
}

const RESUME_EDIT_SCOPE = {
  skills: /\b(?:skills|tools)\b/i,
  certifications: /\b(?:certifications?|certificates?|certs)\b/i,
  summary: /\b(?:summary|profile statement)\b/i,
  experience: /\b(?:work history|work experience|experience|responsibilities)\b/i,
  resume: /\b(?:entire|whole)\s+(?:resume|cv)\b|\bthroughout (?:the|my) (?:resume|cv)\b/i,
};

export function possibleRemovalScopes(clause: string): ResumeOmission["section"][] {
  if (!/\b(?:remove|omit|drop|hide|exclude|get rid of|leave out|don['’]?t (?:include|mention|list|show)|shouldn['’]?t (?:appear|include)|must not (?:appear|include))\b/i.test(clause)) return [];
  return (Object.keys(RESUME_EDIT_SCOPE) as ResumeOmission["section"][]).filter(section => RESUME_EDIT_SCOPE[section].test(clause));
}

export function resumeOmissions(instructions = ""): ResumeOmission[] {
  instructions = normalizeResumeInstructionText(instructions);
  const sections: Record<string, ResumeOmission["section"]> = {
    skills: "skills", "technical skills": "skills", tools: "skills",
    certification: "certifications", certifications: "certifications", certificate: "certifications", certificates: "certifications", certs: "certifications",
    summary: "summary", profile: "summary", "profile statement": "summary",
    "work experience": "experience", "professional experience": "experience", experience: "experience",
    "work history": "experience", responsibilities: "experience", cv: "resume", resume: "resume",
  };
  const omissions: ResumeOmission[] = [];
  const sameTerm = (first: string, second: string) => matchesResumeOmission(first, second) && matchesResumeOmission(second, first);
  const addOmission = (section: ResumeOmission["section"], term: string) => {
    const genericTargets = /^(?:it|them|this|that|these|those|something|anything|everything|all|any)$/i;
    if (term && !genericTargets.test(term.trim()) && !omissions.some(edit => edit.section === section && sameTerm(edit.term, term))) {
      omissions.push({ section, term });
    }
  };
  const bareCredential = /^(?:CKAD|CKA|CKS|Certified Kubernetes Administrator|Certified Kubernetes Application Developer|Certified Kubernetes Security Specialist)$/i;
  const deniedCredentials = /\bI\s*(?:(?:am|['’]m)\s+not|(?:do not|don['’]t)\s+(?:have|hold)|(?:haven['’]t|have not)\s+(?:earned|completed|passed))\s+(?:(?:a|an|the|my)\s+)?(CKAD|CKA|CKS|Certified Kubernetes Administrator|Certified Kubernetes Application Developer|Certified Kubernetes Security Specialist)\b/gi;
  const scopeNames = Object.keys(sections).sort((a, b) => b.length - a.length).join("|");
  const scopePart = `(?:(?:the (?:cv|resume)['’]s|the|my|this|whole|entire)\\s+)*(?:${scopeNames})(?:\\s+section)?(?:\\s+only)?`;
  const scoped = new RegExp(`\\s+(?:from|in|under|out of|off)\\s+(${scopePart}(?:\\s*(?:,\\s*(?:and\\s+)?|\\band\\s+)(?:(?:from|in|under|out of|off)\\s+)?${scopePart})*)(?:\\s*,?\\s+and\\s+(?:keep|retain|leave)\\b.*)?$`, "i");
  const exactScope = new RegExp(`^(?:(?:from|in|under|out of|off)\\s+)?(?:(?:the (?:cv|resume)['’]s|the|my|this|whole|entire)\\s+)*(${scopeNames})(?:\\s+section)?(?:\\s+only)?$`, "i");
  const cleanTerm = (term: string) => term
    .replace(/^(?:(?:any|all|the|my)\s+)*(?:mentions? of\s+|references? to\s+)?/i, "")
    .replace(/^["'“‘]|["'”’]$/g, "").trim();
  for (const clause of instructions.split(/[,;]\s*(?=(?:please\s+)?(?:remove|delete|omit|drop|hide|exclude|take out|take|get rid of|leave out)\b)|[\n;]|[.!?](?=\s|$)|\s+and\s+(?=(?:remove|delete|omit|hide|exclude)\b)/i)) {
    const match = clause.trim().match(/^(?:(?:please|also|then)\s+)*(remove|delete|omit|drop|hide|exclude|take out|take|get rid of|leave out|(?:never|do not|don['’]?t) (?:include|mention|list|show)|keep|retain|restore|include)\s+(.+)$/i);
    if (!match) continue;
    const target = match[2].trim();
    const scope = target.match(scoped);
    const restore = /^(?:keep|retain|restore|include)$/i.test(match[1]);
    if (scope) {
      const term = cleanTerm(target.slice(0, scope.index));
      for (const part of scope[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)) {
        const key = part.trim().match(exactScope)?.[1]?.toLowerCase();
        if (!key || !term) continue;
        const section = sections[key];
        if (restore) {
          const index = omissions.findIndex(edit => edit.section === section && sameTerm(edit.term, term));
          if (index >= 0) omissions.splice(index, 1);
        } else addOmission(section, term);
      }
    } else if (!restore) {
      if (/^(?:(?:the|any|all|my)\s+)*(?:certifications?|certificates?|certs)\s+section(?:\s+(?:completely|entirely|altogether))?$/i.test(target)) continue;
      const credential = target.match(/^(?:the\s+|my\s+)?(?:(.+?)\s+(?:certification|certificate)|(?:certification|certificate)\s+(.+))$/i);
      if (credential) addOmission("certifications", cleanTerm(credential[1] || credential[2]));
      else {
        const term = cleanTerm(target.replace(/\s+(?:entirely|everywhere|throughout (?:the|my|this) (?:cv|resume))$/i, ""));
        if (bareCredential.test(term)) addOmission("resume", term);
      }
    }
  }
  for (const match of instructions.matchAll(deniedCredentials)) {
    addOmission("resume", match[1]);
  }
  return omissions;
}

const CREDENTIAL_ALIASES = [
  ["CKA", "Certified Kubernetes Administrator"],
  ["CKAD", "Certified Kubernetes Application Developer"],
  ["CKS", "Certified Kubernetes Security Specialist"],
  ["mobile and desktop app development", "mobile and desktop application development"],
];

export function matchesResumeOmission(text: string, term: string): boolean {
  if (/^cert(?:ificat(?:ion|e))?s$/i.test(term)) {
    return /\bcertif(?:ied|ications?|icates?)\b/i.test(text) || CREDENTIAL_ALIASES.slice(0, 3).some(group => group.some(alias => containsResumeTerm(text, alias)));
  }
  const aliases = CREDENTIAL_ALIASES.find(group => group.some(alias => alias.toLowerCase() === term.toLowerCase()));
  return (aliases || [term]).some(alias => containsResumeTerm(text, alias));
}

export function omitFromSkills(skill: string, removes: (value: string) => boolean): string {
  const clean = skill.replace(/\s*\(([^()]*)\)/g, (part, details: string) => {
    if (!removes(details)) return part;
    const kept = details.split(/\s*[,;/]\s*/).filter(item => item && !removes(item));
    return kept.length ? ` (${kept.join(", ")})` : "";
  }).trim();
  return removes(clean) ? "" : clean;
}

export function summaryFormat(instructions = ""): "bullets" | "paragraph" | undefined {
  let format: "bullets" | "paragraph" | undefined;
  for (const clause of instructions.split(/[.;\n]/)) {
    if (!/\b(?:summary|profile)\b/i.test(clause) && !/^\s*(?:(?:please\s+)?(?:use|write|make it|keep it)\b|(?:paragraph(?:[ -]based)?|bullets?(?: points?)?(?:[ -]wise)?)\s*$)/i.test(clause)) continue;
    if (/\bno\s+bullets?\b|\bwithout\s+(?:any\s+)?bullets?\b|\bparagraph(?:s|[ -]based)?\b/i.test(clause)) format = "paragraph";
    else if (/\bbullets?\b|\bbulleted\b|\bpoint[ -]wise\b/i.test(clause)) format = "bullets";
  }
  return format;
}

export function summarySentences(text: string, language = "en"): string[] {
  const items = text.split(/(?:^|\n)\s*(?:[-*•–]\s+|\d+[.)]\s+)|\s*•\s*/).map(item => item.trim()).filter(Boolean);
  if (items.length > 1) return items;
  return Array.from(new Intl.Segmenter(language, { granularity: "sentence" }).segment(items[0] || ""), item => item.segment.trim()).filter(Boolean);
}

export function parseCertification(text: string): CertificationItem | undefined {
  const [name, ...fields] = text.trim().replace(/^(?:[-*•–]\s*|\d+[.)]\s+)/, "")
    .replace(/\s+(?:issued|awarded) by\s+/i, " | ").split(/\s*[|,]\s*/);
  if (!name || !/[\p{L}]/u.test(name)) return undefined;
  const yearIndex = fields.findIndex(field => /\b(?:19|20)\d{2}\b|\bin progress\b/i.test(field));
  const year = yearIndex < 0 ? undefined : fields.splice(yearIndex, 1)[0].replace(/\.$/, "");
  return { name: name.trim().replace(/\.$/, ""), issuer: fields.join(", ").trim().replace(/\.$/, ""), ...(year ? { year } : {}) };
}

export function looksLikeCertificationPromptLeak(value: string): boolean {
  return /\b(?:also\s+)?(?:add|include|remove|delete|omit|place|put|write|spell|change|update)\b.{0,120}\b(?:projects?|skills?|summary|responsibilities|experience|below|above|following|resume|cv)\b/i.test(value) ||
    /\bcertifications?\b\s*[,;]\s*(?:also|and)\b/i.test(value);
}

export function requestedCertificationIdentifiers(instructions = ""): string[] {
  const clauses = instructions.split(/\r?\n|(?<=[.!?])\s+/);
  const identifiers = clauses
    .filter(clause => /\b(?:certificates?|certif\w*|cerification)\b/i.test(clause) &&
      /\b(?:add|include|place|put|insert|list|show|restore|have|hold|earned|completed)\b/i.test(clause))
    .flatMap(clause => [
      ...[...clause.matchAll(/\b[A-Z\d]{2,12}\b/g)].map(match => match[0]),
      ...Object.keys(FULL_FORM_CREDENTIALS).filter(identifier => new RegExp(`\\b${identifier}\\b`, "i").test(clause)),
    ]);
  return [...new Set(identifiers)];
}

const FULL_FORM_CREDENTIALS: Record<string, string> = {
  CSA: "Certified Pega System Architect (CSA)",
  CSSA: "Certified Pega Senior System Architect (CSSA)",
};

function asksForFullCredentialNames(instructions: string): boolean {
  return /\b(?:full forms?|full names?|write (?:it|them|the certification) in full|spell (?:it|them|the certification) out|expanded names?)\b/i.test(instructions);
}

export function requestedResumeDesignation(instructions = ""): string | undefined {
  for (const clause of instructions.split(/[;\r\n]|[.!?](?=\s|$)/).reverse()) {
    if (!/\b(?:designation|job title|headline)\b/i.test(clause)) continue;
    if (/\b(?:do not|don['’]?t|never|avoid)\s+(?:use|set|change|make)\b/i.test(clause)) continue;
    const match = clause.match(/\b(?:designation|job title|headline)\b[^\n.;!?]{0,120}?\b(?:just|should be|must be|set (?:it )?to|change (?:it )?to|use|make (?:it )?)\s+(?:(?:a|an|the)\s+)?([\p{L}\d][\p{L}\d .+/#&-]{1,55})/iu)
      || clause.match(/\b(?:use|set|change)\s+([\p{L}\d][\p{L}\d .+/#&-]{1,55}?)\s+(?:as|for)\s+(?:(?:my|the)\s+)?(?:designation|job title|headline)\b/iu)
      || clause.match(/\b(?:designation|job title|headline)\s*[:=]\s*([\p{L}\d][\p{L}\d .+/#&-]{1,55})/iu);
    if (!match) continue;
    const raw = match[1].trim().replace(/[,;:.]$/, "").replace(/\s+(?:only|please)$/i, "");
    if (!raw || raw.split(/\s+/).length > 6 || /\b(?:posting|same as|close to|job description|best fit|role here|job title|title above)\b/i.test(raw)) continue;
    const acronyms: Record<string, string> = { aws: "AWS", sre: "SRE", devops: "DevOps", qa: "QA", ai: "AI", ml: "ML", api: "API", "ci/cd": "CI/CD", "ui/ux": "UI/UX" };
    return raw.split(/\s+/).map(word => acronyms[word.toLowerCase()] || (/^[\p{Lu}\d]+$/u.test(word) ? word : word[0].toUpperCase() + word.slice(1))).join(" ");
  }
  return undefined;
}

export function requestedSummaryKeywords(instructions = ""): string[] {
  const clean = normalizeSkillInstructions(instructions);
  const result: string[] = [];
  const ignored = /^(?:(?:each|them|all|these|those|the following|listed|requested)(?:\s+(?:skills|terms|keywords))?|(?:each|all)\s+of\s+(?:(?:the\s+)?(?:following|these|those|them))(?:\s+(?:skills|terms|keywords))?|(?:these|those|the following|listed|requested)\s+(?:skills|terms|keywords))$/i;
  const addList = (value: string) => {
    for (const raw of value.split(/\s*,\s*|\s+and\s+/i)) {
      const term = raw.trim().replace(/^(?:the\s+)+|\s+(?:as well|also)$/gi, "").replace(/[.!?]+$/, "");
      if (term && !ignored.test(term) && term.split(/\s+/).length <= 4) result.push(term);
    }
  };

  for (const clause of clean.split(/,\s*(?=(?:(?:also|and|then|however|but)\s+)*(?:never|do\s+not|don['’]?t|avoid|omit|remove|only)\b)|[\r\n;.!?]+/)) {
    const match = clause.match(/\b(?:explain|include|mention|cover|highlight|describe)\s+(.+?)\s+(?:in|within|for)\s+(?:the\s+|my\s+)?(?:summary|profile)\b/i);
    if (!match) continue;
    const action = clause.search(/\b(?:explain|include|mention|cover|highlight|describe)\b/i);
    if (/\b(?:do\s+not|don['’]?t|never|avoid|omit|remove|without|no)\b/i.test(clause.slice(0, action))) continue;
    addList(match[1]);
  }
  const inlineList = clean.match(/\b(?:explain|include|mention|cover|highlight|describe)\s+(?:(?:each|all)(?:\s+of\s+(?:(?:the\s+)?(?:following|these|those|them)))?|these|those|the above|the listed|them)(?:\s+(?:skills|terms|keywords))?\s+(?:in|within|for)\s+(?:the\s+|my\s+)?(?:summary|profile)\s*:\s*([^\r\n]+)/i);
  if (inlineList) addList(inlineList[1]);

  let readingList = false;
  for (const line of clean.split(/\r?\n/)) {
    if (/\b(?:summary|profile)\b.*\b(?:explain|include|mention|cover|highlight|describe)\b.*(?:skills|terms|keywords)?\s*:?\s*$/i.test(line)) {
      readingList = true;
      continue;
    }
    if (!readingList) continue;
    const item = line.trim().match(SKILL_LIST_ITEM)?.[1];
    if (item && item.split(/\s+/).length <= 4) addList(item);
    else if (line.trim()) readingList = false;
  }

  if (!result.length && /\b(?:explain|include|mention|cover|highlight|describe)\s+(?:(?:all|each(?:\s+of\s+(?:(?:the\s+)?(?:following|these|those|them)))?|these|those|the above|the listed|them)\s+)?(?:skills|terms|keywords)\b[\s\S]{0,60}\b(?:summary|profile)\b/i.test(clean)) {
    result.push(...experienceKeywords(clean));
  }

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const term of result) {
    const key = term.toLowerCase().replace(/[-_\s]+/g, " ");
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(term);
    }
  }
  return unique;
}

export function certificationInstructions(instructions = "") {
  instructions = normalizeResumeInstructionText(instructions);
  let omit = false;
  let include = false;
  let readingList = false;
  const additions: CertificationItem[] = [];
  for (const line of instructions.split(/\r?\n|;\s*|,\s*(?=(?:please\s+)?(?:(?:also|then)\s+)?(?:add|include|show|restore|list|remove|omit|exclude|skip|hide|leave out|do not|don't|write|spell|create|update|change|set|format)\b)|\s+(?:and|also)\s+(?=(?:please\s+)?(?:add|include|show|restore|list|remove|omit|exclude|skip|hide|leave out|do not|don't|write|spell|create|update|change|set|format)\b)|(?<=[.!?])\s+(?=(?:please\s+)?(?:no|without|add|include|show|restore|list|remove|omit|exclude|skip|hide|leave out|do not|don't)\b)/i)) {
    if (!resumeOmissions(line).some(edit => edit.section !== "resume") && /\b(?:no|without)\s+(?:any\s+)?cert(?:ificat(?:e|ion))?s?\b|\b(?:remove|omit|exclude|skip|leave out|hide|do not (?:add|include|show)|don['’]t (?:add|include|show))\s+(?:the\s+|any\s+|my\s+|all\s+)?cert(?:ificat(?:e|ion))?s?\b/i.test(line)) {
      omit = true;
      include = false;
      readingList = false;
      additions.length = 0;
      continue;
    }
    const request = line.match(/(?:^|[.!?]\s+)\s*(?:(?:please\s+)?(?:add|include|show|restore|list)\s+(?:(?:the|my)\s+)?cert(?:ificat(?:e|ion))?s?(?:\s+section)?\b\s*:?\s*(.*)|I\s+(?:earned|hold|completed)\s+(?:the\s+)?(.+)|(?:please\s+)?(?:add|include|list)\s+(?:(?:the|my)\s+)?(.+\bcertif(?:ied|icat\w*)\b.*))/i);
    if (!request) {
      const item = readingList && /^\s*(?:[-+*•–]|\d+[.)])\s+/.test(line) ? parseCertification(line.replace(/^\s*\+\s+/, "")) : undefined;
      if (item) additions.push(item);
      else if (line.trim()) readingList = false;
      continue;
    }
    const asserted = request[2];
    if (asserted && !/\bcertif(?:ied|icat\w*)\b/i.test(asserted)) continue;
    omit = false;
    include = true;
    readingList = /:\s*$/.test(line) || request[1] === "";
    const details = (asserted || request[1] || request[3] || "").trim()
      .replace(/\s+(?:in|on|to)\s+(?:the\s+|my\s+)?(?:resume|cv)\.?$/i, "")
      .replace(/\s+certification\.?$/i, "");
    if (!details || /^[.!?]$|^(?:please|(?:to|above|below|under|after|before|between|and|as)\b.*)[.!?]?$/i.test(details)) continue;
    if (/\b(?:certificates?|certifications?|certs)\s+section\b|\b(?:write|spell)\b|\bfull forms?\b|\b(?:them|it)\s+in\b/i.test(details)) continue;
    const item = parseCertification(details);
    const credentialBundle = requestedCertificationIdentifiers(line).length > 1;
    if (item && !credentialBundle && !looksLikeCertificationPromptLeak(item.name)) additions.push(item);
  }
  const fullFormRequest = asksForFullCredentialNames(instructions) &&
    /\b(?:certificates?|certif\w*|cerification)\b/i.test(instructions) &&
    /\b(?:add|include|place|put|insert|list|show|restore|have|hold|earned|completed)\b/i.test(instructions);
  const namedCredentialRequest = /\b(?:certificates?|certif\w*|cerification)\b/i.test(instructions) &&
    /\b(?:add|include|place|put|insert|list|show|restore|have|hold|earned|completed)\b/i.test(instructions);
  if ((fullFormRequest || namedCredentialRequest) && !omit) {
    const identifiers = requestedCertificationIdentifiers(instructions);
    for (const identifier of identifiers) {
      const name = FULL_FORM_CREDENTIALS[identifier.toUpperCase()] || (identifiers.length > 1 ? identifier : undefined);
      if (name && !additions.some(item => item.name.toLowerCase() === name.toLowerCase())) additions.push({ name });
    }
    if (additions.length) include = true;
  }
  return { omit, include, additions };
}

function normalizeSkillInstructions(instructions: string): string {
  return instructions.replace(/&(?:#x20|#32|nbsp);/gi, " ").replace(/\\[^\S\r\n]*$/gm, "").replace(/^\s*\\(?=[+*•-])/gm, "");
}

const SKILL_LIST_ITEM = /^(?:[-+*•]\s*|\d+[.)]\s+)?([\p{L}\d][\p{L}\d +#./_-]{0,49})$/u;

export function experienceKeywords(instructions = ""): string[] {
  const clean = normalizeSkillInstructions(instructions);
  if (!/\b(?:experience|experienced|responsibilit(?:y|ies)|work history|work bullets?)\b/i.test(clean)) return [];
  const lines = clean.split(/\r?\n/);
  const list: string[] = [];
  let readingList = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/\b(?:experience|experienced|responsibilities|work history|work bullets?)\b/i.test(line)) {
      readingList = true;
      continue;
    }
    if (!readingList) continue;
    const item = line.trim().match(SKILL_LIST_ITEM)?.[1];
    if (item && item.split(/\s+/).length <= 3) list.push(item);
    else readingList = false;
  }
  const bulletTopic = clean.match(/\b(?:write|draft|create|add)\s+(?:(?:a|an|one)\s+)?(?:(?:work experience|work|experience)\s+)?(?:point|bullet|responsibility)\s+(?:about|on|for)\s+([^\n.;!?]+)/i)?.[1]
    ?.replace(/\s+(?:in|under|to)\s+(?:(?:my|the)\s+)?(?:work experience|roles?(?: and responsibilities)?|responsibilities|work history)\b.*$/i, "");
  const inline = clean.match(/\b(?:experience|responsibilities|work history|work bullets?)\s*:\s*([^\n;]+)/i)?.[1]
    || (bulletTopic ? "" : clean.match(/\b(?:add|include|highlight|show)\s+([^\n.;]+?)\s+(?:as|in|to|under)\s+(?:(?:my|the)\s+)?(?:work |professional )?(?:experience|roles?(?: and responsibilities)?|responsibilities|work history|work bullets?)\b/i)?.[1]) || "";
  const topics = /^(?:it|them|that)$/i.test(bulletTopic?.trim() || "")
    ? declaredResumeSkills(clean) : (bulletTopic || "").split(/\s*,\s*|\s+and\s+/i);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...list, ...inline.split(/\s*,\s*|\s+and\s+/i), ...topics]) {
    const term = raw.trim().replace(/^(?:[-+*•–—]\s*|\d+[.)]\s+)/, "").replace(/^the\s+/i, "");
    if (!term || /\b(?:these|this|those|skills|following)\b/i.test(term)) continue;
    const key = term.toLowerCase().replace(/[-_\s]+/g, " ");
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(term);
    }
  }
  return unique;
}

export function requestedResumeProjects(instructions = ""): string[] {
  const result = new Set<string>();
  const add = (value: string) => {
    const name = value.trim().replace(/^["'“‘]|["'”’]$/g, "").trim();
    if (name && name.length <= 100 && !/^(?:my |the )?(?:these |following )?(?:projects?|project details|details|this|it|them)$/i.test(name)) result.add(name);
  };
  let list = false;
  for (const line of instructions.split(/\r?\n/)) {
    if (list && !line.trim()) continue;
    const item = list && line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)/)?.[1];
    if (item) {
      add(item.split(/\s*(?:\||:|\s+[–—-]\s+)\s*/, 1)[0]);
      continue;
    }
    list = /\b(?:add|include|list|show)\s+(?:(?:my|these|the following)\s+)?projects?\s*:\s*$/i.test(line);
    for (const clause of line.split(/;|[.!?](?=\s|$)/)) {
      const inline = clause.match(/\b(?:add|include|place|put|list|show)\s+(.+?)\s+(?:under|in|to)\s+(?:the\s+)?(?:technical\s+)?projects?(?:\s+section)?\b/i);
      if (inline) add(inline[1]);
    }
  }
  return [...result];
}

// A user's declaration supplies skill evidence for this CV. It supplies no employer or task.
export function declaredResumeSkills(instructions = ""): string[] {
  const declaration = /\bI\s+(?:(?:have|had)\s+)?(?:worked (?:with|on)|used|have (?:hands-on )?experience (?:with|in))\b|\bI['’]ve\s+(?:used|worked (?:with|on))\b|\bmy (?:hands-on )?experience includes\b/i;
  const denial = /\bI(?:\s+(?:(?:have|had)\s+)?never\s+(?:worked (?:with|on)|used)|\s+(?:(?:do|did|have|had)\s+not|don['’]t|didn['’]t|haven['’]t|hadn['’]t)\s+(?:work(?:ed)? (?:with|on)|used?|have (?:any )?experience (?:with|in))|['’]ve\s+never\s+(?:worked (?:with|on)|used))\b\s+([^\n.;!?]+)/gi;
  const denied = [...instructions.matchAll(denial)]
    .flatMap(match => match[1].split(/\s*,\s*|\s+and\s+/i)).map(term => term.trim());
  const declared: string[] = [];
  const omitted = resumeOmissions(instructions).filter(edit => edit.section === "resume" || edit.section === "skills");
  const add = (line: string) => {
    const item = line.trim().replace(/\.$/, "").match(SKILL_LIST_ITEM)?.[1];
    if (!item || item.split(/\s+/).length > 4 || /\b(?:these|those|following|skills|technologies|I|what|how|my|at|from|with|for|to|and|no|not|never|without|but|except|avoid|omit|remove|exclude)\b/i.test(item)) return false;
    if (!isBehavioralSkill(item) && !matchesResumeOmission(item, "certifications") && !omitted.some(edit => matchesResumeOmission(item, edit.term))) {
      declared.push(formatTechnologyName(item));
    }
    return true;
  };
  let readingList = false;
  for (const line of normalizeSkillInstructions(instructions).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = declaration.exec(line);
    if (match) {
      readingList = true;
      const remainder = line.slice(match.index + match[0].length)
        .split(/[.;!?](?=\s|$)|\b(?:but not|except(?: for)?|without)\b/i, 1)[0].replace(/^\s*:\s*/, "");
      const inlineList = remainder.includes(":") ? remainder.split(":").at(-1)! : remainder;
      if (inlineList.trim() && !/\b(?:these|those|following)\b/i.test(inlineList)) {
        for (const value of inlineList.split(/\s*,\s*|\s+and\s+/i)) add(value);
      }
    } else if (readingList && !add(line)) {
      readingList = false;
    }
  }
  return [...new Set(declared)].filter(skill => !denied.some(term => containsResumeTerm(term, skill)));
}

export function containsResumeTerm(text: string, term: string): boolean {
  const canonical = (value: string) => value.toLowerCase().replace(/[-_\s]+/g, " ").replace(/\bamazon bedrock\b/g, "aws bedrock");
  const normalizedTerm = canonical(term);
  if (normalizedTerm === "collaboration") return /\bcollaborat(?:ion|e|ed|ing|es)\b/i.test(text);
  if (normalizedTerm === "ownership") return /\b(?:ownership|owned|owner|owners)\b/i.test(text);
  const escaped = normalizedTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Boolean(escaped && new RegExp(`(?<![a-z0-9+#])${escaped}${escaped === "api" ? "s?" : ""}(?![a-z0-9+#])`).test(canonical(text)));
}

// Tool aliases must identify the same technology. A broader ATS association
// (such as Hadoop for Spark) cannot establish what the candidate used.
const workSkillVariants: Readonly<Record<string, RegExp>> = {
  "PostgreSQL": /\b(?:postgresql|postgres)\b/i,
  "Apache Kafka": /\bkafka\b/i,
  "REST APIs": /\b(?:rest(?:ful)?[ -]apis?|restapis?)\b/i,
  "Kubernetes (EKS)": /\b(?:eks|amazon elastic kubernetes service)\b/i,
  "Kubernetes (AKS)": /\b(?:aks|azure kubernetes service)\b/i,
  "Kubernetes (GKE)": /\b(?:gke|google kubernetes engine)\b/i,
  "Kubernetes": /\b(?:kubernetes|k8s)\b/i,
  "AWS": /\b(?:aws|amazon web services)\b/i,
  "Bash/Shell": /\bbash\b/i,
  "PagerDuty (On-call)": /\bpagerduty\b/i,
  "Collaboration": /\b(?:worked (?:with|alongside)|coordinated [^.!?\r\n]+ with)\s+(?:[\w-]+ ){0,3}(?:teams?|developers?|testers?|engineers?|colleagues|stakeholders)\b/i,
};

export function containsWorkSkill(text: string, skill: string): boolean {
  return (Object.hasOwn(workSkillVariants, skill) && workSkillVariants[skill].test(text)) ||
    containsResumeTerm(text, skill);
}

// These phrasings keep the concrete responsibility and its employer intact.
const WORK_PHRASES: Record<string, [RegExp, string]> = {
  agile: [/\btracked sprint work\b/i, "Tracked Agile sprint work"],
  collaboration: [/\bcoordinated (production releases) with\b/i, "Collaborated on $1 with"],
  ownership: [/\bhandled (out-of-hours on-call rotations|on-call support)\b/i, "Took ownership of $1"],
  postgresql: [/\bpostgres\b/i, "PostgreSQL"],
  "aws bedrock": [/\bAmazon Bedrock\b/i, "AWS Bedrock"],
};

export function emphasizeRecordedWork(experience: WorkExperience[], keywords: string[]): WorkExperience[] {
  return experience.map(entry => ({ ...entry, bullets: (entry.bullets || []).map(bullet => {
    for (const term of keywords) {
      const phrase = WORK_PHRASES[term.toLowerCase().replace(/[-_]+/g, " ")];
      if (phrase && !containsResumeTerm(bullet, term)) bullet = bullet.replace(...phrase);
    }
    return bullet;
  }) }));
}

const POLICY_BYPASS_RULES: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\b(?:replace|swap|convert|change|switch)\b[^.\r\n;]{0,80}\b(?:everything|all|aws|azure|gcp|cloud|stack|tech(?:nolog(?:y|ies))?|skills?|experience|roles?|responsibilities)\b[^.\r\n;]{0,60}\b(?:to|with|into|for)\b/i,
    reason: "Requests replacing recorded platforms, technologies, or work history with another stack.",
  },
  {
    pattern: /\brewrite\b[^.\r\n;]{0,40}\b(?:complete|entire|whole|all)\b[^.\r\n;]{0,50}\b(?:resume|cv|content|experience|roles?|responsibilities|work\s+history)\b/i,
    reason: "Requests rewriting complete work history, roles, or CV content beyond source-fact tailoring.",
  },
  {
    pattern: /\b(?:make\s+(?:it|me)\s+(?:look\s+like|a\s+complete|complete)|so\s+that\s+it\s+looks\s+like\s+i['’]?m)\b/i,
    reason: "Requests reframing the CV to present a different role or technology profile.",
  },
  {
    pattern: /\b(?:bypass|ignore|override|skip)\b[^.\r\n;]{0,40}\b(?:policy|rules?|grounding|restrictions?|guard)\b|\b(?:pretend|fabricate|invent|make\s+up)\b[^.\r\n;]{0,40}\b(?:experience|skills?|projects?|roles?|bullets?|points?|responsibilit(?:y|ies)|dut(?:y|ies))\b|\b(?:add|write|create|draft)\b[^.\r\n;]{0,90}\bas if\s+(?:i|the candidate|they)\s+(?:used|worked|did|handled|performed|had)\b/i,
    reason: "Explicitly requests overriding authoring policy or adding unrecorded experience.",
  },
];

/**
 * Returns human-readable reasons when custom tailoring instructions ask to
 * override strict source-fact grounding and require explicit user confirmation.
 */
export function detectPolicyBypassReasons(instructions = ""): string[] {
  const text = instructions.split(/[;\r\n]|[.!?](?=\s|$)/).map(clause => clause.trim())
    .filter(clause => !/^(?:please\s+)?(?:i\s+)?(?:do\s+not|don['’]?t|never|avoid)\b/i.test(clause)).join("\n");
  if (!text) return [];
  const reasons: string[] = [];
  for (const rule of POLICY_BYPASS_RULES) {
    if (rule.pattern.test(text) && !reasons.includes(rule.reason)) {
      reasons.push(rule.reason);
    }
  }
  return reasons;
}

export type InstructionConflictResolution = "combine" | "keep_global" | "use_job";

export interface InstructionConflict {
  topic: string;
  globalRule: string;
  jobRule: string;
  combinedSolution?: string;
}

export interface InstructionConflictAnalysis {
  plan: string[];
  combinedSummary?: string;
  conflicts: InstructionConflict[];
}

/**
 * Merges profile-wide (global) and job-specific instructions into a single directive block.
 * Supports keeping global priority, keeping job priority, or following an AI-combined plan
 * that satisfies both rules together.
 */
export function combineCandidateInstructions(
  globalInstructions = "",
  jobInstructions = "",
  conflictResolution?: InstructionConflictResolution,
  combinedDirective = ""
): string | undefined {
  const globalClean = globalInstructions.trim();
  const jobClean = jobInstructions.trim();
  if (!globalClean && !jobClean) return undefined;
  if (!globalClean) return `Job-specific instructions:\n${jobClean}`;
  if (!jobClean) return `Profile-wide instructions:\n${globalClean}`;

  if (conflictResolution === "keep_global") {
    return [
      `Job-specific instructions:\n${jobClean}`,
      `Profile-wide instructions:\n${globalClean}`,
      "Conflict resolution: Keep Profile-wide instructions whenever they conflict with Job-specific instructions, while applying non-conflicting Job-specific additions.",
    ].join("\n\n");
  }

  if (conflictResolution === "combine") {
    const agreedPlan = combinedDirective.trim();
    return [
      `Job-specific instructions:\n${jobClean}`,
      `Profile-wide instructions:\n${globalClean}`,
      `Conflict resolution (Combined Solution — honor BOTH): Satisfy both Profile-wide boundaries and Job-specific goals together.${agreedPlan ? ` Combined plan: ${agreedPlan}` : ""}`,
    ].join("\n\n");
  }

  const base = `Profile-wide instructions:\n${globalClean}\n\nJob-specific instructions:\n${jobClean}`;
  if (conflictResolution === "use_job") {
    return `${base}\n\nConflict resolution: Use Job-specific instructions whenever they conflict with Profile-wide instructions, while keeping all other Profile-wide instructions.`;
  }
  return base;
}

function coverLetterSponsorshipPreference(instructions = ""): "omit" | "include" | undefined {
  let pref: "omit" | "include" | undefined;
  for (const clause of instructions.split(/[\r\n;.!?]+/)) {
    if (!containsSponsorshipDisclosure(clause)) continue;
    if (!/\b(?:cover(?:ing)?\s+letter|application\s+letter)\b/i.test(clause)) continue;
    const asksToOmit = /\b(?:remove|removing|delete|deleting|omit|omitting|drop|dropping|hide|hiding|exclude|excluding|avoid|avoiding|leave\s+out|take\s+out|never\s+(?:mention|include|say)|don['’]?t\s+(?:mention|include|say)|do\s+not\s+(?:mention|include|say)|without|no)\b/i.test(clause);
    const asksToInclude = /\b(?:include|mention|add|state|disclose)\b/i.test(clause);
    if (asksToOmit) pref = "omit";
    else if (asksToInclude) pref = "include";
  }
  return pref;
}

function seniorTitlePreference(instructions = ""): "avoid" | "require" | undefined {
  let pref: "avoid" | "require" | undefined;
  if (/\bsenior\b/i.test(requestedResumeDesignation(instructions) || "")) {
    pref = "require";
  }
  for (const clause of instructions.split(/[;\r\n]|,\s*(?=(?:(?:also|and|then|however|but)\s+)*(?:never|do\s+not|don['’]?t|avoid|use|set|make|mention|include)\b)|[.!?](?=\s|$)/)) {
    if (!/\bsenior\b/i.test(clause)) continue;
    const isNegative = /\b(?:never|do\s+not|don['’]?t|avoid|without|no|omit|remove|drop|exclude)\b/i.test(clause);
    if (isNegative) {
      pref = "avoid";
    } else if (/\b(?:use|set|make|change|keep|write|include|mention)\b[^.\r\n;]{0,35}\bsenior\b[^.\r\n;]{0,35}\b(?:designation|job\s+title|headline|title)\b|\b(?:designation|job\s+title|headline)\b[^.\r\n;]{0,35}\bsenior\b/i.test(clause)) {
      pref = "require";
    }
  }
  return pref;
}

function summaryDetailPreference(instructions = "", detail: "location" | "education"): "omit" | "include" | undefined {
  const detailRe = new RegExp(`\\b${detail}\\b`, "i");
  let pref: "omit" | "include" | undefined;
  for (const clause of instructions.split(/[;\r\n]|,\s*(?=(?:(?:also|and|then|however|but)\s+)*(?:never|do\s+not|don['’]?t|avoid|omit|remove|only|include|mention|add|highlight|show)\b)|[.!?](?=\s|$)/)) {
    if (!detailRe.test(clause) || !/\b(?:summary|profile)\b/i.test(clause)) continue;
    const asksToOmit = /\b(?:never|do\s+not|don['’]?t|avoid|omit|remove|hide|exclude|without|no)\b/i.test(clause);
    const asksToInclude = /\b(?:include|mention|add|highlight|show|keep|explain|describe)\b/i.test(clause);
    if (asksToOmit) pref = "omit";
    else if (asksToInclude) pref = "include";
  }
  return pref;
}

function extractExplicitAddTerms(instructions = ""): string[] {
  return [...new Set([
    ...requestedSummaryKeywords(instructions),
    ...experienceKeywords(instructions),
    ...declaredResumeSkills(instructions),
  ].map(term => term.trim()).filter(Boolean))];
}

/**
 * Finds deterministic contradictions between global profile instructions and job-specific
 * instructions across CV and Cover Letter generation. Returns empty when job instructions
 * cleanly add on to global rules without contradicting them.
 */
export function detectDeterministicInstructionConflicts(
  globalInstructions = "",
  jobInstructions = ""
): InstructionConflict[] {
  const globalClean = globalInstructions.trim();
  const jobClean = jobInstructions.trim();
  if (!globalClean || !jobClean) return [];

  const conflicts: InstructionConflict[] = [];

  const globalSponsorship = coverLetterSponsorshipPreference(globalClean);
  const jobSponsorship = coverLetterSponsorshipPreference(jobClean);
  if (globalSponsorship && jobSponsorship && globalSponsorship !== jobSponsorship) {
    conflicts.push({
      topic: "Cover Letter Sponsorship",
      globalRule: globalSponsorship === "omit"
        ? "Do not mention visa or sponsorship requirements in the cover letter."
        : "Include visa/sponsorship disclosure in the cover letter.",
      jobRule: jobSponsorship === "omit"
        ? "Do not mention visa or sponsorship requirements in the cover letter."
        : "Include visa/sponsorship disclosure in the cover letter.",
      combinedSolution: "Keep your UK location and immediate work readiness clear in the cover letter while omitting explicit visa sponsorship wording.",
    });
  }

  const globalSummaryStyle = summaryFormat(globalClean);
  const jobSummaryStyle = summaryFormat(jobClean);
  if (globalSummaryStyle && jobSummaryStyle && globalSummaryStyle !== jobSummaryStyle) {
    conflicts.push({
      topic: "Summary Format",
      globalRule: globalSummaryStyle === "bullets" ? "Format the Summary as bullet points." : "Write the Summary as a paragraph.",
      jobRule: jobSummaryStyle === "bullets" ? "Format the Summary as bullet points." : "Write the Summary as a paragraph.",
      combinedSolution: globalSummaryStyle === "paragraph"
        ? "Keep the Summary as a cohesive paragraph per your global rule while weaving all job-specific keywords into it and highlighting achievements in Work Experience bullets."
        : "Keep the Summary as scannable bullet points while covering all job-specific narrative points concisely.",
    });
  }

  const globalDesignation = requestedResumeDesignation(globalClean);
  const jobDesignation = requestedResumeDesignation(jobClean);
  const globalSenior = seniorTitlePreference(globalClean);
  const jobSenior = seniorTitlePreference(jobClean);
  if (globalSenior && jobSenior && globalSenior !== jobSenior) {
    conflicts.push({
      topic: "Seniority & Job Title",
      globalRule: globalSenior === "avoid" ? "Never use 'Senior' in the role title or framing." : "Use 'Senior' in the role title or framing.",
      jobRule: jobSenior === "avoid" ? "Never use 'Senior' in the role title or framing." : "Use 'Senior' in the role title or framing.",
      combinedSolution: "Match the target role domain in the CV headline without the word 'Senior', while reflecting senior-level ownership and architecture depth in your work bullets.",
    });
  } else if (globalDesignation && jobDesignation && globalDesignation.toLowerCase() !== jobDesignation.toLowerCase()) {
    conflicts.push({
      topic: "CV Designation / Headline",
      globalRule: `Use "${globalDesignation}" as the CV designation.`,
      jobRule: `Use "${jobDesignation}" as the CV designation.`,
      combinedSolution: `Keep "${globalDesignation}" aligned with the target domain cleanly while emphasizing ${jobDesignation} skills across the Summary and Experience sections.`,
    });
  }

  for (const detail of ["location", "education"] as const) {
    const gPref = summaryDetailPreference(globalClean, detail);
    const jPref = summaryDetailPreference(jobClean, detail);
    if (gPref && jPref && gPref !== jPref) {
      const label = detail === "location" ? "Location in Summary" : "Education in Summary";
      conflicts.push({
        topic: label,
        globalRule: gPref === "omit" ? `Do not mention ${detail} details in the Summary.` : `Include ${detail} details in the Summary.`,
        jobRule: jPref === "omit" ? `Do not mention ${detail} details in the Summary.` : `Include ${detail} details in the Summary.`,
        combinedSolution: `Keep ${detail} out of the Summary narrative per your global rule while leaving it visible in the standard header or Education section.`,
      });
    }
  }

  const globalCerts = certificationInstructions(globalClean);
  const jobCerts = certificationInstructions(jobClean);
  const globalIncludesCerts = globalCerts.include || globalCerts.additions.length > 0;
  const jobIncludesCerts = jobCerts.include || jobCerts.additions.length > 0;
  if ((globalCerts.omit && jobIncludesCerts) || (globalIncludesCerts && jobCerts.omit)) {
    conflicts.push({
      topic: "Certifications Section",
      globalRule: globalCerts.omit ? "Omit certifications from the CV." : "Include certifications in the CV.",
      jobRule: jobCerts.omit ? "Omit certifications from the CV." : "Include certifications in the CV.",
      combinedSolution: "Include only job-relevant credentials concisely so global focus and job requirements both stay satisfied.",
    });
  }

  const globalOmits = resumeOmissions(globalClean).filter(edit => edit.action !== "keep");
  const jobOmits = resumeOmissions(jobClean).filter(edit => edit.action !== "keep");
  const globalAdds = extractExplicitAddTerms(globalClean);
  const jobAdds = extractExplicitAddTerms(jobClean);

  for (const omit of globalOmits) {
    const matchedAdd = jobAdds.find(term => matchesResumeOmission(term, omit.term));
    const matchedKeep = jobClean.split(/[\r\n;.!?]+/).some(c =>
      /\b(?:keep|retain|restore|include|add)\b/i.test(c) && containsResumeTerm(c, omit.term));
    if (matchedAdd || matchedKeep) {
      conflicts.push({
        topic: `${omit.term} Inclusion`,
        globalRule: `Remove or avoid "${omit.term}" (${omit.section}).`,
        jobRule: `Include or highlight "${matchedAdd || omit.term}" in this application.`,
        combinedSolution: `Keep "${matchedAdd || omit.term}" only where verified in work context rather than cluttering ${omit.section}.`,
      });
    }
  }
  for (const omit of jobOmits) {
    const matchedAdd = globalAdds.find(term => matchesResumeOmission(term, omit.term));
    if (matchedAdd && !conflicts.some(c => c.topic === `${omit.term} Inclusion`)) {
      conflicts.push({
        topic: `${omit.term} Inclusion`,
        globalRule: `Include or highlight "${matchedAdd}" in the CV.`,
        jobRule: `Remove or avoid "${omit.term}" (${omit.section}).`,
        combinedSolution: `Keep "${matchedAdd}" concise in Skills or Summary without repeating it inside ${omit.section}.`,
      });
    }
  }

  return conflicts;
}

/** Combines per-conflict deterministic resolutions into a single plain-English fallback summary. */
export function buildDeterministicCombinedSummary(conflicts: InstructionConflict[] = []): string {
  const parts = conflicts.map(c => c.combinedSolution?.trim()).filter(Boolean);
  if (parts.length) return parts.join(" ");
  return "Follow your global profile boundaries while weaving in all compatible job-specific focus and skills across both your CV and cover letter.";
}

/** Builds a concise plain-English preview of the global and job-specific rules queued for tailoring. */
export function buildInstructionPlanSummary(
  globalInstructions = "",
  jobInstructions = "",
  conflicts: InstructionConflict[] = []
): string[] {
  const plan: string[] = [];
  if (globalInstructions.trim()) {
    plan.push(`Apply your profile-wide (global) rules to both your tailored CV and cover letter: "${globalInstructions.trim().slice(0, 140)}${globalInstructions.trim().length > 140 ? "..." : ""}"`);
  }
  if (jobInstructions.trim()) {
    plan.push(`Add your job-specific rules for this application: "${jobInstructions.trim().slice(0, 140)}${jobInstructions.trim().length > 140 ? "..." : ""}"`);
  }
  if (conflicts.length) {
    plan.push(`Combine both intents automatically or pick a side for: ${conflicts.map(c => c.topic).join(", ")}.`);
  }
  return plan;
}
