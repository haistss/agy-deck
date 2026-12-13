import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { QuotaStore } from "../core/quota-store.js";
import {
  renderAccountSummarySvg,
  renderQuotaTileSvg,
  renderRefreshAllSvg,
  svgToDataUri
} from "../core/svg-renderer.js";

const outDir = join(process.cwd(), "preview");
mkdirSync(outDir, { recursive: true });

const store = new QuotaStore();
const snapshots = await store.refreshAll();
const accounts = store.getSettings().accounts;

for (const snap of snapshots) {
  console.log(`[${snap.accountId}] status=${snap.status}${snap.error ? ` (${snap.error})` : ` groups=${snap.groups.length}`}`);
}

const tiles: string[] = [];
for (let row = 0; row < 4; row++) {
  const account = accounts[row];
  if (!account) {
    for (let col = 0; col < 8; col++) {
      if (row === 3 && col === 7) {
        const refreshSvg = renderRefreshAllSvg({
          totalAccounts: accounts.length,
          errorCount: snapshots.filter((s) => s.status === "error").length,
          lastUpdatedMs: Date.now()
        });
        tiles.push(`<img src="${svgToDataUri(refreshSvg)}" alt="Refresh All" />`);
      } else {
        tiles.push(`<div class="empty">${row * 8 + col + 1}</div>`);
      }
    }
    continue;
  }

  const snap = store.getSnapshot(account.id);
  const summarySvg = renderAccountSummarySvg({ account, snapshot: snap });
  tiles.push(`<img src="${svgToDataUri(summarySvg)}" alt="${account.label} Summary" />`);

  const pairs = (snap?.groups ?? []).flatMap((g) => g.buckets.map((b) => ({ group: g, bucket: b })));
  for (let col = 1; col < 8; col++) {
    if (row === 3 && col === 7) {
      const refreshSvg = renderRefreshAllSvg({
        totalAccounts: accounts.length,
        errorCount: snapshots.filter((s) => s.status === "error").length,
        lastUpdatedMs: Date.now()
      });
      tiles.push(`<img src="${svgToDataUri(refreshSvg)}" alt="Refresh All" />`);
      continue;
    }
    const pair = pairs[col - 1];
    if (pair) {
      const tileSvg = renderQuotaTileSvg({ account, group: pair.group, bucket: pair.bucket, snapshot: snap });
      tiles.push(`<img src="${svgToDataUri(tileSvg)}" alt="${pair.group.name}" />`);
    } else {
      tiles.push(`<div class="empty">${row * 8 + col + 1}</div>`);
    }
  }
}

const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>AGY Deck — Stream Deck XL Preview</title>
  <style>
    body { background: #020617; color: #e2e8f0; font-family: Inter, Segoe UI, sans-serif; padding: 32px; }
    .deck { display: grid; grid-template-columns: repeat(8, 108px); gap: 12px; background: #111827; padding: 20px; border-radius: 20px; width: fit-content; }
    .deck img { width: 108px; height: 108px; border-radius: 14px; display: block; }
    .empty { width: 108px; height: 108px; border-radius: 14px; background: #0f172a; border: 1px dashed #334155; display: flex; align-items: center; justify-content: center; color: #475569; font-size: 12px; }
  </style>
</head>
<body>
  <div class="deck">${tiles.join("\n")}</div>
</body>
</html>`;

const htmlPath = join(outDir, "streamdeck-xl.html");
writeFileSync(htmlPath, html, "utf8");
console.log(`Preview generated at: ${htmlPath}`);
