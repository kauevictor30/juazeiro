import type { ReactNode } from "react";

interface CardProps {
  title: string;
  id: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Card({ title, id, aside, className = "", children }: CardProps) {
  return (
    <section className={`card ${className}`} aria-labelledby={id}>
      <header className="card-head">
        <h2 id={id}>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
