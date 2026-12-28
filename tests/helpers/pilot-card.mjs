// One real pilot card without account, risk or overview reads.
import { renderToStaticMarkup, NOW, plain, mod, feRequire } from "./desk-home-harness.mjs";

/** What is on screen while every fold is closed. */
export const seen = html => plain(html.replace(/<details[\s\S]*?<\/details>/g, ""));

/** Runs the real handlers of one card. */
export function pilotCard(service, post, ops, record, readOnly = false, extra = {}) {
  globalThis.__api = { postJson: post };
  globalThis.__hooks = { i: 0, vals: [], effects: [] };
  const card = mod.exports.PilotCards({ nowIso: NOW, session: "open", refreshToken: 0, readOnly }).props.children.find(item => item.props.service === service);
  globalThis.__hooks = { i: 0, vals: [], effects: [] };
  const render = () => {
    globalThis.__hooks.i = 0;
    return card.type({ ...card.props, ops, record, reload() {}, ...extra });
  };
  const nodes = element => ["StopHistory", "IntradayCard"].includes(element?.type?.name) ? nodes(element.type(element.props)) : !element?.props ? [] :
    [element, ...feRequire("react").Children.toArray(element.props.children).flatMap(nodes)];
  const findAll = label => nodes(render()).filter(n => n.type === "button" && n.props.children === label);
  const find = label => findAll(label)[0];
  const dialog = () => nodes(render()).find(n => n.props.confirmLabel)?.props;
  const prompt = label => { find(label).props.onClick(); return dialog(); };
  const checkbox = () => nodes(render()).find(n => n.props.type === "checkbox")?.props;
  const html = () => renderToStaticMarkup(render());
  return { find, findAll, prompt, dialog, checkbox, html, text: () => plain(html()) };
}
