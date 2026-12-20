# Your checklist: from here to the five-scene trial

One order for everything. It replaces the order in `R2_WRITER_CHECKLIST.md` (its details on keys, terms and tests still
hold, and are pointed to below). Do the steps in order, on the **web** version. Each step says when to stop.

## 1. Check the database (changes nothing)

1. Open your project at supabase.com, then **SQL Editor**, then **New query**.
2. Paste the whole of `supabase/checks/20261219_precheck.sql` and press **Run**. It only reads.
3. Copy the five result rows to the **reviewer** (Claude, in your chat). Add this line: "The migration has gained one
   column, `scene_reads.trial`, since your R3 review; please look at it before saying go."

**Stop here until the reviewer says go.**

## 2. Add the reading tables (only on the reviewer's go)

Steps 2 and 3 belong in one sitting: between them, the old assistant on the server does not fit the new tables.

1. In the SQL Editor, paste the whole of `supabase/migrations/20261219_reading_record.sql` and press **Run**.
2. It either finishes, or stops with a plain message and changes nothing. If it stops, send the message to the reviewer.

To undo it later: `supabase/reverse/20261219_reading_record_reverse.sql`.

## 3. Put the new assistant on the server

1. See which settings are there. This shows names, never values:

   ```powershell
   cd E:\StoryMap; npx supabase secrets list
   ```

   You need `ASSISTANT_KEY_SECRET` and `ASSISTANT_ALLOWED_USER_IDS`. If one is missing, follow `supabase/README.md`,
   section 2.
2. Deploy:

   ```powershell
   cd E:\StoryMap; npx supabase functions deploy assistant
   ```

3. Tell Claude Code it is done.

## 4. Keys, terms, test calls and the test set

In the studio: **✦ Assistant → Settings**. Details: `R2_WRITER_CHECKLIST.md`, sections 2 and 3.

1. Enter the keys there. Never in a chat or a file.
2. For each job, choose the provider and model, then **Save and test**.
3. Read the data notice and confirm it.
4. Record each provider's terms as you read them on its site. Your scenes go only to a provider you record as **does not
   train**, unless you override that provider by name.
5. **Run the test set.** It uses made-up scenes only.
6. Tell Claude Code "keys are in", and copy over the capability lines and the test-set lines exactly.

**Stop here until R2 has been reviewed again.**

## 5. The five-scene trial

1. In the studio: **Reading**. Read the estimate. If your provider's console shows other limits, put them in.
2. Pick five scenes you know well. Include a long one and a busy one. Press **Read these 5**. Only those are sent.
3. Open each one. Keep, change or drop what was taken.
4. Under **Thrown away**, mark anything that is true of the scene and should have been kept. This tells us whether the
   strict word check is losing good items.
5. Back on the Reading page, press **Save the trial's private file**, and move the file into `E:\StoryMap\audits-private\`.
   It holds your real scene text. That folder never goes to GitHub, and **your GitHub repository is public**, so do not
   put the file anywhere else in the project.
6. Tell Claude Code the trial is done.

**Do not press "Go ahead" yet.** The rest of the scenes wait for the next review and your own judgement.
