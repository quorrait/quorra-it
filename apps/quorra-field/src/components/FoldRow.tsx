import type { ReactNode } from "react";

/** A settings group that stays folded until it is opened. Wraps an existing card without changing it. */
export default function FoldRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <details className="card fold fold-row">
      <summary><span><span className="tt">{title}</span>{hint && <span className="ts">{hint}</span>}</span></summary>
      <div className="fold-body stack">{children}</div>
    </details>
  );
}
