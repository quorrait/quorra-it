// Field names are snake_case so they map 1:1 to the Supabase tables.
import type { ReportSnapshot } from "./healthReport";

export type JobStatus = "scheduled" | "in_progress" | "completed" | "canceled";
export type InvoiceStatus = "draft" | "sent" | "paid" | "void";
export type PayMethod = "card" | "cash" | "check" | "other";

export interface Business {
  name: string;
  phone: string;
  email: string;
  tax_rate: number | null; // percent, e.g. 7.75. Null and 0 both mean no sales tax.
  qbo_connected: boolean;
  qbo_company: string | null;
  qbo_deposit_account?: string | null; // QuickBooks account payments are deposited into (blank = Undeposited Funds)
  qbo_deposit_name?: string | null;
  qbo_imported_at?: string | null; // when we first pulled their QuickBooks history in
  invoice_next?: number | null; // the next invoice number to use, set by the business
  stripe_connected: boolean;
  terminal_location_id?: string | null; // Stripe Terminal location for Tap to Pay, set by the server
  logo: string | null; // small data URL shown on printed invoices/estimates
  lead_key?: string | null; // public key for the website lead form
  portal_slug?: string | null; // short public name for Manage my plan, /p/this-value
  calendar_token?: string | null; // private link for the all-jobs phone calendar feed
  state?: string | null; // two-letter state, used by the local price guide
  address?: string; // mailing address shown on invoices
  doc_settings?: DocSettings; // invoice and estimate layout
  yelp_url?: string; // Yelp review link, also used by "Ask for a review"
  review_url?: string; // Google review link, used by "Ask for a review"
  lead_form?: LeadFormSettings; // website request form wording and fields
  email_templates?: Record<string, unknown> | null; // wording per email, plus _style (look and colors)
  role_access?: Partial<Record<string, string[]>> | null; // owner-set screen access per role
  text_number?: string; // business number shown to customers; not the number texts are sent from
  quo_connected?: boolean; // Quo number is connected; set from quo_public_status(), not a business column
  quo_phone_number?: string; // that Quo number, E.164
  vendors?: Vendor[]; // preset vendors for purchase orders
  pay_period?: PayPeriod; // how timesheets are grouped
  reminders?: { customer_hours?: number; team_hours?: number }; // hours before a visit; 0 = off
  notify_email?: string; // who is emailed when something is booked or moved
  notify_phone?: string;
  hours?: BusinessHours; // open hours for customer scheduling
  online_booking?: OnlineBooking; // public booking page: job types, techs, hours
  gcal_connected?: boolean;
  gcal_calendar_id?: string | null;
  gcal_calendar_name?: string | null;
  feature_overrides?: string[]; // server-set extra feature keys; the plan and seat count stay as they are
  visit_closeout_enabled?: boolean; // ask Report Card left and Care Plan offered when a job is completed. Default on.
  visit_closeout_required?: boolean; // both answers required before the job can be completed
}
export interface Vendor { name: string; phone?: string; email?: string }
export interface PayPeriod { type?: "weekly" | "biweekly" | "semimonthly" | "monthly" | "custom"; anchor?: string; from?: string; to?: string } // anchor: a date a period starts on (weekly/biweekly)
export interface DayHours { open: boolean; start: string; end: string } // "08:00" 24h
export interface BusinessHours { days?: DayHours[]; job_minutes?: number; buffer_minutes?: number; notice_hours?: number; max_days?: number; tz?: string } // days[0] = Sunday
export interface ScreeningQuestion {
  id: string;
  question: string;
  stop_on?: "yes" | "no" | null;
  stop_message?: string;
}
export interface OnlineBooking {
  enabled?: boolean;
  job_type_ids?: string[];
  member_ids?: string[];
  hours?: BusinessHours | null;
  allowed_zips?: string[]; // 5-digit ZIPs. When non-empty, the public booking page asks for a ZIP first.
  out_of_area_message?: string; // shown when the ZIP is outside allowed_zips
  screening_questions?: ScreeningQuestion[]; // yes/no questions; stop_on ends the booking
  next_working_day_only?: boolean; // never offer same-day slots
  arrival_window_minutes?: number; // e.g. 120 for 8:00 AM – 10:00 AM windows. 0 or omitted keeps exact times.
  daily_limit?: number | null; // max online bookings per calendar day in the business timezone
  alert_member_ids?: string[]; // team_member IDs notified on new bookings and website leads
  signal_email?: string; // email that receives booking.created / moved / canceled signals
  webhook_url?: string; // optional public HTTPS URL posted booking signals
}

export type BookingReviewStatus = "pending" | "approved" | "declined";

