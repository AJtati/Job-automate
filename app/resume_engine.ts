import type { ApplicationAnalysis, JobInput } from "./application_engine";
import { buildGroundedSummary, applyUserInstructionsToSummary, applyUserInstructionsToCoverLetter, rankExperienceForJob } from "./application_engine";
import type { CandidateProfile, WorkExperience } from "./profiles_manager";
import { detectProfessionDomain, sanitizeAndCategorizeSkills } from "./taxonomy";
import { certificationInstructions, containsResumeTerm, looksLikeCertificationPromptLeak, matchesResumeOmission, omitFromSkills, omitSponsorshipDisclosureFromCoverLetter, resumeOmissions, summaryFormat, summarySentences } from "./resume_instructions";

const TOKENS = {
  header: "%%CANDIDATE_HEADER%%",
  headline: "%%TARGET_HEADLINE%%",
  summary: "%%PROFILE_SUMMARY%%",
  experience: "%%WORK_EXPERIENCE%%",
  projects: "%%PROJECTS%%",
  skills: "%%TECHNICAL_SKILLS%%",
  education: "%%EDUCATION%%",
  certifications: "%%CERTIFICATIONS%%",
};

export type SupportedLanguage = "en" | "de" | "es" | "fr" | "it" | "nl";

export interface LanguagePack {
  code: SupportedLanguage;
  name: string;
  babel: string;
  summaryTitle: string;
  experienceTitle: string;
  skillsTitle: string;
  projectsTitle: string;
  educationTitle: string;
  certificationsTitle: string;
  presentLabel: string;
  coreCompetenciesLabel: string;
  dearHiringManager: string;
  applyingSentence: (role: string, company: string) => string;
  matchingSentence: string;
  closingSentence: string;
  yoursSincerely: string;
  // Extended Heart, Curiosity & Fit Narrative Generators
  curiosityHook?: (role: string, company: string, domainOrHeadline?: string) => string;
  evidenceNarrative?: (role: string, company: string, recentTitle: string, recentCompany: string, skills: string[], achievement?: string) => string;
  philosophyFit?: (role: string, company: string, headline?: string) => string;
  forwardClosing?: (role: string, company: string) => string;
}

