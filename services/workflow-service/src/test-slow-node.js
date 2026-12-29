
import { z } from "zod";
import { registerNode } from "./registry/node-registry.js";

registerNode({
  type: "action.slow",
  category: "action",
  name: "Slow Action",
  configSchema: z.object({}),

  execute: async () => {
    console.log("Slow node started...");

    await new Promise(resolve => setTimeout(resolve, 10000));

    console.log("Slow node finished!");

    return { success: true };
  }
});

console.log("Slow node registered!");
