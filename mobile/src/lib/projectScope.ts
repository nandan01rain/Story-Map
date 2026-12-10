// ONE PROJECT AT A TIME (2026-12-11, handoff §61-62). The chapter and page stores keep a list in
// memory and a cache per project, and merge in rows written offline that the server has not seen
// yet. Until 2026-12-11 that merge did not look at the project, so the previous project's rows were
// "unsent" from this project's point of view and leaked into it. These two rules are the whole fix,
// kept here, free of any import, so scripts/test-project-scope.ts can test exactly what the stores
// run.
//
// Why an unsent row of THIS project is never dropped:
//   - every row the phone creates carries the project it was created in (createChapter, createPage);
//   - unsentRows keeps every row of this project the server did not return, exactly as before;
//   - and the outbox, which is what actually sends the row, is never filtered by any of this: a
//     pending insert reaches the server whatever the list on screen holds, and the next fetch then
//     returns it as an ordinary row.

export type Scoped = { id: string; project_id: string };

/** Only this project's rows. Applied to memory, to what the cache gives back, and to what is written to it. */
export function ownRows<T extends Scoped>(list: readonly T[], projectId: string): T[] {
  return list.filter((r) => r.project_id === projectId);
}

/** This project's rows the server did not return: written here and not sent yet. */
export function unsentRows<T extends Scoped>(local: readonly T[], serverIds: ReadonlySet<string>, projectId: string): T[] {
  return ownRows(local, projectId).filter((r) => !serverIds.has(r.id));
}
