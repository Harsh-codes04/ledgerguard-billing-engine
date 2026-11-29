import { Bar } from "react-chartjs-2";
import { BarElement, CategoryScale, Chart as ChartJS, Legend, LinearScale, Tooltip } from "chart.js";
import { formatMoney } from "../format.js";

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip, Legend);

const options = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: "index", intersect: false },
  plugins: {
    legend: { display: false },
    tooltip: {
      callbacks: {
        label: (item) => `${item.dataset.label}: ${formatMoney(item.parsed.y)}`,
      },
    },
  },
  scales: {
    x: {
      stacked: true,
      grid: { display: false },
      ticks: { color: "#64756d", font: { size: 11, weight: "600" } },
      border: { display: false },
    },
    y: {
      stacked: true,
      beginAtZero: true,
      grid: { color: "#e9eee9" },
      ticks: {
        color: "#64756d",
        font: { size: 10 },
        callback: (value) => formatMoney(Number(value)),
      },
      border: { display: false },
    },
  },
};

export default function BillingHistoryChart({ data }) {
  return <Bar data={data} options={options} />;
}
