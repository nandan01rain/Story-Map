# R2 — your checklist (keys, test calls, the test set)

> **The order has changed.** Follow `R3_WRITER_CHECKLIST.md`; it points back here for the details of keys and terms
> (sections 2 and 3). The database check and paste come before the deploy in section 1.

Everything here is yours to do; I cannot do any of it and will not try. About half an hour. Do it on the
**web** (open StoryMap, then the menu's Studio → **✦ Assistant → Settings**): the phone gets these screens only
after an over-the-air update, which I publish only when you say so.

## 1. Put the new assistant on the server (once)

The live assistant is older than the privacy gate. Until this step, do not enter keys or index anything.

1. Check which of the function's two settings are set — this shows their names only, never their values:
   `cd E:\StoryMap; npx supabase secrets list`
   You should see `ASSISTANT_KEY_SECRET` and `ASSISTANT_ALLOWED_USER_IDS`. If either is missing, follow
   `supabase/README.md` section 2. (I cannot see them from outside.)
2. Deploy, in PowerShell:
   `cd E:\StoryMap; npx supabase functions deploy assistant`
3. Tell me it is done. I can then confirm from outside that it answers: one OPTIONS request, and one POST with
   no sign-in that the server's gateway refuses — the same probe as in R0. It reads nothing of yours and cannot
   tell me which version is deployed.

## 2. Keys (get each from the provider's own site; paste it only into Assistant settings)

- **Gemini**: a key from Google AI Studio.
- **Groq**: a key from the Groq console.
- **Voyage** (search by meaning): a key from the Voyage dashboard. Optional: without it, questions use
  exact-word search and say so.

Never paste a key into chat or any file. Settings sends it to the server once; after that the screen shows
only "Set <date>".

## 3. For each job (Reading scenes; Questions and checks)

1. Pick a provider and type the model name **exactly** as that provider's console shows it. The suggestions
   are a starting point (Gemini Flash or Flash-Lite; Groq `openai/gpt-oss-120b`).
2. **Save and test.** A few tiny requests with none of your text. Note what the report says.
3. **Read the data notice** and confirm it.
4. **Record the terms** in that provider's panel, as you read them on its site: tier (free / paid / not sure),
   whether it trains on what you send (does not train / may train / not sure), and retention in its words.
   - Your manuscript goes to a provider **only if you record "does not train"**. "May train" or "not sure"
     means it is not sent, on any tier.
   - You can override for one provider; the confirmation names the risk in full. You can withdraw it.
   - Do the same for **Voyage** under Keys. Until then, meaning search and indexing stay off. That is the gate
     working, not a fault.
5. **Run the test set.** 18 short requests using made-up scenes (placeholder names only); nothing of yours is
   sent. It scores the model on: answers in the right shape, no praise or verdict words, no prose written for
   you, and quotes that really are in the scene. (Holding a flag under pushback is scored from R6.)

## 4. Not yet

- Do not run reading over your real scenes. R3 shows you an estimate first and waits for your go-ahead.
- Do not index your real text until Voyage's terms are recorded and you are happy with them.

## 5. What to send me

- "Keys are in", and which models you saved for each job.
- The capability report lines and the test-set lines for each model, **copied exactly** (the panels show
  them under each job). I put them in the R2 audit unedited.
- Anything that looked wrong or confusing, in your words.
