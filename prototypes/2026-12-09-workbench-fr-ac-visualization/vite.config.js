import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwind from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { fileURLToPath } from "node:url";
export default defineConfig({
  base: "./",
  plugins: [vue(), tailwind(), viteSingleFile()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("../../ui/src", import.meta.url)) },
    dedupe: ["vue", "reka-ui", "@lucide/vue", "@vueuse/core"],
  },
});
