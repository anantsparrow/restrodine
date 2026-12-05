export interface Table { id: string; areaId: string | null; name: string; seats: number; qrToken: string; isActive: boolean }
export interface TablesData { branchId: string; branches: { id: string; name: string }[]; areas: { id: string; name: string }[]; tables: Table[]; slug: string; total: number; limit: number | null }
