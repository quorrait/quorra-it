import { useData } from "../lib/app";
import { memberBadgeText } from "../lib/memberPriority";

/** Green plan badge, for example "Care Plan Member". Hidden when the customer is not an active member. */
export default function MemberMark({ customerId, className = "" }: { customerId?: string | null; className?: string }) {
  const { memberships, membershipPlans } = useData();
  const text = memberBadgeText(customerId, memberships, membershipPlans);
  if (!text) return null;
  return <span className={`badge good${className ? ` ${className}` : ""}`}>{text}</span>;
}

export function useMemberText(customerId?: string | null): string | null {
  const { memberships, membershipPlans } = useData();
  return memberBadgeText(customerId, memberships, membershipPlans);
}
