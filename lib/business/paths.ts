/** Client-safe workspace URLs. The slug in the path is the active business; the server still authorizes it. */

export function workspacePath(slug: string, path = "/inbox") {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `/w/${encodeURIComponent(slug)}${suffix}`;
}

export function withBusiness(slug: string, path: string) {
  const hashIndex = path.indexOf("#");
  const withoutHash = hashIndex >= 0 ? path.slice(0, hashIndex) : path;
  const [pathname, search = ""] = withoutHash.split("?");
  const params = new URLSearchParams(search);
  params.set("business", slug);
  return `${pathname}?${params.toString()}`;
}