export interface Customer {
  id: string;
  portal_token?: string;
  name: string; // trim(first_name + " " + last_name). Kept for search, jobs, quotes, invoices, and exports.
  first_name?: string;
  last_name?: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  flag?: "" | "caution" | "blocked"; // caution = be careful, blocked = do not serve
  flag_note?: string; // what the problem was
  quo_contact_id?: string | null; // Quo contact id, written by the server. Saves do not send it.
}

export interface Job {
  id: string;
  customer_id: string;
  title: string;
  description: string;
  address: string;
  status: JobStatus;
  start_at: string | null; // ISO. Null when the visit is not on the calendar yet.
  end_at: string | null; // ISO
  unscheduled?: boolean;
  assigned_to: string;
  gcal_event_id?: string | null;
  started_at?: string | null; // when the tech pressed Start job
  actual_minutes?: number | null; // time it really took, entered at completion
  en_route_at?: string | null; en_route_lat?: number | null; en_route_lng?: number | null; // "On my way" check-in
  arrived_at?: string | null; arrived_lat?: number | null; arrived_lng?: number | null; // "Arrived" check-in
  job_type_id?: string | null; // optional contractor-defined type. Missing on older jobs.
  report_card_left?: boolean | null;
  care_plan_offered?: boolean | null;
  private_notes?: string; // internal only. Never shown to the customer.
  arrival_window_end?: string | null; // end of the customer's chosen arrival window
  intake_answers?: IntakeAnswer[];
  attachments?: BookingAttachment[];
  booking_review_status?: BookingReviewStatus | null;
  booking_reviewed_by?: string | null;
  booking_reviewed_at?: string | null;
  claimed_by?: string | null;
  claimed_by_name?: string | null;
  claimed_at?: string | null;
}

export interface IntakeAnswer { id: string; question: string; answer: string }
export interface BookingAttachment { path: string; name: string; content_type: string; size: number }

export interface LineItem {
  description: string;
  qty: number;
  unit_cents: number;
  price_item_id?: string;
  category?: PriceCategory;
  /** Price before member pricing, in cents. */
  list_unit_cents?: number;
  /** "Member price" or "10% member discount" when member pricing changed this line. */
  member_label?: string;
  /** The office typed this price. Member rules leave it alone. */
  price_override?: boolean;
}

export type TierId = "good" | "better" | "best";
/** One office-only priced option. The customer is sent a single option and never sees the other two. */
export interface Tier {
  id: TierId;
  name?: string; // shown to the tech; defaults to Good, Better or Best
  summary: string; // short line under the option name, like "Get it working"
  items: LineItem[];
  image?: string; // optional photo for this option, shown in the office and on the sent quote
}

export interface Invoice {
  id: string;
  number: number;
  customer_id: string;
  job_id: string | null;
  status: InvoiceStatus;
  items: LineItem[];
  tax_rate: number; // percent applied to this invoice
  issued_at: string; // ISO
  due_at: string; // ISO
  qbo_id: string | null;
  qbo_hash?: string | null; // fingerprint of what QuickBooks last received
  notes?: string; // terms / message printed on the invoice
  deposit_cents?: number; // deposit requested on this invoice
}

export interface Payment {
  id: string;
  invoice_id: string;
  amount_cents: number;
  method: PayMethod;
  paid_at: string; // ISO
  qbo_id?: string | null; // set once the payment is in QuickBooks
}

export type New<T> = Omit<T, "id"> & { id?: string };

/* ---------------- Sales ---------------- */

export type EstimateStatus = "draft" | "sent" | "approved" | "declined";
export interface Estimate {
  id: string;
  number: number;
  customer_id: string;
  title: string;
  status: EstimateStatus;
  items: LineItem[];
  tax_rate: number;
  issued_at: string;
  valid_until: string;
  notes: string;
  job_id: string | null;
  invoice_id: string | null;
  duration_min?: number; // how long the job takes; 0 or empty = business default
  offered_slots?: { start: string; end: string }[] | null; // times the customer may pick; empty = any open time
  offered_plan_ids?: string[] | null; // membership plan ids offered with this quote; empty = none
  schedule_note?: string; // customer note when none of the offered times work
  schedule_nudges?: number; // how many times the business nudged an accepted quote to schedule
  tiers?: Tier[] | null; // office-only Good / Better / Best options; empty means a normal estimate
  chosen_tier?: TierId | null; // set when the tech sends one option; items then holds that option
  public_token?: string; // lets the customer open and accept the quote from a link (live mode)
  deposit_cents?: number; // deposit printed on the estimate
}

export type LeadStage = "new" | "contacted" | "send_quote" | "quote_sent" | "work_order" | "declined" | "completed";
export interface Lead {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  source: string;
  service: string;
  value_cents: number;
  stage: LeadStage;
  notes: string;
  customer_id: string | null;
  estimate_id: string | null; // the quote built for this lead
  job_id: string | null; // the job on the calendar once accepted
  created_at: string;
  intake_answers?: IntakeAnswer[];
  attachments?: BookingAttachment[];
  claimed_by?: string | null;
  claimed_by_name?: string | null;
  claimed_at?: string | null;
}

