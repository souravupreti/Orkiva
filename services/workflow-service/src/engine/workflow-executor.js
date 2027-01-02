import "../registry/register-builtins.js";

import {
  workflowSchema,
  getExecutionOrder,
  MAX_LOOP_ITEMS
} from "@orkiva/shared-contracts";

import { getNode } from "../registry/node-registry.js";
import { createExecutionContext, saveNodeOutput } from "./execution-context.js";
import { resolveData, getValueByPath } from "./data-mapper.js";
import { getNextEdges } from "./branch-selector.js";

const MAX_STEPS = 100;
const MAX_NODE_TIMEOUT_MS = 30000;
const MAX_NODE_RETRIES = 3;
const DEFAULT_MAX_CONCURRENCY = 5;
const MAX_CONCURRENCY_LIMIT = 20;

const SENSITIVE_LOG_KEYS = new Set([
  "secret",
  "token",
  "bearertoken",
  "authtoken",
  "auth_token",
  "accountsid",
  "account_sid",
  "apikey",
  "password",
  "passwordhash",
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-webhook-secret",
  "x-goog-api-key"
]);

export const sanitizeForStepLog = (value, depth = 0) => {
  if (depth > 8 || value === null || value === undefined) {
    return value ?? null;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForStepLog(item, depth + 1));
  }

  if (typeof value === "object") {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_LOG_KEYS.has(key.toLowerCase())) {
        clean[key] = "[REDACTED]";
      } else {
        clean[key] = sanitizeForStepLog(val, depth + 1);
      }
    }
    return clean;
  }

  return value;
};

const runWithTimeout = async (promise, timeoutMs, nodeId) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Node ${nodeId} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const clampTimeout = (raw, fallback) => {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return Math.min(fallback, MAX_NODE_TIMEOUT_MS);
  }
  return Math.min(Math.max(Math.floor(raw), 50), MAX_NODE_TIMEOUT_MS);
};

const clampRetries = (raw) => {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    return 0;
  }
  return Math.min(raw, MAX_NODE_RETRIES);
};

const clampConcurrency = (raw) => {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    return DEFAULT_MAX_CONCURRENCY;
  }
  return Math.min(raw, MAX_CONCURRENCY_LIMIT);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getReachableGraph = (workflow) => {
  const nodeById = new Map(workflow.nodes.map((node) => [node.id, node]));
  const rawOutgoing = new Map(workflow.nodes.map((node) => [node.id, []]));

  for (const edge of workflow.edges) {
    rawOutgoing.get(edge.source)?.push(edge);
  }

  const reachable = new Set();
  const stack = [workflow.triggerNodeId];

  while (stack.length > 0) {
    const id = stack.pop();
    if (reachable.has(id) || !nodeById.has(id)) {
      continue;
    }
    reachable.add(id);
    for (const edge of rawOutgoing.get(id) ?? []) {
      if (!reachable.has(edge.target)) {
        stack.push(edge.target);
      }
    }
  }

  const incomingEdges = new Map();
  const outgoingEdges = new Map();

  for (const id of reachable) {
    incomingEdges.set(id, []);
    outgoingEdges.set(id, []);
  }

  for (const edge of workflow.edges) {
    if (reachable.has(edge.source) && reachable.has(edge.target)) {
      outgoingEdges.get(edge.source).push(edge);
      incomingEdges.get(edge.target).push(edge);
    }
  }

  return { nodeById, reachable, incomingEdges, outgoingEdges };
};

