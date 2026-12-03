import { Bar } from "react-chartjs-2";
import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from "chart.js";
import { formatMoney } from "../format.js";

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

const options = {
  indexAxis: "y",
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    tooltip: {
      callbacks: {
        label: (item) => `${formatMoney(item.parsed.x)}`,
      },
    },
  },
  scales: {
    x: {
      beginAtZero: true,
      grid: { color: "#e9eee9" },
      ticks: {
        color: "#64756d",
        font: { size: 10 },
        callback: (value) => formatMoney(Number(value)),
      },
      border: { display: false },
    },
    y: {
      grid: { display: false },
      ticks: { color: "#18221e", font: { size: 11, weight: "600" } },
      border: { display: false },
    },
  },
};

export default function ResourceBreakdownChart({ data }) {
  return <Bar data={data} options={options} />;
}
