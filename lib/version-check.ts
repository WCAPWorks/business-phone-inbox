/**
 * Optional release check for Settings → Software updates.
 *
 * Off by default (OBP_CHECK_FOR_UPDATES). When an operator turns it on, the
 * app asks the GitHub releases API for the newest stable release of a fixed,
 * known repository and compares versions. The request carries no
 * installation identifier, no customer data, and no credentials; it is a
 * plain public metadata lookup. Nothing is ever downloaded or installed by
 * this code, updates always go through the operator's hosting method
 * (see docs/RELEASING.md).
 */

export const DEFAULT_UPDATE_REPOSITORY = "WCAPWorks/business-phone-inbox";

const REPOSITORY_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function normalizeRepositorySlug(value: string | undefined | null): string {
  const slug = (value ?? "").trim();
  return REPOSITORY_SLUG.test(slug) ? slug : DEFAULT_UPDATE_REPOSITORY;
}

function parseVersion(value: string): number[] | null {
  const core = value.trim().replace(/^v/i, "").split(/[-+]/)[0] ?? "";
  if (!/^\d+(\.\d+)*$/.test(core)) return null;
  return core.split(".").map((part) => Number.parseInt(part, 10));
}

/** Returns -1, 0, or 1. Unparseable inputs compare as equal (no update offered). */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return 0;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export type LatestRelease = {
  version: string;
  url: string;
  name: string | null;
};

export async function fetchLatestRelease(
  repository: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<LatestRelease | null> {
  const slug = normalizeRepositorySlug(repository);
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${slug}/releases/latest`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Open-Business-Phone-Version-Check",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      tag_name?: unknown;
      html_url?: unknown;
      name?: unknown;
    };
    if (typeof payload.tag_name !== "string" || typeof payload.html_url !== "string") return null;
    // The release URL is rendered as a link: only accept https URLs on
    // github.com, whatever the API (or a spoofed response) claims.
    let releaseUrl: URL;
    try {
      releaseUrl = new URL(payload.html_url);
    } catch {
      return null;
    }
    if (releaseUrl.protocol !== "https:" || releaseUrl.hostname !== "github.com") return null;
    const version = payload.tag_name.trim().replace(/^v/i, "");
    if (!parseVersion(version)) return null;
    return {
      version,
      url: payload.html_url,
      name: typeof payload.name === "string" ? payload.name : null,
    };
  } catch {
    return null;
  }
}

export function updateIsAvailable(currentVersion: string, latestVersion: string | null): boolean {
  return latestVersion !== null && compareVersions(latestVersion, currentVersion) > 0;
}