const executeSingleNode = async ({
  node,
  context,
  runtime,
  defaultTimeoutMs,
  mergeParents
}) => {
  const nodeDefinition = getNode(node.type);

  if (!nodeDefinition) {
    const error = new Error(`Node type not registered: ${node.type}`);

    await runtime.onStepStart?.({
      nodeId: node.id,
      nodeType: node.type,
      attempt: 1,
      input: sanitizeForStepLog(node.config)
    });
    await runtime.onStepFail?.({
      nodeId: node.id,
      nodeType: node.type,
      attempt: 1,
      error: error.message,
      durationMs: 0
    });

    return {
      ok: false,
      node,
      nodeDefinition: null,
      error,
      log: {
        nodeId: node.id,
        nodeType: node.type,
        status: "FAILED",
        error: error.message
      }
    };
  }

  const nodeTimeoutMs = clampTimeout(node.config?.timeoutMs, defaultTimeoutMs);
  const maxRetries = clampRetries(node.config?.maxRetries);

  let lastError;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (await runtime.isCancelled?.()) {
      return { ok: false, cancelled: true, node, nodeDefinition };
    }

    const attemptStart = Date.now();
    let stepStarted = false;

    try {
      const resolvedConfig = resolveData(node.config, context);
      const configResult = nodeDefinition.configSchema.safeParse(resolvedConfig);

      if (!configResult.success) {
        throw new Error(
          `Invalid config for node ${node.id}: ${configResult.error.message}`
        );
      }

      await runtime.onStepStart?.({
        nodeId: node.id,
        nodeType: node.type,
        attempt,
        input: sanitizeForStepLog(configResult.data)
      });
      stepStarted = true;

      const controller = new AbortController();
      let output;
      try {
        output = await runWithTimeout(
          nodeDefinition.execute(configResult.data, context, {
            organizationId: runtime.organizationId,
            signal: controller.signal,
            mergeParents
          }),
          nodeTimeoutMs,
          node.id
        );
      } finally {
        controller.abort();
      }

      const durationMs = Date.now() - attemptStart;

      saveNodeOutput(context, node.id, output);

      await runtime.onStepComplete?.({
        nodeId: node.id,
        nodeType: node.type,
        attempt,
        output: sanitizeForStepLog(output),
        durationMs
      });

      return {
        ok: true,
        node,
        nodeDefinition,
        output,
        log: {
          nodeId: node.id,
          nodeType: node.type,
          status: "SUCCESS",
          attempt,
          durationMs,
          output
        }
      };
    } catch (error) {
      const durationMs = Date.now() - attemptStart;
      lastError = error;

      if (!stepStarted) {
        await runtime.onStepStart?.({
          nodeId: node.id,
          nodeType: node.type,
          attempt,
          input: sanitizeForStepLog(node.config)
        });
      }

      await runtime.onStepFail?.({
        nodeId: node.id,
        nodeType: node.type,
        attempt,
        error: error?.message || String(error ?? "Unknown error"),
        durationMs
      });

      if (attempt <= maxRetries && !(await runtime.isCancelled?.())) {
        const backoffMs = Math.min(100 * 2 ** (attempt - 1), 1000);
        await sleep(backoffMs);
      }
    }
  }

  return {
    ok: false,
    node,
    nodeDefinition,
    error: lastError,
    log: {
      nodeId: node.id,
      nodeType: node.type,
      status: "FAILED",
      error: lastError?.message || String(lastError ?? "Unknown error")
    }
  };
};

