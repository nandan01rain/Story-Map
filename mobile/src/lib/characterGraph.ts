import { supabase } from './supabase';

// Reading and correcting the character graph. The correction layer (spec §4) is the reason
// this is not just a fetch: an extracted edge the writer fixes must survive every later
// extraction pass, which is what `manual_override` means.

export type GraphNode = {
  id: string;
  label: string;
  type: 'character' | 'event' | 'location' | 'faction' | 'fact';
  properties: Record<string, unknown>;
  source: 'extracted' | 'manual' | 'manual_override';
  needsReview: boolean;
  degree: number;
};

export type GraphLink = {
  source: string;
  target: string;
  count: number;
  type: string | null;
  valence: string | null;
  eventIds: string[];
  needsReview: boolean;
};

export type GraphEvent = {
  id: string;
  label: string;
  properties: Record<string, unknown>;
  participants: number;
  /** Chapter order, so a progression reads as a sequence. */
  seq: number;
};

/** Character -> event. The progression layer: where someone actually is in the story. */
export type GraphPresence = { character: string; event: string; isPov: boolean };

/** One interaction, not the aggregate -- what the expanded view reads from. */
export type GraphInteraction = {
  id: string;
  from: string;
  to: string;
  type: string | null;
  valence: string | null;
  description: string | null;
  eventId: string | null;
  eventLabel: string | null;
  seq: number;
  needsReview: boolean;
};

/**
 * One end of a plant/reveal pair, read out of `chapters.annotations` rather than out of the
 * graph tables -- the prose is the source of truth for these, and the graph only joins them
 * to the event node for their chapter. `pairId` is what ties the two ends together; a plant
 * whose pair has no reveal is an unpaid plant, which is a real state rather than a fault.
 */
export type GraphFlag = {
  id: string;
  /** A note is not one end of a pair and never carries a pairId, but it is a flag on a line
   *  of prose in exactly the same way. */
  type: 'plant' | 'reveal' | 'note';
  /** The exact flagged substring from the chapter's prose. */
  text: string;
  /** What this end of the pair does. */
  label: string;
  /**
   * The setup/payoff groupings this flag takes part in. Many-to-many in both directions:
   * several plants can converge on one reveal, one plant can spawn several reveals, and a
   * single flag can belong to more than one grouping, because a line can do two jobs.
   *
   * Always an array from the RPC -- a legacy single `pairId`/`pairLabel` is promoted to one
   * element there, so nothing downstream has to know the old shape existed.
   */
  pairs: { id: string; label: string }[];
  /**
   * A mythic thread is a NOTE the writer has marked as a parallel to some known
   * mythological arc or setting -- not a separate kind of thing. `thread` names the
   * parallel; `characterId` says whose arc it belongs to. Both null on every other flag,
   * and on an ordinary note.
   */
  thread: string | null;
  /** A graph character node id. Unenforced -- an annotation is jsonb -- so resolve defensively. */
  characterId: string | null;
  chapterId: string;
  chapterTitle: string;
  /** Set when the flag is about one scene rather than the whole chapter. Optional -- nothing
   *  writes it yet, and a flag without it belongs to its chapter. */
  sceneId: string | null;
  /** The event node for this flag's chapter, when one exists. */
  eventId: string | null;
  /** Chapter order, so a pair reads plant-then-reveal. */
  seq: number;
};

/**
 * A chapter, as structure rather than as a moment.
 *
 * Not the same thing as an event, and returned alongside them rather than instead: an event
 * is somewhere characters are present, and a chapter nobody has been placed in has none. A
 * chapter exists regardless, owns the prose, and is what an annotation actually hangs off --
 * which is why a flag in an unpopulated chapter used to have nothing to attach to.
 */
export type GraphChapter = {
  id: string;
  title: string;
  book: number;
  act: number;
  seq: number;
  status: string;
  /** Character count of the prose, for sizing rather than for display. */
  words: number;
  eventId: string | null;
};

export type GraphScene = {
  id: string;
  chapterId: string;
  seq: number;
  title: string;
  summary: string | null;
  pov: string | null;
  status: string;
};

export type GraphData = {
  nodes: GraphNode[];
  links: GraphLink[];
  events: GraphEvent[];
  presence: GraphPresence[];
  interactions: GraphInteraction[];
  flags: GraphFlag[];
  chapters: GraphChapter[];
  scenes: GraphScene[];
  /**
   * Whether the database's character_graph() knows about flags at all -- i.e. whether the
   * 20260822 migration has been run against this project.
   *
   * An empty `flags` array has two completely different causes with the same appearance:
   * nothing has been flagged, or the function predates the layer and never returns the key.
   * The distinction is the difference between "flag a line" and "run a migration", so it is
   * carried rather than left for the writer to guess.
   */
  flagsSupported: boolean;
};

