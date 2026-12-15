import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAnimationFrames } from "./animator.js";
import { formatResetCountdown, parseAgyUsageJson, selectGroupAndBucket } from "./parser.js";
import { isAuthRequiredError, isNoQuotaSummaryError } from "./quota-store.js";
import { renderAccountSummarySvg, renderQuotaTileSvg, renderRefreshAllSvg } from "./svg-renderer.js";
import {
  AGY_ISOLATE_SCRIPT,
  AGY_LOGIN_PTY_SCRIPT,
  buildIsolatedUsageCommand,
  extractStateFromOutput,
  parseWslListOutput,
  validateAccountId
} from "./wsl-runtime.js";

const SAMPLE_AGY_JSON = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-20T01:33:37Z\n",
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit.",
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini 4 Hydrogen",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.72,
              reset_time: "2026-12-20T01:33:37Z"
            }
          ]
        },
        {
          name: "Claude and GPT Models",
          description: "Third-party models",
          buckets: [
            {
              id: "thirdparty-5h",
              name: "5-Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.15,
              reset_time: "2026-12-13T17:00:00Z"
            }
          ]
        }
      ]
    }
  }
});

describe("parseAgyUsageJson", () => {
  it("parses structured agy usage --json output", () => {
    const parsed = parseAgyUsageJson(SAMPLE_AGY_JSON);
    assert.equal(parsed.groups.length, 2);
    assert.equal(parsed.groups[0].shortName, "Gemini");
    assert.equal(parsed.groups[0].buckets[0].remainingPercent, 72);
    assert.equal(parsed.groups[1].shortName, "Claude & GPT");
    assert.equal(parsed.groups[1].buckets[0].remainingPercent, 15);
  });

  it("extracts JSON even when log lines precede it", () => {
    const parsed = parseAgyUsageJson("I1213 info line\n" + SAMPLE_AGY_JSON + "\n");
    assert.equal(parsed.groups.length, 2);
  });
});

describe("selectGroupAndBucket & countdown", () => {
  it("selects by name substring and window", () => {
    const parsed = parseAgyUsageJson(SAMPLE_AGY_JSON);
    const hit = selectGroupAndBucket(parsed.groups, "claude", "5h");
    assert.equal(hit?.group.name, "Claude and GPT Models");
    assert.equal(hit?.bucket.id, "thirdparty-5h");
  });

  it("formats reset countdowns cleanly", () => {
    const base = Date.parse("2026-12-13T12:00:00Z");
    assert.equal(formatResetCountdown("2026-12-15T15:30:00Z", base), "2d 3h");
    assert.equal(formatResetCountdown("2026-12-13T14:25:00Z", base), "2h 25m");
    assert.equal(formatResetCountdown("2026-12-13T12:12:00Z", base), "12m");
    assert.equal(formatResetCountdown("2026-12-13T11:00:00Z", base), "reset");
  });
});

describe("WSL2 container isolator", () => {
  it("validates account ids strictly", () => {
    assert.equal(validateAccountId("Personal_1"), "personal_1");
    assert.throws(() => validateAccountId("../escape"));
    assert.throws(() => validateAccountId("a;rm -rf /"));
    assert.throws(() => validateAccountId(""));
  });

  it("parses UTF-16LE wsl.exe --list --quiet output", () => {
    const utf16Like = "U\0b\0u\0n\0t\0u\0\r\0\n\0a\0g\0y\0-\0d\0e\0c\0k\0\r\0\n\0";
    assert.deepEqual(parseWslListOutput(utf16Like), ["Ubuntu", "agy-deck"]);
  });

  it("builds isolated usage command for Windows WSL2 and Linux", () => {
    const winCmd = buildIsolatedUsageCommand("work", "win32");
    assert.equal(winCmd.program, "wsl.exe");
    assert.deepEqual(winCmd.args, ["-d", "agy-deck", "--", "/usr/local/bin/agy-isolate", "work", "usage", "--json"]);

    const linuxCmd = buildIsolatedUsageCommand("work", "linux");
    assert.equal(linuxCmd.program, "/usr/local/bin/agy-isolate");
    assert.deepEqual(linuxCmd.args, ["work", "usage", "--json"]);
  });

  it("isolates mount, PID, UTS, and IPC namespaces with RAM-only tmpfs", () => {
    assert.ok(AGY_ISOLATE_SCRIPT.includes("unshare --mount --pid --fork --mount-proc --uts --ipc"));
    assert.ok(AGY_ISOLATE_SCRIPT.includes("mount -t tmpfs -o size=64m,mode=0700 tmpfs /root"));
    assert.ok(AGY_ISOLATE_SCRIPT.includes("hostname \"agy-$ACCOUNT_ID\""));
    assert.ok(AGY_LOGIN_PTY_SCRIPT.includes("TIOCSWINSZ"));
  });

  it("extracts refreshed session state block cleanly from stdout", () => {
    const raw = `{"status":"SUCCESS"}\n__AGY_STATE_BEGIN__\nYWJjMTIz\n__AGY_STATE_END__\n`;
    const { cleanStdout, newStateB64 } = extractStateFromOutput(raw);
    assert.equal(cleanStdout, `{"status":"SUCCESS"}`);
    assert.equal(newStateB64, "YWJjMTIz");
  });
});

