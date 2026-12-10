import { STATE_NAMES, STATE_PRICE_LEVEL } from "./priceGuide";

/**
 * Customer's state for the area price guide.
 * ZIP prefixes follow USPS allocation and only pick a state. They are not prices.
 * Dollar amounts stay in the price guide, scaled by that state's price level.
 */

/** Inclusive 3-digit ZIP ranges. First match wins, so exceptions come before the wider range. */
const ZIP3: readonly [number, number, string][] = [
  [5, 5, "NY"],
  [6, 9, "PR"],
  [10, 27, "MA"],
  [28, 29, "RI"],
  [30, 38, "NH"],
  [39, 49, "ME"],
  [50, 59, "VT"],
  [60, 69, "CT"],
  [70, 89, "NJ"],
  [90, 98, "AE"],
  [100, 149, "NY"],
  [150, 196, "PA"],
  [197, 199, "DE"],
  [200, 200, "DC"],
  [201, 201, "VA"],
  [202, 205, "DC"],
  [206, 219, "MD"],
  [220, 246, "VA"],
  [247, 268, "WV"],
  [270, 289, "NC"],
  [290, 299, "SC"],
  [300, 319, "GA"],
  [320, 349, "FL"],
  [350, 369, "AL"],
  [370, 385, "TN"],
  [386, 397, "MS"],
  [398, 399, "GA"],
  [400, 427, "KY"],
  [430, 459, "OH"],
  [460, 479, "IN"],
  [480, 499, "MI"],
  [500, 528, "IA"],
  [530, 549, "WI"],
  [550, 567, "MN"],
  [570, 577, "SD"],
  [580, 588, "ND"],
  [590, 599, "MT"],
  [600, 629, "IL"],
  [630, 658, "MO"],
  [660, 679, "KS"],
  [680, 693, "NE"],
  [700, 714, "LA"],
  [716, 729, "AR"],
  [730, 749, "OK"],
  [750, 799, "TX"],
  [800, 816, "CO"],
  [820, 831, "WY"],
  [832, 838, "ID"],
  [840, 847, "UT"],
  [850, 865, "AZ"],
  [870, 884, "NM"],
  [885, 885, "TX"],
  [889, 898, "NV"],
  [900, 961, "CA"],
  [962, 966, "AP"],
  [967, 968, "HI"],
  [969, 969, "GU"],
  [970, 979, "OR"],
  [980, 994, "WA"],
  [995, 999, "AK"],
];

/** City names that belong to one state. Ambiguous names (Portland, Springfield) are left out. */
const CITY_PAIRS: readonly [string, string][] = [
  ["Birmingham", "AL"], ["Montgomery", "AL"],
  ["Anchorage", "AK"], ["Juneau", "AK"],
  ["Phoenix", "AZ"], ["Tucson", "AZ"], ["Scottsdale", "AZ"],
  ["Little Rock", "AR"],
  ["Los Angeles", "CA"], ["San Francisco", "CA"], ["San Diego", "CA"], ["San Jose", "CA"],
  ["Sacramento", "CA"], ["Oakland", "CA"], ["Fresno", "CA"], ["Long Beach", "CA"],
  ["Bakersfield", "CA"], ["Anaheim", "CA"], ["Stockton", "CA"], ["Riverside", "CA"],
  ["Irvine", "CA"], ["Rocklin", "CA"], ["Granite Bay", "CA"],
  ["Denver", "CO"], ["Colorado Springs", "CO"], ["Boulder", "CO"],
  ["Hartford", "CT"], ["New Haven", "CT"], ["Stamford", "CT"],
  ["Miami", "FL"], ["Orlando", "FL"], ["Tampa", "FL"], ["Tallahassee", "FL"], ["Fort Lauderdale", "FL"],
  ["Atlanta", "GA"], ["Savannah", "GA"],
  ["Honolulu", "HI"],
  ["Boise", "ID"],
  ["Chicago", "IL"],
  ["Indianapolis", "IN"],
  ["Des Moines", "IA"],
  ["Wichita", "KS"], ["Topeka", "KS"],
  ["Louisville", "KY"], ["Lexington", "KY"],
  ["New Orleans", "LA"], ["Baton Rouge", "LA"],
  ["Baltimore", "MD"],
  ["Boston", "MA"],
  ["Detroit", "MI"], ["Grand Rapids", "MI"],
  ["Minneapolis", "MN"], ["St. Paul", "MN"], ["Saint Paul", "MN"],
  ["Biloxi", "MS"],
  ["St. Louis", "MO"], ["Saint Louis", "MO"],
  ["Billings", "MT"], ["Missoula", "MT"], ["Helena", "MT"],
  ["Omaha", "NE"],
  ["Las Vegas", "NV"], ["Reno", "NV"],
  ["Nashua", "NH"],
  ["Jersey City", "NJ"], ["Trenton", "NJ"],
  ["Albuquerque", "NM"], ["Santa Fe", "NM"],
  ["New York", "NY"], ["Brooklyn", "NY"], ["Manhattan", "NY"], ["Buffalo", "NY"], ["Syracuse", "NY"],
  ["Charlotte", "NC"], ["Raleigh", "NC"], ["Durham", "NC"], ["Asheville", "NC"],
  ["Fargo", "ND"], ["Bismarck", "ND"],
  ["Cleveland", "OH"], ["Cincinnati", "OH"],
  ["Oklahoma City", "OK"], ["Tulsa", "OK"],
  ["Eugene", "OR"], ["Bend", "OR"],
  ["Philadelphia", "PA"], ["Pittsburgh", "PA"],
  ["Providence", "RI"],
  ["Sioux Falls", "SD"],
  ["Nashville", "TN"], ["Memphis", "TN"], ["Knoxville", "TN"],
  ["Houston", "TX"], ["Dallas", "TX"], ["Austin", "TX"], ["San Antonio", "TX"], ["Fort Worth", "TX"], ["El Paso", "TX"], ["Plano", "TX"],
  ["Salt Lake City", "UT"], ["Provo", "UT"],
  ["Montpelier", "VT"],
  ["Virginia Beach", "VA"], ["Norfolk", "VA"],
  ["Seattle", "WA"], ["Spokane", "WA"], ["Tacoma", "WA"],
  ["Morgantown", "WV"],
  ["Milwaukee", "WI"], ["Green Bay", "WI"],
  ["Cheyenne", "WY"],
];

