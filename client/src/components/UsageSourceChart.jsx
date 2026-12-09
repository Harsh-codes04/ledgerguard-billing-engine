import { useMemo } from "react";
import { Doughnut } from "react-chartjs-2";
import { ArcElement, Chart as ChartJS, Legend, Tooltip } from "chart.js";
import { formatMoney } from "../format.js";

ChartJS.register(ArcElement, Tooltip, Legend);

export default function UsageSourceChart({ data, valueMode = "money" }) {
  const options = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "66%",
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (item) => {
              const total = item.dataset.data.reduce((sum, val) => sum + Number(val || 0), 0);
              const value = Number(item.parsed || 0);
              const pct = total > 0 ? Math.round((value / total) * 100) : 0;
              const formatted =
                valueMode === "units" ? `${value.toLocaleString()} units` : formatMoney(value);
              return `${item.label}: ${formatted} (${pct}%)`;
            },
          },
        },
      },
    }),
    [valueMode]
  );

  return <Doughnut data={data} options={options} />;
}
