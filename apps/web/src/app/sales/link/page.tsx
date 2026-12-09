"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Field, Input, PageHeader } from "@/components/ui";
import { cleanCode } from "@/lib/standees";

export default function EnterCode() {
  const [code, setCode] = useState("");
  const router = useRouter();
  const c = cleanCode(code);
  return (
    <div className="max-w-md">
      <PageHeader title="Set up a standee" description="Easiest: scan the standee's QR with your phone camera and tap Set up. Or type the 7-character code printed under the QR." />
      <Card>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (c.length === 7) router.push(`/sales/link/${c}`); }}>
          <Field id="code" label="Standee code"><Input id="code" autoFocus value={code} onChange={(e) => setCode(cleanCode(e.target.value).slice(0, 7))} className="font-mono text-lg tracking-[0.3em]" autoCapitalize="characters" autoComplete="off" /></Field>
          <Button type="submit" variant="primary" disabled={c.length !== 7} className="w-full">Continue</Button>
        </form>
      </Card>
    </div>
  );
}
