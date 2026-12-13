import streamDeck from "@elgato/streamdeck";
import { AccountSummaryAction } from "./actions/account-summary.js";
import { QuotaTileAction } from "./actions/quota-tile.js";
import { RefreshAllAction } from "./actions/refresh-all.js";
import { QuotaStore } from "./core/quota-store.js";
import type { GlobalDeckSettings } from "./core/types.js";
import { DeckUiBridge } from "./core/ui-bridge.js";

streamDeck.logger.setLevel("info");

const store = new QuotaStore();
const uiBridge = new DeckUiBridge(store);

streamDeck.settings.onDidReceiveGlobalSettings<Partial<GlobalDeckSettings>>((ev) => {
  if (ev.settings && (Array.isArray(ev.settings.accounts) || ev.settings.pollIntervalSec)) {
    store.updateSettings(ev.settings);
    void uiBridge.pushState();
  }
});

streamDeck.ui.onSendToPlugin((ev) => {
  void uiBridge.handleCommand(ev.payload);
});

streamDeck.actions.registerAction(new QuotaTileAction(store));
streamDeck.actions.registerAction(new AccountSummaryAction(store));
streamDeck.actions.registerAction(new RefreshAllAction(store));

streamDeck.connect().then(async () => {
  const globalSettings = await streamDeck.settings.getGlobalSettings<Partial<GlobalDeckSettings>>();
  if (globalSettings && (Array.isArray(globalSettings.accounts) || globalSettings.pollIntervalSec)) {
    store.updateSettings(globalSettings);
  }
  await uiBridge.init();
  store.startPolling();
});
