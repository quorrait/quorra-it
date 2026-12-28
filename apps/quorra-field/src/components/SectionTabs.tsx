import { Link, useLocation } from "react-router-dom";
import { useData } from "../lib/app";
import { routeHit, sectionOf } from "../lib/navSections";
import { Icon } from "./ui";

/** Plain tabs for the screens inside Sales, Invoicing and Team. */
export default function SectionTabs() {
  const { pathname } = useLocation();
  const { can, allows } = useData();
  const section = sectionOf(pathname);
  if (!section || !section.tabs.some((t) => t.to === pathname)) return null;
  const tabs = section.tabs.filter((t) => can(t.f));
  if (tabs.length < 2) return null;
  return (
    <nav className="sec-tabs" aria-label={section.label}>
      {tabs.map((t) => (
        <Link key={t.to} to={t.to} className={`sec-tab${routeHit(pathname, t.to) ? " on" : ""}`} aria-current={routeHit(pathname, t.to) ? "page" : undefined}>
          {t.label}
          {t.gate && !allows(t.gate) && <span className="sec-lock">{Icon.lock}</span>}
        </Link>
      ))}
    </nav>
  );
}
