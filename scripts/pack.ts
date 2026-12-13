import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const bundleDir = "com.haistss.agy-deck.sdPlugin";
const manifestPath = join(root, bundleDir, "manifest.json");
const distDir = join(root, "dist");
const outFile = join(distDir, "com.haistss.agy-deck.streamDeckPlugin");

// Auto-bump the 4th version segment so Elgato Stream Deck upgrades in-place on double-click
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { Version: string };
const parts = (manifest.Version || "0.1.0.0").split(".").map((n) => Number.parseInt(n, 10) || 0);
while (parts.length < 4) parts.push(0);
parts[3] += 1;
manifest.Version = parts.slice(0, 4).join(".");
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`Bumped manifest Version -> ${manifest.Version}`);

mkdirSync(distDir, { recursive: true });
if (existsSync(outFile)) rmSync(outFile);

if (process.platform === "win32") {
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${bundleDir}' -DestinationPath '${outFile}.zip' -Force; Move-Item -Force '${outFile}.zip' '${outFile}'`
    ],
    { cwd: root, stdio: "inherit" }
  );
} else {
  // Use Python's built-in zipfile so it works identically on Linux/macOS without requiring `zip` binary
  execFileSync(
    "python3",
    [
      "-c",
      `
import os, zipfile
out_file = ${JSON.stringify(outFile)}
bundle_dir = ${JSON.stringify(bundleDir)}
skip_dirs = {"runtime", "logs"}
with zipfile.ZipFile(out_file, "w", zipfile.ZIP_DEFLATED) as zf:
    for dirpath, dirnames, filenames in os.walk(bundle_dir):
        dirnames[:] = [d for d in dirnames if d not in skip_dirs]
        for fname in filenames:
            full = os.path.join(dirpath, fname)
            zf.write(full, full)
print("Packed:", out_file)
`
    ],
    { cwd: root, stdio: "inherit" }
  );
}
