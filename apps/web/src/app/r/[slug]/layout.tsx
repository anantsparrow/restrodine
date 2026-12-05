import { printFontVars } from "@/components/print/fonts";

/** Guest pages load the menu theme fonts (the same families the print studio uses). */
export default function GuestLayout({ children }: { children: React.ReactNode }) {
  return <div className={printFontVars}>{children}</div>;
}
