// The loss setting and its review: six limits, nothing chosen for the user. Synthetic fixtures only.
import assert from "node:assert/strict";

export function checkLossSetting({ render, h, plain, t, LossSetting, RiskChangeDrawer, sgdRow }) {
  const change = from => plain(render(h(RiskChangeDrawer, { open: true, targetName: "Fake", from, to: "LOSS_LIMIT_25", busy: false, error: null, onClose: () => {}, onConfirm: () => {} })));
  assert.match(change(null), /Save 25% as the largest loss .*Largest loss—25%/);
  assert.match(change("LOSS_LIMIT_20"), /Largest loss20%25%/);
  assert.match(change("BALANCED_COMPOUNDING"), /Largest lossEarlier setting25%/, "an earlier setting never looks like a limit");

  // The loss setting: every level in money and percent, what it means, the cash reserve under Details, nothing readable when hidden.
  const known = value => ({ status: "known", value });
  const riskState = (over = {}) => ({ saved: { "longbridge/sg": "LOSS_LIMIT_25" }, revision: {}, allowed: { "longbridge/sg": true }, identity: {}, notices: {}, loading: false, error: null,
    settings: { "longbridge/sg": { reservedCashFloor: known("500"), reservedCashRatio: known("0.05"), brokerEnvironment: known("live"), strategyProfile: { status: "unknown" } } }, ...over });
  const loss = (risk = riskState(), extra = {}) => render(h(LossSetting, { t, book: [sgdRow], account: null, onAccount() {}, risk, mock: false, report: null, hidden: false, onReview() {}, ...extra }));
  const lossText = plain(loss());
  assert.match(lossText, /SGD 58\.50 15% SGD 78\.00 20% SGD 97\.50 25%, now SGD 117\.00 30% SGD 136\.50 35% SGD 156\.00 40%/);
  assert.match(lossText, /In a bad stretch, SGD 390\.00 could show as about SGD 292\.50 for a while/);
  assert.match(lossText, /No signed limit is reported yet, or it could not be read/, "a missing report never looks like a signed limit");
  assert.match(lossText, /Cash reserve 5%, SGD 500/);
  assert.match(loss(), /<input [^>]*value="LOSS_LIMIT_25"[^>]*checked=""|<input [^>]*checked=""[^>]*value="LOSS_LIMIT_25"/);
  assert.equal(lossText.match(/A new limit starts with the next approved run\./g)?.length, 1, "said once");
  // Without a saved limit, or with a setting from before the limits, nothing is chosen for the user.
  const noted = /An earlier setting is saved\. Please choose a limit\./;
  for (const [saved, earlier] of [["CAPITAL_PRESERVATION", true], ["BALANCED_COMPOUNDING", true], ["GROWTH_COMPOUNDING", true], [undefined, false]]) {
    const html = loss(riskState({ saved: saved ? { "longbridge/sg": saved } : {} }));
    assert.equal((html.match(/type="radio"/g) ?? []).length, 6);
    assert.doesNotMatch(html, /checked=""|>Review and save<|, now/, `${saved}: no limit is preselected or marked`);
    assert.equal(noted.test(plain(html)), earlier);
    assert.equal(/No choice is saved for the account yet/.test(plain(html)), !earlier);
    assert.doesNotMatch(plain(html), /Conservative|Balanced|Growth|test only/);
  }
  assert.doesNotMatch(loss(), />Review and save</, "the saved level cannot be saved again");
  assert.match(plain(loss(riskState({ settings: { "longbridge/sg": { reservedCashFloor: { status: "unknown" }, reservedCashRatio: { status: "unknown" }, brokerEnvironment: known("live"), strategyProfile: { status: "unknown" } } } }))), /Cash reserve Strategy default/);
  assert.match(plain(loss(riskState({ settings: {} }))), /Cash reserve Not read/);
  const hiddenLoss = loss(riskState(), { hidden: true });
  assert.ok(/ 25% now /.test(plain(hiddenLoss)) && hiddenLoss.includes("••••") && !/390|97|292|500/.test(plain(hiddenLoss)), "hidden amounts are hidden here too");
  for (const risk of [riskState({ allowed: {} }), riskState({ loading: true })]) {
    const html = loss(risk);
    assert.equal((html.match(/<input [^>]*type="radio"[^>]*disabled=""/g) ?? []).length, 6, "an account that may not change its level offers no choice");
    assert.match(html, /data-blocked="true"/);
  }
  assert.match(plain(loss(riskState(), { book: [{ ...sgdRow, nav: { status: "unknown", reason: "read_failed", observed_at: null } }] })), / 25% now .*100 could show as about 75/, "without a value only percentages are shown");
  assert.match(plain(loss(riskState(), { book: [] })), /There is no account to set this for yet/);
}
