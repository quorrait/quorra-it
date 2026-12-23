import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the owner team row is created for new and existing businesses and is not an extra login", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0087_owner_team_member.sql", import.meta.url), "utf8");
  const signup = readFileSync(new URL("../supabase/functions/signup-complete/index.ts", import.meta.url), "utf8");
  const app = readFileSync(new URL("../src/lib/app.tsx", import.meta.url), "utf8");
  const team = readFileSync(new URL("../src/pages/Team.tsx", import.meta.url), "utf8");
  const seats = readFileSync(new URL("../supabase/migrations/0039_plan_gating.sql", import.meta.url), "utf8");

  assert.match(sql, /account_owner boolean not null default false/);
  assert.match(sql, /ensure_owner_team_member/);
  assert.match(sql, /ensure_my_owner_team_member/);
  assert.match(sql, /after insert on public\.business/);
  assert.match(sql, /The account owner cannot be removed from the team/);
  assert.match(sql, /new\.role := 'Owner'/);
  assert.match(sql, /The account owner already has a login/);
  assert.match(sql, /from public\.business b/);
  assert.doesNotMatch(sql, /insert into public\.account_members/i);

  assert.match(signup, /ensure_owner_team_member/);
  assert.match(app, /ensure_my_owner_team_member/);
  assert.match(app, /account_owner/);
  assert.match(team, /account owner/);
  assert.match(team, /Use their own booking hours/);
  assert.match(team, /Customers can book this person online/);
  assert.match(team, /m && !ownerRow && <button className="btn danger/);

  // Seat count stays owner + active account_members. The owner team row is not a second login.
  assert.match(seats, /select 1 \+ \(/);
  assert.match(seats, /from public\.account_members m/);
});

test("assign tech and online booking read the team list that now includes the owner", () => {
  const job = readFileSync(new URL("../src/components/JobForm.tsx", import.meta.url), "utf8");
  const detail = readFileSync(new URL("../src/pages/JobDetail.tsx", import.meta.url), "utf8");
  const booking = readFileSync(new URL("../src/components/OnlineBookingCard.tsx", import.meta.url), "utf8");
  const schedule = readFileSync(new URL("../supabase/functions/_shared/schedule.ts", import.meta.url), "utf8");
  assert.match(job, /team\.filter\(\(t\) => t\.active && t\.role !== "Office"\)/);
  assert.match(detail, /team\.filter\(\(t\) => t\.active && t\.role !== "Office"\)/);
  assert.match(booking, /Who customers can book/);
  assert.match(schedule, /from\("team_members"\)/);
});
