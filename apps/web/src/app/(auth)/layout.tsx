import Link from "next/link";
import { Logo } from "@/components/logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-app">
      <header className="mx-auto flex h-16 w-full max-w-[1120px] items-center px-6">
        <Link href="/" aria-label="Restrodine home"><Logo size={26} /></Link>
      </header>
      <main className="flex flex-1 items-start justify-center px-4 pb-16 pt-[6vh]">{children}</main>
    </div>
  );
}
