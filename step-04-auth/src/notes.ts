export type NoteCategory = "call" | "follow_up" | "pricing" | "general";

export interface Note {
  id: string;
  orgId: string;
  userId: string;
  accountName: string;
  category: NoteCategory;
  body: string;
  tags: string[];
  createdAt: string;
}

function userPrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

function noteKey(orgId: string, userId: string, id: string): string {
  return `${userPrefix(orgId, userId)}${id}`;
}

export async function listNotes(
  kv: KVNamespace,
  scope: { orgId: string; userId: string },
  options?: { tag?: string; category?: NoteCategory; limit?: number },
): Promise<Note[]> {
  const listed = await kv.list({
    prefix: userPrefix(scope.orgId, scope.userId),
  });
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
  scope: { orgId: string; userId: string },
  id: string,
): Promise<Note | null> {
  return kv.get<Note>(noteKey(scope.orgId, scope.userId, id), "json");
}

export async function createNote(
  kv: KVNamespace,
  scope: { orgId: string; userId: string },
  input: {
    accountName: string;
    category: NoteCategory;
    body: string;
    tags: string[];
  },
): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    orgId: scope.orgId,
    userId: scope.userId,
    accountName: input.accountName,
    category: input.category,
    body: input.body,
    tags: input.tags,
    createdAt: new Date().toISOString(),
  };
  await kv.put(noteKey(scope.orgId, scope.userId, note.id), JSON.stringify(note));
  return note;
}

export async function deleteNote(
  kv: KVNamespace,
  scope: { orgId: string; userId: string },
  id: string,
): Promise<boolean> {
  const existing = await getNote(kv, scope, id);
  if (!existing) {
    return false;
  }
  await kv.delete(noteKey(scope.orgId, scope.userId, id));
  return true;
}
