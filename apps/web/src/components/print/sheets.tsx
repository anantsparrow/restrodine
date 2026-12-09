"use client";
import type { CardContent, Format } from "./designs";

const mm = (n: number) => `${n}mm`;

/** Lays cards on sheets of paper, with light cut lines between them. */
export function Sheets({ format, cards, render }: { format: Format; cards: CardContent[]; render: (c: CardContent, flip: boolean) => React.ReactNode }) {
  const per = format.fold ? 1 : format.cols * format.rows;
  const pages: CardContent[][] = [];
  for (let i = 0; i < cards.length; i += per) pages.push(cards.slice(i, i + per));
  const [w, h] = format.sheet;
  return (
    <div className="hidden print:block">
      <style>{`@page { size: ${w}mm ${h}mm; margin: 0 } @media print { html, body { background: #fff !important } }`}</style>
      {pages.map((pg, i) => (
        <div key={i} style={{ width: mm(w), height: mm(h), display: "flex", alignItems: "center", justifyContent: "center", breakAfter: "page", overflow: "hidden" }}>
          {format.fold ? (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {render(pg[0], true)}
              <div style={{ height: 0, borderTop: "0.2mm dashed #bbb" }} />
              {render(pg[0], false)}
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${format.cols}, ${mm(format.card[0])})`, gridAutoRows: mm(format.card[1]), gap: mm(format.gap) }}>
              {pg.map((c, j) => <div key={j} style={{ outline: format.gap ? undefined : "0.2mm dashed #ccc" }}>{render(c, false)}</div>)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