export const LANGUAGE_PACKS: Record<SupportedLanguage, LanguagePack> = {
  en: {
    code: "en",
    name: "English",
    babel: "english",
    summaryTitle: "Summary",
    experienceTitle: "Work Experience",
    skillsTitle: "Technical Skills",
    projectsTitle: "Projects",
    educationTitle: "Education",
    certificationsTitle: "Certifications",
    presentLabel: "Present",
    coreCompetenciesLabel: "Core Competencies",
    dearHiringManager: "Dear Hiring Team,",
    applyingSentence: (role, company) => `I am writing to apply for the ${role} position at ${company}.`,
    matchingSentence: "My professional background aligns directly with what you are looking for.",
    closingSentence: "I would welcome the opportunity to discuss how my background fits your team.",
    yoursSincerely: "Sincerely,",
    curiosityHook: (role, company, domainOrHeadline) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|engineer|developer|sysadmin/i.test(`${domainOrHeadline} ${role}`);
      if (isTech) {
        return `I am writing to apply for the ${role} position at ${company}. My background as a ${domainOrHeadline || "software engineer"} centers on building reliable infrastructure and supporting development teams, and your focus on stable, scalable systems matches what I do day-to-day. I know ${company}'s work and would welcome the chance to contribute to your engineering goals.`;
      }
      return `I am writing to apply for the ${role} position at ${company}. My background as a ${domainOrHeadline || "dedicated professional"} centers on delivering reliable outcomes and supporting team goals, and your focus on quality and dependable execution matches what I do day-to-day. I know ${company}'s work and would welcome the chance to contribute to your objectives.`;
    },
    evidenceNarrative: (role, company, recentTitle, recentCompany, skills, achievement) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|engineer|developer|sysadmin/i.test(`${recentTitle} ${role}`);
      if (isTech) {
        const skillsPhrase = skills.length ? `working extensively with ${skills.join(", ")}` : "managing cloud infrastructure and deployment pipelines";
        const winPhrase = achievement ? `For example, ${achievement.replace(/\.$/, "")}.` : "I focused on keeping systems stable, reducing operational toil, and ensuring deployments ran smoothly.";
        return `Most recently as ${recentTitle} at ${recentCompany}, my work focused on ${skillsPhrase}. ${winPhrase} I care about solid automation, clear observability, and making sure engineers can deploy software without friction.`;
      }
      const skillsPhrase = skills.length ? `working extensively with ${skills.join(", ")}` : "streamlining workflows and delivering dependable results";
      const winPhrase = achievement ? `For example, ${achievement.replace(/\.$/, "")}.` : "I focused on keeping operations dependable, reducing friction, and ensuring work ran smoothly.";
      return `Most recently as ${recentTitle} at ${recentCompany}, my work focused on ${skillsPhrase}. ${winPhrase} I care about clear communication, structured execution, and ensuring teams can operate without friction.`;
    },
    philosophyFit: (role, company, headline) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|engineer|developer|sysadmin/i.test(`${headline} ${role}`);
      if (isTech) {
        return `My approach to engineering is straightforward: understand the operational reality before adding new tools, keep architectures simple to run, and document decisions so the team can maintain them easily. I enjoy collaborating directly with developers, identifying where workflows slow down, and fixing those bottlenecks at the source.`;
      }
      return `My approach to work is straightforward: understand operational reality before introducing new tools or processes, keep workflows simple to execute, and document decisions so the team can maintain them easily. I enjoy collaborating directly with colleagues, identifying where processes slow down, and fixing those bottlenecks at the source.`;
    },
    forwardClosing: (role, company, headline) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|engineer|developer|sysadmin/i.test(`${headline || ""} ${role}`);
      if (isTech) {
        return `I would welcome the opportunity to discuss your current infrastructure roadmap and where you need the most support. Thank you for your time and consideration.`;
      }
      return `I would welcome the opportunity to discuss your team's upcoming priorities and where my background could offer the most support. Thank you for your time and consideration.`;
    }
  },
  de: {
    code: "de",
    name: "German",
    babel: "ngerman",
    summaryTitle: "Profil",
    experienceTitle: "Berufserfahrung",
    skillsTitle: "Kenntnisse und Fähigkeiten",
    projectsTitle: "Projekte",
    educationTitle: "Ausbildung",
    certificationsTitle: "Zertifizierungen",
    presentLabel: "Heute",
    coreCompetenciesLabel: "Kernkompetenzen",
    dearHiringManager: "Sehr geehrte Damen und Herren,",
    applyingSentence: (role, company) => `hiermit bewerbe ich mich um die Position als ${role} bei ${company}.`,
    matchingSentence: "Mein beruflicher Hintergrund und meine praktische Erfahrung entsprechen den Anforderungen dieser Position.",
    closingSentence: "Ich freue mich auf die Gelegenheit, mich in einem persönlichen Gespräch vorzustellen.",
    yoursSincerely: "Mit freundlichen Grüßen,",
    curiosityHook: (role, company, domainOrHeadline) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|ingenieur|entwickler/i.test(`${domainOrHeadline} ${role}`);
      if (isTech) {
        return `ich bewerbe mich um die Stelle als ${role} bei ${company}. Als ${domainOrHeadline || "Software- und Plattform-Ingenieur"} liegt mein Schwerpunkt auf verlässlichen Cloud-Infrastrukturen und automatisierter Bereitstellung. Die Anforderungen Ihres Teams passen genau zu den Aufgaben, die ich im Arbeitsalltag gerne löse.`;
      }
      return `ich bewerbe mich um die Stelle als ${role} bei ${company}. Als ${domainOrHeadline || "erfahrene Fachkraft"} liegt mein Schwerpunkt auf verlässlicher Umsetzung und der nachhaltigen Unterstützung meines Teams. Die Anforderungen Ihrer Ausschreibung passen genau zu den Aufgaben, die ich im Arbeitsalltag gerne und erfolgreich löse.`;
    },
    evidenceNarrative: (role, company, recentTitle, recentCompany, skills, achievement) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|ingenieur|entwickler/i.test(`${recentTitle} ${role}`);
      if (isTech) {
        const skillsPhrase = skills.length ? `Lösungen mit ${skills.join(", ")} umzusetzen` : "stabile Cloud-Systeme und automatisierte Pipelines zu betreiben";
        const winPhrase = achievement ? `Zum Beispiel: ${achievement.replace(/\.$/, "")}.` : "Mein Schwerpunkt lag darauf, Systeme zuverlässig zu halten und operative Hürden für das Team abzubauen.";
        return `Zuletzt war ich als ${recentTitle} bei ${recentCompany} tätig, wo ich mich vor allem darauf konzentriert habe, ${skillsPhrase}. ${winPhrase} Mir ist wichtig, Infrastruktur einfach und transparent zu halten, damit Entwickler zügig und sicher arbeiten können.`;
      }
      const skillsPhrase = skills.length ? `Lösungen mit ${skills.join(", ")} umzusetzen` : "Arbeitsabläufe zu optimieren und verlässliche Ergebnisse zu erzielen";
      const winPhrase = achievement ? `Zum Beispiel: ${achievement.replace(/\.$/, "")}.` : "Mein Schwerpunkt lag darauf, Abläufe zuverlässig zu gestalten und operative Hürden für das Team abzubauen.";
      return `Zuletzt war ich als ${recentTitle} bei ${recentCompany} tätig, wo ich mich vor allem darauf konzentriert habe, ${skillsPhrase}. ${winPhrase} Mir ist wichtig, Prozesse klar und transparent zu halten, damit alle Beteiligten zügig und sicher arbeiten können.`;
    },
    philosophyFit: (role, company, headline) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|ingenieur|entwickler/i.test(`${headline} ${role}`);
      if (isTech) {
        return `Gute Ingenieurarbeit bedeutet für mich klare Kommunikation, saubere Dokumentation und pragmatische Entscheidungen ohne unnötige Komplexität. Ich arbeite gerne direkt mit den Entwicklern zusammen, um Reibungspunkte in den Abläufen an der Wurzel zu beheben.`;
      }
      return `Gute professionelle Arbeit bedeutet für mich klare Kommunikation, saubere Dokumentation und pragmatische Entscheidungen ohne unnötige Komplexität. Ich arbeite gerne direkt mit Kollegen zusammen, um Reibungspunkte in den Abläufen an der Wurzel zu beheben.`;
    },
    forwardClosing: (role, company, headline) => {
      const isTech = /devops|cloud|platform|sre|infrastructure|kubernetes|software|ingenieur|entwickler/i.test(`${headline || ""} ${role}`);
      if (isTech) {
        return `Ich freue mich über die Gelegenheit, mich persönlich mit Ihnen über Ihre aktuellen technischen Vorhaben auszutauschen. Vielen Dank für Ihre Zeit und die Prüfung meiner Unterlagen.`;
      }
      return `Ich freue mich über die Gelegenheit, mich persönlich mit Ihnen über Ihre aktuellen Prioritäten und Vorhaben auszutauschen. Vielen Dank für Ihre Zeit und die Prüfung meiner Unterlagen.`;
    }
  },
  es: {
    code: "es",
    name: "Spanish",
    babel: "spanish",
    summaryTitle: "Perfil Profesional",
    experienceTitle: "Experiencia Laboral",
    skillsTitle: "Habilidades Técnicas",
    projectsTitle: "Proyectos",
    educationTitle: "Educación",
    certificationsTitle: "Certificaciones",
    presentLabel: "Presente",
    coreCompetenciesLabel: "Competencias Principales",
    dearHiringManager: "Estimado equipo de selección,",
    applyingSentence: (role, company) => `Les escribo para presentar mi candidatura al puesto de ${role} en ${company}.`,
    matchingSentence: "Mi formación y experiencia práctica responden directamente a los requisitos de esta posición.",
    closingSentence: "Quedo a su disposición para mantener una entrevista y ampliar cualquier detalle sobre mi perfil.",
    yoursSincerely: "Atentamente,",
    curiosityHook: (role, company, domainOrHeadline) =>
      `Les escribo para presentar mi candidatura al puesto de ${role} en ${company}. Como ${domainOrHeadline || "profesional especializado"}, mi trabajo se centra en ofrecer resultados fiables y apoyar los objetivos del equipo. Los retos descritos en su oferta coinciden con lo que hago a diario.`,
    evidenceNarrative: (role, company, recentTitle, recentCompany, skills, achievement) => {
      const skillsPhrase = skills.length ? `trabajar ampliamente con ${skills.join(", ")}` : "optimizar procesos y garantizar resultados fiables";
      const winPhrase = achievement ? `Por ejemplo: ${achievement.replace(/\.$/, "")}.` : "Me enfoqué en mantener la eficiencia operativa y eliminar fricciones en el día a día.";
      return `En mi puesto más reciente como ${recentTitle} en ${recentCompany}, mi trabajo se centró en ${skillsPhrase}. ${winPhrase} Priorizo una comunicación clara y una ejecución metódica para que los equipos puedan avanzar con confianza.`;
    },
    philosophyFit: (role, company, headline) =>
      `Mi enfoque de trabajo es directo: entender la realidad operativa antes de añadir nuevas herramientas o procesos, mantener los métodos sencillos y documentar las decisiones para que el equipo pueda mantenerlos fácilmente. Me gusta colaborar estrechamente con el equipo para resolver cuellos de botella.`,
    forwardClosing: (role, company) =>
      `Estaré encantado de conversar con su equipo sobre sus prioridades actuales y los puntos en los que mi experiencia puede aportar mayor valor. Agradezco sinceramente su tiempo y valoración.`
  },
  fr: {
    code: "fr",
    name: "French",
    babel: "french",
    summaryTitle: "Profil Professionnel",
    experienceTitle: "Expérience Professionnelle",
    skillsTitle: "Compétences Techniques",
    projectsTitle: "Projets",
    educationTitle: "Formation",
    certificationsTitle: "Certifications",
    presentLabel: "Présent",
    coreCompetenciesLabel: "Compétences Clés",
    dearHiringManager: "Madame, Monsieur,",
    applyingSentence: (role, company) => `Je vous adresse ma candidature pour le poste de ${role} au sein de ${company}.`,
    matchingSentence: "Mon expertise et mon parcours pratique répondent directement aux exigences du poste.",
    closingSentence: "Je reste à votre disposition pour un entretien afin d'échanger sur cette opportunité.",
    yoursSincerely: "Bien cordialement,",
    curiosityHook: (role, company, domainOrHeadline) =>
      `Je vous adresse ma candidature pour le poste de ${role} au sein de ${company}. En tant que ${domainOrHeadline || "professionnel expérimenté"}, mon activité quotidienne consiste à garantir des résultats rigoureux et à soutenir les objectifs de l'équipe. Les priorités présentées dans votre offre correspondent à mon cœur de métier.`,
    evidenceNarrative: (role, company, recentTitle, recentCompany, skills, achievement) => {
      const skillsPhrase = skills.length ? `travailler activement avec ${skills.join(", ")}` : "optimiser les processus et délivrer des résultats fiables";
      const winPhrase = achievement ? `Par exemple : ${achievement.replace(/\.$/, "")}.` : "Mon action a consisté à garantir la régularité des opérations et à simplifier le quotidien des équipes.";
      return `Récemment, en tant que ${recentTitle} chez ${recentCompany}, j'ai principalement axé mon travail sur ${skillsPhrase}. ${winPhrase} J'accorde une importance essentielle à une communication claire et à une organisation rigoureuse pour permettre un travail fluide et prévisible.`;
    },
    philosophyFit: (role, company, headline) =>
      `J'aborde mon métier avec une démarche pragmatique : bien comprendre les besoins du terrain avant d'ajouter de nouveaux outils ou méthodes, garder des processus simples et documenter les choix pour faciliter le travail d'équipe. J'apprécie collaborer directement avec mes collègues pour lever les blocages à la source.`,
    forwardClosing: (role, company) =>
      `Je serais ravi d'échanger avec votre équipe sur vos priorités actuelles et sur la façon dont mon profil peut vous accompagner. Je vous remercie pour l'attention portée à ma candidature.`
  },
  it: {
    code: "it",
    name: "Italian",
    babel: "italian",
    summaryTitle: "Profilo Professionale",
    experienceTitle: "Esperienza Lavorativa",
    skillsTitle: "Competenze Tecniche",
    projectsTitle: "Progetti",
    educationTitle: "Istruzione e Formazione",
    certificationsTitle: "Certificazioni",
    presentLabel: "Presente",
    coreCompetenciesLabel: "Competenze Principali",
    dearHiringManager: "Gentile team di selezione,",
    applyingSentence: (role, company) => `Desidero sottoporre la mia candidatura per la posizione di ${role} presso ${company}.`,
    matchingSentence: "La mia esperienza professionale risponde direttamente ai requisiti richiesti.",
    closingSentence: "Resto a disposizione per un colloquio conoscitivo per approfondire la mia candidatura.",
    yoursSincerely: "Cordiali saluti,",
    curiosityHook: (role, company, domainOrHeadline) =>
      `Desidero sottoporre la mia candidatura per la posizione di ${role} presso ${company}. Come ${domainOrHeadline || "professionista qualificato"}, il mio lavoro quotidiano consiste nel garantire risultati solidi e nell'aiutare il team a raggiungere i propri obiettivi. I compiti descritti nella vostra posizione riflettono fedelmente le sfide che affronto regolarmente.`,
    evidenceNarrative: (role, company, recentTitle, recentCompany, skills, achievement) => {
      const skillsPhrase = skills.length ? `lavorare assiduamente con ${skills.join(", ")}` : "ottimizzare i flussi di lavoro e garantire risultati affidabili";
      const winPhrase = achievement ? `Ad esempio: ${achievement.replace(/\.$/, "")}.` : "Il mio focus è sempre stato ridurre le frizioni operative e assicurare risultati costanti.";
      return `Nel mio ruolo più recente come ${recentTitle} presso ${recentCompany}, mi sono dedicato principalmente a ${skillsPhrase}. ${winPhrase} Ritengo fondamentale comunicare chiaramente ed eseguire con metodo per consentire al team di operare in sicurezza.`;
    },
    philosophyFit: (role, company, headline) =>
      `Il mio approccio al lavoro è concreto: comprendere a fondo le problematiche operative prima di introdurre nuovi strumenti o processi, mantenere le soluzioni facili da gestire e documentare le scelte condivise. Mi piace lavorare a stretto contatto con i colleghi per eliminare i colli di bottiglia nei flussi di lavoro.`,
    forwardClosing: (role, company) =>
      `Sarei lieto di approfondire le vostre priorità attuali e capire dove posso offrire il supporto più utile. Vi ringrazio per il tempo dedicato alla valutazione del mio profilo.`
  },
  nl: {
    code: "nl",
    name: "Dutch",
    babel: "dutch",
    summaryTitle: "Profiel",
    experienceTitle: "Werkervaring",
    skillsTitle: "Technische Vaardigheden",
    projectsTitle: "Projecten",
    educationTitle: "Opleiding",
    certificationsTitle: "Certificeringen",
    presentLabel: "Heden",
    coreCompetenciesLabel: "Kerncompetenties",
    dearHiringManager: "Beste selectiecommissie,",
    applyingSentence: (role, company) => `Hierbij solliciteer ik naar de functie van ${role} bij ${company}.`,
    matchingSentence: "Mijn vaardigheden en praktijkervaring sluiten nauw aan bij het profiel.",
    closingSentence: "Graag licht ik mijn motivatie en ervaring toe in een persoonlijk gesprek.",
    yoursSincerely: "Met vriendelijke groet,",
    curiosityHook: (role, company, domainOrHeadline) =>
      `Hierbij solliciteer ik naar de functie van ${role} bij ${company}. Als ${domainOrHeadline || "ervaren professional"} richt mijn dagelijkse werk zich op het leveren van betrouwbare resultaten en het ondersteunen van teamdoelen. De uitdagingen in uw vacature sluiten direct aan bij wat ik graag doe.`,
    evidenceNarrative: (role, company, recentTitle, recentCompany, skills, achievement) => {
      const skillsPhrase = skills.length ? `intensief werken met ${skills.join(", ")}` : "het stroomlijnen van werkprocessen en het leveren van betrouwbare resultaten";
      const winPhrase = achievement ? `Bijvoorbeeld: ${achievement.replace(/\.$/, "")}.` : "Mijn aandacht ging uit naar een stabiele werking en het verminderen van operationele frictie.";
      return `In mijn recente functie als ${recentTitle} bij ${recentCompany} lag mijn focus op ${skillsPhrase}. ${winPhrase} Ik hecht veel waarde aan duidelijke communicatie en gestructureerde uitvoering, zodat teams zonder belemmeringen kunnen presteren.`;
    },
    philosophyFit: (role, company, headline) =>
      `Mijn benadering van werk is nuchter: eerst het operationele probleem begrijpen voordat er nieuwe tools of processen worden gekozen, methoden beheersbaar houden en beslissingen helder vastleggen voor het team. Ik werk graag samen met collega's om bottlenecks in de dagelijkse praktijk direct op te lossen.`,
    forwardClosing: (role, company) =>
      `Ik ga graag met uw team in gesprek over uw huidige prioriteiten en waar mijn achtergrond de meeste ondersteuning kan bieden. Hartelijk dank voor uw tijd en aandacht.`
  }
};