export interface RegionHit {
  ok: true;
  state: string;
  stateName: string;
  city: string | null;
  zip: string | null;
  via: "zip" | "state" | "city";
}

export interface RegionMiss {
  ok: false;
  reason: string;
}

export type Region = RegionHit | RegionMiss;

const cityKey = (s: string) => s.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();

const CITIES = new Map<string, string>();
const cityDupes = new Set<string>();
for (const [city, state] of CITY_PAIRS) {
  const key = cityKey(city);
  const prev = CITIES.get(key);
  if (prev && prev !== state) cityDupes.add(key);
  else CITIES.set(key, state);
}
for (const key of cityDupes) CITIES.delete(key);

export function stateFromZip(zip: string): string | null {
  const n = Number(zip.slice(0, 3));
  if (!Number.isInteger(n)) return null;
  for (const [lo, hi, state] of ZIP3) if (n >= lo && n <= hi) return state;
  return null;
}

function covered(state: string, via: RegionHit["via"], city: string | null, zip: string | null): Region {
  const code = state.toUpperCase();
  if (!STATE_PRICE_LEVEL[code]) {
    const name = STATE_NAMES[code];
    return { ok: false, reason: name ? `${name} is not in the area price guide.` : "That ZIP is outside the states in the area price guide." };
  }
  return { ok: true, state: code, stateName: STATE_NAMES[code] ?? code, city, zip, via };
}

function cityBeforeState(text: string, stateToken: string): string | null {
  const cut = text.slice(0, text.length - stateToken.length).replace(/[,\s]+$/, "");
  const parts = cut.split(",").map((s) => s.trim()).filter(Boolean);
  const city = parts[parts.length - 1] ?? "";
  if (!city || /\d/.test(city)) return parts.length > 1 ? city.replace(/\d/g, "").trim() || null : null;
  return city;
}

/** ZIP, state, or city on a customer, job, or lead address. No match means the area guide is not used. */
export function resolveRegion(raw?: string | null): Region {
  const text = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return { ok: false, reason: "Add the customer's ZIP or city to use area pricing." };

  const zipMatch = text.match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/);
  const zip = zipMatch?.[1] ?? null;
  const zipState = zip ? stateFromZip(zip) : null;

  const names = Object.entries(STATE_NAMES).sort((a, b) => b[1].length - a[1].length);
  let written: string | null = null;
  let writtenToken = "";
  for (const [code, name] of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const named = text.match(new RegExp(`,\\s*${escaped}\\s*(?:\\d{5}(?:-\\d{4})?)?\\s*$`, "i"));
    if (named && named.index !== undefined) {
      written = code;
      writtenToken = text.slice(named.index);
      break;
    }
    if (text.toLowerCase() === name.toLowerCase()) {
      written = code;
      writtenToken = text;
      break;
    }
  }
  if (!written) {
    const end = text.match(/,\s*([A-Za-z]{2})\s*(?:\d{5}(?:-\d{4})?)?\s*$/)
      ?? text.match(/\b([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)\s*$/);
    const code = end?.[1]?.toUpperCase() ?? "";
    if (code && STATE_NAMES[code]) {
      written = code;
      writtenToken = text.slice(end!.index ?? text.length);
    }
  }

  const city = written ? cityBeforeState(text, writtenToken) : null;

  if (written && zipState && written !== zipState) {
    const fromZip = STATE_NAMES[zipState] ?? zipState;
    const fromLine = STATE_NAMES[written] ?? written;
    return { ok: false, reason: `ZIP ${zip} is in ${fromZip}, but the address says ${fromLine}. The area guide was not used.` };
  }

  if (written) return covered(written, "state", city, zip);
  if (zipState) return covered(zipState, "zip", null, zip);

  const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
  const last = parts[parts.length - 1] ?? "";
  const asCity = CITIES.get(cityKey(last));
  if (asCity && !/\d/.test(last)) return covered(asCity, "city", last, null);

  if (last && !/\d/.test(last)) return { ok: false, reason: `"${last}" isn't a city the area guide can place. Add the state or ZIP.` };
  return { ok: false, reason: "Add the customer's ZIP or city. This address has neither one the area guide can match." };
}

/** "California (Rocklin, ZIP 95678)" for the note on a suggestion. */
export function regionLabel(region: RegionHit): string {
  const extra = [region.city, region.zip ? `ZIP ${region.zip}` : ""].filter(Boolean).join(", ");
  return extra ? `${region.stateName} (${extra})` : region.stateName;
}
