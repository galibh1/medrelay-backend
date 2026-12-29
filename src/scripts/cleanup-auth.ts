import "../app/config/env.js";
import { checkTarget, preview, prune } from "./auth-retention.js";

async function main() {
  const apply = checkTarget(process.env, process.argv.slice(2));
  const { prisma } = await import("../app/lib/prisma.js");
  try {
    // Both statements are fixed constants. No user input enters the SQL.
    const [counts] = await prisma.$queryRawUnsafe<{ tokens: number; sessions: number }[]>(
      apply ? prune : preview,
    );
    console.log(apply ? "Development rows deleted" : "Dry run, eligible rows", counts);
  } finally {
    await prisma.$disconnect();
  }
}
main().catch(() => {
  console.error("Cleanup failed. Check development target, options and database connectivity.");
  process.exitCode = 1;
});