export function detectLanguageDeterministically(text?: string, candidateCountry?: string): SupportedLanguage {
  if (!text) return "en";
  const t = text.toLowerCase();

  const isEnglishCountry = candidateCountry && /united kingdom|\buk\b|\bgb\b|england|scotland|wales|united states|\busa\b|\bus\b|canada|australia|india/i.test(candidateCountry);

  const enWords = (t.match(/\b(the|and|with|for|from|that|this|have|has|had|experience|skills|education|projects|summary|responsibilities|developer|engineer|management|development|cloud|infrastructure|software|architecture)\b/g) || []).length;

  // German detection: require strong structural German header OR distinctive German vocabulary words (WITHOUT English homographs: no "in", "die", "den", "war", "als", "ist", "das")
  const deHeaderMatch = /\b(berufserfahrung|ausbildung|kenntnisse\s+und\s+f[äa]higkeiten|lebenslauf|weiterbildung|zertifikate|f[äa]higkeiten|schulbildung|studium|deutschland|abschluss)\b/i.test(t);
  const deWords = (t.match(/\b(und|der|dem|des|einer|einem|einen|eines|für|mit|von|im|auf|aus|durch|nach|zur|zum|unter|über|bei|sowie|wodurch|wurde|wurden|wird|werden|nicht|auch|sich|sind|waren|entwicklung|optimierung|unterstützung|erstellung|umsetzung|durchführung|automatisierung|konzeption|anwendung|sicherstellung|erfahrung)\b/g) || []).length;
  const deUmlauts = (t.match(/[äöüß]/g) || []).length;

  const isGerman = deHeaderMatch || (deWords >= 4 && deWords > enWords) || (deWords >= 2 && deUmlauts >= 2 && deWords > enWords);
  if (isGerman && (!isEnglishCountry || deHeaderMatch)) {
    return "de";
  }

  // Spanish detection (no "en" homograph)
  const esHeaderMatch = /\b(experiencia\s+laboral|educaci[oó]n|habilidades\s+t[eé]cnicas|curr[ií]culum|formaci[oó]n\s+acad[eé]mica)\b/i.test(t);
  const esWords = (t.match(/\b(desarrollo|experiencia|educación|gestión|diseño|implementación|creación|optimización|habilidades|idiomas|proyectos)\b/g) || []).length;
  if ((esHeaderMatch || (esWords >= 3 && esWords > enWords)) && (!isEnglishCountry || esHeaderMatch)) {
    return "es";
  }

  // French detection
  const frHeaderMatch = /\b(exp[eé]rience\s+professionnelle|comp[eé]tences\s+techniques|dipl[oô]me|formation\s+acad[eé]mique)\b/i.test(t);
  const frWords = (t.match(/\b(expérience|développement|gestion|conception|mise|optimisation|compétences|diplôme|formation)\b/g) || []).length;
  if ((frHeaderMatch || (frWords >= 3 && frWords > enWords)) && (!isEnglishCountry || frHeaderMatch)) {
    return "fr";
  }

  // Italian detection
  const itHeaderMatch = /\b(esperienza\s+lavorativa|competenze\s+tecniche|istruzione|certificazioni)\b/i.test(t);
  const itWords = (t.match(/\b(esperienza|sviluppo|gestione|progettazione|competenze|istruzione|certificazioni)\b/g) || []).length;
  if ((itHeaderMatch || (itWords >= 3 && itWords > enWords)) && (!isEnglishCountry || itHeaderMatch)) {
    return "it";
  }

  // Dutch detection
  const nlHeaderMatch = /\b(werkervaring|opleiding|vaardigheden|kennis)\b/i.test(t);
  const nlWords = (t.match(/\b(werkervaring|opleiding|ontwikkeling|beheer|vaardigheden)\b/g) || []).length;
  if ((nlHeaderMatch || (nlWords >= 3 && nlWords > enWords)) && (!isEnglishCountry || nlHeaderMatch)) {
    return "nl";
  }

  return "en";
}

export const ATS_FONT_BLOCK = String.raw`\usepackage{iftex}
\ifPDFTeX
  \usepackage[T1]{fontenc}
\else
  \usepackage{fontspec}
  \setmainfont{lmroman10-regular.otf}[
    BoldFont=lmroman10-bold.otf,
    ItalicFont=lmroman10-italic.otf,
    BoldItalicFont=lmroman10-bold.otf,
    BoldItalicFeatures={FakeSlant=0.2},
    SmallCapsFont=lmromancaps10-regular.otf,
    Kerning=Off,
    Ligatures={TeX,NoCommon}
  ]
\fi
`;

