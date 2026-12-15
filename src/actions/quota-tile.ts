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
import { selectGroupAndBucket } from "../core/parser.js";
import type { QuotaStore } from "../core/quota-store.js";
import { renderQuotaTileSvg, svgToDataUri } from "../core/svg-renderer.js";
import type { QuotaTileSettings } from "../core/types.js";

@action({ UUID: "com.haistss.agy-deck.quota" })
export class QuotaTileAction extends SingletonAction<QuotaTileSettings> {
  private readonly animator = new KeyAnimator();

  constructor(private readonly store: QuotaStore) {
    super();
    this.store.subscribe(() => {
      void this.renderAllVisible();
    });
  }

  override async onWillAppear(ev: WillAppearEvent<QuotaTileSettings>): Promise<void> {
    await this.renderAction(ev.action, ev.payload.settings);
    const account = this.store.getAccount(ev.payload.settings.accountId);
    if (account && !this.store.getSnapshot(account.id)) {
      void this.store.refreshAccount(account.id);
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<QuotaTileSettings>): void {
    this.animator.reset(ev.action.id);
  }

  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<QuotaTileSettings>): Promise<void> {
    await this.renderAction(ev.action, ev.payload.settings);
  }

  override async onKeyDown(ev: KeyDownEvent<QuotaTileSettings>): Promise<void> {
    const account = this.store.getAccount(ev.payload.settings.accountId);
    if (!account) {
      await ev.action.showAlert();
      return;
    }
    streamDeck.logger.info(`Manual refresh triggered for account=${account.id}`);
    this.animator.cancel(ev.action.id);
    const prevSnap = this.store.getSnapshot(account.id);
    const prevSel = prevSnap
      ? selectGroupAndBucket(prevSnap.groups, ev.payload.settings.groupSelector, ev.payload.settings.bucketSelector)
      : null;

    // Discreet sync indicator keeping current numbers visible
    await ev.action.setImage(
      svgToDataUri(
        renderQuotaTileSvg({
          account,
          group: prevSel?.group,
          bucket: prevSel?.bucket,
          snapshot: prevSnap ?? { accountId: account.id, fetchedAt: Date.now(), status: "loading", groups: [] },
          customTitle: ev.payload.settings.customTitle,
          hideModel: ev.payload.settings.hideModel,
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

  private async renderAction(act: Action<QuotaTileSettings>, settings: QuotaTileSettings): Promise<void> {
    if (!act.isKey()) return;
    const account = this.store.getAccount(settings.accountId);
    const snapshot = account ? this.store.getSnapshot(account.id) : undefined;
    const selected = snapshot ? selectGroupAndBucket(snapshot.groups, settings.groupSelector, settings.bucketSelector) : null;

    await act.setTitle("");

    if (!account || !snapshot || snapshot.status !== "ok" || !selected) {
      this.animator.cancel(act.id);
      const svg = renderQuotaTileSvg({
        account,
        group: selected?.group,
        bucket: selected?.bucket,
        snapshot,
        customTitle: settings.customTitle
      });
      await act.setImage(svgToDataUri(svg));
      return;
    }

    const { group, bucket } = selected;
    await this.animator.animateTo(act.id, bucket.remainingPercent, async (pct) => {
      const svg = renderQuotaTileSvg({
        account,
        group,
        bucket: { ...bucket, remainingPercent: pct, remainingFraction: pct / 100 },
        snapshot,
        customTitle: settings.customTitle,
        hideModel: settings.hideModel
      });
      await act.setImage(svgToDataUri(svg));
    });
  }
}