export const executeWorkflow = async (workflow, input = {}, runtime = {}) => {
  const context = createExecutionContext(input);
  const executionLogs = [];
  const defaultTimeoutMs = runtime.defaultNodeTimeoutMs ?? MAX_NODE_TIMEOUT_MS;
  const maxConcurrency = clampConcurrency(runtime.maxConcurrency);

  try {
    // Step 1: Validate workflow
    const validatedWorkflow = workflowSchema.parse(workflow);

    // Step 2: Check for cycles (Kahn's algorithm)
    getExecutionOrder(validatedWorkflow);

    // Step 3: Prepare parallel DAG scheduler over reachable nodes
    const { nodeById, reachable, incomingEdges, outgoingEdges } =
      getReachableGraph(validatedWorkflow);

    const nodeState = new Map();
    const edgeState = new Map();
    const completionOrder = [];
    const skippedLogs = [];

    for (const id of reachable) {
      nodeState.set(id, "pending");
      for (const edge of outgoingEdges.get(id)) {
        edgeState.set(edge.id, "pending");
      }
    }

    const propagateSkips = () => {
      let changed = true;
      while (changed) {
        changed = false;
        for (const id of reachable) {
          if (nodeState.get(id) !== "pending") continue;
          if (id === validatedWorkflow.triggerNodeId) continue;

          const incoming = incomingEdges.get(id);
          if (
            incoming.length > 0 &&
            incoming.every((edge) => edgeState.get(edge.id) === "skipped")
          ) {
            const node = nodeById.get(id);
            nodeState.set(id, "skipped");
            skippedLogs.push({
              nodeId: node.id,
              nodeType: node.type,
              status: "SKIPPED"
            });
            for (const edge of outgoingEdges.get(id)) {
              edgeState.set(edge.id, "skipped");
            }
            changed = true;
          }
        }
      }
    };

    const getMergeParents = (nodeId) => {
      const activeSourceIds = new Set(
        incomingEdges
          .get(nodeId)
          .filter((edge) => edgeState.get(edge.id) === "active")
          .map((edge) => edge.source)
      );

      return completionOrder
        .filter((completedId) => activeSourceIds.has(completedId))
        .map((completedId) => ({
          nodeId: completedId,
          output: context[completedId]
        }));
    };

    const collectReadyNodes = () => {
      const ready = [];
      for (const id of reachable) {
        if (nodeState.get(id) !== "pending") continue;

        if (id === validatedWorkflow.triggerNodeId) {
          ready.push(id);
          continue;
        }

        const incoming = incomingEdges.get(id);
        if (incoming.length === 0) continue;

        const node = nodeById.get(id);
        const states = incoming.map((edge) => edgeState.get(edge.id));
        const hasActive = states.includes("active");
        const allResolved = states.every((s) => s !== "pending");

        if (node.type === "logic.merge" && node.config?.mode === "first_completed") {
          if (hasActive) {
            ready.push(id);
          }
          continue;
        }

        if (allResolved && hasActive) {
          ready.push(id);
        }
      }
      return ready;
    };

    let stepsStarted = 0;
    let firstError = null;
    let cancelled = false;
    const readyQueue = [];
    const inFlight = new Map(); // nodeId -> Promise<{ nodeId, result }>

    const enqueueReady = () => {
      for (const id of collectReadyNodes()) {
        if (!readyQueue.includes(id) && nodeState.get(id) === "pending") {
          nodeState.set(id, "queued");
          readyQueue.push(id);
        }
      }
    };

    const collectDownstreamNodes = (startNodeId) => {
      const downstream = new Set();
      const stack = outgoingEdges.get(startNodeId).map((e) => e.target);
      while (stack.length > 0) {
        const id = stack.pop();
        if (downstream.has(id) || id === startNodeId) continue;
        downstream.add(id);
        for (const edge of outgoingEdges.get(id) ?? []) {
          if (!downstream.has(edge.target)) {
            stack.push(edge.target);
          }
        }
      }
      return downstream;
    };

    const runLoopNode = async (loopNode) => {
      const startTime = Date.now();
      const nodeDefinition = getNode("logic.loop");
      const configResult = nodeDefinition.configSchema.safeParse(loopNode.config ?? {});

      if (!configResult.success) {
        const error = new Error(
          `Invalid config for node ${loopNode.id}: ${configResult.error.message}`
        );
        await runtime.onStepStart?.({
          nodeId: loopNode.id,
          nodeType: loopNode.type,
          attempt: 1,
          input: sanitizeForStepLog(loopNode.config)
        });
        await runtime.onStepFail?.({
          nodeId: loopNode.id,
          nodeType: loopNode.type,
          attempt: 1,
          error: error.message,
          durationMs: Date.now() - startTime
        });
        return {
          ok: false,
          node: loopNode,
          nodeDefinition,
          error,
          log: {
            nodeId: loopNode.id,
            nodeType: loopNode.type,
            status: "FAILED",
            error: error.message
          }
        };
      }

      const { itemsPath, itemAlias } = configResult.data;

      await runtime.onStepStart?.({
        nodeId: loopNode.id,
        nodeType: loopNode.type,
        attempt: 1,
        input: sanitizeForStepLog(configResult.data)
      });

      let items;
      try {
        items = getValueByPath(context, itemsPath);
      } catch (err) {
        const durationMs = Date.now() - startTime;
        await runtime.onStepFail?.({
          nodeId: loopNode.id,
          nodeType: loopNode.type,
          attempt: 1,
          error: err.message,
          durationMs
        });
        return {
          ok: false,
          node: loopNode,
          nodeDefinition,
          error: err,
          log: {
            nodeId: loopNode.id,
            nodeType: loopNode.type,
            status: "FAILED",
            error: err.message
          }
        };
      }

      if (!Array.isArray(items)) {
        const error = new Error(
          `Loop itemsPath "${itemsPath}" must resolve to an array`
        );
        await runtime.onStepFail?.({
          nodeId: loopNode.id,
          nodeType: loopNode.type,
          attempt: 1,
          error: error.message,
          durationMs: Date.now() - startTime
        });
        return {
          ok: false,
          node: loopNode,
          nodeDefinition,
          error,
          log: {
            nodeId: loopNode.id,
            nodeType: loopNode.type,
            status: "FAILED",
            error: error.message
          }
        };
      }

      if (items.length > MAX_LOOP_ITEMS) {
        const error = new Error(
          `Loop exceeded maximum allowed items (${MAX_LOOP_ITEMS}); got ${items.length}`
        );
        await runtime.onStepFail?.({
          nodeId: loopNode.id,
          nodeType: loopNode.type,
          attempt: 1,
          error: error.message,
          durationMs: Date.now() - startTime
        });
        return {
          ok: false,
          node: loopNode,
          nodeDefinition,
          error,
          log: {
            nodeId: loopNode.id,
            nodeType: loopNode.type,
            status: "FAILED",
            error: error.message
          }
        };
      }

      const downstreamIds = collectDownstreamNodes(loopNode.id);
      for (const childId of downstreamIds) {
        nodeState.set(childId, "loop_owned");
        for (const e of outgoingEdges.get(childId) ?? []) {
          edgeState.set(e.id, "loop_owned");
        }
      }
      for (const e of outgoingEdges.get(loopNode.id) ?? []) {
        edgeState.set(e.id, "loop_owned");
      }

      const directChildren = (outgoingEdges.get(loopNode.id) ?? []).map(
        (e) => e.target
      );
      const subNodes = validatedWorkflow.nodes.filter((n) => downstreamIds.has(n.id));
      const subEdges = validatedWorkflow.edges.filter(
        (e) => downstreamIds.has(e.source) && downstreamIds.has(e.target)
      );
      const subOrder =
        subNodes.length > 0
          ? getExecutionOrder({ nodes: subNodes, edges: subEdges }).executionOrder
          : [];

      const results = [];

      for (let index = 0; index < items.length; index++) {
        if (await runtime.isCancelled?.()) {
          return { ok: false, cancelled: true, node: loopNode, nodeDefinition };
        }

        const childContext = {
          ...context,
          [itemAlias]: items[index],
          loop: { index, total: items.length }
        };

        const activeIds = new Set(directChildren);
        const skippedIds = new Set();
        const iterOutputs = {};

        for (const childId of subOrder) {
          if (await runtime.isCancelled?.()) {
            return { ok: false, cancelled: true, node: loopNode, nodeDefinition };
          }

          if (!activeIds.has(childId) || skippedIds.has(childId)) {
            continue;
          }

          const childNode = nodeById.get(childId);
          const childRes = await executeSingleNode({
            node: childNode,
            context: childContext,
            runtime,
            defaultTimeoutMs
          });

          if (childRes.cancelled) {
            return { ok: false, cancelled: true, node: loopNode, nodeDefinition };
          }

          executionLogs.push({
            ...childRes.log,
            loopIndex: index
          });

          if (!childRes.ok) {
            const durationMs = Date.now() - startTime;
            await runtime.onStepFail?.({
              nodeId: loopNode.id,
              nodeType: loopNode.type,
              attempt: 1,
              error: childRes.error?.message || String(childRes.error),
              durationMs
            });
            return {
              ok: false,
              node: loopNode,
              nodeDefinition,
              error: childRes.error,
              log: {
                nodeId: loopNode.id,
                nodeType: loopNode.type,
                status: "FAILED",
                error: childRes.error?.message || String(childRes.error)
              }
            };
          }

          iterOutputs[childId] = childRes.output;

          const childOutEdges = outgoingEdges.get(childId) ?? [];
          if (childRes.nodeDefinition.category === "condition") {
            const matched = getNextEdges(
              validatedWorkflow,
              childId,
              childRes.output.result
            );
            const matchedIds = new Set(matched.map((e) => e.id));
            for (const edge of childOutEdges) {
              if (matchedIds.has(edge.id)) {
                activeIds.add(edge.target);
              } else {
                skippedIds.add(edge.target);
              }
            }
          } else {
            for (const edge of childOutEdges) {
              activeIds.add(edge.target);
            }
          }
        }

        results.push({ index, outputs: iterOutputs });
      }

      const loopOutput = {
        itemsCount: items.length,
        itemAlias,
        completedCount: results.length,
        results
      };
      const durationMs = Date.now() - startTime;

      saveNodeOutput(context, loopNode.id, loopOutput);
      await runtime.onStepComplete?.({
        nodeId: loopNode.id,
        nodeType: loopNode.type,
        attempt: 1,
        output: sanitizeForStepLog(loopOutput),
        durationMs
      });

      return {
        ok: true,
        node: loopNode,
        nodeDefinition,
        output: loopOutput,
        log: {
          nodeId: loopNode.id,
          nodeType: loopNode.type,
          status: "SUCCESS",
          attempt: 1,
          durationMs,
          output: loopOutput
        }
      };
    };

    const launchAvailable = async () => {
      while (
        !firstError &&
        !cancelled &&
        readyQueue.length > 0 &&
        inFlight.size < maxConcurrency
      ) {
        if (await runtime.isCancelled?.()) {
          cancelled = true;
          return;
        }

        if (stepsStarted >= MAX_STEPS) {
          firstError = new Error("Maximum workflow execution steps exceeded");
          return;
        }

        const nodeId = readyQueue.shift();
        const node = nodeById.get(nodeId);
        nodeState.set(nodeId, "running");
        stepsStarted++;

        const mergeParents =
          node.type === "logic.merge" ? getMergeParents(nodeId) : undefined;

        const promise = (
          node.type === "logic.loop"
            ? runLoopNode(node)
            : executeSingleNode({
                node,
                context,
                runtime,
                defaultTimeoutMs,
                mergeParents
              })
        ).then((result) => ({ nodeId, result }));

        inFlight.set(nodeId, promise);
      }
    };

    enqueueReady();
    await launchAvailable();

    while (inFlight.size > 0) {
      const settled = await Promise.race(inFlight.values());
      inFlight.delete(settled.nodeId);

      const { result } = settled;

      if (result.cancelled) {
        cancelled = true;
        nodeState.set(settled.nodeId, "cancelled");
      } else if (result.ok) {
        nodeState.set(settled.nodeId, "completed");
        completionOrder.push(settled.nodeId);
        executionLogs.push(result.log);

        const outgoing = outgoingEdges.get(settled.nodeId);
        if (result.nodeDefinition.category === "condition") {
          const matched = getNextEdges(
            validatedWorkflow,
            settled.nodeId,
            result.output.result
          );

          if (matched.length > 1) {
            firstError =
              firstError ||
              new Error(`Multiple matching branches found for ${settled.nodeId}`);
          } else {
            const matchedIds = new Set(matched.map((e) => e.id));
            for (const edge of outgoing) {
              edgeState.set(edge.id, matchedIds.has(edge.id) ? "active" : "skipped");
            }
          }
        } else if (settled.result.node.type !== "logic.loop") {
          for (const edge of outgoing) {
            edgeState.set(edge.id, "active");
          }
        }
      } else {
        nodeState.set(settled.nodeId, "failed");
        executionLogs.push(result.log);
        firstError = firstError || result.error;
      }

      if (firstError || cancelled) {
        // Wait for remaining in-flight siblings cleanly so no step logs are orphaned
        if (inFlight.size > 0) {
          const remaining = await Promise.allSettled(inFlight.values());
          inFlight.clear();
          for (const entry of remaining) {
            if (entry.status === "fulfilled" && entry.value?.result?.log) {
              const { nodeId, result: siblingResult } = entry.value;
              nodeState.set(nodeId, siblingResult.ok ? "completed" : "failed");
              executionLogs.push(siblingResult.log);
            }
          }
        }
        break;
      }

      propagateSkips();
      enqueueReady();
      await launchAvailable();
    }

    if (skippedLogs.length > 0) {
      executionLogs.push(...skippedLogs);
    }

    if (cancelled) {
      return {
        status: "CANCELLED",
        executionLogs,
        context
      };
    }

    if (firstError) {
      return {
        status: "FAILED",
        executionLogs,
        context,
        error: firstError.message || String(firstError)
      };
    }

    return {
      status: "COMPLETED",
      executionLogs,
      context
    };
  } catch (error) {
    return {
      status: "FAILED",
      executionLogs,
      context,
      error: error.message
    };
  }
};
