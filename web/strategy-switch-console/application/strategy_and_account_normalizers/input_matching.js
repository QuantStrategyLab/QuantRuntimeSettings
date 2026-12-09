// Pure input-matching helpers shared by Durable Object account settings and
// Worker switch input validation without coupling runtime_instances -> worker.
import { DEFAULT_VARIABLE_SCOPES as DEFAULT_VARIABLE_SCOPE } from "../../config.js";

export function resolvedVariableScope(value, inputs) {
  const text = String(value || "").trim();
  if (!text || text === "default") return defaultInputValue("variable_scope", inputs);
  return text;
}

export function accountOptionMatchesInputs(option, inputs) {
  if (option.target_name !== inputs.target_name) return false;
  const fields = [
    "account_selector",
    "deployment_selector",
    "account_scope",
    "service_name",
    "github_environment",
    "variable_scope",
  ];
  for (const field of fields) {
    if (field === "variable_scope") {
      if (resolvedVariableScope(option[field], inputs) !== resolvedVariableScope(inputs[field], inputs)) {
        return false;
      }
      continue;
    }
    const expected = option[field] || "";
    const actual = inputs[field] || "";
    if (expected && actual !== expected) return false;
    if (!expected && actual && !["default", "auto", defaultInputValue(field, inputs)].includes(actual)) return false;
  }
  return true;
}

export function defaultInputValue(field, inputs) {
  const platform = inputs.platform;
  const targetName = inputs.target_name;
  if (field === "variable_scope") return DEFAULT_VARIABLE_SCOPE[platform] || "repository";
  if (field === "plugin_mode") return "none";
  if (field === "deployment_selector") {
    if (platform === "firstrade") return "firstrade";
    if (platform === "qmt") return "qmt";
    return ["sg", "hk", "paper"].includes(targetName.toLowerCase()) ? targetName.toUpperCase() : targetName;
  }
  if (field === "account_scope") {
    if (platform === "firstrade") return "US";
    if (platform === "qmt") return "CN";
    return inputs.deployment_selector || defaultInputValue("deployment_selector", inputs);
  }
  if (field === "account_selector") {
    if (platform === "firstrade") return "firstrade";
    if (platform === "qmt") return "qmt";
    return inputs.account_scope || defaultInputValue("account_scope", inputs);
  }
  if (field === "github_environment") {
    const variableScope = inputs.variable_scope === "default"
      ? defaultInputValue("variable_scope", inputs)
      : inputs.variable_scope;
    if (variableScope !== "environment") return "";
    return platform === "longbridge" ? `longbridge-${targetName.toLowerCase()}` : targetName;
  }
  if (field === "service_name") {
    if (platform === "schwab") return "charles-schwab-quant-service";
    if (platform === "firstrade") return "firstrade-quant-service";
    if (platform === "qmt") return "qmt-quant-service";
    if (platform === "longbridge") return `longbridge-quant-${targetName.toLowerCase()}-service`;
    if (platform === "ibkr") return `interactive-brokers-${targetName.toLowerCase()}-service`;
  }
  return "";
}
