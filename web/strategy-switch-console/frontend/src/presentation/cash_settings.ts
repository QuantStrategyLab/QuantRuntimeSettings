// Reserved cash, DCA and settings editor presentation helpers.
export function preferenceDirty(saved: unknown, draft: unknown): boolean {
  const left = typeof saved === "string" ? saved : "";
  const right = typeof draft === "string" ? draft : "";
  return left !== right;
}

export function cashDraftDirty(draft: { floorTouched?: boolean; clearFloor?: boolean; ratioTouched?: boolean; clearRatio?: boolean; cashMode?: string } | null | undefined): boolean {
  return draft?.floorTouched === true || draft?.clearFloor === true || draft?.ratioTouched === true || draft?.clearRatio === true || (typeof draft?.cashMode === "string" && draft.cashMode !== "");
}

export function decimalUnitRatio(value: string): string | null {
  if (typeof value !== "string" || value.length > 32 || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return null;
  const [whole, frac = ""] = value.split(".");
  if (whole === "0") return value;
  if (whole === "1" && (frac === "" || /^0+$/.test(frac))) return value;
  return null;
}

export function percentTextToRatio(text: string): string | null {
  const trimmed = text.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const wholeNorm = whole.replace(/^0+(?=\d)/, "") || "0";
  if (wholeNorm.length > 3 || (wholeNorm.length === 3 && wholeNorm !== "100")) return null;
  if (wholeNorm === "100" && /[1-9]/.test(frac)) return null;
  const digits = `${wholeNorm}${frac}`.replace(/^0+(?=\d)/, "") || "0";
  const places = frac.length + 2;
  const padded = digits.padStart(places + 1, "0");
  const point = padded.length - places;
  const head = padded.slice(0, point).replace(/^0+(?=\d)/, "") || "0";
  const tail = padded.slice(point).replace(/0+$/, "");
  return decimalUnitRatio(tail ? `${head}.${tail}` : head);
}

export function ratioTextToPercent(ratio: string): string {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(ratio)) return "";
  const [whole, frac = ""] = ratio.split(".");
  const digits = `${whole}${frac}`;
  const point = whole.length + 2;
  const padded = digits.padEnd(point, "0");
  const head = padded.slice(0, point).replace(/^0+(?=\d)/, "") || "0";
  const tail = padded.slice(point).replace(/0+$/, "");
  return tail ? `${head}.${tail}` : head;
}

export type ReservedCashMode = "inherit" | "floor" | "ratio" | "both" | "saved";

export function reservedCashEditor(
  overrides: Record<string, unknown> | null | undefined,
  draft: { cashMode?: string; floor?: string; clearFloor?: boolean; percent?: string; ratio?: string },
): { mode: ReservedCashMode; floor: string; ratio: string; percent: string } {
  const chosen = draft?.cashMode;
  if (chosen === "inherit" || chosen === "floor" || chosen === "ratio" || chosen === "both") {
    return {
      mode: chosen,
      floor: draft.clearFloor ? "" : (draft.floor || ""),
      ratio: draft.ratio || "",
      percent: draft.percent || ratioTextToPercent(draft.ratio || ""),
    };
  }
  const source = overrides || {};
  const hasFloor = Object.prototype.hasOwnProperty.call(source, "reserved_cash_floor");
  const hasRatio = Object.prototype.hasOwnProperty.call(source, "reserved_cash_ratio");
  const floor = typeof source.reserved_cash_floor === "string" ? source.reserved_cash_floor : "";
  const ratio = typeof source.reserved_cash_ratio === "string" ? source.reserved_cash_ratio : "";
  const percent = hasRatio ? ratioTextToPercent(ratio) : "";
  if (!hasFloor && !hasRatio) return { mode: "inherit", floor: "", ratio: "", percent: "" };
  if (hasFloor && hasRatio && ratio === "0" && floor !== "0") return { mode: "floor", floor, ratio, percent: "0" };
  if (hasFloor && hasRatio && floor === "0" && ratio !== "0") return { mode: "ratio", floor, ratio, percent };
  if (hasFloor && hasRatio && floor !== "0" && ratio !== "0") return { mode: "both", floor, ratio, percent };
  return { mode: "saved", floor: hasFloor ? floor : "", ratio: hasRatio ? ratio : "", percent };
}

export function readOnlyLayerState(field: unknown): "on" | "off" | "unknown" {
  if (!field || typeof field !== "object" || Array.isArray(field)) return "unknown";
  const record = field as { status?: unknown; value?: unknown };
  if (record.status !== "known" || typeof record.value !== "boolean") return "unknown";
  return record.value ? "on" : "off";
}

export function dcaSettingsReadout(effective: unknown): null | { label: "当前设置"; mode: "定额定投" | "智能定投" | "未核实"; amount: string } {
  if (!effective || typeof effective !== "object" || Array.isArray(effective)) return null;
  const record = effective as { dca_mode?: unknown; dca_base_investment_usd?: unknown };
  if (!record.dca_mode && !record.dca_base_investment_usd) return null;
  const mode = knownText(record.dca_mode);
  const amount = knownText(record.dca_base_investment_usd);
  const numeric = Number(amount);
  return {
    label: "当前设置",
    mode: mode === "fixed" ? "定额定投" : mode === "smart" ? "智能定投" : "未核实",
    amount: amount && Number.isFinite(numeric) && numeric > 0 ? amount : "未核实",
  };
}

function knownText(field: unknown): string {
  if (!field || typeof field !== "object" || Array.isArray(field)) return "";
  const record = field as { status?: unknown; value?: unknown };
  if (record.status !== "known" || typeof record.value !== "string") return "";
  return record.value.trim();
}

export function reservedCashAmount(field: unknown): string | null {
  if (!field || typeof field !== "object" || Array.isArray(field)) return null;
  const record = field as { status?: unknown; value?: unknown };
  if (record.status !== "known" || typeof record.value !== "string" || record.value === "") return null;
  return record.value;
}

export function accountRouteId(platform: string, key: string): string {
  return `${platform}:${key}`;
}