describe("isAuthRequiredError & SVG renderers", () => {
  it("detects unauthenticated CLI errors and no-quota Enterprise accounts", () => {
    assert.equal(isAuthRequiredError("User is not authenticated. Please log in."), true);
    assert.equal(isAuthRequiredError("ECONNREFUSED 127.0.0.1"), false);
    assert.equal(isNoQuotaSummaryError("agy usage exited with code 1 | Error: no quota summary is available for this account"), true);
    assert.equal(isNoQuotaSummaryError("ECONNREFUSED 127.0.0.1"), false);
  });

  it("renders valid SVG for ok, auth_required, runtime_missing, summary, and refresh", () => {
    const parsed = parseAgyUsageJson(SAMPLE_AGY_JSON);
    const account = { id: "work", label: "TRABALHO", color: "#a855f7" };
    const snapshot = { accountId: "work", fetchedAt: Date.now(), status: "ok" as const, groups: parsed.groups };

    const tile = renderQuotaTileSvg({
      account,
      group: parsed.groups[0],
      bucket: parsed.groups[0].buckets[0],
      snapshot
    });
    assert.ok(tile.includes("72%"));
    assert.ok(tile.includes("TRABALHO"));

    const authTile = renderQuotaTileSvg({
      account,
      snapshot: { accountId: "work", fetchedAt: Date.now(), status: "auth_required", groups: [] }
    });
    assert.ok(authTile.includes("LOGIN"));

    const wslTile = renderQuotaTileSvg({
      account,
      snapshot: { accountId: "work", fetchedAt: Date.now(), status: "runtime_missing", groups: [] }
    });
    assert.ok(wslTile.includes("WSL"));

    const summary = renderAccountSummarySvg({ account, snapshot });
    assert.ok(summary.includes("min 15%"));

    const noQuotaTile = renderQuotaTileSvg({
      account,
      snapshot: { accountId: "work", fetchedAt: Date.now(), status: "no_quota", groups: [] }
    });
    assert.ok(noQuotaTile.includes("∞"));
    assert.ok(noQuotaTile.includes("enterprise"));

    const noQuotaSummary = renderAccountSummarySvg({
      account,
      snapshot: { accountId: "work", fetchedAt: Date.now(), status: "no_quota", groups: [] }
    });
    assert.ok(noQuotaSummary.includes("ENTERPRISE"));
    assert.ok(noQuotaSummary.includes("∞"));

    const refresh = renderRefreshAllSvg({ totalAccounts: 2, errorCount: 0, lastUpdatedMs: Date.now() });
    assert.ok(refresh.includes("2 ok"));
  });

  it("generates smooth ease-out frames counting up and down", () => {
    const up = buildAnimationFrames(0, 100, 10);
    assert.equal(up[up.length - 1], 100);
    assert.ok(up.length >= 6 && up[0] > 0 && up[0] < 100);

    const down = buildAnimationFrames(100, 40, 10);
    assert.equal(down[down.length - 1], 40);
    assert.ok(down[0] < 100 && down[0] > 40);

    assert.deepEqual(buildAnimationFrames(80, 80, 10), [80]);
  });
});
