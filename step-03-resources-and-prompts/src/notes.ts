export type NoteCategory = "call" | "follow_up" | "pricing" | "general";

export interface Note {
  id: string;
  accountName: string;
  category: NoteCategory;
  body: string;
  tags: string[];
  createdAt: string;
}

const NOTE_PREFIX = "note:";

function noteKey(id: string): string {
  return `${NOTE_PREFIX}${id}`;
}

export async function listNotes(
  kv: KVNamespace,
  options?: { tag?: string; category?: NoteCategory; limit?: number },
): Promise<Note[]> {
  const listed = await kv.list({ prefix: NOTE_PREFIX });
  const rawNotes = await Promise.all(
    listed.keys.map((entry) => kv.get<Note>(entry.name, "json")),
  );

  let notes = rawNotes.filter((n): n is Note => n !== null);

  if (options?.category) {
    notes = notes.filter((n) => n.category === options.category);
  }
  if (options?.tag) {
    const normalized = options.tag.trim().toLowerCase();
    notes = notes.filter((n) =>
      n.tags.some((t) => t.toLowerCase() === normalized),
    );
  }

  notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  if (options?.limit && options.limit > 0) {
    notes = notes.slice(0, options.limit);
  }
  return notes;
}

export async function getNote(
  kv: KVNamespace,
  id: string,
): Promise<Note | null> {
  return kv.get<Note>(noteKey(id), "json");
}

export async function createNote(
  kv: KVNamespace,
  input: {
    accountName: string;
    category: NoteCategory;
    body: string;
    tags: string[];
  },
): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    accountName: input.accountName,
    category: input.category,
    body: input.body,
    tags: input.tags,
    createdAt: new Date().toISOString(),
  };
  await kv.put(noteKey(note.id), JSON.stringify(note));
  return note;
}

export async function deleteNote(
  kv: KVNamespace,
  id: string,
): Promise<boolean> {
  const existing = await getNote(kv, id);
  if (!existing) {
    return false;
  }
  await kv.delete(noteKey(id));
  return true;
}
