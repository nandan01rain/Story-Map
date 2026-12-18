# R1 fixes check (reviewer, 2026-12-18, ~16:15 UTC)

Not a new verdict. R1 stays PASS WITH FIXES, no re-review. This records that I checked the four fixes after Claude Code applied them (`6d29d8b`, `d43e3e1`, `32c3661`, `be29b5b`, `6b825bb`).

- **Fix 1 (gate covers the roster): done.** `handleExtractGraph` now takes the gate as a required argument and builds what the prompt carries: title, passage, viewpoint name, and every roster label and alias. If any name is not a placeholder token, the real names are added to what is gated, so the synthetic exemption fails and the recorded terms decide. A placeholder-only roster and an empty roster keep the exemption. The gate runs after the roster is read and before any model call.
- **Test:** from a clean `git archive` copy of `impact-build`, `r1_privacy_gate.ts` gives 60 passed, 0 failed (was 48). It includes the failing case I asked for: synthetic passage, real-looking roster, nothing recorded, refused. I did not run the old code to see it fail; the diff shows the old route had no such check.
- **Stricter default: done.** `termsRisk` now refuses anything except a recorded "does not train", on every tier. The comment says the writer may revert.
- **Fixes 2 to 4:** present in the commits' titles and in `BUILD_STATE.md`. I did not read the wording of fix 2's audit text.
- **Still UNVERIFIED by me:** the phone and web screens, and the other suites' totals.

**Writer's next step, if you agree:** after Claude Code merges R1 to local `main` (its next step), run `cd E:\StoryMap; npx supabase functions deploy assistant`. Then open Assistant settings and record each provider's terms as you read them; Voyage and any model stay switched off for your manuscript until you do.
