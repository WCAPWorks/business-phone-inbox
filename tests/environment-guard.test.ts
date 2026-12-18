import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  assertEnvironmentAllowsDatabase,
  assertIdentityMatches,
  assertProductionMigrationAuthorized,
  declaredEnvironment,
  parseDatabaseTarget,
  productionMigrationAuthorized,
  readEnvironmentIdentity,
  redactedTarget,
} from "@/lib/db/environment-guard";

const execFileAsync = promisify(execFile);

const PROD_NEON_URL =
  "postgresql://guard_user:synthetic-secret-123@ep-example-123456.us-east-2.aws.neon.tech/neondb";
const LOCAL_URL = "postgresql://guard_user:synthetic-secret-123@localhost:5432/obp_dev";

describe("environment identity guard (pure checks)", () => {
  it("declares environments explicitly and by inference", () => {
    expect(declaredEnvironment({ OBP_ENVIRONMENT: "production" })).toBe("production");
    expect(declaredEnvironment({ OBP_ENVIRONMENT: " Production " })).toBe("production");
    expect(declaredEnvironment({ VITEST: "true" })).toBe("test");
    expect(declaredEnvironment({ NODE_ENV: "test" })).toBe("test");
    expect(declaredEnvironment({ NODE_ENV: "production" })).toBe("production");
    expect(declaredEnvironment({})).toBe("development");
    expect(declaredEnvironment({ OBP_ENVIRONMENT: "staging-1" })).toBe("staging-1");
    // Hosted previews run NODE_ENV=production; the platform signal wins.
    expect(declaredEnvironment({ NODE_ENV: "production", VERCEL_ENV: "preview" })).toBe("preview");
    expect(declaredEnvironment({ NODE_ENV: "production", VERCEL_ENV: "production" })).toBe("production");
    expect(declaredEnvironment({ NODE_ENV: "production", VERCEL_ENV: "development" })).toBe("development");
    expect(() =>
      assertEnvironmentAllowsDatabase({
        declared: "preview",
        databaseUrl: PROD_NEON_URL,
        env: { NEON_BRANCH: "production" },
      }),
    ).toThrow(/ENVIRONMENT_REFUSED/);
  });

  it("replays the 2026-12-13 incident shape: development refuses the production branch before connecting", () => {
    expect(() =>
      assertEnvironmentAllowsDatabase({
        declared: "development",
        databaseUrl: PROD_NEON_URL,
        env: { NEON_BRANCH: "production" },
        operation: "migrate",
      }),
    ).toThrow(/ENVIRONMENT_REFUSED/);
  });

  it("test refuses remote databases except an explicitly allowed test database", () => {
    expect(() =>
      assertEnvironmentAllowsDatabase({ declared: "test", databaseUrl: PROD_NEON_URL, env: {} }),
    ).toThrow(/ENVIRONMENT_REFUSED/);
    expect(() =>
      assertEnvironmentAllowsDatabase({
        declared: "test",
        databaseUrl: "postgresql://u:p@db.example.com/obp_test",
        env: { OBP_ALLOW_REMOTE_TEST_DATABASE: "1" },
      }),
    ).not.toThrow();
    expect(() =>
      assertEnvironmentAllowsDatabase({
        declared: "test",
        databaseUrl: "postgresql://u:p@db.example.com/obp",
        env: { OBP_ALLOW_REMOTE_TEST_DATABASE: "1" },
      }),
    ).toThrow(/ENVIRONMENT_REFUSED/);
    expect(() =>
      assertEnvironmentAllowsDatabase({ declared: "test", databaseUrl: LOCAL_URL, env: {} }),
    ).not.toThrow();
  });

  it("development refuses remote targets unless explicitly allowed or local/docker-internal", () => {
    expect(() =>
      assertEnvironmentAllowsDatabase({ declared: "development", databaseUrl: PROD_NEON_URL, env: {} }),
    ).toThrow(/ENVIRONMENT_REFUSED/);
    expect(() =>
      assertEnvironmentAllowsDatabase({
        declared: "development",
        databaseUrl: PROD_NEON_URL,
        env: { OBP_ALLOW_REMOTE_DEV_DATABASE: "1" },
      }),
    ).not.toThrow();
    expect(() =>
      assertEnvironmentAllowsDatabase({ declared: "development", databaseUrl: LOCAL_URL, env: {} }),
    ).not.toThrow();
    expect(() =>
      assertEnvironmentAllowsDatabase({
        declared: "development",
        databaseUrl: "postgresql://obp:pw@db:5432/obp",
        env: {},
      }),
    ).not.toThrow();
  });

  it("production declared passes the target check (authorization is separate)", () => {
    expect(() =>
      assertEnvironmentAllowsDatabase({ declared: "production", databaseUrl: PROD_NEON_URL, env: {} }),
    ).not.toThrow();
  });

  it("redacted targets never contain credentials", () => {
    const redacted = redactedTarget(PROD_NEON_URL);
    expect(redacted).toContain("ep-example-123456.us-east-2.aws.neon.tech/neondb");
    expect(redacted).not.toContain("synthetic-secret-123");
    expect(redacted).not.toContain("guard_user");
    let caught: unknown = null;
    try {
      assertEnvironmentAllowsDatabase({
        declared: "development",
        databaseUrl: PROD_NEON_URL,
        env: { NEON_BRANCH: "production" },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain("synthetic-secret-123");
  });

  it("parses targets without exposing secrets", () => {
    const target = parseDatabaseTarget(PROD_NEON_URL);
    expect(target.host).toBe("ep-example-123456.us-east-2.aws.neon.tech");
    expect(target.database).toBe("neondb");
    expect(target.isNeonHost).toBe(true);
    expect(parseDatabaseTarget(LOCAL_URL).isLocalHost).toBe(true);
    expect(parseDatabaseTarget("postgresql://u:p@db:5432/obp").isLocalHost).toBe(true);
  });

  it("identity reads fail closed: only a provably missing table counts as unstamped", async () => {
    const missingByCode = async () => {
      throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
    };
    expect(await readEnvironmentIdentity(missingByCode)).toBeNull();
    const missingByMessage = async () => {
      throw new Error('relation "obp_environment_identity" does not exist');
    };
    expect(await readEnvironmentIdentity(missingByMessage)).toBeNull();
    const denied = async () => {
      throw Object.assign(new Error("permission denied for table obp_environment_identity"), { code: "42501" });
    };
    await expect(readEnvironmentIdentity(denied)).rejects.toThrow(/permission denied/);
    const unreachable = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    };
    await expect(readEnvironmentIdentity(unreachable)).rejects.toThrow(/ECONNREFUSED/);
    const stamped = async () => [{ environment: "Production" }];
    expect(await readEnvironmentIdentity(stamped)).toBe("production");
  });

  it("production-stamped databases refuse every other declared environment", () => {
    expect(() => assertIdentityMatches("production", "development")).toThrow(/ENVIRONMENT_REFUSED/);
    expect(() => assertIdentityMatches("production", "test")).toThrow(/ENVIRONMENT_REFUSED/);
    expect(() => assertIdentityMatches("production", "production")).not.toThrow();
    expect(() => assertIdentityMatches(null, "development")).not.toThrow();
    expect(() => assertIdentityMatches("test", "test")).not.toThrow();
    expect(() => assertIdentityMatches("test", "production")).toThrow(/ENVIRONMENT_REFUSED/);
  });

  it("workstation production migrations require explicit confirmation; hosted production does not", () => {
    expect(productionMigrationAuthorized({ NODE_ENV: "production" }, [])).toBe(true);
    expect(productionMigrationAuthorized({}, [])).toBe(false);
    expect(productionMigrationAuthorized({ OBP_CONFIRM_PRODUCTION_MIGRATION: "1" }, [])).toBe(true);
    expect(
      productionMigrationAuthorized({}, ["--confirm-environment", "production"]),
    ).toBe(true);
    expect(productionMigrationAuthorized({}, ["--confirm-environment", "development"])).toBe(false);
    expect(() =>
      assertProductionMigrationAuthorized("production", PROD_NEON_URL, {}, []),
    ).toThrow(/ENVIRONMENT_REFUSED/);
    expect(() =>
      assertProductionMigrationAuthorized("production", PROD_NEON_URL, { NODE_ENV: "production" }, []),
    ).not.toThrow();
  });
});

describe("environment guard in the migration CLI (synthetic targets only)", () => {
  async function runMigrate(env: Record<string, string>) {
    const childEnv: Record<string, string | undefined> = { ...process.env };
    delete childEnv.DATABASE_URL;
    delete childEnv.DATABASE_URL_UNPOOLED;
    delete childEnv.NEON_BRANCH;
    delete childEnv.OBP_ENVIRONMENT;
    delete childEnv.NODE_ENV;
    delete childEnv.OBP_CONFIRM_PRODUCTION_MIGRATION;
    delete childEnv.OBP_ALLOW_REMOTE_DEV_DATABASE;
    delete childEnv.OBP_ALLOW_REMOTE_TEST_DATABASE;
    Object.assign(childEnv, env);
    try {
      const { stdout, stderr } = await execFileAsync(
        "node_modules/.bin/tsx",
        ["scripts/migrate.ts"],
        { env: childEnv as NodeJS.ProcessEnv, timeout: 60_000 },
      );
      return { code: 0, output: `${stdout}\n${stderr}` };
    } catch (error) {
      const e = error as { code?: number; stdout?: string; stderr?: string };
      return { code: typeof e.code === "number" ? e.code : 1, output: `${e.stdout ?? ""}\n${e.stderr ?? ""}` };
    }
  }

  it("refuses a development migration against a production-branch target (incident replay)", async () => {
    const result = await runMigrate({ DATABASE_URL: PROD_NEON_URL, NEON_BRANCH: "production" });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("ENVIRONMENT_REFUSED");
    expect(result.output).not.toContain("synthetic-secret-123");
  });

  it("refuses an unconfirmed production migration from a workstation", async () => {
    const result = await runMigrate({
      DATABASE_URL: LOCAL_URL,
      OBP_ENVIRONMENT: "production",
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("ENVIRONMENT_REFUSED");
    expect(result.output).toContain("requires explicit authorization");
    expect(result.output).not.toContain("synthetic-secret-123");
  });

  it("allows hosted production past the guard (fails only on the unreachable synthetic database)", async () => {
    const result = await runMigrate({
      DATABASE_URL: "postgresql://guard_user:synthetic-secret-123@127.0.0.1:1/obp_guard_probe",
      OBP_ENVIRONMENT: "production",
      NODE_ENV: "production",
    });
    expect(result.code).not.toBe(0);
    expect(result.output).not.toContain("ENVIRONMENT_REFUSED");
    expect(result.output).not.toContain("synthetic-secret-123");
  });
});