export function createLocalizedBackbone(lang: SupportedLanguage = "en"): string {
  const pack = LANGUAGE_PACKS[lang] || LANGUAGE_PACKS.en;
  return String.raw`\documentclass[a4paper,10pt]{article}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\usepackage[${pack.babel}]{babel}
\usepackage{tabularx}
\usepackage{needspace}
${ATS_FONT_BLOCK}\ifx\pdfgentounicode\undefined\else
  \input{glyphtounicode}
  \pdfgentounicode=1
\fi
\pagestyle{empty}
\addtolength{\oddsidemargin}{-0.55in}
\addtolength{\evensidemargin}{-0.55in}
\addtolength{\textwidth}{1.1in}
\addtolength{\topmargin}{-.55in}
\addtolength{\textheight}{1.1in}
\setlength{\tabcolsep}{0in}
\raggedright
\raggedbottom
\titleformat{\section}{\vspace{-3pt}\scshape\raggedright\large}{}{0em}{}[\titlerule\vspace{-4pt}]
\newcommand{\resumeItem}[1]{\item\small{#1\vspace{-2pt}}}
\newcommand{\resumeSubheading}[4]{\needspace{5\baselineskip}\item\begin{tabular*}{0.98\textwidth}[t]{l@{\extracolsep{\fill}}r}\textbf{#1} & #2 \\\textit{\small#3} & \textit{\small #4} \\\end{tabular*}\vspace{-6pt}}
\newcommand{\resumeProjectHeading}[2]{\needspace{4\baselineskip}\item\begin{tabular*}{0.98\textwidth}{l@{\extracolsep{\fill}}r}\small#1 & #2 \\\end{tabular*}\vspace{-6pt}}
\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in,label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}[leftmargin=0.18in]}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-4pt}}
\begin{document}
%%CANDIDATE_HEADER%%
\section{${pack.summaryTitle}}
%%PROFILE_SUMMARY%%
\section{${pack.experienceTitle}}
\resumeSubHeadingListStart
%%WORK_EXPERIENCE%%
\resumeSubHeadingListEnd
%%PROJECTS%%
\section{${pack.skillsTitle}}
%%TECHNICAL_SKILLS%%
%%CERTIFICATIONS%%
\section{${pack.educationTitle}}
\resumeSubHeadingListStart
%%EDUCATION%%
\resumeSubHeadingListEnd
\end{document}
`;
}

export const DEFAULT_LATEX_BACKBONE = createLocalizedBackbone("en");

