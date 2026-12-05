import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// 版衍 · Vite 配置
// Tauri 需要固定端口，dev 由 Tauri CLI 拉起；envPrefix 让 TAURI_ 前缀变量也能进前端。
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  // Tauri 的命令行输出需要保留，不要清屏。
  clearScreen: false,
  envPrefix: ["VITE_", "TAURI_"],
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Rust 侧改动交给 cargo 自己监听，避免 Vite 反复重启。
      ignored: ["**/src-tauri/**"],
    },
  },
});
