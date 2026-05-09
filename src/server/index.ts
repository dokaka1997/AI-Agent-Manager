import { createApp } from "./app.js";

export async function startServer(port = Number(process.env.PORT ?? 3000)): Promise<void> {
  const app = await createApp();
  app.listen(port, () => {
    console.log(`[ai-manager] UI server listening on http://localhost:${port}`);
  });
}
