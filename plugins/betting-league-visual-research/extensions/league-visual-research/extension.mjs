import { CanvasError, createCanvas, joinSession } from "@github/copilot-sdk/extension";
import declaration from "./extension.json" with { type: "json" };
import { closeInstance, openInstance } from "./server.mjs";

const canvas = declaration.canvases[0];

await joinSession({
  canvases: [
    createCanvas({
      ...canvas,
      open: async ({ instanceId }) => {
        try {
          return await openInstance(instanceId);
        } catch (error) {
          throw new CanvasError("OPEN_FAILED", `Could not open the league research canvas: ${error.message}`);
        }
      },
      onClose: async ({ instanceId }) => {
        try {
          await closeInstance(instanceId);
        } catch (error) {
          throw new CanvasError("CLOSE_FAILED", `Could not close the league research canvas: ${error.message}`);
        }
      }
    })
  ]
});