export type PriceCategory = "Labor" | "Material" | "Service" | "Equipment";
export interface PriceItem {
  id: string;
  name: string;
  description: string;
  category: PriceCategory;
  unit_cents: number; // what the customer pays
  cost_cents: number; // what it costs you
  tier_group?: string | null; // optional family, such as "Water heater"; blank means no group
  tier_rank?: number | null; // 1 Good, 2 Better, 3 Best; blank means no level
}

/* ---------------- Operations ---------------- */

export interface ServicePlan {
  id: string;
  customer_id: string;
  name: string;
  visit_title: string;
  price_cents: number; // charged per visit
  interval_months: number;
  next_visit: string; // YYYY-MM-DD
  status: "active" | "paused" | "canceled";
  notes: string;
}

export type MembershipStatus = "incomplete" | "active" | "past_due" | "canceled";
export type MembershipInterval = "month" | "year";

/** A plan the contractor sells. Charged on their own Stripe account. */
export interface MembershipPlan {
  id: string;
  name: string;
  description: string;
  perks: string;
  monthly_price_cents: number | null;
  yearly_price_cents: number | null;
  monthly_intro_price_cents?: number | null;
  monthly_intro_months?: number | null;
  yearly_intro_price_cents?: number | null;
  active: boolean;
  include_visits: boolean;
  visit_title: string;
  visit_interval_months: number | null;
  visit_job_type_id?: string | null;
  minimum_months?: number | null;
  early_cancel_mode?: "none" | "flat" | "remaining";
  early_cancel_flat_cents?: number | null;
  visit_price_cents: number;
  stripe_product_id?: string | null;
  stripe_price_month_id?: string | null;
  stripe_price_year_id?: string | null;
}

export interface MembershipPriceRule {
  id: string;
  plan_id: string;
  kind: "item" | "category";
  price_item_id: string | null;
  category: PriceCategory | null;
  member_price_cents: number | null;
  percent_off: number | string | null;
}

/** One customer's membership. Status is kept in step with Stripe by the Connect webhook. */
export interface Membership {
  id: string;
  customer_id: string;
  plan_id: string;
  status: MembershipStatus;
  interval: MembershipInterval;
  price_cents: number;
  intro_price_cents?: number | null;
  intro_months?: number | null;
  intro_ends_at?: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  canceled_at?: string | null;
  service_plan_id: string | null;
  minimum_term_ends_at?: string | null;
  early_cancel_mode?: "none" | "flat" | "remaining";
  early_cancel_flat_cents?: number | null;
}

/** A paid membership invoice, and how much of that charge has been refunded. */
export interface MembershipPayment {
  id: string;
  membership_id: string;
  customer_id: string;
  amount_cents: number;
  refunded_cents: number;
  paid_at: string;
  kind?: "renewal" | "early_cancel";
}

export type Role = "Owner" | "Manager" | "Technician" | "Office" | "Sales";
export interface TeamMember {
  id: string;
  name: string;
  role: Role;
  phone: string;
  email: string;
  hourly_cents: number; // labor cost per hour
  commission_pct: number;
  color: string;
  active: boolean;
  calendar_token?: string; // private link for this person's phone calendar feed
  access?: string[] | null; // screens this person can open; null = follow their role
  bookable?: boolean | null; // customers can book this person; null follows the role
  hours?: BusinessHours | null; // optional personal hours for booking
  account_owner?: boolean; // the business owner's own row; created automatically and not an extra login
}

export interface TimeEntry {
  id: string;
  member_id: string;
  job_id: string | null;
  start_at: string;
  end_at: string | null; // null = still clocked in
  note: string;
  overtime_minutes?: number; // part of this entry paid as overtime (1.5x)
  edits?: TimeEdit[]; // who changed this entry and what changed
}
export interface TimeEdit { by: string; at: string; added?: boolean; changes: string[] }

export type POStatus = "draft" | "ordered" | "received" | "canceled";
export interface PurchaseOrder {
  id: string;
  number: number;
  vendor: string;
  job_id: string | null;
  status: POStatus;
  items: LineItem[]; // unit_cents = your cost
  ordered_at: string;
  expected_at: string | null;
  notes: string;
}

export type TemplateKind = "estimate" | "job";

/** Good / Better / Best lines for one job type. The business writes these. */
export interface TierTemplate {
  id: string;
  job_type: string;
  tiers: Tier[];
}

export type ChecklistItemKind = "choice" | "number";

export interface JobType {
  id: string;
  name: string;
  active: boolean;
  sort_order: number;
  doc_template_id: string | null;
  duration_minutes?: number | null; // public booking visit length. Null uses the business default.
  booking_price_label?: string | null; // short upfront pill, such as "$75 toward repair"
  booking_description?: string | null; // wording shown when the customer picks this service
}

