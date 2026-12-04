# AGENTS.md

## Cursor Cloud specific instructions

### Project overview
WellnessCafe OS is a React 19 + Vite 7 SPA with Tailwind CSS v3 and Firebase backend. See `.cursorrules` for the full tech stack and coding conventions.

### Definition of Done and release verification

- Follow [`docs/runtime/DEFINITION_OF_DONE.md`](docs/runtime/DEFINITION_OF_DONE.md) for every feature, correction, or release. Work is not done when it only builds: the request must have observable acceptance criteria, relevant behavior/security tests, a production build, and a verified release when deployment is requested.
- Run `npm run verify:release` before calling a feature release-ready. It runs the full UI/unit suite, Firestore Rules emulator suite, production build, Firebase predeploy checks, and whitespace/diff validation.
- When changing Cloud Functions, authorization, consent, data access, or Firestore schema/rules, also run the directly relevant Functions emulator suites listed in `functions/package.json`; a passing browser/UI suite does not cover those server boundaries.
- Do not update tests merely to silence a failure. Update stale assertions to current behavior only when the current behavior is intentional and remains covered; fix actual product regressions in the product code.
- A failed or skipped required check blocks “done” and production deploy. If a check cannot run, record why and the exact remaining acceptance step; do not report it as passed.

### Execution continuity and owner updates

- Treat the owner's standing product vision and Definition of Done as authorization to make routine product, design, architecture, and implementation decisions. Do not pause for approval of ordinary build work, labels, documentation, tests, or reversible configuration needed to deliver it.
- Pause and ask the owner only when the next action requires a material financial commitment, an extreme security-risk acceptance, or an irreversible owner decision. State the exact decision and consequence; continue independent work that does not depend on it.
- Continue through the next coherent milestone after each release instead of ending the work after one small task. Reconstruct state from the live roadmap, release ledger, repository, and deployed evidence after interruptions; resume at the next unfinished DoD gate.
- At each phase transition, report the phase just completed with its evidence, the phase now underway, and the concrete remaining gates. Mark a phase complete only when its documented exit criteria are evidenced; distinguish implementation, CI, deployment, and live role acceptance.
- Do not leave routine repository authorization or required-check labels waiting on the owner when the owner's standing authorization and repository policy already permit the action. Never bypass required checks or protected-branch rules.

## Protect approved and committed behavior

- Treat behavior already approved and committed as a compatibility contract. Preserve it by default; do not remove, replace, disable, or silently narrow it while adding new work.
- Before changing an existing product path, identify its current behavior and regression coverage. Make additive changes where possible and keep prior data, IDs, routes, and user actions available.
- Never delete, overwrite, hide, or silently reclassify an approved directory listing, route, feature, or user action. A change that intentionally alters or removes approved behavior requires explicit user authorization. Record the reason and migration/rollback implications in the change description, and add regression coverage for both retained and changed behavior.
- After each completed, coherent user-approved work batch, run the relevant checks, inspect the staged diff, and commit a checkpoint before starting another batch. A “go on” request continues from that checkpoint; it does not authorize replacing or dropping prior work. Stage only files for the current batch, and preserve unrelated or in-progress changes.
- Never rewrite published history: do not amend or rebase commits already on `main`, and do not force-push shared release branches.
- Pull requests that change existing product behavior must carry the `approved-behavior-change` label and pass the repository's required checks. The label records that the behavior change is authorized; it does not replace explicit user authorization for an intentional behavior change.
- The repository owner has configured the active `main` ruleset to require **zero human approvals** and these status checks: `approved-build-protection`, `dependency-review`, `lint`, and `verify`. Do not add an outside-review requirement or ask a collaborator to approve routine owner-led changes. Re-read the live ruleset before relying on these settings if it may have changed.
- Keep the pull-request gate, required status checks, branch-deletion protection, and force-push protection in place. A failed, missing, or stale required check blocks merge and deployment; never bypass the gate. A local commit or successful build is not a deployment.

### Running the frontend
- **Dev server**: `npm run dev` (serves on `http://localhost:5173`, binds to `0.0.0.0`)
- **Build**: `npm run build` (outputs to `dist/`)
- **Lint**: `npm run lint` (ESLint 9 flat config; note: the codebase has pre-existing lint errors)
- **Preview prod build**: `npm run preview`

### Environment variables
Copy `.env.example` to `.env` before starting the dev server. The app renders its UI without valid Firebase credentials (runs in "Guest mode"), but AI features, auth, and data persistence require a live Firebase project or emulators.

### Firebase Cloud Functions (optional)
Functions live in `/functions` with their own `package.json`. Install separately: `cd functions && npm install`. Start emulators with `npm run serve` (requires `firebase-tools` CLI and optionally Java for Firestore emulator).

### Gotchas
- The `.eslintignore` file triggers a deprecation warning; the eslint config already uses `globalIgnores`.
- Vite proxy in `vite.config.js` forwards `/aiSession` to the Firebase Functions emulator by default; set `VITE_FIREBASE_FUNCTIONS_URL` in `.env` to override.
- The `sharp` dev dependency triggers a native build; if `npm install` fails on `sharp`, ensure build tools are available (`apt install build-essential`).
- The full release gate is `npm run verify:release`; focused Vitest and Firebase emulator scripts are also available in `package.json`.
