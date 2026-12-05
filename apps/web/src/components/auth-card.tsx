import type { ReactNode } from "react";

export function AuthCard({ title, description, children, footer, width = 400 }: { title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number }) {
  return (
    <div className="w-full" style={{ maxWidth: width }}>
      <div className="rounded-[10px] bg-bg p-8 shadow-card ring-1 ring-line">
        <h1 className="text-[22px] font-bold tracking-[-0.01em]">{title}</h1>
        {description && <p className="mt-1.5 text-sm text-muted">{description}</p>}
        <div className="mt-6">{children}</div>
      </div>
      {footer && <p className="mt-5 text-center text-sm text-muted">{footer}</p>}
    </div>
  );
}
