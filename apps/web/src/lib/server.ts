import type { Feature, LimitDef, Plan } from "./types";

const apiUrl = process.env.API_INTERNAL_URL ?? "http://localhost:8890";

export async function getPublicPlans(): Promise<{ plans: Plan[]; features: Feature[]; limits: LimitDef[] }> {
  try {
    const res = await fetch(`${apiUrl}/public/plans`, { next: { revalidate: 30 } });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  } catch {
    return { plans: [], features: [], limits: [] };
  }
}
