import streamDeck, {
  action,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent
} from "@elgato/streamdeck";
import type { QuotaStore } from "../core/quota-store.js";
import { renderRefreshAllSvg, svgToDataUri } from "../core/svg-renderer.js";

@action({ UUID: "com.haistss.agy-deck.refresh-all" })
export class RefreshAllAction extends SingletonAction {
  constructor(private readonly store: QuotaStore) {
    super();
    this.store.subscribe(() => {
      void this.renderAllVisible();
    });
  }

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    await this.renderAction(ev.action);
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    streamDeck.logger.info("Manual refreshAll triggered");
    await ev.action.setImage(
      svgToDataUri(
        renderRefreshAllSvg({
          totalAccounts: this.store.getSettings().accounts.length,
          errorCount: 0,
          lastUpdatedMs: undefined
        })
      )
    );
    const snaps = await this.store.refreshAll();
    await this.renderAction(ev.action);
    const hasErr = snaps.some((s) => s.status !== "ok");
    if (hasErr) {
      await ev.action.showAlert();
    } else {
      await ev.action.showOk();
    }
  }

  private async renderAllVisible(): Promise<void> {
    for (const act of this.actions) {
      await this.renderAction(act);
    }
  }

  private async renderAction(act: WillAppearEvent["action"]): Promise<void> {
    if (!act.isKey()) return;
    const snapshots = this.store.getAllSnapshots();
    const errorCount = snapshots.filter((s) => s.status === "error" || s.status === "runtime_missing").length;
    const lastUpdatedMs = snapshots.length > 0 ? Math.max(...snapshots.map((s) => s.fetchedAt)) : undefined;

    const svg = renderRefreshAllSvg({
      totalAccounts: this.store.getSettings().accounts.length,
      errorCount,
      lastUpdatedMs
    });

    await act.setTitle("");
    await act.setImage(svgToDataUri(svg));
  }
}
