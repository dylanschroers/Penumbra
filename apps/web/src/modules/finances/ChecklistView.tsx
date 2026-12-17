import {
  CHECKLIST,
  nextStep,
  progress,
  type Section,
  type Step,
  stepStatus,
} from "./checklist";
import { useFinancesState } from "./state";

function StepRow({ step, isNext }: { step: Step; isNext: boolean }) {
  const { checks } = useFinancesState();
  const status = stepStatus(step, checks.marks);
  const mark = (s: "done" | "skipped" | null) =>
    void checks.mark([step.key], s);
  return (
    <li
      className={`fin__step${status ? " fin__step--closed" : ""}${isNext ? " fin__step--next" : ""}`}
    >
      {step.who === "you" ? (
        <input
          type="checkbox"
          aria-label={step.title}
          checked={status === "done"}
          onChange={(e) => mark(e.target.checked ? "done" : null)}
        />
      ) : (
        <input
          type="checkbox"
          aria-label={step.title}
          checked={status === "done"}
          disabled
        />
      )}
      <span className="fin__row-main">
        <span className="fin__payee">
          {isNext && <span className="fin__step-tag">Next</span>}
          {step.who === "claude" && (
            <span className="fin__step-tag fin__step-tag--claude">Claude</span>
          )}
          {step.title}
          {status === "skipped" && (
            <span className="fin__muted"> · skipped</span>
          )}
          {step.who === "claude" && step.shipped && (
            <span className="fin__muted"> · shipped in {step.shipped}</span>
          )}
        </span>
        <span className="fin__sub">{step.detail}</span>
      </span>
      {step.who === "you" && (
        <button
          type="button"
          className="fin__link"
          onClick={() => mark(status === "skipped" ? null : "skipped")}
        >
          {status === "skipped" ? "Undo skip" : "Skip"}
        </button>
      )}
    </li>
  );
}

function SectionBlock({
  section,
  next,
}: {
  section: Section;
  next: Step | null;
}) {
  const { checks } = useFinancesState();
  const mine = section.steps.filter((s) => s.who === "you");
  const allSkipped =
    mine.length > 0 && mine.every((s) => checks.marks[s.key] === "skipped");
  return (
    <section className="fin__steps-section" aria-label={section.title}>
      <header className="fin__steps-head">
        <h4 className="fin__label fin__steps-title">{section.title}</h4>
        {section.book && (
          <button
            type="button"
            className="fin__link"
            onClick={() =>
              void checks.mark(
                mine
                  .filter((s) => checks.marks[s.key] !== "done")
                  .map((s) => s.key),
                allSkipped ? null : "skipped",
              )
            }
          >
            {allSkipped ? "Undo skip book" : "Skip book"}
          </button>
        )}
      </header>
      <ul className="fin__steps">
        {section.steps.map((step) => (
          <StepRow key={step.key} step={step} isNext={step === next} />
        ))}
      </ul>
    </section>
  );
}

export function ChecklistView() {
  const { checks } = useFinancesState();
  const next = nextStep(checks.marks);
  const { finished, total } = progress(checks.marks);
  const waiting = CHECKLIST.flatMap((s) => s.steps).filter(
    (s) => s.who === "claude" && !s.shipped,
  ).length;
  return (
    <section className="fin__list" aria-label="Checklist">
      <p className="fin__sub">
        Plan 1: turn sign-up bonuses into cash. {finished} of {total} steps
        finished. {next ? `Next: ${next.title}.` : "All yours are done."}
        {waiting > 0 && ` ${waiting} waiting on Claude.`}
      </p>
      {CHECKLIST.map((section) => (
        <SectionBlock key={section.key} section={section} next={next} />
      ))}
    </section>
  );
}
