import { Queue } from "bullmq";
import { env } from "../config/env.js";

const connection = {
  host: env.redisHost,
  port: env.redisPort
};

export const workflowQueue = new Queue("workflow-execution", {
  connection
});