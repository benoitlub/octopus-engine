import { publicationBlocked } from "./execution-policy.js";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { AdapterRegistry, type AdapterRegistrationInput } from "./adapter-registry.js";
import type { ExecutionContext } from "./execution-contract.js";
import { isIntrinsicCapability } from "./intrinsic-capabilities.js";
import { MissionLifecycle, type MissionLifecycleState } from "./mission-lifecycle.js";
import { OctopusEngine } from "./octopus.js";
import { projectObservationKnowledge } from "./observation-knowledge.js";

import { configureAdapter, configuredAdapterFetch, type ConfiguredAdapterEnv } from "./configured-adapter.js";

interface Env extends ConfiguredAdapterEnv {
  MISTRAL_API_KEY?: string;
  MISTRAL_MODEL?: string;
}

const app: Hono<{ Bindings: Env }> = new Hono();
let engine: OctopusEngine | undefined;
const adapters = new AdapterRegistry();
const lifecycle = new MissionLifecycle();
let lastStart: Awaited<ReturnType<OctopusEngine["start"]>> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())) : [];
}

async function jsonRecord(c: { req: { json<T>(): Promise<T> } }): Promise<Record<string, unknown>> {
  const value = await c.req.json<unknown>().catch(() => undefined);
  return isRecord(value) ? value : {};
}

function executionContext(value: unknown): ExecutionContext | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) return undefined;
  return {
    id: value.id,
    ...(typeof value.label === "string" ? { label: value.label } : {}),
    ...(typeof value.objective === "string" ? { objective: value.objective } : {}),
    ...(isRecord(value.metadata) ? { metadata: value.metadata } : {}),
  };
}

function adapterInput(value: unknown): AdapterRegistrationInput | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || typeof value.name !== "string" || typeof value.executeUrl !== "string") return undefined;
  const capabilities = stringList(value.capabilities);
  if (!capabilities.length) return undefined;
  return {
    id: value.id,
    name: value.name,
    executeUrl: value.executeUrl,
    capabilities,
    ...(typeof value.version === "string" ? { version: value.version } : {}),
    ...(typeof value.healthUrl === "string" ? { healthUrl: value.healthUrl } : {}),
    ...(isRecord(value.metadata) ? { metadata: value.metadata } : {}),
  };
}

function missionEvent(missionId: string, state: MissionLifecycleState, payload: Record<string, unknown> = {}): void {
  engine!.events.store.append({
    kind: `mission.${state}`,
    streamId: missionId,
    source: "octopus-engine",
    correlationId: missionId,
    payload,
  });
}

function transition(missionId: string, state: MissionLifecycleState, reason?: string, metadata?: Record<string, unknown>): void {
  lifecycle.transition(missionId, state, { ...(reason ? { reason } : {}), ...(metadata ? { metadata } : {}) });
  missionEvent(missionId, state, { ...(reason ? { summary: reason } : {}), ...(metadata ?? {}) });
}

app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["Content-Type"] }));

app.use("*", async (c, next) => {
  if (!engine) {
    engine = new OctopusEngine({
      mistral: {
        // Hono's c.env is populated by Worker bindings; the local Node server
        // receives its credentials through process.env from GitHub Actions.
        apiKey: c.env?.MISTRAL_API_KEY || (typeof process !== "undefined" ? process.env.MISTRAL_API_KEY : undefined),
        model: c.env?.MISTRAL_MODEL || (typeof process !== "undefined" ? (process.env.MISTRAL_MODEL || process.env.AI_MODEL) : undefined),
      },
    });
  }
  configureAdapter(adapters, c.env ?? {});
  await next();
});

app.get("/", (c) => c.json({
  name: "octopus-engine",
  status: "alive",
  mode: "neutral-core",
  routes: ["GET /health", "GET /events", "GET /missions/:id", "GET /adapters", "POST /adapters/register", "POST /adapters/unregister", "POST /mission"],
  contracts: {
    mission: "neutral-execution-v2",
    lifecycle: "universal-mission-lifecycle-v1",
    eventStore: "universal-event-store-v1",
    observationKnowledge: "universal-observation-knowledge-v1",
    adapterRegistration: "octopus-adapter-registration-v1",
    adapterExecution: "octopus-adapter-execution-v1",
  },
  defaults: { capabilities: [], tentacles: [], resources: [] },
}));

