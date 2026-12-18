import type { GateStatus } from "@/engine";

const TEXT: Record<GateStatus, string> = {
  pass: "pass",
  flag: "flag",
  refer: "refer",
  fail: "stop",
  need_data: "need data",
  not_reached: "not reached",
};

export function StatusChip({ status }: { status: GateStatus }) {
  return <span className={`chip chip-${status}`}>{TEXT[status]}</span>;
}

export function RuleChip({ id, version }: { id: string; version: number }) {
  return (
    <span className="rule-chip" title={`Rule ${id}, version ${version}`}>
      {id} v{version}
    </span>
  );
}
