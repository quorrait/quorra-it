import type { Feature } from "./access";
import type { GatedFeature } from "./plans";

export interface SectionTab { to: string; label: string; f: Feature; gate?: GatedFeature }
export interface Section { id: "sales" | "invoicing" | "team"; label: string; tabs: SectionTab[] }

/** The three menu sections that hold more than one screen. Each screen shows these as plain tabs. */
export const SECTIONS: Section[] = [
  { id: "sales", label: "Sales", tabs: [
    { to: "/leads", label: "Leads", f: "leads" },
    { to: "/estimates", label: "Estimates", f: "estimates" },
    { to: "/pricebook", label: "Price book", f: "pricebook" },
    { to: "/templates", label: "Templates", f: "templates" },
  ] },
  { id: "invoicing", label: "Invoicing", tabs: [
    { to: "/invoices", label: "Invoices", f: "invoices" },
    { to: "/service-plans", label: "Service plans", f: "plans", gate: "service_plans" },
    { to: "/memberships", label: "Memberships", f: "plans", gate: "memberships" },
    { to: "/purchase-orders", label: "Purchase orders", f: "purchase_orders", gate: "purchase_orders" },
  ] },
  { id: "team", label: "Team", tabs: [
    { to: "/team", label: "Team", f: "team" },
    { to: "/timesheets", label: "Timesheets", f: "timesheets", gate: "timesheets" },
    { to: "/reports", label: "Reports", f: "reports", gate: "reports" },
  ] },
];

/** Settings, and the screens that now live inside it. */
export const SETTINGS_ROUTES = ["/settings", "/integrations", "/import", "/export", "/billing", "/support", "/account", "/tap-to-pay"];

const hit = (path: string, to: string) => path === to || path.startsWith(to + "/");
export const sectionOf = (path: string): Section | undefined => SECTIONS.find((s) => s.tabs.some((t) => hit(path, t.to)));
export const inSettings = (path: string) => SETTINGS_ROUTES.some((r) => hit(path, r));
export { hit as routeHit };