export function escapeLatex(value: string): string {
  return (value || "")
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/([&%$#_{}])/g, "\\$1")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}");
}

function safeUrl(value: string): string {
  return (value || "").replace(/[{}\\]/g, "");
}

export function header(profile: CandidateProfile, role: string): string {
  const prefs = profile.headerPreferences || {};
  const links: string[] = [];

  // Location & Mobility / Commute Note
  if (prefs.showLocation !== false) {
    let loc = prefs.customLocationText?.trim();
    if (!loc && profile.location) {
      loc = profile.location.trim();
      if (prefs.relocationNote?.trim()) {
        loc = `${loc} (${prefs.relocationNote.trim()})`;
      }
    }
    if (loc) {
      links.push(escapeLatex(loc));
    }
  }

  // Contact Phone
  if (prefs.showPhone !== false && profile.phone) {
    links.push(escapeLatex(profile.phone));
  }

  // Email
  if (prefs.showEmail !== false && profile.email) {
    links.push(`\\href{mailto:${safeUrl(profile.email)}}{${escapeLatex(profile.email)}}`);
  }

  // LinkedIn
  if (prefs.showLinkedin !== false && profile.linkedin) {
    links.push(`\\href{${safeUrl(profile.linkedin)}}{LinkedIn}`);
  }

  // GitHub
  if (prefs.showGithub !== false && profile.github) {
    links.push(`\\href{${safeUrl(profile.github)}}{GitHub}`);
  }

  // Portfolio
  if (prefs.showPortfolio !== false && profile.portfolio) {
    links.push(`\\href{${safeUrl(profile.portfolio)}}{Portfolio}`);
  }

  return `\\begin{center}\n\\textbf{\\Huge \\scshape ${escapeLatex(profile.name)}} \\\\ \\vspace{3pt}\n\\textbf{\\large ${escapeLatex(role)}} \\\\ \\vspace{3pt}\n\\small ${links.join(" | ")}\n\\end{center}`;
}

export function formatDateRange(startDate?: string, endDate?: string): string {
  return [startDate?.trim(), endDate?.trim()].filter(Boolean).join(" - ");
}

export function hasWorkExperienceEvidence(item: Partial<WorkExperience>): boolean {
  return Boolean(
    item.company?.trim() || item.role?.trim() || item.startDate?.trim() || item.endDate?.trim() ||
    (item.bullets || []).some(bullet => bullet && bullet.trim())
  );
}

function experience(profile: CandidateProfile, analysis: ApplicationAnalysis, lang: SupportedLanguage = "en", keepDraftOrder = false): string {
  const pack = LANGUAGE_PACKS[lang] || LANGUAGE_PACKS.en;
  const validExp = (profile.experience || []).filter(hasWorkExperienceEvidence);
  if (!validExp.length) return "";

  const ordered = keepDraftOrder ? validExp : rankExperienceForJob(validExp, analysis);
  return ordered.map(item => {
    const validBullets = (item.bullets || []).filter(b => b && b.trim().length > 0);
    const bullets = validBullets.map(bullet => `  \\resumeItem{${escapeLatex(bullet)}}`).join("\n");
    const bulletBlock = validBullets.length > 0 ? `\n\\resumeItemListStart\n${bullets}\n\\resumeItemListEnd` : "";
    const company = item.company?.trim() || "";
    const location = item.location?.trim() || "";
    const role = item.role?.trim() || "";
    const dates = formatDateRange(item.startDate, item.endDate).replace(/\bpresent\b/gi, pack.presentLabel);
    return `\\resumeSubheading{${escapeLatex(company)}}{${escapeLatex(location)}}{${escapeLatex(role)}}{${escapeLatex(dates)}}${bulletBlock}`;
  }).join("\n");
}

function projects(profile: CandidateProfile): string {
  if (!profile.projects?.length) return "";
  const rows = profile.projects.map(project => {
    const validBullets = (project.bullets || []).filter(b => b && b.trim().length > 0);
    const bullets = validBullets.map(bullet => `  \\resumeItem{${escapeLatex(bullet)}}`).join("\n");
    const bulletBlock = validBullets.length > 0 ? `\n\\resumeItemListStart\n${bullets}\n\\resumeItemListEnd` : "";
    return `\\resumeProjectHeading{\\textbf{${escapeLatex(project.name)}} | \\emph{${escapeLatex(project.tools)}}}{${escapeLatex(project.category || "")}}${bulletBlock}`;
  }).join("\n");
  return `\\section{Technical Projects}\n\\resumeSubHeadingListStart\n${rows}\n\\resumeSubHeadingListEnd`;
}

function formatCategoryLabel(key: string): string {
  const overrides: Record<string, string> = {
    cloud: "Cloud Platforms",
    containers: "Containers \\& GitOps",
    devops: "DevOps \\& Delivery",
    iac: "Infrastructure as Code",
    cicd: "CI/CD \\& Build Tools",
    monitoring: "Monitoring \\& SRE",
    observability: "Monitoring \\& SRE",
    security: "Security \\& Compliance",
    languages: "Languages \\& Frameworks",
    tools: "Tools \\& Automation",
    frontend: "Frontend \\& UI",
    backend: "Backend \\& Architecture",
    database: "Databases \\& Storage",
    databases: "Databases \\& Storage",
    professional: "Professional Skills",
    mobile: "Mobile Development",
    data: "Data Engineering \\& ML",
    testing: "Testing \\& QA",
    qa: "Quality Assurance \\& Automation",
  };
  const lower = key.toLowerCase();
  if (overrides[lower]) return overrides[lower];
  return key
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, c => c.toUpperCase())
    .replace(/&/g, "\\&");
}

function renderSkillRows(rows: Array<[string, string[]]>): string {
  if (!rows.length) return "";
  const skillLines = rows.map(([label, values]) => `\\textbf{${label}}{: ${values.map(escapeLatex).join(", ")}}`).join(" \\\\\n    ");
  return `\\begin{itemize}[leftmargin=0.15in, label={}]\n  \\small{\\item{\n    ${skillLines}\n  }}\n\\end{itemize}`;
}

function skills(profile: CandidateProfile, analysis: ApplicationAnalysis, lang: SupportedLanguage = "en", omit?: (text: string) => boolean): string {
  const pack = LANGUAGE_PACKS[lang] || LANGUAGE_PACKS.en;
  const matched = new Set((analysis.matchedKeywords || []).map(item => (item || "").toLowerCase()));
  // Run self-healing taxonomy sanitization to guarantee clean categorization
  const skillDomain = profile.domain || detectProfessionDomain(profile.headline, profile.summary, profile.skills as Record<string, string[]>);
  const s = sanitizeAndCategorizeSkills((profile.skills as Record<string, string[]>) || {}, skillDomain);
  if (omit) {
    for (const [category, entries] of Object.entries(s)) {
      if (omit(category)) delete s[category];
      else s[category] = [...new Set(entries.map(skill => omitFromSkills(skill, omit)).filter(Boolean))];
    }
  }

  const headlineLower = (profile.headline || "").toLowerCase();
  const isDevOpsOrCloud = /devops|cloud|platform|sre|infrastructure|kubernetes|sysadmin/i.test(headlineLower);
  const isTechInGeneral = isDevOpsOrCloud || /software|developer|engineer|fullstack|backend|frontend|data|qa|tester|security/i.test(headlineLower);

  const standardKeyOrder = [
    "cloud",
    "containers",
    "devops",
    "iac",
    "cicd",
    "monitoring",
    "observability",
    "security",
    "languages",
    "tools"
  ];
  const standardKeySet = new Set(standardKeyOrder);

  const categoriesToRender: Array<[string, string[]]> = [];
  const processedKeys = new Set<string>();

  // If standard keys exist with content, render them in logical order
  for (const key of standardKeyOrder) {
    const values = s[key];
    if (Array.isArray(values) && values.length > 0) {
      let label = formatCategoryLabel(key);
      if (!isTechInGeneral) {
        if (key === "tools") label = "Tools \\& Technologies";
        if (key === "languages") label = "Languages";
        if (key === "security") label = "Compliance \\& Standards";
      }
      categoriesToRender.push([label, values]);
      processedKeys.add(key.toLowerCase());
    }
  }

  // Render any domain-specific or custom categories (e.g. clinical, finance, legal, sales, management)
  for (const [key, values] of Object.entries(s)) {
    if (processedKeys.has(key.toLowerCase())) continue;
    if (Array.isArray(values) && values.length > 0) {
      categoriesToRender.push([formatCategoryLabel(key), values]);
      processedKeys.add(key.toLowerCase());
    }
  }

  const filtered = categoriesToRender.filter(([_, values]) => values && values.length > 0);
  if (!filtered.length) {
    const all = Object.values(s).flatMap(v => Array.isArray(v) ? v : []).filter(Boolean);
    if (all.length > 0) {
      return `\\begin{itemize}[leftmargin=0.15in, label={}]\n  \\small{\\item{\n    \\textbf{${pack.coreCompetenciesLabel}}{: ${all.map(escapeLatex).join(", ")}}\n  }}\n\\end{itemize}`;
    }
    return "";
  }

  const ordered = filtered.map(([label, values]) => [
    label,
    [...values].filter(Boolean).sort((a, b) => Number(matched.has((b || "").toLowerCase())) - Number(matched.has((a || "").toLowerCase())))
  ]) as Array<[string, string[]]>;
  return renderSkillRows(ordered);
}

export function cleanEducationItem(item: {
  degree?: string;
  institution?: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  details?: string;
}): {
  degree: string;
  institution: string;
  startDate: string;
  endDate: string;
  dates: string;
  details: string;
} {
  let degree = (item.degree || "").trim();
  let institution = (item.institution || "").trim();
  let startDate = (item.startDate || "").trim();
  let endDate = (item.endDate || "").trim();
  let details = (item.details || item.location || "").trim();

  // 1. Extract dates from institution or degree if missing or embedded
  const dateRangeRegex = /\b(?:19|20)\d{2}\s*(?:--|–|—|-|to)\s*(?:(?:19|20)\d{2}|present)\b/i;
  const singleYearRegex = /\b(19\d{2}|20\d{2})\b/g;

  if (!startDate || !endDate) {
    const combinedText = `${institution} ${degree}`;
    const rangeMatch = combinedText.match(dateRangeRegex);
    if (rangeMatch) {
      const years = rangeMatch[0].match(/\b(?:19|20)\d{2}|present\b/gi);
      if (years && years.length >= 2) {
        if (!startDate) startDate = years[0];
        if (!endDate) endDate = years[1];
      }
    } else {
      const allYears = Array.from(combinedText.matchAll(singleYearRegex)).map(m => m[1]);
      if (allYears.length >= 2) {
        if (!startDate) startDate = allYears[0];
        if (!endDate) endDate = allYears[1];
      } else if (allYears.length === 1 && !endDate) {
        endDate = allYears[0];
      }
    }
  }

  // Strip date ranges and standalone years from institution and degree
  institution = institution.replace(dateRangeRegex, "").replace(singleYearRegex, "").replace(/\s*-\s*$/, "").trim();
  degree = degree.replace(dateRangeRegex, "").replace(singleYearRegex, "").replace(/\s*-\s*$/, "").trim();

  // 2. Strip degree/institution prefixes (e.g. "Bachelor's Degree:", "Master's Degree:", "Degree:", "Institution:")
  const prefixRegex = /^(?:bachelor[’']?s?(?:\s+degree)?|master[’']?s?(?:\s+degree)?|doctor[’']?s?(?:\s+degree)?|ph\.?d(?:\s+degree)?|degree|institution|university)\s*:\s*/i;
  institution = institution.replace(prefixRegex, "").trim();
  degree = degree.replace(prefixRegex, "").trim();

  // 3. Separate Degree vs Institution if they are glued into one line
  // Example: "Bachelor of Technology (B.Tech) Jawaharlal Nehru Technological University Hyderabad (JNTUH)"
  const degreeInstitSeparators = [
    /^(.*?(?:bachelor|master|b\.?tech|m\.?tech|b\.?sc|m\.?sc|b\.?eng|m\.?eng|ph\.?d|diploma|associate|bba|mba|llb|llm|degree)[^)]*(?:\([^)]*\))?)\s+(.*(?:university|college|institute|polytechnic|academy|school|conservatory|ecole|hochschule|universit[aä]t|universidad).*)$/i,
    /^(.*?(?:university|college|institute|polytechnic|academy|school|conservatory|ecole|hochschule|universit[aä]t|universidad)[^,]*),\s*(.*?(?:bachelor|master|b\.?tech|m\.?tech|b\.?sc|m\.?sc|b\.?eng|m\.?eng|ph\.?d|diploma|associate|bba|mba|llb|llm|degree).*)$/i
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

  // If degree also had the university glued onto it, strip it
  if (institution && institution !== "University" && degree.toLowerCase().includes(institution.toLowerCase())) {
    degree = degree.replace(new RegExp(institution.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "").trim();
  }

  // If institution still contains the degree, strip it
  if (degree && degree !== "Degree" && institution.toLowerCase().includes(degree.toLowerCase())) {
    institution = institution.replace(new RegExp(degree.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "").trim();
  }

  // 4. Extract location/details (e.g. "Hyderabad, India" or "London, UK")
  const locMatch = institution.match(/(?:,\s*|\s+)([A-Z][a-zA-Z\s]+,\s*[A-Z][a-zA-Z\s]+)$/);
  if (locMatch && !details) {
    details = locMatch[1].trim();
    institution = institution.replace(locMatch[0], "").trim();
  }

  // Format parentheses spacing (e.g. ")Hyderabad" -> ") Hyderabad")
  institution = institution.replace(/\)([A-Za-z])/g, ") $1").trim();
  degree = degree.replace(/\)([A-Za-z])/g, ") $1").trim();

  // Strip trailing colons, commas, or dashes
  institution = institution.replace(/[:,\-\s]+$/, "").trim();
  degree = degree.replace(/[:,\-\s]+$/, "").trim();

  const dates = formatDateRange(startDate, endDate);

  return {
    degree: degree || "Bachelor's Degree",
    institution: institution || "University",
    startDate,
    endDate,
    dates,
    details
  };
}

function education(profile: CandidateProfile, keepDraftText = false): string {
  return (profile.education || []).map(rawItem => {
    if (keepDraftText) {
      const { institution, degree, location, details, startDate, endDate } = rawItem;
      return `\\resumeSubheading{${escapeLatex(institution)}}{${escapeLatex(details || location || "")}}{${escapeLatex(degree)}}{${escapeLatex(formatDateRange(startDate, endDate))}}`;
    }
    const item = cleanEducationItem(rawItem);
    const institution = item.institution || "University";
    const degree = item.degree || "Degree";
    const dates = item.dates || "";
    const location = item.details || "";
    return `\\resumeSubheading{${escapeLatex(institution)}}{${escapeLatex(location)}}{${escapeLatex(degree)}}{${escapeLatex(dates)}}`;
  }).join("\n");
}

function certifications(profile: CandidateProfile, lang: SupportedLanguage = "en"): string {
  const pack = LANGUAGE_PACKS[lang] || LANGUAGE_PACKS.en;
  if (!profile.certifications?.length) return "";
  const items = profile.certifications.filter(item => item.name?.trim()).map(item =>
    `\\resumeItem{${[item.name, item.issuer, item.year].filter(Boolean).map(escapeLatex).join(", ")}}`
  );
  return items.length ? `\\section{${pack.certificationsTitle}}\n\\resumeItemListStart\n${items.join("\n")}\n\\resumeItemListEnd` : "";
}

export function formatSummary(summaryText: string, format?: ReturnType<typeof summaryFormat>, lang: SupportedLanguage = "en"): string {
  if (!summaryText || !summaryText.trim()) return "";
  const trimmed = summaryText.trim();
  if (format === "bullets") {
    const bullets = summarySentences(trimmed, lang).map(item => `\\resumeItem{${escapeLatex(item)}}`);
    return `\\resumeItemListStart\n${bullets.join("\n")}\n\\resumeItemListEnd`;
  }
  if (format === "paragraph" && /(?:^|\n)\s*(?:[-*•–]\s+|\d+[.)]\s+)|•/.test(trimmed)) {
    const sentences = summarySentences(trimmed, lang).map(item => /[.!?]$/.test(item) ? item : `${item}.`);
    return `\\small{${escapeLatex(sentences.join(" "))}}`;
  }

  // Clean bullet marks (•, \u2022, *, -) and normalize into a cohesive executive summary paragraph.
  // This guarantees all candidate profiles (DevOps, Dynamics, Healthcare, etc.) render consistent,
  // clean paragraph typography matching Harvard/Jake's ATS single-page standards.
  const cleanParagraph = trimmed
    .replace(/(?:^|\n)\s*(?:[•\-*–]\s*|\d+[.)]\s+)|\s*•\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return `\\small{${escapeLatex(cleanParagraph)}}`;
}

export function createLatexBackbone(): string {
  return DEFAULT_LATEX_BACKBONE;
}

const LEGACY_SANS_FONT_BLOCK = String.raw`\usepackage{iftex}
\ifXeTeX
  \usepackage{fontspec}
  \IfFontExistsTF{Arial}{
    \defaultfontfeatures{Ligatures=TeX,Kerning=Off}
    \setmainfont{Arial}
  }{
    \IfFontExistsTF{Liberation Sans}{
      \defaultfontfeatures{Ligatures=TeX,Kerning=Off}
      \setmainfont{Liberation Sans}
    }{}
  }
\else\ifLuaTeX
  \usepackage{fontspec}
  \IfFontExistsTF{Arial}{
    \defaultfontfeatures{Ligatures=TeX,Kerning=Off}
    \setmainfont{Arial}
  }{
    \IfFontExistsTF{Liberation Sans}{
      \defaultfontfeatures{Ligatures=TeX,Kerning=Off}
      \setmainfont{Liberation Sans}
    }{}
  }
\else
  \usepackage[T1]{fontenc}
  \usepackage{helvet}
  \renewcommand{\familydefault}{\sfdefault}
\fi\fi
`;

function normalizeBackboneSummaryToken(backbone: string): string {
  return backbone.replace(/\\small\{%%PROFILE_SUMMARY%%\}/g, TOKENS.summary);
}

const LEGACY_SYNTHETIC_FONT_BLOCK = /\\usepackage\{iftex\}\s*\\ifPDFTeX\s*\\usepackage\[T1\]\{fontenc\}\s*\\else\s*\\usepackage\{fontspec\}\s*\\setmainfont\{(?:lmroman10-regular\.otf|Latin Modern Roman)\}\s*\[(?=[^\]]*\bAutoFakeBold\b)[^\]]*\]\s*\\fi\r?\n/;