export interface ChecklistTemplate {
  id: string;
  job_type_id: string;
  name: string;
  required: boolean;
  report_title?: string;
}

export interface JobReport {
  id: string;
  job_id: string;
  customer_id: string;
  checklist_id: string;
  template_id: string | null;
  title: string;
  score_percent: number | null;
  pass_count: number;
  answered_count: number;
  snapshot: ReportSnapshot;
  storage_path: string;
  created_at?: string;
}

export interface ChecklistTemplateItem {
  id: string;
  template_id: string;
  label: string;
  section: string;
  sort_order: number;
  kind: ChecklistItemKind;
  unit: string;
  attention_above: number | string | null;
  guidance_above: number | string | null;
  guidance_text: string;
}

export interface JobChecklist {
  id: string;
  job_id: string;
  template_id: string | null;
  required: boolean;
  item_count: number;
  status: "open" | "submitted";
  submitted_at: string | null;
  submitted_by?: string | null;
  submitted_name: string;
}

export interface JobChecklistItem {
  id: string;
  checklist_id: string;
  template_item_id?: string | null;
  label: string;
  section: string;
  sort_order: number;
  kind: ChecklistItemKind;
  unit: string;
  attention_above: number | string | null;
  guidance_above: number | string | null;
  guidance_text: string;
  result: string | null;
  number_value: number | string | null;
  note: string;
}

export interface JobChecklistPhoto {
  id: string;
  item_id: string;
  storage_path: string;
}

export interface DocTemplate {
  id: string;
  kind: TemplateKind; // estimate templates also work for invoices
  name: string;
  trade: string;
  title: string; // default estimate/job title
  notes: string; // estimate notes or job notes
  items: LineItem[]; // estimate templates only
  hours: number; // job templates only: default duration
}

export interface Collections {
  doc_templates: DocTemplate;
  tier_templates: TierTemplate;
  price_items: PriceItem;
  estimates: Estimate;
  leads: Lead;
  service_plans: ServicePlan;
  membership_plans: MembershipPlan;
  membership_price_rules: MembershipPriceRule;
  memberships: Membership;
  membership_payments: MembershipPayment;
  team_members: TeamMember;
  time_entries: TimeEntry;
  purchase_orders: PurchaseOrder;
  job_types: JobType;
  checklist_templates: ChecklistTemplate;
  checklist_template_items: ChecklistTemplateItem;
  job_checklists: JobChecklist;
  job_checklist_items: JobChecklistItem;
  job_checklist_photos: JobChecklistPhoto;
  job_reports: JobReport;
}
export type CollectionName = keyof Collections;

/** How invoices and estimates look. Every field is optional; defaults are in lib/docSettings.ts. */
export interface DocSettings {
  accent?: string; // hex color of the header band
  header?: "band" | "plain";
  show_logo?: boolean;
  show_name?: boolean;
  show_address?: boolean;
  show_service?: boolean;
  show_phone?: boolean;
  show_email?: boolean;
  show_status?: boolean;
  title_invoice?: string; // e.g. "INVOICE" or "TAX INVOICE"
  title_estimate?: string;
  default_notes?: string; // printed on every invoice unless the invoice has its own
  default_estimate_notes?: string;
  portal_items?: boolean; // show line items on invoices in the customer portal (default on)
  logo_pos?: "left" | "center" | "right"; // where the logo sits in the header
  company_align?: "left" | "center" | "right"; // where the company name and details sit
  logo_size?: "small" | "medium" | "large";
  footer?: string; // extra line above the contact footer
  custom_html?: string; // an uploaded HTML template used for printing invoices and estimates
}

export interface LeadFormSettings {
  heading?: string;
  intro?: string;
  button?: string;
  thanks?: string;
  accent?: string;
  show_address?: boolean;
  show_service?: boolean;
  show_email?: boolean;
  services?: string[]; // when set, the "service" field becomes a dropdown
  require_phone?: boolean;
  extra_label?: string; // optional extra question
  custom_html?: string; // an uploaded HTML form that replaces the built-in one
}

export interface Subscription {
  status: "none" | "active" | "past_due" | "canceled" | "incomplete";
  plan: string;
  amount_cents: number;
  billing_interval: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  comped: boolean;
  comped_until?: string | null; // free time ends here; empty means free with no end
  offboarded_at?: string | null;
  past_due_since?: string | null;
  trialing?: boolean; // still in the 14-day free trial
  trial_used_at?: string | null; // set once a trial or subscription has been used
  stripe_subscription_id?: string | null;
}

export interface Invite {
  id: string;
  team_member_id: string | null;
  email: string;
  role: string;
  code: string;
  status: "pending" | "accepted" | "revoked";
  created_at: string;
}
