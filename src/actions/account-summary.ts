import streamDeck, {
  action,
  type Action,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent
} from "@elgato/streamdeck";
import { KeyAnimator } from "../core/animator.js";
import type { QuotaStore } from "../core/quota-store.js";
import { renderAccountSummarySvg, svgToDataUri } from "../core/svg-renderer.js";
import type { SummarySettings } from "../core/types.js";

@action({ UUID: "com.haistss.agy-deck.account-summary" })
export class AccountSummaryAction extends SingletonAction<SummarySettings> {
  private readonly animator = new KeyAnimator();

  constructor(private readonly store: QuotaStore) {
    super();
    this.store.subscribe(() => {
      void this.renderAllVisible();
    });
  }

  override async onWillAppear(ev: WillAppearEvent<SummarySettings>): Promise<void> {
    await this.renderAction(ev.action, ev.payload.settings);
    const account = this.store.getAccount(ev.payload.settings.accountId);
    if (account && !this.store.getSnapshot(account.id)) {
      void this.store.refreshAccount(account.id);
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<SummarySettings>): void {
    this.animator.reset(ev.action.id);
  }

  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<SummarySettings>): Promise<void> {
    await this.renderAction(ev.action, ev.payload.settings);
  }

  override async onKeyDown(ev: KeyDownEvent<SummarySettings>): Promise<void> {
    const account = this.store.getAccount(ev.payload.settings.accountId);
    if (!account) {
      await ev.action.showAlert();
      return;
    }
    streamDeck.logger.info(`Account summary refresh triggered for account=${account.id}`);
    this.animator.cancel(ev.action.id);
    const prevSnap = this.store.getSnapshot(account.id);
    await ev.action.setImage(
      svgToDataUri(
        renderAccountSummarySvg({
          account,
          snapshot: prevSnap ?? { accountId: account.id, fetchedAt: Date.now(), status: "loading", groups: [] },
          syncing: true
        })
      )
    );
    const snap = await this.store.refreshAccount(account.id);
    await this.renderAction(ev.action, ev.payload.settings);
    if (snap && snap.status !== "ok" && snap.status !== "no_quota") {
      await ev.action.showAlert();
    }
  }

  private async renderAllVisible(): Promise<void> {
    for (const act of this.actions) {
      const settings = await act.getSettings();
      void this.renderAction(act, settings);
    }
  }

  private async renderAction(act: Action<SummarySettings>, settings: SummarySettings): Promise<void> {
    if (!act.isKey()) return;
    const account = this.store.getAccount(settings.accountId);
    const snapshot = account ? this.store.getSnapshot(account.id) : undefined;

    await act.setTitle("");

    if (!account || !snapshot || snapshot.status !== "ok") {
      this.animator.cancel(act.id);
      await act.setImage(svgToDataUri(renderAccountSummarySvg({ account, snapshot })));
      return;
    }

    const allBuckets = snapshot.groups.flatMap((g) => g.buckets);
    const targetPct = allBuckets.length > 0 ? Math.min(...allBuckets.map((b) => b.remainingPercent)) : 0;

    await this.animator.animateTo(act.id, targetPct, async (pct) => {
      const svg = renderAccountSummarySvg({
        account,
        snapshot,
        overrideMinPct: pct
      });
      await act.setImage(svgToDataUri(svg));
    });
  }
}
