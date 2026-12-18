import { getEnv } from "@/lib/env";

export function assertMutationOrigin(request: Request) {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") {
    return;
  }
  const env = getEnv();
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (origin) {
    if (origin !== env.APP_ORIGIN) {
      throw Object.assign(new Error("Unexpected origin."), { status: 403, code: "BAD_ORIGIN" });
    }
    return;
  }
  if (site === "same-origin" || site === "none") return;
  throw Object.assign(new Error("Missing origin."), { status: 403, code: "BAD_ORIGIN" });
}

export function assertJsonContentType(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) {
    throw Object.assign(new Error("Unsupported content type."), { status: 415 });
  }
}

export function noStoreJson(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      Pragma: "no-cache",
    },
  });
}