app.get("/health", async (c) => c.json({
  status: "alive",
  mode: "neutral-core",
  eventCount: engine!.events.store.all().length,
  adapters: adapters.list().map(({ id, name, version, capabilities, healthUrl, updatedAt }) => ({ id, name, version, capabilities, healthUrl, updatedAt })),
  tentacles: engine!.tentacles.list(),
  resources: await engine!.resources.inspect(),
}));
app.get("/events", (c) => c.json({ events: engine!.events.store.all() }));
app.get("/missions/:id", (c) => {
  const mission = engine!.events.store.projectMission(c.req.param("id"));
  return mission ? c.json(mission) : c.json({ status: "not-found" }, 404);
});
app.get("/brief", async (c) => {
  lastStart = await engine!.start();
  return c.json({ brief: lastStart.brief, mission: lastStart.mission, resources: lastStart.resources });
});
app.get("/resources", async (c) => c.json(await engine!.resources.inspect()));
app.get("/adapters", (c) => c.json({ contract: "octopus-adapter-registration-v1", adapters: adapters.list() }));

app.post("/adapters/register", async (c) => {
  const body = await c.req.json<unknown>().catch(() => undefined);
  const input = adapterInput(body);
  if (!input) return c.json({ status: "failed", code: "INVALID_ADAPTER", message: "A valid adapter registration is required." }, 400);
  try {
    const adapter = adapters.register(input);
    await engine!.events.emit("AdapterRegistered", { adapterId: adapter.id, capabilities: adapter.capabilities, updatedAt: adapter.updatedAt });
    return c.json({ status: "registered", contract: "octopus-adapter-registration-v1", adapter }, 201);
  } catch (error) {
    return c.json({ status: "failed", code: "INVALID_ADAPTER", message: error instanceof Error ? error.message : "Adapter registration failed." }, 400);
  }
});

app.post("/adapters/unregister", async (c) => {
  const body = await jsonRecord(c);
  if (typeof body.id !== "string" || !body.id.trim()) return c.json({ status: "failed", message: "Adapter id is required." }, 400);
  const removed = adapters.unregister(body.id);
  if (removed) await engine!.events.emit("AdapterUnregistered", { adapterId: body.id, removedAt: new Date().toISOString() });
  return c.json({ status: removed ? "unregistered" : "not-found", adapterId: body.id }, removed ? 200 : 404);
});

