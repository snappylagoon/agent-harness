import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import type { ChartConfig } from "@/components/ui/chart";

import type { ChartRow } from "./Cost";

// Cost and tokens by group, as two bar charts. This file is the only importer of Recharts besides the Chart component; the usage report loads it
// with a dynamic `import()`, so the library is a chunk of its own and not part of the first load.

const costConfig = { costUsd: { label: "Cost (USD)", color: "var(--chart-1)" } } satisfies ChartConfig;
const tokenConfig = { inputTokens: { label: "Input tokens", color: "var(--chart-2)" }, outputTokens: { label: "Output tokens", color: "var(--chart-3)" } } satisfies ChartConfig;

export default function UsageChart({ rows }: { rows: readonly ChartRow[] }) {
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="usage-chart">
      <ChartContainer config={costConfig} className="aspect-video w-full" role="group" aria-label="Cost by group">
        <BarChart data={[...rows]}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="group" tickLine={false} axisLine={false} />
          <YAxis width={56} tickLine={false} axisLine={false} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey="costUsd" fill="var(--color-costUsd)" radius={4} />
        </BarChart>
      </ChartContainer>
      <ChartContainer config={tokenConfig} className="aspect-video w-full" role="group" aria-label="Tokens by group">
        <BarChart data={[...rows]}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="group" tickLine={false} axisLine={false} />
          <YAxis width={56} tickLine={false} axisLine={false} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar dataKey="inputTokens" fill="var(--color-inputTokens)" radius={4} />
          <Bar dataKey="outputTokens" fill="var(--color-outputTokens)" radius={4} />
        </BarChart>
      </ChartContainer>
    </div>
  );
}
