export function checkTarget(source: NodeJS.ProcessEnv, args: string[]) {
  if (
    source.NODE_ENV !== "development" ||
    source.VERCEL ||
    source.PGOPTIONS ||
    args.length > 1 ||
    (args.length && args[0] !== "--apply-development")
  ) {
    throw new Error("Invalid cleanup environment or arguments");
  }
  for (const value of [source.DATABASE_URL, source.DIRECT_URL]) {
    if (!value || !/^postgres(ql)?:\/\//.test(value)) throw new Error("Database URL required");
    const url = new URL(value);
    if (
      !/^ep-twilight-wildflower-bmnjtjt2(-pooler)?\.c-18\.us-east-1\.aws\.neon\.tech$/.test(
        url.hostname,
      ) ||
      (url.port && url.port !== "5432") ||
      url.pathname !== "/neondb" ||
      url.hash ||
      !url.username ||
      !url.password
    )
      throw new Error("Unexpected database target");
    for (const [name, setting] of url.searchParams) {
      if (
        !(name === "sslmode" && ["require", "verify-full"].includes(setting)) &&
        !(name === "channel_binding" && setting === "require") &&
        !(name === "schema" && setting === "public")
      )
        throw new Error("Unexpected connection option");
    }
  }
  return args.length === 1;
}

export const preview = `
SELECT
 (SELECT count(*)::int FROM public.auth_tokens WHERE "expiresAt" < now() - interval '720 hours') AS tokens,
 (SELECT count(*)::int FROM public.refresh_sessions WHERE "expiresAt" < now() - interval '720 hours') AS sessions`;

export const prune = `
WITH old_tokens AS (
  SELECT id FROM public.auth_tokens WHERE "expiresAt" < now() - interval '720 hours'
  ORDER BY "expiresAt", id LIMIT 100 FOR UPDATE SKIP LOCKED
), old_sessions AS (
  SELECT id FROM public.refresh_sessions WHERE "expiresAt" < now() - interval '720 hours'
  ORDER BY "expiresAt", id LIMIT 100 FOR UPDATE SKIP LOCKED
), removed_tokens AS (
  DELETE FROM public.auth_tokens WHERE id IN (SELECT id FROM old_tokens) RETURNING id
), removed_sessions AS (
  DELETE FROM public.refresh_sessions WHERE id IN (SELECT id FROM old_sessions) RETURNING id
)
SELECT (SELECT count(*)::int FROM removed_tokens) AS tokens,
       (SELECT count(*)::int FROM removed_sessions) AS sessions`;
