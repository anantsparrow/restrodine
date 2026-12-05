import { printFontVars } from "@/components/print/fonts";

export default function PrintStudioLayout({ children }: { children: React.ReactNode }) {
  return <div className={printFontVars}>{children}</div>;
}
