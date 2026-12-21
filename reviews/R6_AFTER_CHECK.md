# R6 migration: after-check read by the reviewer (not a stage verdict)

Date: 2026-12-21, about 06:15 IST. The writer first met the R6 migration's own guard ("Run 20261220b_arcs.sql first. Nothing was changed."), so R5's migration had not been applied after all, contrary to the earlier record in `BUILD_STATE.md`. The writer then ran `20261220b_arcs.sql`, its after-check, and `20261220c_change_check.sql`. The R6 migration then ran, which means its guard found R5's tables.

`20261220c_after.sql`, six rows, all true:
- the three tables are there: 3
- each is for its own account only: 3
- nothing in them can be deleted: 0
- the three guards are on: 3
- the eighteen functions are there: 18
- nobody signed out may call them: 0

Not seen by the reviewer: the rows of `20261220b_after.sql` (the writer says all three were run; the R6 guard passing is the evidence that R5's tables exist). Not checked: the functions' answers on the writer's own record. The function still has to be redeployed for the check to run against a model.

Correct `BUILD_STATE.md`: R5's migration was applied on 2026-12-21, not 2026-12-20.
