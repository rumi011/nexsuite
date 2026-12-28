export type Room = {
  line: number;
  label: string;
  per_person: string;
  upgrade_label?: string;
  upgrade_price?: string;
};
export type Cost = {
  label: string;
  basis: string;
  quantity: string;
  unit_cost: string;
};
export type Season = { year: number; starts_on: string; ends_on: string };
export type Card = {
  id: string;
  year: number;
  version?: number;
  name: string;
  tier: string;
  duration: number;
  currency: string;
  capacity: number;
  available: number;
  starting: string;
  status: string;
  has_image?: boolean;
};
export type Detail = Omit<Card, "starting" | "has_image"> & {
  version: number;
  hasImage?: boolean;
  travel_from: string;
  travel_to: string;
  shifting: boolean;
  itinerary: string;
  makkah: string;
  madinah: string;
  aziziyah?: string;
  inclusions: string;
  exclusions: string;
  terms: string;
  meals?: string[];
  rooms: Room[];
  costs?: Cost[];
  costPerPerson?: string;
  margins?: Record<string, string>;
  planned?: number;
  canActivate: boolean;
  canClose: boolean;
  canRevise: boolean;
  cases?: { id: string; name: string }[];
  holds?: {
    id: string;
    case_id: string;
    version: number;
    room_label: string;
    price: string;
    currency: string;
    expires_at: string;
  }[];
};
export type Listing = {
  items: Card[];
  seasons: Season[];
  canCreate: boolean;
  hasNext: boolean;
  page: number;
};
export const price = (currency: string, amount: string) =>
  currency + " " + amount;
export const packageImageUrl = (id: string, version?: number) =>
  "/api/v1/auth/hajj-packages?image=" +
  encodeURIComponent(id) +
  (version ? "&v=" + encodeURIComponent(String(version)) : "");
export function formatDateDMY(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : iso;
}
