export interface Terminal { id: string; branchId: string; name: string; isActive: boolean; registerOpen: boolean }

/** The till this device works as, remembered per device. "" is the branch's own register. */
const TILL_KEY = "rd_pos_terminal";
export function savedTill() { try { return localStorage.getItem(TILL_KEY) ?? ""; } catch { return ""; } }
export function saveTill(id: string) { try { if (id) localStorage.setItem(TILL_KEY, id); else localStorage.removeItem(TILL_KEY); } catch { /* private mode */ } }
