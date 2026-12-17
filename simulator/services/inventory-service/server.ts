import { startServiceServer } from "../fault-server";

startServiceServer({
  serviceName: "inventory-service",
  baseLatencyMs: 10,
  routes: {
    "/inventory": () => ({
      status: 200,
      body: { ok: true, service: "inventory-service", cache: "redis" },
    }),
  },
});
