import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // recharts is deliberately not listed: a named chunk also captures deps it shares with the app, which made the
        // entry import it statically. Left alone, Rollup puts it behind the lazy ExpenseCharts / TripSpending imports.
        manualChunks: {
          firebase: ["firebase/app", "firebase/auth", "firebase/firestore"],
        },
      },
    },
  },
});