export function upgradeLegacyAtsBackbone(backbone: string): string {
  const normalized = normalizeBackboneSummaryToken(backbone)
    .replace(LEGACY_SYNTHETIC_FONT_BLOCK, () => ATS_FONT_BLOCK);
  for (const lang of Object.keys(LANGUAGE_PACKS) as SupportedLanguage[]) {
    const current = createLocalizedBackbone(lang);
    const preFont = current.replace(ATS_FONT_BLOCK, "");
    const previous = preFont.replace(`%%PROJECTS%%\n\\section{${LANGUAGE_PACKS[lang].skillsTitle}}\n%%TECHNICAL_SKILLS%%\n%%CERTIFICATIONS%%`,
      `\\section{${LANGUAGE_PACKS[lang].skillsTitle}}\n%%TECHNICAL_SKILLS%%\n%%PROJECTS%%`).replace("\\end{document}", "%%CERTIFICATIONS%%\n\\end{document}");
    const fontPackageAnchor = "\\usepackage{needspace}\n";
    const templates = [
      current,
      preFont,
      previous,
      previous.replace(fontPackageAnchor, fontPackageAnchor + ATS_FONT_BLOCK),
      ...[current, preFont, previous].map(template => template.replace(fontPackageAnchor, fontPackageAnchor + LEGACY_SANS_FONT_BLOCK)),
    ];
    if (templates.some(template => normalized === normalizeBackboneSummaryToken(template))) {
      return current;
    }
  }
  return backbone;
}

