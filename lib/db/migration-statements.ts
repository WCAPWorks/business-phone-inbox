/** Drizzle breakpoints keep PostgreSQL function bodies intact. Older migrations
 * predate breakpoints and retain their original line-comment/semicolon parser. */
export function migrationStatements(source: string): string[] {
  if (source.includes("--> statement-breakpoint")) {
    return source.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean);
  }
  return source.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n")
    .split(";").map((part) => part.trim()).filter(Boolean);
}
