#!/usr/bin/env python3
"""Generate docs/sbom.cdx.json (CycloneDX) from package-lock.json.

`npm sbom` refuses this tree because of pre-existing peer-range conflicts
from the better-auth override pins, so the SBOM is derived directly from
the lockfile. Licenses come from the lockfile where present, otherwise from the
installed package.json in node_modules. See THIRD_PARTY_NOTICES.md for the
audit summary, including packages whose license could not be determined.

Usage: python3 scripts/generate-sbom.py
"""
import json
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
lock = json.loads((ROOT / "package-lock.json").read_text())
packages = lock.get("packages", {})

components = []
seen = set()
for path, meta in sorted(packages.items()):
    if not path.startswith("node_modules/"):
        continue
    name = meta.get("name") or path.rsplit("node_modules/", 1)[-1]
    version = meta.get("version")
    if not version or (name, version) in seen:
        continue
    seen.add((name, version))
    purl = "pkg:npm/" + urllib.parse.quote(name, safe="@") + "@" + version
    component = {
        "type": "library",
        "bom-ref": purl,
        "name": name,
        "version": version,
        "purl": purl,
    }
    resolved = meta.get("resolved", "")
    if resolved.startswith("https://"):
        component["externalReferences"] = [{"type": "distribution", "url": resolved}]
    # License from the lockfile when present, else the installed package.json.
    license_value = meta.get("license")
    if not license_value:
        installed = ROOT / "node_modules" / name / "package.json"
        try:
            raw = json.loads(installed.read_text()).get("license")
            license_value = raw.get("type") if isinstance(raw, dict) else raw
        except Exception:
            license_value = None
    if isinstance(license_value, str) and license_value:
        component["licenses"] = [{"expression": license_value}]
    components.append(component)

_pkg = json.loads((ROOT / "package.json").read_text())
app_version = _pkg.get("version", "0.0.0")
app_name = _pkg.get("name", "business-phone-inbox")
bom = {
    "bomFormat": "CycloneDX",
    "specVersion": "1.5",
    "version": 1,
    "metadata": {
        "component": {
            "type": "application",
            "bom-ref": f"pkg:npm/{app_name}@{app_version}",
            "name": app_name,
            "version": app_version,
            "purl": f"pkg:npm/{app_name}@{app_version}",
            "publisher": "WCAP Works Inc.",
            "externalReferences": [
                {"type": "vcs", "url": _pkg["repository"]["url"].removeprefix("git+")}
            ],
        },
    },
    "components": components,
}

out = ROOT / "docs" / "sbom.cdx.json"
out.write_text(json.dumps(bom, indent=2) + "\n")
print(f"wrote {out} ({len(components)} components)")