export function cleanJobTitle(raw: string): string {
  if (!raw) return "";

  let title = raw
    // Strip headcounts and vacancy numbers: e.g. "2x ", "3X ", "Multiple ", "Two "
    .replace(/^\s*\d+\s*[xX]\s+/g, "")
    .replace(/\b\d+\s*[xX]\b/g, "")
    .replace(/^\s*(?:two|three|four|five|multiple|several)\s+(?:x\s+)?/gi, "")
    .replace(/\b\d+\s+(?:positions?|vacanc(?:y|ies)|openings?|roles?|headcount)\b/gi, "")
    // Strip parenthesized reference numbers, locations, tech tags, or notes: (Ref: 1234), (Remote), (EKS, ArgoCD), etc.
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s*\[[^\]]*\]/g, "")
    // Strip standalone reference IDs: Ref: 7501, #7501, Req 1234, ID: 12345
    .replace(/\b(?:Ref(?:erence)?|ID|Req(?:uisition)?|Job\s*ID)[:\s#]*[A-Z0-9_-]+/gi, "")
    // Strip salary and compensation figures: £85k, $120,000, 75k - 85k, etc.
    .replace(/[£$€]\s*\d+[\d,]*(?:\s*k|\s*K)?(?:\s*-\s*[£$€]?\s*\d+[\d,]*(?:\s*k|\s*K)?)?/g, "")
    .replace(/\b\d+k\b/gi, "")
    .replace(/\b(?:up to|circ?a)\s+[£$€]?\s*\d+/gi, "")
    .replace(/\b(?:per annum|per year|p\.a\.|per day|p\.d\.|per hour|p\.h\.|plus bonus|plus package)\b/gi, "")
    // Strip recruitment marketing / clickbait / urgency riders:
    .replace(/\b(?:no experience (?:needed|required)|training (?:provided|given)|immediate start|urgent(?:ly)?(?: required)?|apply now|hot job|career change|we are hiring|hiring now|wanted|seeking|needed)\b/gi, "")
    .replace(/\b(?:outside IR35|inside IR35|perm(?:anent)?|contract(?:or)?|temp(?:orary)?)\b/gi, "");

  // Split on delimiters (pipe, em-dash, en-dash, double colon, slash-slash, or hyphen with spaces)
  const segments = title.split(/\s*[\u2013\u2014|::]\s*|\s+-\s+|\s*\/\/\s*/);
  // Pick the first segment that contains a recognizable job role noun
  let chosen = segments[0]?.trim() || "";
  for (const seg of segments) {
    const s = seg.trim();
    if (/engineer|developer|architect|consultant|specialist|analyst|manager|lead|administrator|sre|qa|tester|sdet|scientist|designer|officer|associate|nurse|practitioner|auditor|accountant|programmer/i.test(s)) {
      chosen = s;
      break;
    }
  }

  // Strip headcount from chosen segment again in case it was inside a delimiter segment
  chosen = chosen
    .replace(/^\s*\d+\s*[xX]\s+/g, "")
    .replace(/\b\d+\s*[xX]\b/g, "")
    .replace(/^\s*(?:two|three|four|five|multiple|several)\s+(?:x\s+)?/gi, "");

  // Convert plural role nouns to singular (Engineers -> Engineer, Developers -> Developer, etc.)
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
    .replace(/\barchitects\b/g, "architect")
    .replace(/\bconsultants\b/g, "consultant")
    .replace(/\bspecialists\b/g, "specialist")
    .replace(/\banalysts\b/g, "analyst")
    .replace(/\badministrators\b/g, "administrator")
    .replace(/\bmanagers\b/g, "manager")
    .replace(/\bscientists\b/g, "scientist")
    .replace(/\bdesigners\b/g, "designer")
    .replace(/\btesters\b/g, "tester")
    .replace(/\bprogrammers\b/g, "programmer")
    .replace(/\btechnicians\b/g, "technician");

  // Clean remaining trailing dashes, punctuation, whitespace
  chosen = chosen
    .replace(/^[\s\-–—|/:]+|[\s\-–—|/:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return chosen;
}

export function hasSubstantialExperience(profile: Pick<CandidateProfile, "experience">): boolean {
  return (profile.experience || []).length >= 2 || (profile.experience || []).some(e => {
    const start = parseInt((e.startDate || "").match(/\b(19\d\d|20\d\d)\b/)?.[1] || "0", 10);
    return start > 0 && (new Date().getFullYear() - start >= 2);
  });
}

export function calibrateDesignationForCandidate(profile: CandidateProfile, rawTitle: string): string {
  let title = cleanJobTitle(rawTitle);
  if (!title) return "";

  const recordedTitles = [profile.headline, ...(profile.experience || []).map(e => e.role)]
    .filter(Boolean).join(" ");

  if (hasSubstantialExperience(profile)) {
    title = title.replace(/\b(?:trainee|junior|graduate|entry[- ]level|apprentice|intern)\b/gi, " ");
    // Some occupations end in Associate. Drop it only as an entry-level prefix.
    title = title.replace(/^\s*associate\s+(?=(?:software|cloud|platform|devops|engineer|developer|analyst|consultant)\b)/i, "");
  }

  // Head and Director can be the occupation itself. Use the candidate's
  // fallback title when removing the rank would leave only the department.
  for (const titleNoun of ["head", "director", "chief"]) {
    const word = new RegExp(`\\b${titleNoun}\\b`, "i");
    if (word.test(title) && !word.test(recordedTitles)) return "";
  }

  for (const modifier of ["senior", "lead", "staff", "principal"]) {
    const word = new RegExp(`\\b${modifier}\\b`, "i");
    if (!word.test(recordedTitles)) {
      if (modifier === "lead" && /\blead\s*$/i.test(title)) return "";
      // Staff Nurse is a standard role, regardless of seniority.
      const rank = modifier === "staff" ? /\bstaff\b(?!\s+nurse\b)/gi : new RegExp(word.source, "gi");
      title = title.replace(rank, " ");
    }
  }

  return title.replace(/\s+/g, " ").replace(/^[\s\-–—|/:]+|[\s\-–—|/:]+$/g, "");
}

export function getDisplayRole(profile: CandidateProfile, job?: JobInput, analysis?: ApplicationAnalysis): string {
  const fallback = profile.headline || profile.experience?.find(item => item.role?.trim())?.role || profile.targetRoles?.[0] || "Professional";
  if (!job?.role) return fallback;
  const cleanedRole = cleanJobTitle(job.role);
  if (!cleanedRole) return fallback;

  const calibratedRole = calibrateDesignationForCandidate(profile, cleanedRole);

  if (!calibratedRole || calibratedRole.length < 3) {
    return fallback;
  }

  // Preserve standard acronym capitalizations across all tracks (DevOps, SRE, CI/CD, QA, SDET, CRM, D365, AWS, GCP, ETL, BI)
  const normalizedWords = calibratedRole.split(" ").map(w => {
    const lower = w.toLowerCase().replace(/[^a-z0-9/]/g, "");
    if (lower === "devops") return "DevOps";
    if (lower === "sre") return "Site Reliability Engineer";
    if (lower === "ci/cd" || lower === "cicd") return "CI/CD";
    if (lower === "qa") return "QA";
    if (lower === "sdet") return "SDET";
    if (lower === "crm") return "CRM";
    if (lower === "d365") return "Dynamics 365";
    if (lower === "aws") return "AWS";
    if (lower === "gcp") return "GCP";
    if (lower === "bi") return "BI";
    if (lower === "etl") return "ETL";
    if (lower === "ai") return "AI";
    if (lower === "ml") return "ML";
    if (lower === "ui/ux") return "UI/UX";
    return w.charAt(0).toUpperCase() + w.slice(1);
  });

  return normalizedWords.join(" ");
}

function removeEmptyBackboneSection(backbone: string, token: string): string {
  const tokenIndex = backbone.indexOf(token);
  if (tokenIndex < 0) return backbone;

  const sectionPattern = /\\section\*?(?:\s*\[[^\]]*\])?\s*\{[^{}]*\}/g;
  const heading = [...backbone.slice(0, tokenIndex).matchAll(sectionPattern)].at(-1);
  if (!heading) return backbone;

  const sectionStart = heading.index;
  sectionPattern.lastIndex = tokenIndex + token.length;
  const nextHeading = sectionPattern.exec(backbone)?.index ?? backbone.length;
  const sectionEnd = Math.min(nextHeading, ...[TOKENS.projects, "\\end{document}"].map(marker => {
    const index = backbone.indexOf(marker, tokenIndex + token.length);
    return index < 0 ? backbone.length : index;
  }));
  const section = backbone.slice(sectionStart, sectionEnd);
  const remaining = section
    .replace(heading[0], "")
    .replace(token, "")
    .replace(/\\resumeSubHeadingList(?:Start|End)/g, "")
    .replace(/\\begin\{itemize\}(?:\[[^\]]*\])?|\\end\{itemize\}/g, "")
    .trim();
  if (remaining) return backbone;

  return `${backbone.slice(0, sectionStart)}${backbone.slice(sectionEnd)}`;
}

export function renderTailoredResume(
  profile: CandidateProfile,
  job: JobInput,
  analysis: ApplicationAnalysis,
  summary?: string,
  lang?: SupportedLanguage,
  customDisplayRole?: string,
  userInstructions?: string,
  draft?: { summary: string | string[] }
): string {
  const resolvedLang: SupportedLanguage = lang || (profile.preferredLanguage as SupportedLanguage) || detectLanguageDeterministically(profile.sourceResume?.text, profile.country) || "en";
  const pack = LANGUAGE_PACKS[resolvedLang] || LANGUAGE_PACKS.en;
  const certOptions = certificationInstructions(userInstructions);
  const omissions = resumeOmissions(userInstructions);
  const omits = (section: string, text: string) => omissions.some(edit =>
    (edit.section === section || edit.section === "resume") && matchesResumeOmission(text, edit.term));
  const certificateList = certOptions.omit ? [] : [...(profile.certifications || [])]
    .filter(item => !looksLikeCertificationPromptLeak(item.name));
  for (const item of certOptions.additions) {
    if (looksLikeCertificationPromptLeak(item.name)) continue;
    const acronym = item.name.match(/\((CSA|CSSA)\)/i)?.[1];
    const equivalentIndex = acronym ? certificateList.findIndex(existing => containsResumeTerm(existing.name, acronym)) : -1;
    if (equivalentIndex >= 0) {
      certificateList[equivalentIndex] = { ...certificateList[equivalentIndex], name: item.name };
      continue;
    }
    const matches = certificateList.some(existing => existing.name.toLowerCase() === item.name.toLowerCase() ||
      (/^[A-Z\d-]{2,12}$/.test(item.name) && containsResumeTerm(existing.name, item.name)));
    if (!matches) certificateList.push(item);
  }
  const credentialNames = (profile.certifications || []).flatMap(item => [item.name, ...[...item.name.matchAll(/\(([A-Z][A-Z\d-]+)\)/g)].map(match => match[1])]);
  credentialNames.push("CKA", "CKAD", "CKS");
  const describesCredential = (value: string) => /\bcertif(?:ied|ication|icate)s?\b/i.test(value) || credentialNames.some(name => containsResumeTerm(value, name));
  const omitSkill = (text: string) => (certOptions.omit && describesCredential(text)) || omits("skills", text);

  let backbone = !draft && profile.latexBackbone?.includes(TOKENS.experience)
    ? upgradeLegacyAtsBackbone(profile.latexBackbone)
    : createLocalizedBackbone(resolvedLang);

  if (backbone.includes("\\small{" + TOKENS.summary + "}")) {
    backbone = backbone.split("\\small{" + TOKENS.summary + "}").join(TOKENS.summary);
  }
  if (backbone.includes(TOKENS.skills)) {
    backbone = backbone.replace(/\\section\{(?:Certifications|Zertifizierungen|Certificaciones|Certificazioni|Certificeringen)\}\s*%%CERTIFICATIONS%%/gi, TOKENS.certifications)
      .replaceAll(TOKENS.certifications, "").replace(TOKENS.skills, `${TOKENS.skills}\n${TOKENS.certifications}`);
  }

  // Localize standard section headers in backbone when target language is not English
  if (resolvedLang !== "en") {
    backbone = backbone
      .replace(/\\usepackage\[[a-z]+\]\{babel\}/g, `\\usepackage[${pack.babel}]{babel}`)
      .replace(/\\section\{Summary\}/g, `\\section{${pack.summaryTitle}}`)
      .replace(/\\section\{Work Experience\}/g, `\\section{${pack.experienceTitle}}`)
      .replace(/\\section\{Technical Skills\}/g, `\\section{${pack.skillsTitle}}`)
      .replace(/\\section\{Education\}/g, `\\section{${pack.educationTitle}}`)
      .replace(/\\section\{Certifications\}/g, `\\section{${pack.certificationsTitle}}`);
  }

  const resolvedSummary = draft ? "" : summary || buildGroundedSummary(profile, job, analysis, resolvedLang, userInstructions);
  const instructedSummary = applyUserInstructionsToSummary(resolvedSummary, userInstructions);
  const style = summaryFormat(userInstructions);
  const omitSummary = (text: string) => (certOptions.omit && describesCredential(text)) || omits("summary", text);
  const visibleSummary = omitSummary(instructedSummary)
    ? summarySentences(instructedSummary, resolvedLang).filter(sentence => !omitSummary(sentence)).map(sentence => `• ${sentence}`).join("\n")
    : instructedSummary;
  const formattedSummary = formatSummary(visibleSummary, style, resolvedLang);
  const summaryContent = draft
    ? Array.isArray(draft.summary)
      ? draft.summary.length
        ? `\\resumeItemListStart\n${draft.summary.map(item => `\\resumeItem{${escapeLatex(item)}}`).join("\n")}\n\\resumeItemListEnd`
        : ""
      : draft.summary ? `{\\small{${escapeLatex(draft.summary)}}}` : ""
    : formattedSummary && style !== "bullets" ? `{${formattedSummary}}` : formattedSummary;
  if (!summaryContent) backbone = removeEmptyBackboneSection(backbone, TOKENS.summary);
  const visibleProfile = omissions.some(edit => edit.section === "experience" || edit.section === "resume") ? {
    ...profile,
    experience: (profile.experience || []).map(entry => ({ ...entry, bullets: (entry.bullets || []).filter(bullet => !omits("experience", bullet)) })),
    projects: (profile.projects || []).filter(project => !omits("projects", `${project.name} ${project.tools}`))
      .map(project => ({ ...project, bullets: (project.bullets || []).filter(bullet => !omits("projects", bullet)) })),
  } : profile;
  const experienceContent = experience(visibleProfile, analysis, resolvedLang, Boolean(draft));
  if (!experienceContent.trim()) {
    backbone = removeEmptyBackboneSection(backbone, TOKENS.experience);
  }
  const educationContent = education(profile, Boolean(draft));
  if (!educationContent) backbone = removeEmptyBackboneSection(backbone, TOKENS.education);
  const displayRole = customDisplayRole || getDisplayRole(profile, job, analysis);
  const skillsContent = draft
    ? renderSkillRows(Object.entries(profile.skills).flatMap(([label, values]) => {
        const visibleValues = (values || []).map(skill => omitFromSkills(skill, omitSkill)).filter(Boolean);
        return visibleValues.length ? [[escapeLatex(label), visibleValues] as [string, string[]]] : [];
      }))
    : skills(profile, analysis, resolvedLang, omitSkill);
  if (draft && !skillsContent) {
    backbone = backbone.replace(`\\section{${pack.skillsTitle}}\n${TOKENS.skills}\n`, "");
  }

  // If backbone already has a hardcoded role in \textbf{\large ...}, update it
  if (customDisplayRole && backbone.includes("\\textbf{\\large")) {
    backbone = backbone.replace(/\\textbf\{\\large\s+[^}]+\}/, `\\textbf{\\large ${escapeLatex(displayRole)}}`);
  }

  const replacements: Record<string, string> = {
    [TOKENS.header]: header(profile, displayRole),
    [TOKENS.headline]: escapeLatex(displayRole),
    [TOKENS.summary]: summaryContent,
    [TOKENS.experience]: experienceContent,
    [TOKENS.projects]: projects(visibleProfile),
    [TOKENS.skills]: skillsContent,
    [TOKENS.education]: educationContent,
    [TOKENS.certifications]: certifications({ ...profile, certifications: certificateList.filter(item => !omits("certifications", item.name)) }, resolvedLang),
  };
  return Object.entries(replacements).reduce((result, [token, value]) => result.split(token).join(value), backbone);
}

