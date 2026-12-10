export type Diet = "veg" | "non_veg" | "egg" | "vegan";
export interface Variant { id: string; name: string; price: number }
export interface MenuItem {
  id: string; categoryId: string; name: string; description: string; price: number;
  image: string | null; imageUrl: string | null; diet: Diet | null; allergens: string[];
  isAvailable: boolean; isActive: boolean; variants: Variant[]; groupIds: string[];
  /** Groups this dish offers only some choices of: group id to the choices it offers. */
  groupOptions?: Record<string, string[]>;
  taxGroupId?: string | null; code?: string | null;
  jain?: boolean; packaging?: number;
}
export interface Category { id: string; name: string; description: string; isActive: boolean; availableFrom: string | null; availableTo: string | null; items: MenuItem[] }
export interface Option { id: string; name: string; price: number; isAvailable: boolean }
export interface Group { id: string; name: string; min: number; max: number; options: Option[] }
export interface MenuData { categories: Category[]; groups: Group[]; allergens: string[]; currency: string; itemCount: number; itemLimit: number | null; ai?: boolean; library?: number; taxGroups: { id: string; name: string; isDefault: boolean; components: { name: string; rateBp: number }[] }[] }

export const DIETS: { value: Diet; label: string }[] = [
  { value: "veg", label: "Vegetarian" },
  { value: "non_veg", label: "Non-vegetarian" },
  { value: "egg", label: "Contains egg" },
  { value: "vegan", label: "Vegan" },
];
export const dietLabel = (d: Diet | null) => DIETS.find((x) => x.value === d)?.label ?? "";

export const ALLERGEN_LABEL: Record<string, string> = {
  gluten: "Gluten", crustaceans: "Crustaceans", eggs: "Eggs", fish: "Fish", peanuts: "Peanuts", soy: "Soy", milk: "Milk",
  nuts: "Tree nuts", celery: "Celery", mustard: "Mustard", sesame: "Sesame", sulphites: "Sulphites", lupin: "Lupin", molluscs: "Molluscs",
};

/** "Pick 1", "Up to 2", "Pick 1 to 3": how a guest reads an add-on group's rule. */
export function groupRule(g: { min: number; max: number }) {
  if (g.min === 0) return g.max === 1 ? "Optional, pick 1" : `Optional, up to ${g.max}`;
  if (g.min === g.max) return `Pick ${g.min}`;
  return `Pick ${g.min} to ${g.max}`;
}

/** The price a guest sees on the list: the item price, or "from" the cheapest variant. */
export function fromPrice(it: { price: number; variants: Variant[] }) {
  if (!it.variants.length) return { price: it.price, from: false };
  const min = Math.min(...it.variants.map((v) => v.price));
  return { price: min, from: it.variants.some((v) => v.price !== min) };
}

/** Uploads an image and returns its stored name and URL. */
export async function uploadImage(file: File): Promise<{ name: string; url: string }> {
  if (file.size > 5 * 1024 * 1024) throw new Error("Choose an image under 5 MB.");
  const body = new FormData();
  body.append("file", file);
  const res = await fetch("/api/media", { method: "POST", body, credentials: "same-origin" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message ?? "The image didn't upload. Try again.");
  return json;
}

/** The add-on groups a dish offers, each with only the choices this dish offers. Empty groups are left out. */
export function itemGroups(item: Pick<MenuItem, "groupIds" | "groupOptions">, groups: Group[]): Group[] {
  return item.groupIds
    .map((id) => groups.find((g) => g.id === id))
    .filter((g): g is Group => !!g)
    .map((g) => {
      const only = item.groupOptions?.[g.id];
      if (!only) return g;
      const options = g.options.filter((o) => only.includes(o.id));
      return { ...g, options, min: Math.min(g.min, options.length) };
    })
    .filter((g) => g.options.length > 0);
}
