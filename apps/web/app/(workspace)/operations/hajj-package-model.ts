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
  name: string;
  tier: string;
  duration: number;
  currency: string;
  capacity: number;
  available: number;
  starting: string;
  status: string;
};
export type Detail = Omit<Card, "starting"> & {
  version: number;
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