app.post("/mission", async (c) => {
  const body = await jsonRecord(c);
  const context = executionContext(body.context);
  if (!context) return c.json({ status: "rejected", code: "CONTEXT_REQUIRED", summary: "A neutral execution context is required.", output: {} }, 400);
  const requiredCapabilities = stringList(body.requiredCapabilities);
  if (!requiredCapabilities.length) return c.json({ status: "rejected", code: "CAPABILITY_REQUIRED", summary: "At least one explicit required capability is required.", output: {} }, 400);

  const operationId = typeof body.operationId === "string" && body.operationId.trim() ? body.operationId : `mission_${Date.now()}`;
  const title = typeof body.title === "string" ? body.title : `Execute ${context.label ?? context.id}`;
  const objective = typeof body.objective === "string" ? body.objective : context.objective ?? "Process the supplied context.";
  const authorizedResources = stringList(body.authorizedResources).length ? stringList(body.authorizedResources) : stringList(body.authorize);
  const policy = isRecord(body.authorizationPolicy) ? body.authorizationPolicy : {};
  const authorizationPolicy = policy.externalAction === "requires-human-approval" || policy.externalAction === "allowed" ? {externalAction:policy.externalAction} as const : undefined;
  if (publicationBlocked({requiredCapabilities,context,authorizationPolicy}))
    return c.json({operationId,status:"waiting-authorization",output:{scheduled:false,published:false,reason:"HUMAN_PUBLICATION_VETO"}});
  const common = { operationId, missionId: operationId, contextId: context.id, requiredCapabilities };

  lifecycle.receive(operationId, { contextId: context.id, requiredCapabilities });
  missionEvent(operationId, "received", { ...common, title, objective });
  transition(operationId, "recorded", "Mission recorded.", common);
  transition(operationId, "planned", "Capabilities resolved.", common);

  const allIntrinsic = requiredCapabilities.every(isIntrinsicCapability);
  if (allIntrinsic) {
    transition(operationId, "executing", "Executing intrinsic capabilities.", common);
    const observation = context.metadata?.event ?? context.metadata?.observation ?? context.metadata ?? {};
    let knowledge: ReturnType<typeof projectObservationKnowledge> | undefined;
    if (requiredCapabilities.includes("observation.receive")) {
      const observationEvent = engine!.events.store.append({
        kind: "observation.received",
        streamId: context.id,
        source: typeof context.metadata?.source === "string" ? context.metadata.source : "external-application",
        correlationId: operationId,
        payload: isRecord(observation) ? observation : { value: observation },
      });
      knowledge = projectObservationKnowledge(observationEvent, engine!.events.store.all());
      engine!.events.store.append({
        kind: "observation.recorded",
        streamId: context.id,
        source: "octopus-engine",
        correlationId: operationId,
        payload: { missionId: operationId, contextId: context.id, knowledge },
      });
    }
    const output = {
      decision: "record",
      reason: "Observation received, timestamped and recorded by Octopus Engine.",
      actions: ["record_observation"],
      receivedCapabilities: requiredCapabilities,
      ...(knowledge ? { knowledge } : {}),
    };
    transition(operationId, "completed", "Intrinsic mission completed.", { ...common, output });
    return c.json({ status: "completed", operationId, missionId: operationId, contextId: context.id, summary: output.reason, output, lifecycle: lifecycle.get(operationId) });
  }

  const externalAdapter = adapters.select(requiredCapabilities);
  if (!externalAdapter) {
    const internal = await engine!.runtime.run({
      id: operationId,
      title,
      objective,
      requiredCapabilities,
      authorizedResources,
      ...(typeof body.prompt === "string" ? { prompt: body.prompt } : {}),
      context,
    });

    if (!internal.tentacleId) {
      transition(operationId, "waiting-executor", "No registered adapter and no core resource currently provide every required capability.", common);
      return c.json({ status: "waiting-executor", operationId, missionId: operationId, contextId: context.id, summary: "Mission recorded and waiting for a compatible executor.", output: { requiredCapabilities }, lifecycle: lifecycle.get(operationId) }, 202);
    }

    transition(operationId, "executing", "Core Mistral resource selected.", { ...common, executorId: internal.tentacleId });
    if (internal.status === "completed") {
      transition(operationId, "completed", internal.summary, { ...common, executorId: internal.tentacleId, output: internal.output });
    } else if (internal.status === "waiting-authorization") {
      transition(operationId, "waiting-authorization", internal.summary, { ...common, executorId: internal.tentacleId, output: internal.output ?? {} });
    } else {
      transition(operationId, "failed", internal.summary, { ...common, executorId: internal.tentacleId, output: internal.output ?? {} });
    }
    return c.json({ ...internal, operationId, missionId: operationId, contextId: context.id, lifecycle: lifecycle.get(operationId) });
  }

  transition(operationId, "waiting-executor", "Compatible adapter selected.", { ...common, executorId: externalAdapter.id });
  transition(operationId, "executing", "External adapter execution started.", { ...common, executorId: externalAdapter.id });
  try {
    const external = await adapters.execute(externalAdapter, { operationId, title, objective, requiredCapabilities, authorizedResources, authorizationPolicy, ...(typeof body.prompt === "string" ? { prompt: body.prompt } : {}), context }, configuredAdapterFetch(externalAdapter, c.env ?? {}));
    if (external.status === "waiting-authorization") transition(operationId, "waiting-authorization", external.summary, { ...common, executorId: externalAdapter.id, output: external.output ?? {} });
    else if (external.status === "completed") transition(operationId, "completed", external.summary, { ...common, executorId: externalAdapter.id, output: external.output ?? {} });
    else transition(operationId, "failed", external.summary, { ...common, executorId: externalAdapter.id, output: external.output ?? {} });
    return c.json({ ...external, operationId, missionId: operationId, contextId: context.id, adapterId: externalAdapter.id, lifecycle: lifecycle.get(operationId) });
  } catch (error) {
    const summary = error instanceof Error ? error.message : "External adapter execution failed.";
    transition(operationId, "failed", summary, { ...common, executorId: externalAdapter.id });
    return c.json({ status: "failed", operationId, missionId: operationId, contextId: context.id, adapterId: externalAdapter.id, summary, output: {}, lifecycle: lifecycle.get(operationId) }, 502);
  }
});

export { app };