export function renderGroundedCoverLetter(
  profile: CandidateProfile,
  job: JobInput,
  analysis: ApplicationAnalysis,
  lang?: SupportedLanguage,
  userInstructions?: string
): string {
  const resolvedLang: SupportedLanguage = lang || (profile.preferredLanguage as SupportedLanguage) || detectLanguageDeterministically(profile.sourceResume?.text, profile.country) || "en";
  const pack = LANGUAGE_PACKS[resolvedLang] || LANGUAGE_PACKS.en;

  const roleClean = cleanJobTitle(job.role) || profile.headline || "Specialist";
  const companyClean = cleanJobTitle(job.company || "Hiring Team").replace(/\s*\(Verified.*?\)/gi, "").trim();
  const headlineClean = profile.headline || "Dedicated Specialist";

  // Recent experience facts from active candidate profile
  const recentExp = profile.experience && profile.experience.length ? profile.experience[0] : null;
  const recentTitle = recentExp?.role || recentExp?.title || profile.headline || "Engineer";
  const recentCompany = recentExp?.company || "recent client and production engagements";
  const recentBullet = recentExp?.bullets && recentExp.bullets.length ? recentExp.bullets[0] : "";

  // Matched skills and keywords
  const allSkills = Object.values(profile.skills || {}).flatMap(v => Array.isArray(v) ? v : []).filter(Boolean);
  const matchedSkills = (analysis.matchedKeywords && analysis.matchedKeywords.length) ? analysis.matchedKeywords.slice(0, 4) : allSkills.slice(0, 4);

  // 1. Direct, respectful opening
  const p1_hook = pack.curiosityHook
    ? pack.curiosityHook(escapeLatex(roleClean), escapeLatex(companyClean), escapeLatex(headlineClean))
    : pack.applyingSentence(escapeLatex(roleClean), escapeLatex(companyClean));

  // 2. Core Career Story & Real Accomplishments
  const p2_evidence = pack.evidenceNarrative
    ? pack.evidenceNarrative(
        escapeLatex(roleClean),
        escapeLatex(companyClean),
        escapeLatex(recentTitle),
        escapeLatex(recentCompany),
        matchedSkills.map(escapeLatex),
        recentBullet ? escapeLatex(recentBullet) : undefined
      )
    : pack.matchingSentence;

  // 3. Work Philosophy & Grounded Collaboration
  const p3_philosophy = pack.philosophyFit
    ? pack.philosophyFit(escapeLatex(roleClean), escapeLatex(companyClean), escapeLatex(headlineClean))
    : "";

  // 4. Closing & Visa Status (if applicable)
  let p4_closing = pack.forwardClosing
    ? pack.forwardClosing(escapeLatex(roleClean), escapeLatex(companyClean), escapeLatex(headlineClean))
    : pack.closingSentence;

  if (profile.visaSponsorshipRequired && !omitSponsorshipDisclosureFromCoverLetter(userInstructions)) {
    if (resolvedLang === "de") {
      p4_closing = `Ich habe meinen Wohnsitz in ${escapeLatex(profile.location || "Großbritannien")} und benötige ein Visum-Sponsoring (Skilled Worker Visa). ${p4_closing}`;
    } else if (resolvedLang === "es") {
      p4_closing = `Resido en ${escapeLatex(profile.location || "el Reino Unido")} y requiero patrocinio de visa de trabajo (Skilled Worker visa). ${p4_closing}`;
    } else if (resolvedLang === "fr") {
      p4_closing = `Je réside à ${escapeLatex(profile.location || "au Royaume-Uni")} et nécessite un parrainage de visa de travail (Skilled Worker visa). ${p4_closing}`;
    } else if (resolvedLang === "it") {
      p4_closing = `Risiedo a ${escapeLatex(profile.location || "nel Regno Unito")} e necessito di sponsorizzazione per il visto lavorativo (Skilled Worker visa). ${p4_closing}`;
    } else if (resolvedLang === "nl") {
      p4_closing = `Ik woon in ${escapeLatex(profile.location || "het Verenigd Koninkrijk")} en heb een visumsponsoring nodig (Skilled Worker visa). ${p4_closing}`;
    } else {
      p4_closing = `I am based in ${escapeLatex(profile.location || "the UK")} and require Skilled Worker visa sponsorship. ${p4_closing}`;
    }
  }

  let paragraphs = [p1_hook, p2_evidence];
  if (p3_philosophy) paragraphs.push(p3_philosophy);
  paragraphs.push(p4_closing);

  if (userInstructions && userInstructions.trim()) {
    paragraphs = applyUserInstructionsToCoverLetter(paragraphs, userInstructions, profile, job);
  }

  const bodyContent = paragraphs.join("\n\n\\par\n\n");

  const locale = resolvedLang === "de" ? "de-DE" : (resolvedLang === "es" ? "es-ES" : (resolvedLang === "fr" ? "fr-FR" : (resolvedLang === "it" ? "it-IT" : (resolvedLang === "nl" ? "nl-NL" : "en-GB"))));
  const date = new Date().toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });

  const contactParts: string[] = [];
  if (profile.location) contactParts.push(escapeLatex(profile.location));
  if (profile.phone) contactParts.push(escapeLatex(profile.phone));
  if (profile.email) contactParts.push(escapeLatex(profile.email));
  if (profile.linkedin) contactParts.push(escapeLatex(profile.linkedin.replace(/^https?:\/\/(?:www\.)?linkedin\.com\/in\//i, "linkedin.com/in/")));
  const contactLine = contactParts.join(String.raw` \quad $\cdot$ \quad `);

  return String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[margin=24mm]{geometry}
\usepackage[hidelinks]{hyperref}
\usepackage{parskip}
\usepackage{xcolor}
\pagestyle{empty}

\begin{document}

\textbf{\Large ${escapeLatex(profile.name)}}\\[2pt]
${profile.headline ? `{\\large \\color[gray]{0.35} ${escapeLatex(profile.headline)}}\\\\[3pt]` : ""}
{\small \color[gray]{0.45} ${contactLine}}

\vspace{6pt}
\hrule height 0.6pt
\vspace{14pt}

{\small \color[gray]{0.35} ${escapeLatex(date)}}

\vspace{14pt}

\textbf{Hiring Team}\\
${escapeLatex(companyClean)}\\
${escapeLatex(job.location || "")}

\vspace{14pt}

\textbf{\large Application for ${escapeLatex(roleClean)}}

\vspace{12pt}

${pack.dearHiringManager}

${bodyContent}

\vspace{16pt}

${pack.yoursSincerely.replace(/,$/, "")},\\[28pt]
\textbf{${escapeLatex(profile.name)}}
\end{document}
`;
}