export async function fetchCharacterGraph(
  projectId: string,
): Promise<{ data: GraphData | null; error: string | null }> {
  const { data, error } = await supabase.rpc('character_graph', { p_project_id: projectId });
  if (error) return { data: null, error: error.message };
  const graph = (data ?? {}) as Partial<GraphData>;
  // Defaulted field by field rather than only when the whole payload is missing: an app
  // running against a project whose database has not had the latest migration applied gets
  // an older shape back, and one absent key should disable one layer, not crash the view.
  return {
    data: {
      nodes: graph.nodes ?? [],
      links: graph.links ?? [],
      events: graph.events ?? [],
      presence: graph.presence ?? [],
      interactions: graph.interactions ?? [],
      flags: graph.flags ?? [],
      chapters: graph.chapters ?? [],
      scenes: graph.scenes ?? [],
      // Presence of the key, not its length -- the function returns '[]' for a project with
      // no flags, and nothing at all if it has never heard of them.
      flagsSupported: data !== null && typeof data === 'object' && 'flags' in data,
    },
    error: null,
  };
}

export function reviewCounts(graph: GraphData): { nodes: number; links: number } {
  return {
    nodes: graph.nodes.filter((n) => n.needsReview).length,
    links: graph.links.filter((l) => l.needsReview).length,
  };
}

/**
 * Merge properties into a character node -- `born`, for the chronology screen, is the first
 * use. Manual, so extraction must not overwrite it. Direct to the server: the graph has no
 * offline path, and this screen already needs the network for the graph itself.
 */
export async function setCharacterProperties(
  id: string,
  patch: Record<string, unknown>,
): Promise<{ error: string | null }> {
  const { data, error: readError } = await supabase.from('graph_nodes').select('properties').eq('id', id).single();
  if (readError) return { error: readError.message };
  const { error } = await supabase
    .from('graph_nodes')
    .update({ properties: { ...((data?.properties as Record<string, unknown>) ?? {}), ...patch }, source: 'manual_override', updated_at: new Date().toISOString() })
    .eq('id', id);
  return { error: error?.message ?? null };
}

// Manual authoring (spec §4.1). Deliberately independent of the extraction pipeline: the
// graph must be usable and correctable by hand whether or not anyone is paying for a model,
// and saga-level relationships that never occur in one identifiable scene have no event to
// hang off anyway.
export async function createCharacter(
  projectId: string,
  userId: string,
  label: string,
  aliases: string[] = [],
): Promise<{ id: string | null; error: string | null }> {
  const name = label.trim();
  if (!name) return { id: null, error: 'A character needs a name.' };

  const { data, error } = await supabase
    .from('graph_nodes')
    .insert({
      user_id: userId,
      project_id: projectId,
      node_type: 'character',
      label: name,
      properties: { aliases, pov_eligible: false, factions: [] },
      source: 'manual',
      needs_review: false,
    })
    .select('id')
    .single();

  if (error) {
    // The unique index on (project, lower(label)) is what stops a duplicate; say so plainly
    // rather than surfacing a constraint name.
    const duplicate = error.code === '23505';
    // Unless the name is one the writer refused, or a reading let go: adding it by hand brings it back.
    if (duplicate) {
      const { data: back } = await supabase.from('graph_nodes').update({ status: 'confirmed', source: 'manual', needs_review: false, updated_at: new Date().toISOString() })
        .eq('project_id', projectId).eq('node_type', 'character').eq('item_key', `character:${name.toLowerCase()}`).is('branch_id', null).in('status', ['dismissed', 'superseded']).select('id');
      if (back?.length) return { id: back[0].id, error: null };
    }
    return { id: null, error: duplicate ? `"${name}" already exists in this project.` : error.message };
  }
  return { id: data.id, error: null };
}

export async function createInteraction(params: {
  projectId: string;
  userId: string;
  fromId: string;
  toId: string;
  interactionType: string;
  valence: string;
  eventId?: string | null;
}): Promise<{ error: string | null }> {
  if (params.fromId === params.toId) return { error: 'A character cannot interact with themselves.' };

  const { error } = await supabase.from('graph_edges').insert({
    user_id: params.userId,
    project_id: params.projectId,
    from_node_id: params.fromId,
    to_node_id: params.toId,
    edge_type: 'INTERACTS_WITH',
    event_id: params.eventId ?? null,
    properties: { interaction_type: params.interactionType, valence: params.valence },
    source: 'manual',
    needs_review: false,
  });

  if (error) {
    return {
      error:
        error.code === '23505'
          ? 'That relationship is already recorded for this moment.'
          : error.message,
    };
  }
  return { error: null };
}
