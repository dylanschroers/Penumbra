import type { ReactNode } from "react";

export function Panel({
  kicker,
  label,
  onClose,
  children,
}: {
  kicker: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <aside className="um__inspector" aria-label={label}>
      <header className="um__inspector-head">
        <span className="um__inspector-kicker">{kicker}</span>
        <button type="button" aria-label="Close details" onClick={onClose}>
          ×
        </button>
      </header>
      {children}
    </aside>
  );
}
