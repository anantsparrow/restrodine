export interface Customer {
  points?: number;
  id: string; name: string | null; phone: string | null; email: string | null; birthday: string | null; anniversary: string | null; notes: string | null;
  tags: string[]; marketingOk: boolean; erased: boolean; visits: number; spent: number; lastVisit: string | null; createdAt: string;
}
