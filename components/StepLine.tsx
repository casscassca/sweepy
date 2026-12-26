"use client";
import { stateLine } from "@/lib/two-step";

/** A two-step chore's state, plus Skip on an open step 1. */
export default function StepLine({
  task,
  step,
  done,
  onSkip,
}: {
  task: Parameters<typeof stateLine>[0];
  step?: number;
  done?: boolean;
  onSkip?: () => void;
}) {
  return (
    <>
      <span className="text-xs" style={{ color: "var(--text3)" }}>{stateLine(task)}</span>
      {step === 1 && !done && onSkip && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onSkip(); }}
          className="text-xs font-medium px-2 py-1 rounded-lg"
          style={{ color: "var(--text2)", border: "1px solid var(--border)" }}
        >
          Skip
        </button>
      )}
    </>
  );
}
