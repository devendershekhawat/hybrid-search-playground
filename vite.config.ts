import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { createApi } from "./server/api.ts";
import { readConfig, type Config } from "./server/config.ts";
import { createOllamaEmbedder } from "./server/embedder.ts";
import { connect } from "./server/postgres.ts";
import { loadSentences } from "./server/sentences.ts";

export default defineConfig(({ mode }) => ({
  plugins: [react(), api(readConfig({ ...loadEnv(mode, import.meta.dirname, ""), ...process.env }))],
  server: { port: 3100, strictPort: true },
}));

/** Serves /api from the dev server. */
function api(config: Config): Plugin {
  return {
    name: "playground-api",
    async configureServer(server) {
      const sql = connect(config.databaseUrl);
      const handle = createApi({ sql, embedder: createOllamaEmbedder(config), sentences: await loadSentences() });
      server.middlewares.use((request, response, next) => {
        handle(request, response).then((handled) => {
          if (!handled) next();
        }, next);
      });
      server.httpServer?.on("close", () => void sql.end());
    },
  };
}
