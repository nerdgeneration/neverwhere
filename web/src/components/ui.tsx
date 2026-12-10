// Small shared building blocks in the game's visual language.

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link } from "react-router-dom";
import type { CharSummary } from "../api";
import { classColor, className } from "../wow";

/** A framed window, like an in-game panel. */
export function Panel({ title, action, children, className: cls = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${cls}`}>
      {(title || action) && (
        <header className="panel-header">
          {title && <h2>{title}</h2>}
          {action}
        </header>
      )}
      <div className="panel-body">{children}</div>
    </section>
  );
}

export function Button({ variant = "primary", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "quiet" }) {
  return <button type="button" {...props} className={`btn btn-${variant} ${props.className ?? ""}`} />;
}

/** A character's name in its class colour, with its level. */
/** `title` is the hover text; without one it is the class name. */
export function CharName({ char, size = "md", title }: { char: CharSummary; size?: "md" | "lg"; title?: string }) {
  return (
    <span className={`char char-${size}`} title={title ?? (className(char.class) || undefined)}>
      <span className="char-level">{char.level ?? "?"}</span>
      <span className="char-name" style={{ color: classColor(char.class) }}>
        {char.name}
      </span>
    </span>
  );
}

export function Avatar({ src, name, size = 40 }: { src: string | null; name: string; size?: number }) {
  const style = { width: size, height: size, fontSize: size * 0.42 };
  return src ? (
    <img className="avatar" src={src} alt="" style={style} loading="lazy" />
  ) : (
    <span className="avatar avatar-fallback" style={style} aria-hidden="true">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

export function BackLink() {
  return (
    <Link to="/" className="back-link">
      <span aria-hidden="true">‹</span> Back to roster
    </Link>
  );
}

/** Full-page message: loading, empty, errors. */
export function Notice({ title, children, tone = "info" }: { title: string; children?: ReactNode; tone?: "info" | "error" }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <h2>{title}</h2>
      {children && <div>{children}</div>}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </div>
  );
}

/** A small, quiet marker for guild officers. */
export function OfficerMark() {
  return (
    <span className="officer-mark" title="Guild officer">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 1l5.5 2v4.6c0 3.3-2.2 5.9-5.5 7.4C4.700 13.500 2.500 10.900 2.500 7.600V3z" />
      </svg>
      <span className="visually-hidden">Officer</span>
    </span>
  );
}
