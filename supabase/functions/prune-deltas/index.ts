import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BUCKET = "mesh";
const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

type DeltaRow = {
  id: string;
  org_id: string;
  storage_path: string;
  expected_ack_count: number;
  pruned_at: string | null;
};

type AckRow = {
  delta_id: string;
};

type StorageObject = {
  name: string;
  updated_at?: string;
  created_at?: string;
  metadata?: Record<string, unknown>;
};

type StorageClient = {
  list: (path: string, options?: Record<string, unknown>) => Promise<{ data: StorageObject[] | null; error: any }>;
  remove: (paths: string[]) => Promise<{ data: unknown; error: any }>;
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function env(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function dirname(path: string) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

function basename(path: string) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

function objectAgeMs(object: StorageObject, nowMs: number) {
  const raw = object.updated_at || object.created_at || "";
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? nowMs - parsed : 0;
}

function isNotFound(error: any) {
  return String(error?.statusCode || error?.status || "") === "404";
}

async function listTree(storage: StorageClient, prefix: string): Promise<string[]> {
  const { data, error } = await storage.list(prefix, { limit: 1000 });
  if (error) throw error;
  const paths: string[] = [];
  for (const object of data || []) {
    const path = `${prefix}/${object.name}`;
    const metadata = (object as StorageObject).metadata || {};
    const isFolder = metadata.mimetype === undefined && !object.name.includes(".");
    if (isFolder) {
      paths.push(...await listTree(storage, path));
    } else {
      paths.push(path);
    }
  }
  return paths;
}

Deno.serve(async (req) => {
  const expectedSecret = Deno.env.get("MESH_PRUNE_SECRET");
  if (!expectedSecret) {
    return json({ ok: false, error: "secret_not_configured" }, 503);
  }
  const auth = req.headers.get("authorization") || "";
  if (auth !== `Bearer ${expectedSecret}`) return json({ ok: false, error: "unauthorized" }, 401);

  const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
  const storage = supabase.storage.from(BUCKET);
  const nowIso = new Date().toISOString();

  const { data: deltaRows, error: deltaError } = await supabase
    .from("sync_deltas")
    .select("id, org_id, storage_path, expected_ack_count, pruned_at")
    .is("pruned_at", null);
  if (deltaError) throw deltaError;

  const deltas = (deltaRows || []) as DeltaRow[];
  const deltaIds = deltas.map((row) => row.id);
  const { data: ackRows, error: ackError } = deltaIds.length
    ? await supabase.from("sync_acks").select("delta_id").in("delta_id", deltaIds)
    : { data: [], error: null };
  if (ackError) throw ackError;

  const ackCounts = new Map<string, number>();
  for (const ack of (ackRows || []) as AckRow[]) {
    ackCounts.set(ack.delta_id, (ackCounts.get(ack.delta_id) || 0) + 1);
  }

  const knownPaths = new Set(deltas.map((row) => row.storage_path));
  const pruned: string[] = [];
  const dangling: string[] = [];

  for (const row of deltas) {
    const ackCount = ackCounts.get(row.id) || 0;
    if (ackCount < row.expected_ack_count) {
      const { data: siblings, error } = await storage.list(dirname(row.storage_path), { search: basename(row.storage_path), limit: 1 });
      if (error) throw error;
      if (!siblings || siblings.length === 0) {
        await supabase.from("sync_deltas").update({ pruned_at: nowIso }).eq("id", row.id);
        dangling.push(row.id);
      }
      continue;
    }

    const { error: removeError } = await storage.remove([row.storage_path]);
    if (removeError && !isNotFound(removeError)) throw removeError;
    const { error: updateError } = await supabase.from("sync_deltas").update({ pruned_at: nowIso }).eq("id", row.id);
    if (updateError) throw updateError;
    pruned.push(row.id);
  }

  const orphaned: string[] = [];
  const orgIds = Array.from(new Set(deltas.map((row) => row.org_id)));
  const cutoffMs = Date.now() - ORPHAN_MIN_AGE_MS;
  for (const orgId of orgIds) {
    for (const path of await listTree(storage, `org/${orgId}/delta`)) {
      if (knownPaths.has(path) || path.endsWith(".staging")) continue;
      const { data } = await storage.list(dirname(path), { search: basename(path), limit: 1 });
      const object = data && data[0] as StorageObject | undefined;
      if (!object || objectAgeMs(object, cutoffMs + ORPHAN_MIN_AGE_MS) < ORPHAN_MIN_AGE_MS) continue;
      const { error } = await storage.remove([path]);
      if (error && !isNotFound(error)) throw error;
      orphaned.push(path);
    }
  }

  return json({ ok: true, pruned, dangling, orphaned });
});
