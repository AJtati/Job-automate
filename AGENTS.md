---
framework_version: 1.0.0
---

# Agent Guidelines: AI Job Search

This workspace is structured to manage job search activities, scraper tools, CVs, cover letters, and interview preparation.

## Thin-Pointer Design (Single Source of Truth)

To prevent duplication and configuration drift across different AI agent frameworks (Claude Code, Google Antigravity, Codex, Cursor, Gemini CLI, etc.), this workspace uses a unified thin-pointer design. All agent runtimes should load the canonical specifications and candidate profiles from the files and directories below:

1. **Personal Candidate Profile:**
   - The candidate profile, contact details, education, and target preferences are defined in [CLAUDE.md](CLAUDE.md) and the individual profile methodology files under [.claude/skills/job-application-assistant/](.claude/skills/job-application-assistant/) (specifically `01-*.md` etc.).
2. **Canonical Workflow Specifications:**
   - The step-by-step instructions and triggers for tasks (setup, scrape, rank, apply, upskill, interview) are defined in the [.claude/](.claude/) directory (specifically under `.claude/skills/` and `.claude/commands/`).
   - Do not duplicate these rules or specifications. Treat `.claude/` files as the single source of truth.
3. **Portal Search Skills:**
   - Job-portal search CLIs live under [.agents/skills/](.agents/skills/) in the portable Agent Skills format (with a `SKILL.md` per portal). Codex and Antigravity discover these automatically; the `/scrape` workflow in [.claude/skills/job-scraper/](.claude/skills/job-scraper/) orchestrates them.
4. **Mandatory Humanized Writing Standard:**
   - All generated and tailored CVs, cover letters, and application materials MUST strictly adhere to the `humanizer` skill.
   - Strictly ban AI marketing clichés ("proven track record", "mission-critical", "seamlessly executed"), shallow "-ing" riders ("reducing X while ensuring Y and driving Z"), forced triads, and robotic uniform cadences.
   - Write in plain, direct, active-voice engineering prose ("Upgraded...", "Wrote...", "Migrated...").
5. **Explicit Git Commit and Push Protocol:**
   - Do not commit or push changes until the user explicitly requests it.
   - Never run `git commit` or `git push` autonomously. Always wait for explicit user confirmation or command.
6. when ever i give some problem first debug and tell where issue is only once the use says to fix it then fix it

## Default style for messages to the user

Use [ASD-STE100 Simplified Technical English](https://www.asd-ste100.org/) (Issue 9) by default for updates, questions, explanations, and final replies. Follow a different language or style when the user requests it for the task.

- Put the result or main point first. Use short, direct sentences and the active voice. Aim for 20 words or fewer per procedural sentence and 25 words or fewer per descriptive sentence.
- Use approved words in their approved meanings when you know them. Use one term for one meaning. Keep exact technical names and define unfamiliar terms or abbreviations on first use.
- Use one action per step. Start each step with a direct verb. Number the steps when the order matters.
- Apply this default to chat with the user. Follow the task's requirements for code, quoted text, and other deliverables.
