import { fetchAccountUsage } from "../core/quota-store.js";
import { isWslRuntimeReady, provisionWslDistro, validateAccountId, WSL_DISTRO_NAME } from "../core/wsl-runtime.js";

function printHelp(): void {
  console.log(`agy-deck — Cofre DPAPI + Distro WSL2 RAM-only (${WSL_DISTRO_NAME})

Uso:
  bun run setup:wsl            Provisiona/atualiza a distro '${WSL_DISTRO_NAME}' (tmpfs + PTY login)
  bun run agy-deck doctor      Verifica a distro WSL2 '${WSL_DISTRO_NAME}', o binário agy e o isolator
  bun run agy-deck status <id> Consulta cota isolada da conta <id> usando o cofre
`);
}

const [, , cmd, arg] = process.argv;

if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
  printHelp();
} else if (cmd === "setup-wsl") {
  const res = await provisionWslDistro((stage) => console.log(`-> ${stage}`));
  console.log(`Distro '${WSL_DISTRO_NAME}' pronta! agy ${res.version ?? "installed"}`);
} else if (cmd === "doctor") {
  const check = await isWslRuntimeReady();
  console.log("=== agy-deck doctor ===");
  console.log(`WSL Distro: ${WSL_DISTRO_NAME}`);
  console.log(`Status:     ${check.ready ? `OK (agy ${check.version ?? "installed"})` : "NOT READY (clique em Instalar/Atualizar na UI)"}`);
} else if (cmd === "status" && arg) {
  const id = validateAccountId(arg);
  const snap = await fetchAccountUsage({ id, label: id.toUpperCase(), color: "#38bdf8" });
  console.log(`[${snap.accountId}] status=${snap.status}${snap.error ? ` (${snap.error})` : ""}`);
  for (const g of snap.groups) {
    for (const b of g.buckets) {
      console.log(`  ${g.name} | ${b.name} (${b.window}): ${b.remainingPercent}% | reset=${b.resetTime ?? "--"}`);
    }
  }
} else {
  printHelp();
  process.exit(1);
}
